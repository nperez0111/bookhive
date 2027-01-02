import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createStorage } from "unstorage";
import memoryDriver from "unstorage/drivers/memory";
import type { KyselyPlugin } from "kysely";

import type { SessionClient } from "../auth/client";
import type { BookUtilContext } from "../context";
import { FINISHED, READING, WANTTOREAD } from "../constants";
import type { Database } from "../db";
import type { BookRecordValue, HiveId } from "../types";
import {
  getBookRecord,
  getUserBook,
  updateBookRecord,
  updateBookRecords,
  withBookLock,
} from "./getBook";
import { UnconfirmedBookBatch } from "./bookRecordWrite";
import { completeUserBookRecord } from "./userBookFollowUp";
import * as followUpModule from "./userBookFollowUp";
import { recordFromUserBook } from "./userBookStore";
import { toUserBookView } from "../core/userBookView";
import { createTestDb } from "../test/db";
import sqliteKv from "../sqlite-kv";
import { LABEL, userBookFollowUpTotal } from "../metrics";
import { enqueuePdsWrite } from "../data/syncWriteQueue";
import { bridgeProgressToUserBook } from "../data/syncBridge";
import { drainSyncWrites } from "./syncWriteDrain";
import { Hono } from "hono";
import type { AppEnv } from "../context";
import api from "../routes/api";
import { testContext } from "../test/db";

const DID = "did:plc:testuser";
const HIVE_ID = "bk_dune" as HiveId;
const RKEY = "3kabc";
const URI = `at://${DID}/buzz.bookhive.book/${RKEY}`;
const COVER = {
  $type: "blob",
  ref: { $link: "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy" },
  mimeType: "image/jpeg",
  size: 10,
};

type Call = { name: string; input: Record<string, unknown> };

/**
 * A PDS that holds one record and enforces `swapRecord`. `getRecord` answers
 * from `pds.record`; `putRecord` only lands when the swap matches `pds.cid`.
 */
function fakePds(initial?: { value: BookRecordValue; cid: string }) {
  const pds = {
    record: initial ?? null,
    calls: [] as Call[],
    nextCid: 1,
    blobsUploaded: 0,
  };
  const agent: SessionClient = {
    did: DID,
    async get(name, opts) {
      pds.calls.push({ name, input: (opts?.["params"] ?? {}) as Record<string, unknown> });
      if (name === "com.atproto.repo.getRecord") {
        if (!pds.record) return { ok: false, data: { error: "RecordNotFound" } };
        return { ok: true, data: { uri: URI, cid: pds.record.cid, value: pds.record.value } };
      }
      throw new Error(`unexpected get ${name}`);
    },
    async post(name, opts) {
      const input = (opts?.["input"] ?? {}) as Record<string, unknown>;
      pds.calls.push({ name, input });
      const commit = () => {
        const cid = `cid${pds.nextCid++}`;
        pds.record = { value: input["record"] as BookRecordValue, cid };
        return { ok: true as const, data: { uri: URI, cid } };
      };
      switch (name) {
        case "com.atproto.repo.createRecord":
          return commit();
        case "com.atproto.repo.putRecord":
          if (input["swapRecord"] !== pds.record?.cid) {
            return {
              ok: false,
              data: { error: "InvalidSwap", message: "Record was at wrong CID" },
            };
          }
          return commit();
        case "com.atproto.repo.uploadBlob":
          pds.blobsUploaded++;
          return { ok: true, data: { blob: COVER } };
        default:
          throw new Error(`unexpected post ${name}`);
      }
    },
  };
  const names = () => pds.calls.map((c) => c.name.replace("com.atproto.repo.", ""));
  return { pds, agent, names };
}

const baseRecord = (over: Partial<BookRecordValue> = {}): BookRecordValue => ({
  $type: "buzz.bookhive.book",
  title: "Dune",
  authors: "Frank Herbert",
  hiveId: HIVE_ID,
  createdAt: "2026-01-01T00:00:00.000Z",
  status: WANTTOREAD,
  owned: true,
  cover: COVER as BookRecordValue["cover"],
  identifiers: { isbn13: "9780441013593" },
  hiveBookUri: "at://did:plc:bookhive/buzz.bookhive.hiveBook/dune",
  ...over,
});

/** One-pixel PNG on a loopback port, so the cover path runs for real. */
function coverServer() {
  return Bun.serve({
    port: 0,
    fetch: () =>
      new Response(
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
          "base64",
        ),
        { headers: { "content-type": "image/png" } },
      ),
  });
}

describe("withBookLock", () => {
  it("lets one reader save two books at once but refuses a second write to the same book", async () => {
    const kv = createStorage({ driver: sqliteKv({ table: "book_lock", location: ":memory:" }) });
    const started = Promise.withResolvers<void>();
    const { promise: saved, resolve: finish } = Promise.withResolvers<string>();
    const first = withBookLock(kv, DID, HIVE_ID, () => {
      started.resolve();
      return saved;
    });
    await started.promise;

    expect(await withBookLock(kv, DID, "bk_emma" as HiveId, async () => "saved")).toEqual({
      locked: false,
      value: "saved",
    });
    expect((await withBookLock(kv, DID, HIVE_ID, async () => "saved")).locked).toBe(true);

    finish("saved");
    expect((await first).locked).toBe(false);
    expect((await withBookLock(kv, DID, HIVE_ID, async () => "saved")).locked).toBe(false);
  });
});

describe("updateBookRecord", () => {
  let db: Database;
  let ctx: BookUtilContext;
  let wide: Record<string, unknown>;

  beforeEach(async () => {
    ({ db } = await createTestDb());
    wide = {};
    ctx = {
      db,
      kv: createStorage({ driver: memoryDriver() }),
      serviceAccountAgent: null,
      addWideEventContext: (fields) => Object.assign(wide, fields),
    };
    await db
      .insertInto("hive_book")
      .values({
        id: HIVE_ID as never,
        title: "Dune",
        rawTitle: "Dune",
        authors: "Frank Herbert",
        source: "goodreads",
        thumbnail: "",
        cover: "http://127.0.0.1:1/cover.jpg",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      } as never)
      .execute();
  });

  afterEach(async () => {
    await db.destroy();
  });

  it("keeps the imported edition through a batch create and a later rating edit", async () => {
    await db
      .insertInto("book_id_map")
      .values({
        hiveId: HIVE_ID,
        goodreadsId: "123",
        isbn: null,
        isbn13: null,
        updatedAt: new Date().toISOString(),
      })
      .execute();
    const { agent, pds } = fakePds();
    const post = agent.post;
    agent.post = async () => ({
      ok: true,
      data: {
        results: [
          { $type: "com.atproto.repo.applyWrites#createResult", uri: URI, cid: "original" },
        ],
      },
    });
    const identifiers = { hiveId: HIVE_ID, goodreadsId: "456" };
    await updateBookRecords({
      ctx,
      agent,
      updates: new Map([[HIVE_ID, { title: "Dune", authors: "Frank Herbert", identifiers }]]),
      bookRecords: Promise.resolve({ books: new Map() }),
      onConfirmed: (_id, _uri, cid, value) => {
        pds.record = { value, cid };
      },
    });
    expect(pds.record?.value.identifiers).toEqual(identifiers);
    agent.post = post;
    const result = await updateBookRecord({ ctx, agent, hiveId: HIVE_ID, updates: { stars: 9 } });
    expect(result.book.identifiers).toEqual(identifiers);
    await result.followUp;
  });

  it("adds only a confirmed review, rejecting stale revisions and filled reviews", async () => {
    const { agent, pds } = fakePds();
    const created = await updateBookRecord({
      ctx,
      agent,
      hiveId: HIVE_ID,
      updates: { stars: 7, owned: false },
    });
    await created.followUp;
    const original = pds.record!;
    const app = new Hono<AppEnv>();
    app.use(async (c, next) => {
      c.set("ctx", testContext({ db, kv: ctx.kv, getSessionAgent: async () => agent }));
      await next();
    });
    app.route("/", api);
    const send = (reviewOnlyCid: string) =>
      app.request("/update-book", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          hiveId: HIVE_ID,
          reviewOnlyCid,
          review: "CSV review",
          stars: 10,
          owned: true,
        }),
      });
    expect((await send("stale")).status).toBe(400);
    const post = agent.post;
    let attempts = 0;
    agent.post = async () => {
      attempts++;
      return { ok: false, data: { error: "InvalidSwap" } };
    };
    expect((await send(original.cid)).status).toBe(400);
    expect(attempts).toBe(1);
    agent.post = post;
    expect((await send(original.cid)).status).toBe(200);
    expect(pds.record?.value).toEqual({ ...original.value, review: "CSV review" });
    expect((await send(pds.record!.cid)).status).toBe(400);
  });

  it("publishes batch revisions only with a complete PDS acknowledgement", async () => {
    const confirmed: string[] = [];
    const { agent } = fakePds();
    const save = () =>
      updateBookRecords({
        ctx,
        agent,
        updates: new Map([[HIVE_ID, { title: "Dune", authors: "Frank Herbert" }]]),
        bookRecords: Promise.resolve({ books: new Map() }),
        onConfirmed: (id, uri, cid, record) => confirmed.push(id, uri, cid, record.title),
      });
    agent.post = async () => ({ ok: true, data: {} });
    expect(await save().catch((error: unknown) => error)).toBeInstanceOf(UnconfirmedBookBatch);
    agent.post = async () => ({ ok: false, status: 504, data: { error: "GatewayTimeout" } });
    expect(await save().catch((error: unknown) => error)).toBeInstanceOf(UnconfirmedBookBatch);
    expect(confirmed).toEqual([]);
    agent.post = async () => ({
      ok: true,
      data: {
        results: [{ $type: "com.atproto.repo.applyWrites#createResult", uri: URI, cid: "saved" }],
      },
    });
    await save();
    expect(confirmed).toEqual([HIVE_ID, URI, "saved", "Dune"]);
    expect((await getUserBook({ ctx, agent, hiveId: HIVE_ID }))?.cid).toBe("saved");
    const manual = updateBookRecord({
      ctx,
      agent,
      hiveId: HIVE_ID,
      createOnly: true,
      updates: { review: "Manual match" },
    });
    expect(await manual.catch((error: unknown) => error)).toMatchObject({
      message: expect.stringContaining("already in your library"),
    });
  });

  async function seedRow(record: BookRecordValue | null, cid: string, columns: object = {}) {
    await db
      .insertInto("user_book")
      .values({
        uri: URI,
        cid,
        userDid: DID,
        hiveId: HIVE_ID,
        title: "Dune",
        authors: "Frank Herbert",
        status: WANTTOREAD,
        owned: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        indexedAt: "2026-01-01T00:00:00.000Z",
        record: record ? JSON.stringify(record) : null,
        ...columns,
      })
      .execute();
  }

  it.each(["progress", "interactive", "delete", "lease"] as const)(
    "fences real deferred publication after an intervening %s change",
    async (change) => {
      const progress = {
        percent: 20,
        currentPage: 20,
        totalPages: 100,
        updatedAt: "2026-01-01T00:00:00.000Z",
      };
      const original = baseRecord({ status: READING, bookProgress: progress });
      const { agent, pds } = fakePds({ value: original, cid: "cid0" });
      await seedRow(original, "cid0", { status: READING, bookProgress: JSON.stringify(progress) });
      await enqueuePdsWrite(db, DID, { hiveId: HIVE_ID, bookProgress: JSON.stringify(progress) });
      const committed = Promise.withResolvers<void>();
      const reply = Promise.withResolvers<void>();
      const rawPost = agent.post.bind(agent);
      let holdFirst = true;
      const post = spyOn(agent, "post").mockImplementation(async (name, opts) => {
        const result = await rawPost(name, opts);
        if (name === "com.atproto.repo.putRecord" && holdFirst) {
          holdFirst = false;
          committed.resolve();
          await reply.promise;
        }
        return result;
      });
      const run = () =>
        drainSyncWrites({
          db,
          kv: ctx.kv,
          userDid: DID,
          write: async (entry, syncPublication) => {
            await updateBookRecord({
              ctx,
              agent,
              hiveId: entry.hiveId,
              updates: { bookProgress: JSON.parse(entry.bookProgress) },
              syncPublication,
            });
          },
        });
      const running = run();
      void running.then(
        (result) => committed.reject(new Error(JSON.stringify(result))),
        committed.reject,
      );
      const followUp = spyOn(followUpModule, "completeUserBookRecord");
      try {
        await committed.promise;
        if (change === "progress") {
          await bridgeProgressToUserBook(db, DID, HIVE_ID, 0.8);
        } else if (change === "interactive") {
          await updateBookRecord({ ctx, agent, hiveId: HIVE_ID, updates: { stars: 8 } });
        } else if (change === "delete") {
          await db.transaction().execute(async (tx) => {
            await tx.deleteFrom("user_book").where("userDid", "=", DID).execute();
            await tx.deleteFrom("sync_write_queue").where("userDid", "=", DID).execute();
          });
        } else {
          await db
            .updateTable("sync_write_state")
            .set({ leaseToken: "replacement" })
            .where("userDid", "=", DID)
            .execute();
        }
        const historyBefore = await db.selectFrom("progress_history").selectAll().execute();
        followUp.mockClear();
        reply.resolve();
        expect(await running).toMatchObject({ failed: 1 });
        expect(followUp).not.toHaveBeenCalled();
        expect(await db.selectFrom("progress_history").selectAll().execute()).toEqual(
          historyBefore,
        );
        const row = await getUserBook({ ctx, agent, hiveId: HIVE_ID });
        expect(pds.record).not.toBeNull(); // Remote commit cannot be cancelled retroactively.
        if (change === "delete") expect(row).toBeNull();
        else if (change === "interactive") expect(row?.stars).toBe(8);
        else {
          expect(row?.cid).toBe("cid0");
          expect(row?.bookProgress?.percent).toBe(change === "progress" ? 80 : 20);
        }
        if (change === "progress") {
          const queued = await db
            .selectFrom("sync_write_queue")
            .select("bookProgress")
            .executeTakeFirstOrThrow();
          expect(JSON.parse(queued.bookProgress).percent).toBe(80);
          post.mockRestore();
          expect(await run()).toMatchObject({ failed: 0, remaining: 0 });
          expect((await getUserBook({ ctx, agent, hiveId: HIVE_ID }))?.bookProgress?.percent).toBe(
            80,
          );
          expect(pds.record?.value.bookProgress?.percent).toBe(80);
        }
      } finally {
        reply.resolve();
        await running;
        post.mockRestore();
        followUp.mockRestore();
      }
    },
  );

  it("never creates a record when a tracked book disappears after the drain snapshot", async () => {
    const original = baseRecord();
    const { agent, names } = fakePds({ value: original, cid: "cid0" });
    await seedRow(original, "cid0");
    await enqueuePdsWrite(db, DID, { hiveId: HIVE_ID, bookProgress: '{"percent":20}' });
    const result = await drainSyncWrites({
      db,
      kv: ctx.kv,
      userDid: DID,
      write: async (entry, syncPublication) => {
        await db.deleteFrom("user_book").where("uri", "=", URI).execute();
        await updateBookRecord({
          ctx,
          agent,
          hiveId: entry.hiveId,
          updates: { bookProgress: JSON.parse(entry.bookProgress) },
          syncPublication,
        });
      },
    });
    expect(result).toMatchObject({ failed: 1 });
    expect(names()).toEqual([]);
    expect(await getUserBook({ ctx, agent, hiveId: HIVE_ID })).toBeNull();
  });

  it.each(["progress", "interactive", "delete", "lease"] as const)(
    "does not retry a PDS conflict after losing %s authority during getRecord",
    async (change) => {
      const progress = { percent: 20, updatedAt: "2026-01-01T00:00:00.000Z" };
      const original = baseRecord({ status: READING, bookProgress: progress });
      const remote = baseRecord({ status: READING, bookProgress: { ...progress, percent: 60 } });
      const { agent, names, pds } = fakePds({ value: remote, cid: "external-cid" });
      await seedRow(original, "cid0", { status: READING, bookProgress: JSON.stringify(progress) });
      await enqueuePdsWrite(db, DID, { hiveId: HIVE_ID, bookProgress: JSON.stringify(progress) });
      const rawGet = agent.get.bind(agent);
      const get = spyOn(agent, "get").mockImplementation(async (name, opts) => {
        const result = await rawGet(name, opts);
        if (change === "progress") await bridgeProgressToUserBook(db, DID, HIVE_ID, 0.8);
        else if (change === "interactive") {
          await db
            .updateTable("user_book")
            .set({ cid: "newer-local-cid" })
            .where("uri", "=", URI)
            .execute();
        } else if (change === "delete") {
          await db.deleteFrom("user_book").where("uri", "=", URI).execute();
        } else {
          await db
            .updateTable("sync_write_state")
            .set({ leaseToken: "replacement" })
            .where("userDid", "=", DID)
            .execute();
        }
        return result;
      });
      try {
        expect(
          await drainSyncWrites({
            db,
            kv: ctx.kv,
            userDid: DID,
            write: async (entry, syncPublication) => {
              await updateBookRecord({
                ctx,
                agent,
                hiveId: entry.hiveId,
                updates: { bookProgress: JSON.parse(entry.bookProgress) },
                syncPublication,
              });
            },
          }),
        ).toMatchObject({ failed: 1 });
        expect(names()).toEqual(["putRecord", "getRecord"]);
        expect(pds.record?.value.bookProgress?.percent).toBe(60);
        expect(await db.selectFrom("progress_history").selectAll().execute()).toEqual([]);
        if (change === "progress") {
          expect((await getUserBook({ ctx, agent, hiveId: HIVE_ID }))?.bookProgress?.percent).toBe(
            80,
          );
          const queued = await db
            .selectFrom("sync_write_queue")
            .select("bookProgress")
            .executeTakeFirstOrThrow();
          expect(JSON.parse(queued.bookProgress).percent).toBe(80);
        }
      } finally {
        get.mockRestore();
      }
    },
  );

  it("publishes deferred page history in the same transaction as the mirror, before account cleanup", async () => {
    const progress = {
      percent: 20,
      currentPage: 20,
      totalPages: 100,
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const original = baseRecord({ status: READING, bookProgress: progress });
    const { agent } = fakePds({ value: original, cid: "cid0" });
    await seedRow(original, "cid0", { status: READING, bookProgress: JSON.stringify(progress) });
    await enqueuePdsWrite(db, DID, { hiveId: HIVE_ID, bookProgress: JSON.stringify(progress) });
    const historyRead = Promise.withResolvers<void>();
    const resumeHistory = Promise.withResolvers<void>();
    const historyQueries = new WeakSet<object>();
    const plugin: KyselyPlugin = {
      transformQuery(args) {
        if (
          args.node.kind === "SelectQueryNode" &&
          JSON.stringify(args.node).includes('"name":"progress_history"')
        ) {
          historyQueries.add(args.queryId);
        }
        return args.node;
      },
      async transformResult(args) {
        if (historyQueries.has(args.queryId)) {
          historyRead.resolve();
          await resumeHistory.promise;
        }
        return args.result;
      },
    };
    const writing = drainSyncWrites({
      db,
      kv: ctx.kv,
      userDid: DID,
      write: async (entry, syncPublication) => {
        await updateBookRecord({
          ctx: { ...ctx, db: db.withPlugin(plugin) },
          agent,
          hiveId: entry.hiveId,
          updates: { bookProgress: JSON.parse(entry.bookProgress) },
          syncPublication,
        });
      },
    });
    void writing.then(
      (result) => historyRead.reject(new Error(JSON.stringify(result))),
      historyRead.reject,
    );
    let deleting: Promise<void> | undefined;
    try {
      await historyRead.promise;
      let cleanupEntered = false;
      deleting = db.transaction().execute(async (tx) => {
        cleanupEntered = true;
        await tx.deleteFrom("user_book").where("userDid", "=", DID).execute();
        await tx.deleteFrom("sync_write_queue").where("userDid", "=", DID).execute();
        await tx.deleteFrom("progress_history").where("userDid", "=", DID).execute();
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(cleanupEntered).toBe(false);
      resumeHistory.resolve();
      expect(await writing).toMatchObject({ failed: 0 });
      await deleting;
      expect(await db.selectFrom("user_book").selectAll().execute()).toEqual([]);
      expect(await db.selectFrom("progress_history").selectAll().execute()).toEqual([]);
      expect(await db.selectFrom("sync_write_queue").selectAll().execute()).toEqual([]);
    } finally {
      resumeHistory.resolve();
      await writing;
      await deleting;
    }
  });

  it("merges locally and writes once with a CAS on the row's cid", async () => {
    const original = baseRecord();
    const { pds, agent, names } = fakePds({ value: original, cid: "cid0" });
    await seedRow(original, "cid0");

    const { book, userBook } = await updateBookRecord({
      ctx,
      agent,
      hiveId: HIVE_ID,
      updates: { status: FINISHED },
    });

    expect(names()).toEqual(["putRecord"]);
    expect(pds.calls[0]!.input["swapRecord"]).toBe("cid0");
    expect(wide["book_merge_source"]).toBe("local");

    expect(book.status).toBe(FINISHED);
    expect(book.finishedAt).toBeTruthy();
    // Fields only the record holds survive a merge that never read the PDS.
    expect(book.cover).toEqual(original.cover);
    expect(book.identifiers).toEqual(original.identifiers);
    expect(book.hiveBookUri).toBe(original.hiveBookUri!);

    expect(userBook.cid).toBe("cid1");
    const row = await getUserBook({ ctx, agent, hiveId: HIVE_ID });
    expect(row?.cid).toBe("cid1");
    expect(row?.status).toBe(FINISHED);
    expect(row?.record?.cover).toEqual(original.cover);
  });

  it("reads the PDS when the row predates the record column", async () => {
    const original = baseRecord({ stars: 8 });
    const { pds, agent, names } = fakePds({ value: original, cid: "cid0" });
    await seedRow(null, "cid0");

    const { book } = await updateBookRecord({
      ctx,
      agent,
      hiveId: HIVE_ID,
      updates: { status: READING },
    });

    expect(names()).toEqual(["getRecord", "putRecord"]);
    expect(pds.calls[0]!.input["cid"]).toBeUndefined();
    expect(pds.calls[1]!.input["swapRecord"]).toBe("cid0");
    expect(wide["book_merge_source"]).toBe("pds");
    expect(book.stars).toBe(8);

    const row = await getUserBook({ ctx, agent, hiveId: HIVE_ID });
    expect(row?.record).not.toBeNull();
  });

  it("re-merges against the PDS after a CAS conflict instead of overwriting", async () => {
    const stale = baseRecord();
    // Another client rated the book since our row last saw it.
    const current = baseRecord({ stars: 9, review: "Spice." });
    const { pds, agent, names } = fakePds({ value: current, cid: "cid-other" });
    await seedRow(stale, "cid0");

    const { book, userBook } = await updateBookRecord({
      ctx,
      agent,
      hiveId: HIVE_ID,
      updates: { status: FINISHED },
    });

    expect(names()).toEqual(["putRecord", "getRecord", "putRecord"]);
    expect(pds.calls[0]!.input["swapRecord"]).toBe("cid0");
    expect(pds.calls[2]!.input["swapRecord"]).toBe("cid-other");
    expect(wide["book_merge_source"]).toBe("pds_after_conflict");
    expect(book.status).toBe(FINISHED);
    expect(book.stars).toBe(9);
    expect(book.review).toBe("Spice.");
    expect(userBook.cid).toBe("cid1");
  });

  it("lets local columns win over the stored record", async () => {
    const record = baseRecord();
    const { agent } = fakePds({ value: record, cid: "cid0" });
    // KOSync wrote progress to the row; the PDS write for it is still queued.
    const progress = { percent: 40, updatedAt: "2026-02-01T00:00:00.000Z" };
    await seedRow(record, "cid0", { bookProgress: JSON.stringify(progress), status: READING });

    const { book } = await updateBookRecord({
      ctx,
      agent,
      hiveId: HIVE_ID,
      updates: { stars: 7 },
    });

    expect(book.status).toBe(READING);
    expect(book.bookProgress?.percent).toBe(40);
    expect(book.stars).toBe(7);
  });

  it("creates without an inline cover upload and patches the cover afterwards", async () => {
    const server = Bun.serve({
      port: 0,
      fetch: () =>
        new Response(
          Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
            "base64",
          ),
          { headers: { "content-type": "image/png" } },
        ),
    });
    try {
      const { pds, agent, names } = fakePds();

      const { book, userBook, followUp } = await updateBookRecord({
        ctx,
        agent,
        hiveId: HIVE_ID,
        updates: { status: WANTTOREAD, coverImage: `${server.url}cover.png` },
      });

      // The request path: one create, nothing else.
      expect(names()).toEqual(["createRecord"]);
      expect(book.cover).toBeUndefined();
      expect(userBook.cid).toBe("cid1");

      expect(followUp).resolves.toBe("completed");
      expect(names()).toEqual(["createRecord", "uploadBlob", "putRecord"]);
      expect(pds.calls[2]!.input["swapRecord"]).toBe("cid1");
      expect(pds.record?.value.cover).toEqual(COVER as BookRecordValue["cover"]);

      const row = await getUserBook({ ctx, agent, hiveId: HIVE_ID });
      expect(row?.cid).toBe("cid2");
      expect(row?.record?.cover).toEqual(COVER as BookRecordValue["cover"]);
      expect(row?.status).toBe(WANTTOREAD);
    } finally {
      await server.stop(true);
    }
  });

  it("does not revert a column written while the follow-up is in flight", async () => {
    const server = coverServer();
    try {
      const { agent } = fakePds();
      // Create with no cover, so nothing is deferred yet and we hold the same
      // stale snapshot a real follow-up would have captured.
      const { userBook, followUp } = await updateBookRecord({
        ctx,
        agent,
        hiveId: HIVE_ID,
        updates: { status: WANTTOREAD, owned: false },
      });
      // The create's own follow-up is keyed by uri; let it settle so the one
      // under test isn't deduped onto it.
      await followUp;
      expect(userBook.owned).toBe(0);

      // A library upload marks the book owned, and KOSync pushes progress.
      // Neither column lives in the PDS record, so the CAS cannot protect them.
      await db
        .updateTable("user_book")
        .set({ owned: 1, bookProgress: JSON.stringify({ percent: 25, updatedAt: "x" }) })
        .where("uri", "=", URI)
        .execute();

      const outcome = await completeUserBookRecord({
        ctx,
        agent,
        userBook,
        coverImage: `${server.url}cover.png`,
      });
      expect(outcome).toBe("completed");

      const row = await getUserBook({ ctx, agent, hiveId: HIVE_ID });
      expect(row?.owned).toBe(1);
      expect(row?.bookProgress?.percent).toBe(25);
      expect(row?.record?.cover).toBeTruthy();
      expect(row?.cid).toBe("cid2");
    } finally {
      await server.stop(true);
    }
  });

  it("leaves the row alone when it has moved on since the follow-up was scheduled", async () => {
    const server = coverServer();
    try {
      const { agent } = fakePds();
      const { userBook, followUp } = await updateBookRecord({
        ctx,
        agent,
        hiveId: HIVE_ID,
        updates: { status: WANTTOREAD },
      });
      await followUp;
      // Another write lands first; the follow-up's snapshot cid is now stale.
      await db.updateTable("user_book").set({ cid: "cid-newer" }).where("uri", "=", URI).execute();

      await completeUserBookRecord({ ctx, agent, userBook, coverImage: `${server.url}cover.png` });

      const row = await getUserBook({ ctx, agent, hiveId: HIVE_ID });
      expect(row?.cid).toBe("cid-newer");
    } finally {
      await server.stop(true);
    }
  });

  it("skips the follow-up when the record is already complete", async () => {
    const original = baseRecord();
    const { agent, names } = fakePds({ value: original, cid: "cid0" });
    await seedRow(original, "cid0");

    const { followUp } = await updateBookRecord({
      ctx,
      agent,
      hiveId: HIVE_ID,
      updates: { stars: 10, coverImage: "http://127.0.0.1:1/never-fetched.jpg" },
    });

    expect(followUp).resolves.toBe("nothing");
    expect(names()).toEqual(["putRecord"]);
  });

  it.each([false, true])(
    "dedupes after the caller deadline until underlying work settles (rejects: %s)",
    async (rejects) => {
      const server = coverServer();
      const writeStarted = Promise.withResolvers<void>();
      const finishWrite = Promise.withResolvers<void>();
      const original = baseRecord({ cover: undefined });
      const { agent, names } = fakePds({ value: original, cid: "cid0" });
      await seedRow(original, "cid0");
      const userBook = (await getUserBook({ ctx, agent, hiveId: HIVE_ID }))!;
      const rawPost = agent.post.bind(agent);
      const post = spyOn(agent, "post").mockImplementation(async (name, opts) => {
        if (name === "com.atproto.repo.putRecord") {
          writeStarted.resolve();
          await finishWrite.promise;
          if (rejects) throw new Error("late PDS failure");
        }
        return rawPost(name, opts);
      });
      const realSetTimeout = globalThis.setTimeout;
      let expire: (() => void) | undefined;
      const timer = spyOn(globalThis, "setTimeout").mockImplementation(
        Object.assign((...args: Parameters<typeof setTimeout>) => {
          const [handler, ms] = args;
          if (ms === 60_000) expire = () => (handler as () => void)();
          return realSetTimeout(...args);
        }, realSetTimeout),
      );
      const metric = spyOn(userBookFollowUpTotal, "inc");
      const start = () =>
        completeUserBookRecord({ ctx, agent, userBook, coverImage: `${server.url}cover.png` });
      try {
        const first = start();
        await writeStarted.promise;
        expect(expire).toBeDefined();
        expire!();
        expect(await first).toBe("failed");
        expect(metric).toHaveBeenCalledTimes(1);
        expect(metric).toHaveBeenLastCalledWith(LABEL.userBookFollowUp.failed);

        const second = start();
        expect(second).toBe(first);
        expect(await second).toBe("failed");
        expect(names()).toEqual(["uploadBlob"]);
        expect(post).toHaveBeenCalledTimes(2);
        expect(metric).toHaveBeenCalledTimes(1);

        finishWrite.resolve();
        // Drain the real work's promise chain, including its DB mirror and cleanup.
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(metric).toHaveBeenCalledTimes(1);
        const retry = start();
        expect(retry).not.toBe(first);
        expect(await retry).toBe(rejects ? "failed" : "completed");
        expect(names().filter((name) => name === "uploadBlob")).toHaveLength(2);
        expect(metric).toHaveBeenCalledTimes(2);
      } finally {
        finishWrite.resolve();
        await new Promise<void>((resolve) => setImmediate(resolve));
        post.mockRestore();
        timer.mockRestore();
        metric.mockRestore();
        await server.stop(true);
      }
    },
  );

  it("re-reads and re-applies the patch after losing the CAS race", async () => {
    // The common race: the user's next edit (a rating click) lands while the
    // cover is still uploading. Dropping the patch here lost the cover for
    // good — no later write re-supplies it.
    const server = coverServer();
    try {
      const { pds, agent, names } = fakePds();
      const { followUp } = await updateBookRecord({
        ctx,
        agent,
        hiveId: HIVE_ID,
        updates: { status: WANTTOREAD, coverImage: `${server.url}cover.png` },
      });
      // Someone else writes before the cover lands.
      pds.record = { value: { ...pds.record!.value, stars: 9 }, cid: "cid-elsewhere" };

      expect(followUp).resolves.toBe("completed");
      expect(names()).toEqual([
        "createRecord",
        "uploadBlob",
        "putRecord",
        "getRecord",
        "putRecord",
      ]);
      // The winner's change survives, with the cover patched on top of it.
      expect(pds.record?.value.stars).toBe(9);
      expect(pds.record?.value.cover).toEqual(COVER as BookRecordValue["cover"]);
      // The blob was uploaded once; only the write retried.
      expect(pds.blobsUploaded).toBe(1);
      // The row was not ours to update (its cid predates the winner); the
      // user's next write CAS-fails once, re-reads, and self-heals.
      const row = await getUserBook({ ctx, agent, hiveId: HIVE_ID });
      expect(row?.cid).toBe("cid1");
    } finally {
      await server.stop(true);
    }
  });

  it("gives up as a conflict when the CAS race never resolves", async () => {
    const server = coverServer();
    try {
      const { agent, names } = fakePds();
      const { followUp, userBook } = await updateBookRecord({
        ctx,
        agent,
        hiveId: HIVE_ID,
        updates: { status: WANTTOREAD, coverImage: `${server.url}cover.png` },
      });
      // A pathological PDS that refuses every swap, however fresh the cid.
      let putAttempts = 0;
      const rawPost = agent.post.bind(agent);
      (agent as { post: unknown }).post = async (name: string, opts?: Record<string, unknown>) => {
        if (name === "com.atproto.repo.putRecord") {
          putAttempts++;
          return { ok: false, data: { error: "InvalidSwap", message: "never" } };
        }
        return rawPost(name as Parameters<typeof rawPost>[0], opts as never);
      };

      expect(followUp).resolves.toBe("conflict");
      // Bounded: three write attempts, a re-read between each.
      expect(putAttempts).toBe(3);
      expect(names().filter((n) => n === "getRecord")).toHaveLength(2);
      const row = await getUserBook({ ctx, agent, hiveId: HIVE_ID });
      expect(row?.cid).toBe(userBook.cid);
      expect(row?.record?.cover).toBeUndefined();
    } finally {
      await server.stop(true);
    }
  });

  it("clears each field sent empty and keeps the ones left out", async () => {
    const filled = {
      status: FINISHED,
      startedAt: "2026-03-01T12:00:00.000Z",
      finishedAt: "2026-03-09T12:00:00.000Z",
      review: "Good.",
      stars: 8,
    };
    for (const [field, empty] of Object.entries({
      status: "",
      startedAt: "",
      finishedAt: "",
      review: "",
      stars: 0,
    })) {
      const original = baseRecord(filled);
      const { agent, pds } = fakePds({ value: original, cid: "cid0" });
      await db.deleteFrom("user_book").execute();
      await seedRow(original, "cid0", filled);

      await updateBookRecord({ ctx, agent, hiveId: HIVE_ID, updates: { [field]: empty } });

      const row = await getUserBook({ ctx, agent, hiveId: HIVE_ID });
      for (const [key, value] of Object.entries(filled)) {
        expect(row?.[key as keyof typeof filled]).toBe(key === field ? null : (value as never));
        expect(pds.record?.value[key as keyof typeof filled]).toBe(
          key === field ? undefined : (value as never),
        );
      }
    }
  });

  it("keeps the start date when a partial update touches a book already Reading", async () => {
    // The common case: a rating or review save carries no dates at all.
    const original = baseRecord({ status: READING, startedAt: "2026-03-01T09:00:00.000Z" });
    const { agent } = fakePds({ value: original, cid: "cid0" });
    await seedRow(original, "cid0", { status: READING, startedAt: "2026-03-01T09:00:00.000Z" });

    const { book } = await updateBookRecord({ ctx, agent, hiveId: HIVE_ID, updates: { stars: 8 } });

    expect(book.startedAt).toBe("2026-03-01T09:00:00.000Z");
    expect(book.status).toBe(READING);
  });

  it("keeps the start date when progress is saved on a book already Reading", async () => {
    const original = baseRecord({ status: READING, startedAt: "2026-03-01T09:00:00.000Z" });
    const { agent } = fakePds({ value: original, cid: "cid0" });
    await seedRow(original, "cid0", { status: READING, startedAt: "2026-03-01T09:00:00.000Z" });

    // An explicit Reading choice preserves the existing start date.
    const { book } = await updateBookRecord({
      ctx,
      agent,
      hiveId: HIVE_ID,
      updates: {
        status: READING,
        bookProgress: { currentPage: 40, updatedAt: "2026-08-20T00:00:00.000Z" },
      },
    });

    expect(book.startedAt).toBe("2026-03-01T09:00:00.000Z");
  });

  it("persists completion and a finish date when saving the final page alone", async () => {
    const original = baseRecord({ status: READING, startedAt: "2026-03-01T09:00:00.000Z" });
    const { agent } = fakePds({ value: original, cid: "cid0" });
    await seedRow(original, "cid0", { status: READING, startedAt: original.startedAt });
    const { book } = await updateBookRecord({
      ctx,
      agent,
      hiveId: HIVE_ID,
      updates: {
        bookProgress: { currentPage: 658, totalPages: 658, updatedAt: "2026-08-20T00:00:00.000Z" },
      },
    });
    expect(book.status).toBe(FINISHED);
    expect(book.finishedAt).toBeTruthy();
    expect(book.startedAt).toBe(original.startedAt);
    expect(book.bookProgress?.percent).toBe(100);
    const reloaded = await getUserBook({ ctx, agent, hiveId: HIVE_ID });
    expect(reloaded?.status).toBe(FINISHED);
    expect(reloaded?.finishedAt).toBe(book.finishedAt);
  });

  it("stamps a fresh finish date when a book is finished again after an earlier read", async () => {
    // Dates left over from a previous read must not be presented as this one.
    const original = baseRecord({
      status: READING,
      startedAt: "2026-05-01T09:00:00.000Z",
      finishedAt: "2020-02-01T09:00:00.000Z",
    });
    const { agent } = fakePds({ value: original, cid: "cid0" });
    await seedRow(original, "cid0", {
      status: READING,
      startedAt: "2026-05-01T09:00:00.000Z",
      finishedAt: "2020-02-01T09:00:00.000Z",
    });

    const { book } = await updateBookRecord({
      ctx,
      agent,
      hiveId: HIVE_ID,
      updates: { status: FINISHED },
    });

    expect(book.finishedAt).not.toBe("2020-02-01T09:00:00.000Z");
    expect(new Date(book.finishedAt!).getUTCFullYear()).toBeGreaterThan(2020);
  });

  it("still stamps a start date when the book has none", async () => {
    const original = baseRecord({ status: WANTTOREAD });
    const { agent } = fakePds({ value: original, cid: "cid0" });
    await seedRow(original, "cid0");

    const { book } = await updateBookRecord({
      ctx,
      agent,
      hiveId: HIVE_ID,
      updates: { status: READING },
    });

    expect(book.startedAt).toBeTruthy();
  });

  it("does not downgrade a finished book when only a date is edited", async () => {
    // The island sends `{ startedAt }` alone; reading that as "no status" used
    // to infer Reading and write it over the user's Finished.
    const original = baseRecord({
      status: FINISHED,
      startedAt: "2026-02-01T09:00:00.000Z",
      finishedAt: "2026-03-01T09:00:00.000Z",
    });
    const { agent } = fakePds({ value: original, cid: "cid0" });
    await seedRow(original, "cid0", {
      status: FINISHED,
      startedAt: "2026-02-01T09:00:00.000Z",
      finishedAt: "2026-03-01T09:00:00.000Z",
    });

    const { book } = await updateBookRecord({
      ctx,
      agent,
      hiveId: HIVE_ID,
      updates: { startedAt: "2026-02-05" },
    });

    expect(book.status).toBe(FINISHED);
    expect(book.finishedAt).toBe("2026-03-01T09:00:00.000Z");
    expect(book.startedAt?.startsWith("2026-02-05")).toBe(true);
  });

  it("still infers Reading when a start date is set on a want-to-read book", async () => {
    const original = baseRecord({ status: WANTTOREAD });
    const { agent } = fakePds({ value: original, cid: "cid0" });
    await seedRow(original, "cid0");

    const { book } = await updateBookRecord({
      ctx,
      agent,
      hiveId: HIVE_ID,
      updates: { startedAt: "2026-02-05" },
    });

    expect(book.status).toBe(READING);
  });

  it("defaults to owned only when adding, never when editing a record without the field", async () => {
    const original = baseRecord({ owned: undefined });
    const { agent, pds } = fakePds({ value: original, cid: "cid0" });
    await seedRow(original, "cid0", { owned: 0 });

    const { userBook } = await updateBookRecord({
      ctx,
      agent,
      hiveId: HIVE_ID,
      updates: { stars: 8 },
    });
    expect(userBook.owned).toBe(0);
    expect(pds.record?.value.owned).toBeUndefined();

    await db.deleteFrom("user_book").execute();
    const added = await updateBookRecord({
      ctx,
      agent: fakePds().agent,
      hiveId: HIVE_ID,
      updates: { stars: 8 },
    });
    expect(added.userBook.owned).toBe(1);
  });

  it("refuses to create over an existing rkey when the record cannot be read", async () => {
    // Pre-025 row (no stored record) whose record the PDS will not give us.
    const { agent, names } = fakePds();
    await seedRow(null, "cid0");

    expect(
      updateBookRecord({ ctx, agent, hiveId: HIVE_ID, updates: { status: FINISHED } }),
    ).rejects.toThrow(/could not read the current record/);

    // A create here would have written over whatever is actually at that rkey.
    expect(names()).toEqual(["getRecord"]);
  });

  it("surfaces a write failure that is not a swap conflict", async () => {
    const original = baseRecord();
    const { agent } = fakePds({ value: original, cid: "cid0" });
    await seedRow(original, "cid0");
    agent.post = async () => ({ ok: false, data: { error: "RateLimitExceeded" } });

    expect(
      updateBookRecord({ ctx, agent, hiveId: HIVE_ID, updates: { status: FINISHED } }),
    ).rejects.toThrow(/RateLimitExceeded/);
  });
});

describe("getBookRecord", () => {
  it("returns the current cid alongside the value", async () => {
    const original = baseRecord();
    const { agent } = fakePds({ value: original, cid: "cid7" });
    const res = await getBookRecord({ agent, uri: URI });
    expect(res?.cid).toBe("cid7");
    expect(res?.value.title).toBe("Dune");
  });
});

describe("recordFromUserBook", () => {
  const row = {
    uri: URI,
    cid: "cid0",
    userDid: DID,
    hiveId: HIVE_ID,
    title: "Dune",
    authors: "Frank Herbert",
    createdAt: "2026-01-01T00:00:00.000Z",
    indexedAt: "2026-01-01T00:00:00.000Z",
    status: READING,
    owned: 0,
    startedAt: null,
    finishedAt: null,
    stars: null,
    review: null,
    bookProgress: null,
    previousReads: null,
  };

  it("is null without a stored record", () => {
    expect(recordFromUserBook({ ...row, record: null })).toBeNull();
  });

  it("keeps an old record's unset owned unset, but honours a column 1", () => {
    const record = baseRecord({ owned: undefined });
    expect(recordFromUserBook({ ...row, record })?.owned).toBeUndefined();
    expect(recordFromUserBook({ ...row, owned: 1, record })?.owned).toBe(true);
    expect(recordFromUserBook({ ...row, record: baseRecord({ owned: true }) })?.owned).toBe(false);
  });
});

describe("toUserBookView", () => {
  it("exposes owned as a boolean and hides the raw record", () => {
    const view = toUserBookView({
      uri: URI,
      cid: "cid0",
      userDid: DID,
      hiveId: HIVE_ID,
      title: "Dune",
      authors: "Frank Herbert",
      createdAt: "2026-01-01T00:00:00.000Z",
      indexedAt: "2026-01-01T00:00:00.000Z",
      status: READING,
      owned: 1,
      startedAt: null,
      finishedAt: null,
      stars: 8,
      review: null,
      bookProgress: null,
      previousReads: null,
      record: baseRecord(),
    });
    expect(view.owned).toBe(true);
    expect(view.stars).toBe(8);
    expect("record" in view).toBe(false);
    expect("userDid" in view).toBe(false);
  });
});
