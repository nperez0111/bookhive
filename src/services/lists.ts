/**
 * List CRUD: PDS writes + local DB mirroring.
 * Expected refusals return discriminated results; transport and DB exceptions
 * propagate. The core never throws an HTTP-shaped exception.
 * The adapters map `reason` to their own status codes; the core owns the rules.
 */
import * as TID from "@atcute/tid";
import { ids } from "../bsky/lexicon/ids.js";
import { List } from "../bsky/lexicon";
import type { SessionClient } from "../auth/client";
import type { Database } from "../db";
import type { HiveId } from "../types";
import { loadGenresForHiveBook } from "../data/hiveBookGenres.js";
import { parseAuthors } from "../core/authors";
import { listRecordFields } from "../core/listRecord";
import { userListsQuery } from "../data/bookLists";

type ListDeps = {
  agent: SessionClient;
  db: Database;
};

/** Why a list write was refused. Adapters choose the status code. */
export type ListFailureReason =
  | "not_found"
  | "not_owner"
  | "book_not_found"
  | "pds_write_failed"
  | "invalid_order";

export type ListFailure = { ok: false; reason: ListFailureReason; message: string };
export type ListResult<T = Record<never, never>> = ({ ok: true } & T) | ListFailure;

const fail = (reason: ListFailureReason, message: string): ListFailure => ({
  ok: false,
  reason,
  message,
});

export async function createList({
  agent,
  db,
  name,
  description,
  ordered,
  tags,
}: ListDeps & {
  name: string;
  description?: string;
  ordered?: boolean;
  tags?: string[];
}): Promise<ListResult<{ uri: string; cid: string }>> {
  const now = new Date().toISOString();
  const rkey = TID.now();

  const record = {
    $type: ids.SocialPopfeedFeedList,
    name,
    description,
    ordered: ordered ?? false,
    tags,
    createdAt: now,
  };

  const response = await agent.post("com.atproto.repo.applyWrites", {
    input: {
      repo: agent.did,
      writes: [
        {
          $type: "com.atproto.repo.applyWrites#create",
          collection: ids.SocialPopfeedFeedList,
          rkey,
          value: record,
        },
      ],
    },
  });

  if (!response.ok) {
    return fail("pds_write_failed", "Failed to create list on PDS");
  }

  const applyData = response.data as {
    results: Array<{ $type: string; uri: string; cid: string }>;
  };
  const result = applyData.results[0];
  if (!result || result.$type !== "com.atproto.repo.applyWrites#createResult") {
    return fail("pds_write_failed", "Failed to create list record");
  }

  await db
    .insertInto("book_list")
    .values({
      uri: result.uri,
      cid: result.cid,
      userDid: agent.did,
      ...listRecordFields(record),
      indexedAt: now,
    })
    .execute();

  return { ok: true, uri: result.uri, cid: result.cid };
}

export async function updateList({
  agent,
  db,
  uri,
  name,
  description,
  ordered,
  tags,
}: ListDeps & {
  uri: string;
  name?: string;
  description?: string;
  ordered?: boolean;
  tags?: string[];
}): Promise<ListResult<{ uri: string; cid: string }>> {
  const existing = await db
    .selectFrom("book_list")
    .selectAll()
    .where("uri", "=", uri)
    .executeTakeFirst();

  if (!existing) return fail("not_found", "List not found");
  if (existing.userDid !== agent.did)
    return fail("not_owner", "Not authorized to update this list");

  const rkey = uri.split("/").at(-1)!;

  const getRes = await agent.get("com.atproto.repo.getRecord", {
    params: {
      repo: agent.did,
      collection: ids.SocialPopfeedFeedList,
      rkey,
    },
  });
  if (!getRes.ok) return fail("pds_write_failed", "Failed to fetch list record from PDS");
  const currentRecord = (getRes.data as { value: Record<string, unknown> }).value;

  const updatedRecord = {
    ...currentRecord,
    name: name ?? currentRecord["name"],
    description: description !== undefined ? description : currentRecord["description"],
    ordered: ordered !== undefined ? ordered : currentRecord["ordered"],
    tags: tags !== undefined ? tags : currentRecord["tags"],
  };
  const parsed = List.validateRecord(updatedRecord);
  if (!parsed.success) return fail("pds_write_failed", "Invalid list record returned by PDS");

  const response = await agent.post("com.atproto.repo.applyWrites", {
    input: {
      repo: agent.did,
      writes: [
        {
          $type: "com.atproto.repo.applyWrites#update",
          collection: ids.SocialPopfeedFeedList,
          rkey,
          value: updatedRecord,
        },
      ],
    },
  });

  if (!response.ok) return fail("pds_write_failed", "Failed to update list on PDS");

  const applyData = response.data as {
    results: Array<{ $type: string; uri: string; cid: string }>;
  };
  const result = applyData.results[0];
  if (!result || result.$type !== "com.atproto.repo.applyWrites#updateResult") {
    return fail("pds_write_failed", "Failed to update list record");
  }

  await db
    .updateTable("book_list")
    .set({
      cid: result.cid,
      ...listRecordFields(parsed.value),
      indexedAt: new Date().toISOString(),
    })
    .where("uri", "=", uri)
    .execute();

  return { ok: true, uri: result.uri, cid: result.cid };
}

export async function deleteList({
  agent,
  db,
  uri,
}: ListDeps & { uri: string }): Promise<ListResult> {
  const existing = await db
    .selectFrom("book_list")
    .selectAll()
    .where("uri", "=", uri)
    .executeTakeFirst();

  if (!existing) return fail("not_found", "List not found");
  if (existing.userDid !== agent.did)
    return fail("not_owner", "Not authorized to delete this list");

  const items = await db
    .selectFrom("book_list_item")
    .select("uri")
    .where("listUri", "=", uri)
    .execute();

  const writes: Array<Record<string, unknown>> = [];

  for (const item of items) {
    writes.push({
      $type: "com.atproto.repo.applyWrites#delete",
      collection: ids.SocialPopfeedFeedListItem,
      rkey: item.uri.split("/").at(-1)!,
    });
  }

  writes.push({
    $type: "com.atproto.repo.applyWrites#delete",
    collection: ids.SocialPopfeedFeedList,
    rkey: uri.split("/").at(-1)!,
  });

  // Batch in groups of 200 (PDS limit)
  for (let i = 0; i < writes.length; i += 200) {
    const response = await agent.post("com.atproto.repo.applyWrites", {
      input: { repo: agent.did, writes: writes.slice(i, i + 200) },
    });
    if (!response.ok) return fail("pds_write_failed", "Failed to delete list from PDS");
  }

  await db.deleteFrom("book_list_item").where("listUri", "=", uri).execute();
  await db.deleteFrom("book_list").where("uri", "=", uri).execute();

  return { ok: true };
}

export async function addBookToList({
  agent,
  db,
  listUri,
  hiveId,
  description,
  position,
}: ListDeps & {
  listUri: string;
  hiveId: HiveId;
  description?: string;
  position?: number;
}): Promise<ListResult<{ uri: string; cid: string }>> {
  const list = await db
    .selectFrom("book_list")
    .selectAll()
    .where("uri", "=", listUri)
    .executeTakeFirst();

  if (!list) return fail("not_found", "List not found");
  if (list.userDid !== agent.did) return fail("not_owner", "Not authorized to modify this list");

  const book = await db
    .selectFrom("hive_book")
    .selectAll()
    .where("id", "=", hiveId)
    .executeTakeFirst();

  if (!book) return fail("book_not_found", "Book not found");

  const listItemGenres = await loadGenresForHiveBook(db, hiveId);

  // Get book identifiers for cross-app interop
  const idRow = await db
    .selectFrom("book_id_map")
    .selectAll()
    .where("hiveId", "=", hiveId)
    .executeTakeFirst();

  const now = new Date().toISOString();
  const rkey = TID.now();

  const identifiers: Record<string, string> = { hiveId };
  if (idRow?.isbn) identifiers["isbn10"] = idRow.isbn;
  if (idRow?.isbn13) identifiers["isbn13"] = idRow.isbn13;

  const authors: string[] = parseAuthors(book.authors);

  const record = {
    $type: ids.SocialPopfeedFeedListItem,
    creativeWorkType: "book",
    identifiers,
    title: book.title,
    mainCredit: authors[0],
    mainCreditRole: "author",
    posterUrl: book.cover ?? book.thumbnail,
    genres: listItemGenres.length > 0 ? listItemGenres : undefined,
    listUri,
    addedAt: now,
    description,
    position,
  };

  const response = await agent.post("com.atproto.repo.applyWrites", {
    input: {
      repo: agent.did,
      writes: [
        {
          $type: "com.atproto.repo.applyWrites#create",
          collection: ids.SocialPopfeedFeedListItem,
          rkey,
          value: record,
        },
      ],
    },
  });

  if (!response.ok) return fail("pds_write_failed", "Failed to add book to list on PDS");

  const applyData = response.data as {
    results: Array<{ $type: string; uri: string; cid: string }>;
  };
  const result = applyData.results[0];
  const expectedUri = `at://${agent.did}/${ids.SocialPopfeedFeedListItem}/${rkey}`;
  if (
    !result ||
    result.$type !== "com.atproto.repo.applyWrites#createResult" ||
    result.uri !== expectedUri
  ) {
    return fail("pds_write_failed", "Failed to create list item record");
  }

  // Ingestion may publish this URI before the PDS ACK arrives. Never replace
  // that row: it may already contain a newer canonical revision.
  const mirrored = await db.transaction().execute(async (trx) => {
    await trx
      .insertInto("book_list_item")
      .values({
        uri: result.uri,
        cid: result.cid,
        userDid: agent.did,
        listUri,
        hiveId,
        description: description ?? null,
        position: position ?? null,
        addedAt: now,
        indexedAt: now,
        embeddedTitle: null,
        embeddedAuthor: null,
        embeddedCoverUrl: null,
        identifiers: JSON.stringify(identifiers),
      })
      .onConflict((oc) => oc.column("uri").doNothing())
      .execute();
    return trx
      .selectFrom("book_list_item")
      .select(["userDid", "listUri"])
      .where("uri", "=", result.uri)
      .executeTakeFirst();
  });
  if (mirrored?.userDid !== agent.did || mirrored.listUri !== listUri) {
    return fail("pds_write_failed", "Failed to confirm list item mirror");
  }

  return { ok: true, uri: result.uri, cid: result.cid };
}

export async function removeBookFromList({
  agent,
  db,
  itemUri,
}: ListDeps & { itemUri: string }): Promise<ListResult> {
  const item = await db
    .selectFrom("book_list_item")
    .selectAll()
    .where("uri", "=", itemUri)
    .executeTakeFirst();

  if (!item) return fail("not_found", "List item not found");
  if (item.userDid !== agent.did) return fail("not_owner", "Not authorized to modify this list");

  const rkey = itemUri.split("/").at(-1)!;

  const response = await agent.post("com.atproto.repo.applyWrites", {
    input: {
      repo: agent.did,
      writes: [
        {
          $type: "com.atproto.repo.applyWrites#delete",
          collection: ids.SocialPopfeedFeedListItem,
          rkey,
        },
      ],
    },
  });

  if (!response.ok) return fail("pds_write_failed", "Failed to remove book from list on PDS");

  await db.deleteFrom("book_list_item").where("uri", "=", itemUri).execute();

  return { ok: true };
}

export async function reorderListItems({
  agent,
  db,
  listUri,
  itemUris,
}: ListDeps & {
  listUri: string;
  itemUris: string[];
}): Promise<ListResult> {
  const list = await db
    .selectFrom("book_list")
    .selectAll()
    .where("uri", "=", listUri)
    .executeTakeFirst();

  if (!list) return fail("not_found", "List not found");
  if (list.userDid !== agent.did) return fail("not_owner", "Not authorized to modify this list");

  const items = await db
    .selectFrom("book_list_item")
    .select("uri")
    .where("listUri", "=", listUri)
    .execute();
  const members = new Set(items.map((item) => item.uri));
  if (
    new Set(itemUris).size !== itemUris.length ||
    itemUris.length !== members.size ||
    itemUris.some((uri) => !members.has(uri))
  ) {
    return fail(
      "invalid_order",
      "The shelf's books have changed. Reload the page before reordering.",
    );
  }

  const rkey = listUri.split("/").at(-1)!;
  const getRes = await agent.get("com.atproto.repo.getRecord", {
    params: {
      repo: agent.did,
      collection: ids.SocialPopfeedFeedList,
      rkey,
    },
  });
  if (!getRes.ok) return fail("pds_write_failed", "Failed to fetch list record from PDS");
  const currentRecord = (getRes.data as { value: Record<string, unknown> }).value;

  const updatedRecord = {
    ...currentRecord,
    itemOrder: itemUris,
  };
  const parsed = List.validateRecord(updatedRecord);
  if (!parsed.success) return fail("pds_write_failed", "Invalid list record returned by PDS");

  const response = await agent.post("com.atproto.repo.applyWrites", {
    input: {
      repo: agent.did,
      writes: [
        {
          $type: "com.atproto.repo.applyWrites#update",
          collection: ids.SocialPopfeedFeedList,
          rkey,
          value: updatedRecord,
        },
      ],
    },
  });

  if (!response.ok) return fail("pds_write_failed", "Failed to update list order on PDS");

  const result = (response.data as { results?: Array<{ $type: string; cid: string }> })
    .results?.[0];
  if (result?.$type !== "com.atproto.repo.applyWrites#updateResult") {
    return fail("pds_write_failed", "Failed to confirm list order on PDS");
  }
  await db
    .updateTable("book_list")
    .set({
      cid: result.cid,
      ...listRecordFields(parsed.value),
      indexedAt: new Date().toISOString(),
    })
    .where("uri", "=", listUri)
    .execute();

  return { ok: true };
}

export async function getUserLists({ db, userDid }: { db: Database; userDid: string }) {
  return userListsQuery({ db, userDid }).selectAll("book_list").execute();
}

export async function getListWithItems({ db, listUri }: { db: Database; listUri: string }) {
  const list = await db
    .selectFrom("book_list")
    .selectAll()
    .where("uri", "=", listUri)
    .executeTakeFirst();

  if (!list) return null;

  const items = await db
    .selectFrom("book_list_item")
    .leftJoin("hive_book", "book_list_item.hiveId", "hive_book.id")
    .select([
      "book_list_item.uri",
      "book_list_item.cid",
      "book_list_item.hiveId",
      "book_list_item.description",
      "book_list_item.position",
      "book_list_item.addedAt",
      "book_list_item.embeddedTitle",
      "book_list_item.embeddedAuthor",
      "book_list_item.embeddedCoverUrl",
      "book_list_item.identifiers",
      "hive_book.title",
      "hive_book.authors",
      "hive_book.thumbnail",
      "hive_book.cover",
      "hive_book.rating",
    ])
    .where("book_list_item.listUri", "=", listUri)
    .orderBy("book_list_item.position", "asc")
    .orderBy("book_list_item.addedAt", "desc")
    .orderBy("book_list_item.uri", "asc")
    .execute();

  // itemOrder belongs to the list, not each item. Item re-syncs must not erase it.
  // Unlisted/new books follow the explicitly ordered ones in the stable fallback order.
  if (list.ordered && list.itemOrder) {
    try {
      const order: unknown = JSON.parse(list.itemOrder);
      if (Array.isArray(order)) {
        const ranks = new Map(order.map((uri, index) => [uri, index]));
        items.sort((a, b) => (ranks.get(a.uri) ?? Infinity) - (ranks.get(b.uri) ?? Infinity));
      }
    } catch {
      /* Old/malformed mirrors keep the position-based fallback. */
    }
  }
  return { list, items };
}
