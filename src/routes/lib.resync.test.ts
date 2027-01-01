import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import type { SessionClient } from "../auth/client";
import { type Database } from "../db";
import { WANTTOREAD } from "../constants";
import { createTestDb, testContext } from "../test/db";
import { refetchBooks, refetchBooksAndBuzzes, refetchBuzzes, syncFollowsIfNeeded } from "./lib";

const did = "did:plc:alice";
const bookDefaults = {
  status: WANTTOREAD,
  owned: 0,
  startedAt: null,
  finishedAt: null,
  stars: null,
  review: null,
  bookProgress: null,
  previousReads: null,
  record: null,
};
let db: Database;
beforeEach(async () => {
  ({ db } = await createTestDb());
});
afterEach(async () => {
  await db.destroy();
});

for (const [table, sync] of [
  ["user_book", refetchBooks],
  ["buzz", refetchBuzzes],
] as const) {
  describe(`${table} re-sync pagination`, () => {
    const uri = `at://${did}/record/old`;
    async function seed() {
      const common = {
        uri,
        cid: "cid",
        userDid: did,
        hiveId: "bk_a" as const,
        createdAt: "2026-01-01T00:00:00.000Z",
        indexedAt: "2026-01-01T00:00:00.000Z",
      };
      if (table === "user_book") {
        await db
          .insertInto(table)
          .values({ ...bookDefaults, ...common, title: "Old", authors: "Author" })
          .execute();
      } else {
        await db
          .insertInto(table)
          .values({
            ...common,
            comment: "Old",
            bookUri: "at://book",
            bookCid: "cid",
            parentUri: "at://parent",
            parentCid: "cid",
          })
          .execute();
      }
    }
    const remaining = () => db.selectFrom(table).select("uri").execute();
    function run(
      get: (method: string, options: { params: { cursor?: string } }) => Promise<unknown>,
    ) {
      return sync({ agent: { did, get } as unknown as SessionClient, ctx: testContext({ db }) });
    }

    it("follows short and empty pages with cursors before pruning", async () => {
      await seed();
      const cursors: Array<string | undefined> = [];
      await run(async (_method, { params }) => {
        cursors.push(params.cursor);
        if (!params.cursor)
          return { ok: true, data: { records: [{ value: {} }], cursor: "short" } };
        if (params.cursor === "short") return { ok: true, data: { records: [], cursor: "empty" } };
        expect(await remaining()).toEqual([{ uri }]);
        return { ok: true, data: { records: [] } };
      });
      expect(cursors).toEqual([undefined, "short", "empty"]);
      expect(await remaining()).toEqual([]);
    });

    it("finishes a full page without a cursor without fetching page one again", async () => {
      await seed();
      let calls = 0;
      await run(async () => {
        if (++calls > 1) throw new Error("unexpected extra request");
        return { ok: true, data: { records: Array.from({ length: 100 }, () => ({ value: {} })) } };
      });
      expect(calls).toBe(1);
      expect(await remaining()).toEqual([]);
    });

    it("keeps and updates a valid record returned after a short page", async () => {
      await seed();
      const ctx = testContext({ db });
      await ctx.kv.set("search:Recovered", []);
      await ctx.kv.setMeta("search:Recovered", { timestamp: Date.now() });
      const bookUri = `at://${did}/buzz.bookhive.book/3m4tfwok4ns2c`;
      const cid = "bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
      const createdAt = "2026-01-01T00:00:00.000Z";
      if (table === "buzz") {
        await db
          .insertInto("user_book")
          .values({
            ...bookDefaults,
            uri: bookUri,
            cid,
            userDid: did,
            hiveId: "bk_a",
            title: "Book",
            authors: "Author",
            createdAt,
            indexedAt: createdAt,
          })
          .execute();
      }
      const value =
        table === "user_book"
          ? {
              $type: "buzz.bookhive.book",
              title: "Recovered",
              authors: "Author",
              hiveId: "bk_a",
              createdAt,
              hiveBookUri: bookUri,
            }
          : {
              $type: "buzz.bookhive.buzz",
              comment: "Recovered",
              createdAt,
              book: { uri: bookUri, cid },
              parent: { uri: bookUri, cid },
            };
      await sync({
        ctx,
        agent: {
          did,
          get: async (_method: string, { params }: { params: { cursor?: string } }) => ({
            ok: true,
            data: params.cursor
              ? { records: [{ uri, cid, value }] }
              : { records: [], cursor: "next" },
          }),
        } as unknown as SessionClient,
      });
      expect(await remaining()).toEqual([{ uri }]);
      const row = await db.selectFrom(table).selectAll().executeTakeFirstOrThrow();
      expect(
        table === "user_book"
          ? (row as { title: string }).title
          : (row as { comment: string }).comment,
      ).toBe("Recovered");
    });

    for (const failure of [
      "nonOK",
      "transport",
      "repeated",
      "cycle",
      "limit",
      "malformed",
    ] as const) {
      it(`rejects ${failure} scans without pruning existing records`, async () => {
        await seed();
        let calls = 0;
        expect(
          run(async () => {
            calls++;
            if (calls === 1) return { ok: true, data: { records: [], cursor: "a" } };
            if (failure === "nonOK") return { ok: false };
            if (failure === "transport") throw new Error("network error");
            if (failure === "malformed") return { ok: true, data: { records: [], cursor: 123 } };
            return {
              ok: true,
              data: {
                records: [],
                cursor:
                  failure === "limit"
                    ? `page-${calls}`
                    : failure === "cycle" && calls === 2
                      ? "b"
                      : "a",
              },
            };
          }),
        ).rejects.toThrow();
        expect(calls).toBe(failure === "limit" ? 500 : failure === "cycle" ? 3 : 2);
        expect(await remaining()).toEqual([{ uri }]);
      });
    }

    it("prunes an authoritatively empty collection", async () => {
      await seed();
      await run(async () => ({ ok: true, data: { records: [] } }));
      expect(await remaining()).toEqual([]);
    });
  });
}

describe("book and buzz recovery after optional backfill", () => {
  for (const failure of [
    "none",
    "scan",
    "backfill",
    "backfill-blob",
    "backfill-transport",
    "buzz",
    "both",
  ] as const) {
    it(`preserves recovery boundaries and errors: ${failure}`, async () => {
      const partial = failure.startsWith("backfill") || failure === "both";
      const ctx = testContext({ db });
      const now = "2026-01-01T00:00:00.000Z";
      const cid = "bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
      const catalogUri = "at://did:plc:catalog/buzz.bookhive.catalogBook/fixture";
      const uri = (i: number) => `at://${did}/buzz.bookhive.book/fixture${i}`;
      await ctx.kv.set("search:Fixture", []);
      await ctx.kv.setMeta("search:Fixture", { timestamp: Date.now() });
      const records = Array.from({ length: 201 }, (_, i) => ({
        uri: uri(i),
        cid,
        value: {
          $type: "buzz.bookhive.book",
          title: "Fixture",
          authors: "Author",
          hiveId: `bk_fixture${i}` as const,
          createdAt: now,
        },
      }));
      for (const record of records) {
        await db
          .insertInto("hive_book")
          .values({
            id: record.value.hiveId,
            title: "Fixture",
            rawTitle: "Fixture",
            authors: "Author",
            source: "Goodreads",
            sourceId: null,
            sourceUrl: null,
            cover: null,
            thumbnail: "",
            description: null,
            rating: null,
            ratingsCount: null,
            createdAt: now,
            updatedAt: now,
            series: null,
            meta: null,
            enrichedAt: now,
            enrichAttempts: 0,
            enrichFailedAt: null,
            identifiers: null,
            language: null,
            hiveBookAtUri: catalogUri,
            hiveBookCatalogUpdatedAt: null,
          })
          .execute();
      }
      const oldUri = `at://${did}/buzz.bookhive.book/deleted`;
      await db
        .insertInto("user_book")
        .values({
          ...bookDefaults,
          uri: oldUri,
          cid,
          userDid: did,
          hiveId: "bk_deleted",
          title: "Deleted",
          authors: "Author",
          createdAt: now,
          indexedAt: now,
        })
        .execute();
      const scanError = new Error("book scan unavailable");
      const buzzError = new Error("buzz scan unavailable");
      const writes: number[] = [];
      let buzzCalls = 0;
      const agent = {
        did,
        get: async (
          _method: string,
          {
            params,
          }: {
            params: { collection: string; cursor?: string };
          },
        ) => {
          if (params.collection === "buzz.bookhive.buzz") {
            buzzCalls++;
            // Only a completed book scan permits this call; even backfill failure
            // must leave all remotely present books and prune the absent row.
            expect(await db.selectFrom("user_book").select("uri").execute()).toHaveLength(201);
            if (failure === "buzz" || failure === "both") throw buzzError;
            return {
              ok: true,
              data: {
                records: [
                  {
                    uri: `at://${did}/buzz.bookhive.buzz/recovered`,
                    cid,
                    value: {
                      $type: "buzz.bookhive.buzz",
                      comment: "Recovered",
                      createdAt: now,
                      book: { uri: uri(0), cid },
                      parent: { uri: uri(0), cid },
                    },
                  },
                ],
              },
            };
          }
          expect(params.collection).toBe("buzz.bookhive.book");
          const offset = Number(params.cursor ?? 0);
          if (failure === "scan" && offset > 0) throw scanError;
          const next = offset + 10;
          return {
            ok: true,
            data: {
              records: records.slice(offset, next),
              ...(next < records.length ? { cursor: String(next) } : {}),
            },
          };
        },
        post: async (
          method: string,
          {
            input,
          }: {
            input: { writes: Array<{ rkey: string }> };
          },
        ) => {
          expect(method).toBe("com.atproto.repo.applyWrites");
          writes.push(input.writes.length);
          if (partial && writes.length === 2) {
            if (failure === "backfill-transport") throw new Error("transport timeout");
            return {
              ok: false,
              data: {
                error: failure === "backfill-blob" ? "BlobNotFound" : "RateLimitExceeded",
              },
            };
          }
          return {
            ok: true,
            data: {
              results: input.writes.map((write) => ({
                uri: `at://${did}/buzz.bookhive.book/${write.rkey}`,
                cid: "confirmed",
              })),
            },
          };
        },
      } as unknown as SessionClient;
      const result = await refetchBooksAndBuzzes({ agent, ctx }).then(
        () => ({ error: undefined }),
        (error: unknown) => ({ error }),
      );
      if (failure === "none") expect(result.error).toBeUndefined();
      if (failure === "scan") expect(result.error).toBe(scanError);
      if (failure === "buzz") expect(result.error).toBe(buzzError);
      if (partial && failure !== "both") {
        expect((result.error as Error).name).toBe("BookBackfillError");
        expect((result.error as Error).cause).toBeInstanceOf(Error);
        expect(((result.error as Error).cause as Error).message).toContain(
          failure === "backfill-blob"
            ? "BlobNotFound"
            : failure === "backfill-transport"
              ? "transport timeout"
              : "RateLimitExceeded",
        );
      }
      if (failure === "both") {
        expect(result.error).toBeInstanceOf(AggregateError);
        const errors = (result.error as AggregateError).errors;
        expect(errors).toHaveLength(2);
        expect(errors[0]).toMatchObject({ name: "BookBackfillError", cause: expect.any(Error) });
        expect(errors[1]).toBe(buzzError);
      }
      expect(buzzCalls).toBe(failure === "scan" ? 0 : 1);
      expect(writes).toEqual(failure === "scan" ? [] : [200, 1]);
      const rows = await db.selectFrom("user_book").selectAll().execute();
      if (failure === "scan") {
        expect(rows).toHaveLength(11);
        expect(rows.some((row) => row.uri === oldUri)).toBe(true);
      } else {
        expect(rows).toHaveLength(201);
        expect(rows.filter((row) => row.cid === "confirmed")).toHaveLength(partial ? 200 : 201);
        const last = rows.find((row) => row.uri === uri(200))!;
        expect(JSON.parse(last.record!)).toEqual({
          ...records[200]!.value,
          ...(partial ? {} : { hiveBookUri: catalogUri }),
        });
        expect(last.cid).toBe(partial ? cid : "confirmed");
      }
      const buzzes = await db.selectFrom("buzz").selectAll().execute();
      expect(buzzes).toHaveLength(
        failure === "scan" || failure === "buzz" || failure === "both" ? 0 : 1,
      );
      if (buzzes.length) expect(buzzes[0]!.hiveId).toBe(records[0]!.value.hiveId);
    });
  }
});

describe("re-sync domain boundaries", () => {
  const createdAt = "2026-01-01T00:00:00.000Z";
  const cid = "bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
  const bookUri = `at://${did}/buzz.bookhive.book/3m4tfwok4ns2c`;

  it("retains a remotely present buzz when its book is not in the mirror", async () => {
    const uri = `at://${did}/buzz.bookhive.buzz/3m4tfwok4ns2c`;
    const row = {
      uri,
      cid,
      userDid: did,
      hiveId: "bk_a" as const,
      comment: "Previously resolved",
      createdAt,
      indexedAt: createdAt,
      bookUri,
      bookCid: cid,
      parentUri: bookUri,
      parentCid: cid,
    };
    await db
      .insertInto("buzz")
      .values([row, { ...row, uri: `${uri}-deleted` }])
      .execute();
    const ctx = testContext({ db, addWideEventContext: mock() });
    await refetchBuzzes({
      ctx,
      agent: {
        did,
        get: async () => ({
          ok: true,
          data: {
            records: [
              {
                uri,
                cid,
                value: {
                  $type: "buzz.bookhive.buzz",
                  comment: "Remote edit cannot yet resolve",
                  createdAt,
                  book: { uri: bookUri, cid },
                  parent: { uri: bookUri, cid },
                },
              },
            ],
          },
        }),
      } as unknown as SessionClient,
    });
    expect(await db.selectFrom("buzz").selectAll().execute()).toEqual([row]);
    expect(ctx.addWideEventContext).toHaveBeenCalledWith({
      refetch_buzz_hive_id_missing: true,
      record_uri: uri,
    });
  });

  it.each(["", "null", "bk_bad-id"])(
    "does not mirror, deduplicate or backfill records with an invalid hive id: %j",
    async (hiveId) => {
      const ctx = testContext({ db, addWideEventContext: mock() });
      // Keep even the regressed path offline if it attempts catalogue warming.
      await ctx.kv.set("search:Invalid", []);
      await ctx.kv.setMeta("search:Invalid", { timestamp: Date.now() });
      const post = mock(async () => ({ ok: true, data: {} }));
      const selectFrom = spyOn(db, "selectFrom");
      await refetchBooks({
        ctx,
        agent: {
          did,
          post,
          get: async () => ({
            ok: true,
            data: {
              records: ["3m4tfwok4ns2c", "3m4tfwok4ns2d"].map((rkey) => ({
                uri: `at://${did}/buzz.bookhive.book/${rkey}`,
                cid,
                value: {
                  $type: "buzz.bookhive.book",
                  title: "Invalid",
                  authors: "Author",
                  hiveId,
                  createdAt,
                },
              })),
            },
          }),
        } as unknown as SessionClient,
      });
      // Invalid records must never enter the hiveBookUri backfill lookup.
      expect(selectFrom).not.toHaveBeenCalledWith("hive_book");
      selectFrom.mockRestore();
      expect(await db.selectFrom("user_book").selectAll().execute()).toEqual([]);
      expect(post).not.toHaveBeenCalled();
      expect(ctx.addWideEventContext).toHaveBeenCalledWith({
        refetch_book_hive_id_invalid: true,
        record_uri: bookUri,
      });
    },
  );

  it("logs follow sync failure independently and still fulfills the best-effort helper", async () => {
    const error = new Error("AppView unavailable");
    const logger = { error: mock() };
    // A late wide-event write cannot be relied on to publish this failure.
    const ctx = testContext({ db, addWideEventContext: () => {} });
    const result = await syncFollowsIfNeeded({
      ctx,
      logger,
      agent: {
        did,
        get: async () => {
          throw error;
        },
      } as unknown as SessionClient,
    });
    expect(result).toBeUndefined();
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      { err: error, follows_sync: "failed", userDid: did },
      "Follow sync failed",
    );
    expect(await ctx.kv.get(`follows_sync:${did}`)).toBeNull();
  });
});

it("does not mirror the duplicate records it deletes", async () => {
  const ctx = testContext({ db });
  await ctx.kv.set("search:Twice", []);
  await ctx.kv.setMeta("search:Twice", { timestamp: Date.now() });
  const record = (rkey: string, createdAt: string) => ({
    uri: `at://${did}/buzz.bookhive.book/${rkey}`,
    cid: `cid-${rkey}`,
    value: {
      $type: "buzz.bookhive.book",
      title: "Twice",
      authors: "Author",
      hiveId: "bk_a",
      createdAt,
      hiveBookUri: "at://did:plc:bookhive/buzz.bookhive.catalogBook/a",
    },
  });
  const deleted: unknown[] = [];
  await refetchBooks({
    ctx,
    agent: {
      did,
      get: async () => ({
        ok: true,
        data: {
          records: [
            record("newer", "2026-02-01T00:00:00.000Z"),
            record("older", "2026-01-01T00:00:00.000Z"),
          ],
        },
      }),
      post: async (_method: string, { input }: { input: { rkey: string } }) => {
        deleted.push(input.rkey);
        return { ok: true, data: {} };
      },
    } as unknown as SessionClient,
  });

  expect(deleted).toEqual(["newer"]);
  expect(await db.selectFrom("user_book").select("uri").execute()).toEqual([
    { uri: `at://${did}/buzz.bookhive.book/older` },
  ]);
});
