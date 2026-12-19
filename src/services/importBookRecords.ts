import type { SessionClient } from "../auth/client";
import { Book as BookRecord, ids } from "../bsky/lexicon";
import type { ComAtprotoRepoListRecords } from "@atcute/atproto";
import type { BookUtilContext } from "../context";
import { readingDatesProblem } from "../core/bookLifecycle";
import {
  legacyImportMinute,
  type ReadingRepair,
  type GoodreadsReplacement,
} from "../core/importBook";
import { getBookRecord, INVALID_SWAP, writeBookRecord } from "./bookRecordWrite";
import { updateUserBook, userBookFromRecord } from "./userBookStore";

type ExistingBook = { uri: string; cid: string; value: BookRecord.Record; ambiguous?: boolean };

/** Import needs only book records, never the user's entire social repository CAR. */
export async function getImportBookRecords({ agent }: { agent: SessionClient }) {
  const books = new Map<string, BookRecord.Record>();
  const byHiveId = new Map<string, ExistingBook>();
  // A renamed title can leave the same edition under two different HiveIds.
  const byGoodreadsId = new Map<string, string | null>();
  const invalidHiveIds = new Set<string>();
  let cursor: string | undefined;
  const seenCursors = new Set<string>();
  do {
    const res = await agent.get("com.atproto.repo.listRecords", {
      params: {
        repo: agent.did,
        collection: ids.BuzzBookhiveBook,
        limit: 100,
        cursor,
        reverse: false,
      },
    });
    // Never mistake a failed/partial traversal for an empty library: that
    // would create duplicates rather than respecting existing PDS records.
    if (!res.ok) throw new Error("Could not read your existing books from your PDS");
    const page = res.data as ComAtprotoRepoListRecords.$output;
    for (const record of page.records) {
      const book = BookRecord.validateRecord(record.value);
      if (!book.success) {
        const hiveId = (record.value as { hiveId?: unknown } | null)?.hiveId;
        if (typeof hiveId === "string") invalidHiveIds.add(hiveId);
        continue;
      }
      const rkey = record.uri.slice(record.uri.lastIndexOf("/") + 1);
      books.set(rkey, book.value);
      const edition = book.value.identifiers?.goodreadsId;
      if (edition)
        byGoodreadsId.set(edition, byGoodreadsId.has(edition) ? null : book.value.hiveId);
      // Match the batch writer's first-rkey choice for duplicate HiveIds.
      const previous = byHiveId.get(book.value.hiveId);
      if (previous) previous.ambiguous = true;
      else {
        byHiveId.set(book.value.hiveId, { uri: record.uri, cid: record.cid, value: book.value });
      }
    }
    cursor = page.cursor;
    if (cursor) {
      if (seenCursors.has(cursor)) throw new Error("PDS book pagination did not advance");
      seenCursors.add(cursor);
    }
  } while (cursor);
  for (const hiveId of invalidHiveIds) {
    const existing = byHiveId.get(hiveId);
    if (existing) existing.ambiguous = true;
  }
  return { books, byHiveId, byGoodreadsId, invalidHiveIds };
}

/** Snapshot exact qualifying revisions before the first write. A partial repair
 * can shrink a burst below five; never extend its eligibility to another CID. */
export async function legacyImportCandidates(
  { kv }: Pick<BookUtilContext, "kv">,
  did: string,
  records: Map<string, ExistingBook>,
) {
  const key = `goodreads_bursts:${did}`;
  const previous = new Map((await kv.getItem<[string, string][]>(key)) ?? []);
  const counts = new Map<string, number>();
  for (const { value, ambiguous } of records.values()) {
    const minute = legacyImportMinute(value);
    if (!ambiguous && minute) counts.set(minute, (counts.get(minute) ?? 0) + 1);
  }
  const eligible = new Map<string, string>();
  for (const { uri, cid, value, ambiguous } of records.values()) {
    const minute = legacyImportMinute(value);
    if (
      !ambiguous &&
      minute &&
      cid &&
      ((counts.get(minute) ?? 0) >= 5 || previous.get(uri) === cid)
    ) {
      eligible.set(uri, cid);
    }
  }
  if (eligible.size) await kv.setItem(key, [...eligible]);
  else if (previous.size) await kv.removeItem(key);
  return eligible;
}

/** Default corrections are additive or require a pristine mirror. An explicit
 * replacement is scoped to four fields and never retried on a newer revision. */
export async function repairImportBook(
  ctx: Pick<BookUtilContext, "db">,
  agent: SessionClient,
  existing: ExistingBook,
  {
    review,
    reading,
    edition,
    replacement,
    requireExactRevision,
  }: {
    review?: string;
    reading?: ReadingRepair;
    edition?: string;
    replacement?: GoodreadsReplacement;
    requireExactRevision?: boolean;
  },
) {
  const { uri, value } = existing;
  if (existing.ambiguous) throw new Error("Multiple records for this book");
  const rkey = uri.split("/").at(-1)!;
  if (reading) {
    const pristine = await ctx.db
      .selectFrom("user_book")
      .select("uri")
      .where("uri", "=", uri)
      .where("cid", "=", existing.cid)
      .where("indexedAt", "=", value.createdAt)
      .where("status", "=", value.status!)
      .where("finishedAt", "=", value.finishedAt!)
      .where("startedAt", "is", null)
      .where("bookProgress", "is", null)
      .where("previousReads", "is", null)
      .executeTakeFirst();
    if (!pristine) reading = undefined;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const addReview = !replacement && !!review?.trim() && !existing.value.review?.trim();
    if (!replacement && !addReview && !reading) return false;
    const currentEdition = existing.value.identifiers?.goodreadsId;
    if (edition && currentEdition && edition !== currentEdition)
      throw new Error("Book edition changed");
    if (!existing.cid) throw new Error("Missing book revision");
    const record = { ...existing.value };
    if (replacement) {
      if (
        readingDatesProblem({
          startedAt: record.startedAt ?? null,
          finishedAt: replacement.finishedAt,
        })
      )
        return "invalid";
      if (
        record.status === replacement.status &&
        (record.finishedAt ?? null) === replacement.finishedAt &&
        (record.review ?? null) === replacement.review &&
        (record.stars ?? null) === replacement.stars
      )
        return false;
      record.status = replacement.status;
      if (replacement.finishedAt) record.finishedAt = replacement.finishedAt;
      else delete record.finishedAt;
      if (replacement.stars !== null) record.stars = replacement.stars;
      else delete record.stars;
      if (replacement.review !== null) record.review = replacement.review;
      else delete record.review;
    }
    if (addReview) record.review = review;
    if (reading) {
      record.status = reading.status;
      if (reading.finishedAt) record.finishedAt = reading.finishedAt;
      else delete record.finishedAt;
    }
    if (!BookRecord.validateRecord(record).success) return "invalid";
    const result = await writeBookRecord({ agent, rkey, record, swapRecord: existing.cid });
    if (result.ok) {
      // Ownership and pending sync progress can be ahead of the PDS. Publish
      // only the repaired fields against the revision we actually replaced.
      await ctx.db.transaction().execute(async (db) => {
        const row = await db
          .selectFrom("user_book")
          .select("cid")
          .where("uri", "=", uri)
          .executeTakeFirst();
        if (!row) {
          await updateUserBook({
            ctx: { db },
            userBook: userBookFromRecord({ ...result, userDid: agent.did, record }),
          });
        } else if (row.cid === existing.cid) {
          await db
            .updateTable("user_book")
            .set({
              cid: result.cid,
              ...(addReview ? { review } : {}),
              ...reading,
              ...replacement,
              record: JSON.stringify(record),
              indexedAt: new Date().toISOString(),
            })
            .where("uri", "=", uri)
            .where("cid", "=", existing.cid)
            .execute();
        }
      });
      existing.value = record;
      existing.cid = result.cid;
      return { reviewBackfilled: addReview, readingRepaired: !!reading };
    }
    if (requireExactRevision && result.error === INVALID_SWAP) return false;
    if (replacement || result.error !== INVALID_SWAP || attempt > 0) throw new Error(result.error);
    // A concurrent edit disqualifies a destructive correction, even on retry.
    reading = undefined;
    const fresh = await getBookRecord({ agent, uri });
    if (!fresh || fresh.value.hiveId !== value.hiveId) throw new Error("Import book changed");
    Object.assign(existing, fresh);
  }
  return false;
}
