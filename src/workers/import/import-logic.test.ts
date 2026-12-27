import { describe, it, expect, mock } from "bun:test";
import { Database as DatabaseSync } from "bun:sqlite";
import { Kysely, SqliteDialect } from "kysely";
import { wrapBunSqliteForKysely } from "../../bun-sqlite-kysely";
import { ingestedUserBookUpsertSet, migrateToLatest, type DatabaseSchema } from "../../db";
import type { ImportContext } from "./types";
import type { SessionClient } from "../../auth/client";
import { HARDCOVER_CSV } from "./__fixtures__/hardcover-csv";
import { FINISHED, READING, WANTTOREAD } from "../../constants";

// Mock getUserRepoRecords to avoid needing valid CAR data from a real PDS
const mockGetUserRepoRecords = mock(async () => ({
  books: new Map(),
  buzzes: new Map(),
}));

const saved = ({ hiveId, updates }: { hiveId: string; updates?: object }) => ({
  book: { ...updates, hiveId, createdAt: "2026-10-01T00:00:00.000Z", $type: "buzz.bookhive.book" },
  userBook: { uri: `at://did:plc:test123/buzz.bookhive.book/${hiveId}`, cid: `created-${hiveId}` },
});
const saveBatch = async ({ updates, onConfirmed }: any) => {
  for (const [hiveId, update] of updates) {
    const { userBook, book } = saved({ hiveId, updates: update });
    onConfirmed(hiveId, userBook.uri, userBook.cid, book);
  }
};
const mockUpdateBookRecords = mock(saveBatch);
const mockUpdateBookRecord = mock(async (input: Parameters<typeof saved>[0]) => saved(input));

void mock.module("../../services/getBook", () => ({
  getUserRepoRecords: mockGetUserRepoRecords,
  updateBookRecords: mockUpdateBookRecords,
  updateBookRecord: mockUpdateBookRecord,
}));

// Stub `searchBooks` (real impl scrapes Goodreads) so matching relies only on
// seeded local `hive_book` rows and the test never touches the network.
const mockSearchBooks = mock(async () => [] as string[]);
void mock.module("../../services/searchBooks", () => ({
  searchBooks: mockSearchBooks,
}));

// Import after mocking
const { processGoodreadsImport, processStorygraphImport, processHardcoverImport } =
  await import("./logic");

// --- Test helpers ---

/** Create a real in-memory SQLite DB using the canonical migrations. */
async function createTestDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA journal_mode = WAL");
  const db = new Kysely<DatabaseSchema>({
    dialect: new SqliteDialect({
      database: wrapBunSqliteForKysely(sqlite),
    }),
  });

  await migrateToLatest(db, sqlite);

  return { db, sqlite };
}

/** Seed a hive_book row so the import can match against it. */
function seedHiveBook(
  sqlite: DatabaseSync,
  id: string,
  rawTitle: string,
  authors: string,
  cover: string | null = null,
) {
  const stmt = sqlite.prepare(
    `INSERT INTO hive_book (id, title, rawTitle, authors, cover, thumbnail, source, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, '', 'goodreads', datetime('now'), datetime('now'))`,
  );
  stmt.run(id, rawTitle, rawTitle, authors, cover);
}

const GOODREADS_CSV = `Book Id,Title,Author,Author l-f,Additional Authors,ISBN,ISBN13,My Rating,Average Rating,Publisher,Binding,Number of Pages,Year Published,Original Publication Year,Date Read,Date Added,Bookshelves,Bookshelves with positions,Exclusive Shelf,My Review,Spoiler,Private Notes,Read Count,Owned Copies
36510196,Old Man's War,John Scalzi,"Scalzi, John",,,,5,4.23,Tor Books,Kindle Edition,318,2007,2005,2024/12/15,2025/02/14,read,"read (#1)",read,Great book!,false,,1,1
18143945,Europe in Autumn,Dave Hutchinson,"Hutchinson, Dave",,,,0,3.71,Solaris,Paperback,429,2014,2014,,2025/02/21,to-read,"to-read (#171)",to-read,,,,0,0`;

const STORYGRAPH_CSV = `Title,Authors,Contributors,ISBN/UID,Format,Read Status,Date Added,Last Date Read,Dates Read,Read Count,Moods,Pace,Character- or Plot-Driven?,Strong Character Development?,Loveable Characters?,Diverse Characters?,Flawed Characters?,Star Rating,Review,Content Warnings,Content Warnings (Description),Tags,Owned?
Old Man's War,John Scalzi,,9780765348272,paperback,read,2025/01/10,2025/02/15,,1,,,,,,,,4.5,,,,No
The Left Hand of Darkness,Ursula K. Le Guin,,9780441478125,paperback,to-read,2025/03/01,,,,,,,,,,,,,,No`;

/** Mock agent that records calls but returns fake success responses. */
function createMockAgent(): SessionClient {
  const calls: Array<{ method: string; name: string; opts?: any }> = [];
  return {
    did: "did:plc:test123",
    get: mock(async (name: string, opts?: any) => {
      calls.push({ method: "get", name, opts });
      if (name === "com.atproto.repo.listRecords") return { ok: true, data: { records: [] } };
      if (name === "com.atproto.sync.getRepo") {
        // Return not-ok so getUserRepoRecords uses empty Uint8Array fallback
        return { ok: false, data: { error: "not-found", message: "test" } };
      }
      return { ok: true, data: {} };
    }) as any,
    post: mock(async (name: string, opts?: any) => {
      calls.push({ method: "post", name, opts });
      if (name === "com.atproto.repo.applyWrites") {
        const writes = opts?.input?.writes ?? [];
        return {
          ok: true,
          data: {
            results: writes.map((_: any, i: number) => ({
              $type: "com.atproto.repo.applyWrites#createResult",
              uri: `at://did:plc:test123/buzz.bookhive.book/fake-rkey-${i}`,
              cid: `fake-cid-${i}`,
            })),
          },
        };
      }
      return { ok: true, data: {} };
    }) as any,
    _calls: calls,
  } as SessionClient & { _calls: typeof calls };
}

function createMockCtx(db: Kysely<DatabaseSchema>): ImportContext {
  const events: Record<string, unknown>[] = [];

  // Minimal KV that returns empty for everything (search cache misses are fine)
  const kv = {
    get: mock(async () => null),
    set: mock(async () => {}),
    del: mock(async () => {}),
    has: mock(async () => false),
    getKeys: mock(async () => []),
    getMeta: mock(async () => null),
    setItem: mock(async () => {}),
    getItem: mock(async () => null),
    hasItem: mock(async () => false),
    setItems: mock(async () => {}),
    removeItem: mock(async () => {}),
    clear: mock(async () => {}),
    dispose: mock(async () => {}),
    mount: mock(() => {}),
    unmount: mock(() => {}),
    getMount: mock(() => null),
    getMounts: mock(() => []),
    watch: mock(() => () => {}),
    unwatch: mock(() => {}),
    keys: mock(async () => []),
  } as any;

  return {
    db,
    kv,
    serviceAccountAgent: null,
    addWideEventContext: mock((ctx: Record<string, unknown>) => {
      events.push(ctx);
    }),
    _events: events,
  } as ImportContext & { _events: typeof events };
}

// --- Tests ---

describe("confirmed CSV saves", () => {
  it("uses the reader's exact editions, keeping catalogue IDs intact and saves bounded", async () => {
    const { db, sqlite } = await createTestDb();
    try {
      const did = "did:plc:test123";
      const rows = ["Book Id,Title,Author,My Review"];
      const records = Array.from({ length: 10 }, (_, i) => {
        const title = `Book ${i}`;
        const hiveId = `bk_mine${i}`;
        seedHiveBook(sqlite, hiveId, title, "Writer");
        if (i === 0) seedHiveBook(sqlite, "bk_alternative", title, "Writer");
        rows.push(`${i + 1},${title},Writer,Review`);
        return {
          uri: `at://${did}/buzz.bookhive.book/${hiveId}`,
          cid: "old",
          value: {
            $type: "buzz.bookhive.book",
            hiveId,
            title,
            authors: "Writer",
            createdAt: "2026-10-12T00:00:00.000Z",
            identifiers: { hiveId, goodreadsId: String(i + 1) },
          },
        };
      });
      sqlite.exec("UPDATE hive_book SET source='Goodreads',sourceId='9999'");
      let active = 0,
        peak = 0;
      const uploads: string[] = [];
      await processGoodreadsImport({
        ctx: createMockCtx(db),
        agent: {
          did,
          get: async () => ({ ok: true, data: { records } }),
          post: async (_method: string, { input }: any) => {
            peak = Math.max(peak, ++active);
            await Bun.sleep(input.rkey === "bk_mine0" ? 10 : 1);
            active--;
            return {
              ok: true,
              data: { uri: `at://${did}/buzz.bookhive.book/${input.rkey}`, cid: "saved" },
            };
          },
        } as unknown as SessionClient,
        csvData: new TextEncoder().encode(rows.join("\n")).buffer,
        onSSE: (data) => {
          const event = JSON.parse(data);
          if (event.book?.reviewBackfilled) uploads.push(event.book.hiveId);
        },
      });
      expect(peak).toBe(3);
      expect(uploads).toEqual(records.map((r) => r.value.hiveId));
      expect(await db.selectFrom("book_id_map").selectAll().execute()).toEqual([]);
    } finally {
      await db.destroy();
    }
  });
  it("only replaces Goodreads fields by explicit request, without retrying a concurrent edit", async () => {
    const { db, sqlite } = await createTestDb();
    try {
      const did = "did:plc:test123";
      const header = "Book Id,Title,Author,Date Read,Exclusive Shelf,My Rating,My Review";
      const records = [
        "replace",
        "clear",
        "changed",
        "invalid",
        "duplicate",
        "custom",
        "badDate",
        "beforeStart",
        "sameEdition",
        "renamed",
      ].map((title, i) => {
        const hiveId = `bk_${title}`;
        seedHiveBook(sqlite, hiveId, title, "Author");
        return {
          uri: `at://${did}/buzz.bookhive.book/${title}`,
          cid: "old",
          value: {
            $type: "buzz.bookhive.book",
            hiveId,
            title,
            authors: "Author",
            createdAt: "2026-10-12T00:00:00.000Z",
            owned: true,
            review: "Original",
            stars: 7,
            status: FINISHED,
            finishedAt: "2025-01-01T00:00:00.000Z",
            startedAt: "2024-12-01T00:00:00.000Z",
            identifiers: { hiveId, goodreadsId: String(i + 1) },
          },
        };
      });
      records[9]!.value.identifiers.goodreadsId = "9";
      const writes: any[] = [];
      const agent = {
        did,
        get: async () => ({ ok: true, data: { records } }),
        post: async (_: string, { input }: any) => {
          writes.push(input);
          if (input.rkey === "changed") return { ok: false, data: { error: "InvalidSwap" } };
          const row = records.find((r) => r.value.title === input.rkey)!;
          row.value = input.record;
          row.cid = "saved";
          return { ok: true, data: { uri: row.uri, cid: row.cid } };
        },
      } as unknown as SessionClient;
      const csv = [
        header,
        "1,replace,Author,2025/03/15,read,4.5,New",
        "2,clear,Author,,to-read,0,",
        "3,changed,Author,,to-read,0,",
        "4,invalid,Author,,to-read,2x,",
        "5,duplicate,Author,,to-read,0,",
        "5,duplicate,Author,,read,3,Other",
        "6,custom,Author,,paused,0,",
        "7,badDate,Author,2026/02/30,read,0,",
        "8,beforeStart,Author,2024/01/01,read,5,New",
        "9,sameEdition,Author,,to-read,0,",
      ].join("\n");
      const run = async (preferGoodreads: boolean, text = csv) => {
        const events: any[] = [];
        await processGoodreadsImport({
          ctx: createMockCtx(db),
          agent,
          preferGoodreads,
          csvData: new TextEncoder().encode(text).buffer,
          onSSE: (data) => {
            events.push(JSON.parse(data));
          },
        });
        return events.at(-1);
      };
      expect((await run(true, "Book Id,Title,Author\n1,replace,Author")).event).toBe(
        "import-error",
      );
      await expect(run(true, csv + "\n1,replace,Author")).rejects.toThrow("Malformed Goodreads");
      await run(false);
      expect(writes).toHaveLength(0);
      const result = await run(true);
      expect(result.failedBookDetails).toContainEqual(
        expect.objectContaining({ title: "sameEdition", reason: "edition_conflict" }),
      );
      expect(result.updatedFromGoodreads).toBe(2);
      expect(writes.map((w) => w.rkey)).toEqual(["replace", "clear", "changed"]);
      expect(writes[0]).toMatchObject({
        swapRecord: "old",
        record: {
          review: "New",
          stars: 9,
          owned: true,
          finishedAt: "2025-03-15T12:00:00.000Z",
        },
      });
      expect(writes[1].record.status).toBe(WANTTOREAD);
      for (const field of ["review", "stars", "finishedAt"])
        expect(writes[1].record).not.toHaveProperty(field);
      expect(
        sqlite.query("select stars,review,finishedAt from user_book where hiveId='bk_clear'").get(),
      ).toEqual({ stars: null, review: null, finishedAt: null });
      expect((await run(true)).updatedFromGoodreads).toBe(0);
      expect(writes.slice(3).map((w) => w.rkey)).toEqual(["changed"]);
    } finally {
      sqlite.close();
    }
  });
  for (const fallback of [false, true]) {
    it(`reuses a newly created revision for a later review (fallback=${fallback})`, async () => {
      const { db, sqlite } = await createTestDb();
      try {
        const rows = ["Book Id,Title,Author,My Review"];
        for (let i = 0; i < 10; i++) {
          seedHiveBook(sqlite, `bk_new${i}`, `Title ${i}`, "Author");
          rows.push(`${i + 1},Title ${i},Author,`);
        }
        rows.push("1,Title 0,Author,Recovered");
        mockUpdateBookRecords.mockClear();
        mockUpdateBookRecord.mockClear();
        if (fallback)
          mockUpdateBookRecords.mockImplementationOnce(async () => {
            throw new Error("Rejected");
          });
        const agent = createMockAgent();
        const post = mock(async (_method: string, { input }: any) => ({
          ok: true,
          data: { uri: `at://${agent.did}/buzz.bookhive.book/${input.rkey}`, cid: "repaired" },
        }));
        const events: any[] = [];
        await processGoodreadsImport({
          ctx: createMockCtx(db),
          agent: { ...agent, post } as unknown as SessionClient,
          csvData: new TextEncoder().encode(rows.join("\n")).buffer,
          onSSE: (data) => {
            events.push(JSON.parse(data));
          },
        });
        expect(mockUpdateBookRecords).toHaveBeenCalledTimes(1);
        expect(mockUpdateBookRecord).toHaveBeenCalledTimes(fallback ? 10 : 0);
        expect(post).toHaveBeenCalledTimes(1);
        expect(post.mock.calls[0]![1].input).toMatchObject({
          rkey: "bk_new0",
          swapRecord: "created-bk_new0",
          record: { review: "Recovered" },
        });
        expect(events.at(-1).reviewsBackfilled).toBe(1);
        expect(events.at(-1).stageProgress.message).toContain("imported 10 books");
      } finally {
        await db.destroy();
      }
    });
  }

  it("re-imports a confirmed Goodreads create without inheriting a different shared edition", async () => {
    const { db, sqlite } = await createTestDb();
    try {
      seedHiveBook(sqlite, "bk_different", "Old Man's War", "John Scalzi");
      sqlite.exec(`UPDATE hive_book SET sourceId='36510196',identifiers='{"goodreadsId":"99"}';
        INSERT INTO book_id_map(hiveId,goodreadsId,updatedAt) VALUES ('bk_different','99','')`);
      const records: { uri: string; cid: string; value: object }[] = [];
      const agent = createMockAgent();
      agent.get = async () => ({ ok: true, data: { records } });
      mockUpdateBookRecords.mockImplementationOnce(async ({ updates, onConfirmed }: any) => {
        for (const [id, update] of updates) {
          const { book, userBook } = saved({ hiveId: id, updates: update });
          expect(book).toMatchObject({ identifiers: { goodreadsId: "36510196" } });
          records.push({ ...userBook, value: book });
          onConfirmed(id, userBook.uri, userBook.cid, book);
        }
      });
      const csvData = new TextEncoder().encode(
        GOODREADS_CSV.split("\n").slice(0, 2).join("\n"),
      ).buffer;
      const events: any[] = [];
      for (let run = 0; run < 2; run++) {
        await processGoodreadsImport({
          ctx: createMockCtx(db),
          agent,
          csvData,
          onSSE: (data) => {
            events.push(JSON.parse(data));
          },
        });
        expect(events.at(-1).failedBookDetails).toEqual([]);
      }
      expect(
        events.filter((e) => e.event === "book-upload").map((e) => !!e.book.alreadyExists),
      ).toEqual([false, true]);
      expect(sqlite.query("select goodreadsId from book_id_map").get()).toEqual({
        goodreadsId: "99",
      });
    } finally {
      await db.destroy();
    }
  });

  it("offers a create-only match with CSV details for a different catalogue edition", async () => {
    const { db, sqlite } = await createTestDb();
    try {
      seedHiveBook(sqlite, "bk_other", "Other", "Writer");
      sqlite.exec("UPDATE hive_book SET source='Goodreads',sourceId='9999' WHERE id='bk_other'");
      const post = mock(async () => ({ ok: false }));
      const events: any[] = [];
      await processGoodreadsImport({
        ctx: createMockCtx(db),
        agent: {
          did: "did:plc:test123",
          get: async () => ({ ok: true, data: { records: [] } }),
          post,
        } as unknown as SessionClient,
        csvData: new TextEncoder().encode(
          "Book Id,Title,Author,My Review,My Rating,Exclusive Shelf,Date Read,Owned Copies\n123,Other,Writer,Great,4,read,2025/03/15,0",
        ).buffer,
        onSSE: (data) => {
          events.push(JSON.parse(data));
        },
      });
      expect(post).not.toHaveBeenCalled();
      expect(events.at(-1).failedBookDetails).toMatchObject([
        {
          reason: "edition_conflict",
          canMatch: true,
          edition: "123",
          review: "Great",
          status: FINISHED,
          stars: 8,
          owned: false,
          finishedAt: "2025-03-15T12:00:00.000Z",
        },
      ]);
    } finally {
      await db.destroy();
    }
  });

  it("rejects ambiguous catalogue, PDS and CSV identities before modifying identifiers or books", async () => {
    const { db, sqlite } = await createTestDb();
    try {
      const did = "did:plc:test123";
      const rows = ["Book Id,Title,Author,My Review"];
      const records = ["catalogue", "pds", "csv", "multiple", "source"].map((title, i) => {
        const hiveId = `bk_${title}`;
        seedHiveBook(sqlite, hiveId, title, "Writer");
        rows.push(`${i + 1},${title},Writer,${title === "multiple" ? "" : "Review"}`);
        return {
          uri: `at://${did}/buzz.bookhive.book/${title}`,
          cid: "old",
          value: {
            $type: "buzz.bookhive.book",
            title,
            authors: "Writer",
            hiveId,
            createdAt: "2026-04-15T00:00:00.000Z",
            ...(title === "pds" ? { identifiers: { hiveId, goodreadsId: "999" } } : {}),
          },
        };
      });
      rows.push("666,csv,Writer,Another edition");
      records.push({ ...records[3]!, uri: `at://${did}/buzz.bookhive.book/duplicate` });
      seedHiveBook(sqlite, "bk_alternative", "catalogue", "Writer");
      sqlite.exec("UPDATE hive_book SET source='Goodreads',sourceId='9999' WHERE id='bk_source'");
      const post = mock(async () => ({ ok: false }));
      const events: any[] = [];
      await processGoodreadsImport({
        ctx: createMockCtx(db),
        agent: {
          did,
          get: async () => ({ ok: true, data: { records } }),
          post,
        } as unknown as SessionClient,
        csvData: new TextEncoder().encode(rows.join("\n")).buffer,
        onSSE: (data) => {
          events.push(JSON.parse(data));
        },
      });
      expect(post).not.toHaveBeenCalled();
      expect(events.at(-1).failedBookDetails).toHaveLength(6);
      expect(events.at(-1).failedBookDetails.some((row: any) => row.canMatch)).toBe(false);
      expect(
        events.at(-1).failedBookDetails.filter((row: any) => row.title === "csv"),
      ).toMatchObject([
        { edition: "3", review: "Review", reviewCid: "old", rowNumber: 3 },
        { edition: "666", review: "Another edition", reviewCid: "old", rowNumber: 6 },
      ]);
      expect(
        events.at(-1).failedBookDetails.find((row: any) => row.title === "multiple").reviewCid,
      ).toBeUndefined();
      expect(
        events.at(-1).failedBookDetails.every((row: any) => row.reason === "edition_conflict"),
      ).toBe(true);
      expect(await db.selectFrom("book_id_map").selectAll().execute()).toEqual([]);
    } finally {
      await db.destroy();
    }
  });

  it("resumes a partially repaired burst only for the original untouched revisions", async () => {
    const { db, sqlite } = await createTestDb();
    try {
      const ctx = createMockCtx(db);
      let snapshot: unknown = null;
      Object.assign(ctx.kv, {
        getItem: async () => snapshot,
        setItem: async (_key: string, data: unknown) => {
          snapshot = data;
        },
      });
      const did = "did:plc:test123";
      const createdAt = "2026-04-15T00:00:00.000Z";
      const finishedAt = "2024-01-01T23:00:00.000Z";
      const rows = [
        "Book Id,Title,Author,Date Read,Date Added,Exclusive Shelf,Read Count,Owned Copies,My Rating",
      ];
      const records = Array.from({ length: 6 }, (_, i) => {
        const hiveId = `bk_resume${i}`;
        const uri = `at://${did}/buzz.bookhive.book/r${i}`;
        seedHiveBook(sqlite, hiveId, hiveId, "Writer");
        rows.push(`${i + 1},${hiveId},Writer,,2024/01/02,to-read,0,0,0`);
        sqlite
          .prepare(`INSERT INTO user_book (uri,cid,userDid,createdAt,indexedAt,hiveId,title,authors,status,finishedAt,owned)
          VALUES (?,'old',?,?,?,?,?,'Writer',?,?,1)`)
          .run(uri, did, createdAt, createdAt, hiveId, hiveId, FINISHED, finishedAt);
        return {
          uri,
          cid: "old",
          value: {
            $type: "buzz.bookhive.book",
            hiveId,
            title: hiveId,
            authors: "Writer",
            status: FINISHED,
            owned: true,
            createdAt,
            finishedAt,
            identifiers: { hiveId, goodreadsId: String(i + 1) },
          },
        };
      });
      const writes: string[] = [];
      let interrupted = true;
      const agent = {
        did,
        get: async () => ({ ok: true, data: { records } }),
        post: async (_method: string, { input }: any) => {
          if (interrupted && writes.length === 4)
            return { ok: false, data: { error: "Unavailable" } };
          const current = records[Number(input.rkey.slice(1))]!;
          writes.push(input.rkey);
          current.cid = "saved";
          current.value = input.record;
          return { ok: true, data: { uri: current.uri, cid: current.cid } };
        },
      } as unknown as SessionClient;
      const run = () =>
        processGoodreadsImport({
          ctx,
          agent,
          csvData: new TextEncoder().encode(rows.join("\n")).buffer,
          onSSE: () => {},
        });
      await run();
      expect(writes).toHaveLength(4);
      interrupted = false;
      records[5]!.cid = "changed";
      sqlite.exec("UPDATE user_book SET cid='changed' WHERE hiveId='bk_resume5'");
      await run();
      await run();
      expect(writes).toEqual(["r0", "r1", "r2", "r3", "r4"]);
    } finally {
      await db.destroy();
    }
  });

  it("repairs only untouched shifted Goodreads dates and drops the correction on a concurrent edit", async () => {
    const { db, sqlite } = await createTestDb();
    try {
      const did = "did:plc:test123";
      const createdAt = "2026-05-16T21:40:00.000Z";
      const finishedAt = "2024-01-01T23:00:00.000Z";
      const rows = [
        "Book Id,Title,Author,Date Read,Date Added,Exclusive Shelf,My Review,Read Count,Owned Copies,My Rating",
      ];
      const records = [
        "unread",
        "dated",
        "progress",
        "edited",
        "conflict",
        "reread",
        "different",
        "unknown",
        "isolated",
        "blankCount",
        "malformedCount",
        "blankOwned",
        "impossibleDate",
        "badRead",
        "badRating",
      ].map((title, i) => {
        const hiveId = `bk_${title}`;
        const uri = `at://${did}/buzz.bookhive.book/${title}`;
        const created = title === "isolated" ? "2026-05-15T21:40:00.000Z" : createdAt;
        const value = {
          $type: "buzz.bookhive.book",
          hiveId,
          title,
          authors: "Author",
          createdAt: created,
          status: FINISHED,
          finishedAt,
          owned: true,
          identifiers: { hiveId, goodreadsId: String(i + 1) },
        };
        seedHiveBook(sqlite, hiveId, title, "Author");
        sqlite
          .prepare(`INSERT INTO user_book (uri,cid,userDid,createdAt,indexedAt,hiveId,title,authors,status,finishedAt,owned,bookProgress)
          VALUES (?,'old',?,?,?,?,?,'Author',?,?,1,?)`)
          .run(
            uri,
            did,
            created,
            title === "edited" ? "2026-05-18T00:00:00.000Z" : created,
            hiveId,
            title,
            FINISHED,
            finishedAt,
            title === "progress" ? '{"percent":20}' : null,
          );
        const read = title === "dated" || title === "unknown";
        rows.push(
          [
            i + 1,
            title,
            "Author",
            title === "dated" ? "2025/03/15" : title === "badRead" ? "invalid" : "",
            title === "different"
              ? "2024/01/03"
              : title === "impossibleDate"
                ? "2023/12/33"
                : "2024/01/02",
            read ? "read" : "to-read",
            title === "conflict" || title === "dated" ? "Review" : "",
            read || title === "reread"
              ? 1
              : title === "blankCount"
                ? ""
                : title === "malformedCount"
                  ? "0?"
                  : 0,
            title === "blankOwned" ? "" : 0,
            title === "badRating" ? "?" : 0,
          ].join(","),
        );
        return { uri, cid: "old", value };
      });
      const writes: any[] = [];
      const agent = {
        did,
        get: async (method: string) => ({
          ok: true,
          data:
            method === "com.atproto.repo.listRecords"
              ? { records }
              : { cid: "edited", value: { ...records[4]!.value, stars: 9 } },
        }),
        post: async (_name: string, { input }: any) => {
          if (input.rkey === "conflict" && input.swapRecord === "old")
            return { ok: false, data: { error: "InvalidSwap" } };
          writes.push(input);
          return {
            ok: true,
            data: { uri: `at://${did}/buzz.bookhive.book/${input.rkey}`, cid: "saved" },
          };
        },
      } as unknown as SessionClient;
      const events: any[] = [];
      await processGoodreadsImport({
        ctx: createMockCtx(db),
        agent,
        csvData: new TextEncoder().encode(rows.join("\n")).buffer,
        onSSE: (data) => {
          events.push(JSON.parse(data));
        },
      });
      expect(events.at(-1)).toMatchObject({ readingsRepaired: 2, reviewsBackfilled: 2 });
      expect(writes.map((w) => w.rkey)).toEqual(["unread", "dated", "conflict"]);
      expect(writes[0].record.status).toBe(WANTTOREAD);
      expect(writes[0].record).not.toHaveProperty("finishedAt");
      const corrected = "2025-03-15T12:00:00.000Z";
      expect(writes[1].record).toMatchObject({
        status: FINISHED,
        finishedAt: corrected,
        review: "Review",
      });
      expect(writes[2]).toMatchObject({
        swapRecord: "edited",
        record: { status: FINISHED, finishedAt, stars: 9, review: "Review" },
      });
      expect(
        await db
          .selectFrom("user_book")
          .select(["status", "finishedAt"])
          .where("cid", "=", "saved")
          .orderBy("title")
          .execute(),
      ).toEqual([
        { status: FINISHED, finishedAt: corrected },
        { status: WANTTOREAD, finishedAt: null },
      ]);
    } finally {
      await db.destroy();
    }
  });

  for (const scenario of [
    "pending",
    "newer",
    "invalid",
    "retry",
    "rejected",
    "existing",
    "boundary",
    "renamed",
  ] as const) {
    it(`protects existing books during review backfill: ${scenario}`, async () => {
      const { db, sqlite } = await createTestDb();
      try {
        seedHiveBook(sqlite, "bk_existing", "Old Man's War", "John Scalzi");
        if (scenario === "renamed") {
          sqlite.exec(
            `UPDATE hive_book SET rawTitle='Old Man’s War (#1)', source='Goodreads', sourceId='36510196'`,
          );
        }
        const did = "did:plc:test123";
        const uri = `at://${did}/buzz.bookhive.book/original`;
        const value = {
          $type: "buzz.bookhive.book",
          hiveId: "bk_existing",
          title: "My edition",
          authors: "John Scalzi",
          createdAt: "2025-01-01T00:00:00.000Z",
          ...(scenario === "existing" ? { review: "Already reviewed" } : {}),
        };
        sqlite
          .prepare(`INSERT INTO user_book (uri,cid,userDid,createdAt,indexedAt,hiveId,title,authors,owned,bookProgress,review)
          VALUES (?,?,?,'','','bk_existing','My edition','John Scalzi',1,'{"percent":73}',?)`)
          .run(
            uri,
            scenario === "newer" ? "newer" : "old",
            did,
            scenario === "newer" ? "Newer review" : null,
          );
        const writes: any[] = [];
        const agent = {
          did,
          get: async (method: string) => ({
            ok: true,
            data:
              method === "com.atproto.repo.listRecords"
                ? { records: [{ uri, cid: "old", value }] }
                : { cid: "fresh", value: { ...value, stars: 7 } },
          }),
          post: async (_name: string, { input }: any) => {
            writes.push(input);
            return scenario === "rejected" || (scenario === "retry" && writes.length === 1)
              ? { ok: false, data: { error: "InvalidSwap" } }
              : { ok: true, data: { uri, cid: "saved" } };
          },
        } as unknown as SessionClient;
        const [header, first] = GOODREADS_CSV.split("\n");
        const blank = first!.replace("Great book!", "");
        const reviewed =
          scenario === "invalid" ? first!.replace("Great book!", "a".repeat(15001)) : first!;
        const rows = scenario === "pending" ? [reviewed, blank] : [blank, reviewed];
        if (scenario === "boundary") {
          for (let i = 0; i < 9; i++) {
            seedHiveBook(sqlite, `bk_other${i}`, `Other ${i}`, "John Scalzi");
            rows.splice(
              1,
              0,
              blank.replace("Old Man's War", `Other ${i}`).replace("36510196", String(i + 1)),
            );
          }
        }
        const events: any[] = [];
        await processGoodreadsImport({
          csvData: new TextEncoder().encode([header, ...rows].join("\n")).buffer,
          ctx: createMockCtx(db),
          agent,
          onSSE: (data) => {
            events.push(JSON.parse(data));
          },
        });
        const complete = events.at(-1);
        const row = await db
          .selectFrom("user_book")
          .selectAll()
          .where("uri", "=", uri)
          .executeTakeFirstOrThrow();
        expect(row.owned).toBe(1);
        expect(row.bookProgress).toBe('{"percent":73}');
        if (scenario === "pending") {
          await db
            .insertInto("user_book")
            .values({ ...row, owned: 0, bookProgress: null })
            .onConflict((oc) => oc.column("uri").doUpdateSet(ingestedUserBookUpsertSet))
            .execute();
          expect(sqlite.query("SELECT owned, bookProgress FROM user_book").get()).toMatchObject({
            owned: 1,
            bookProgress: '{"percent":73}',
          });
        }
        if (scenario === "invalid" || scenario === "rejected") {
          expect(writes).toHaveLength(scenario === "invalid" ? 0 : 2);
          expect(complete.failedBookDetails).toEqual([
            {
              hiveId: value.hiveId,
              title: value.title,
              author: value.authors,
              reason: scenario === "invalid" ? "review_invalid" : "review_error",
            },
          ]);
          expect(events.some((e) => e.event === "book-upload")).toBe(false);
        } else if (scenario === "existing") {
          expect(writes).toHaveLength(0);
          expect(complete.reviewsBackfilled).toBe(0);
        } else {
          expect(complete.reviewsBackfilled).toBe(1);
          expect(writes).toHaveLength(scenario === "retry" ? 2 : 1);
          if (scenario === "retry") {
            expect(writes[1]).toMatchObject({
              swapRecord: "fresh",
              record: { stars: 7, review: "Great book!" },
            });
          } else if (scenario === "newer") {
            expect(row).toMatchObject({ cid: "newer", review: "Newer review" });
          } else {
            expect(row).toMatchObject({ cid: "saved", review: "Great book!" });
          }
        }
      } finally {
        await db.destroy();
      }
    });
  }
  for (const conflict of [false, true]) {
    it(`backfills only missing Goodreads reviews (${conflict ? "concurrent edit" : "mixed batch"})`, async () => {
      const { db, sqlite } = await createTestDb();
      try {
        seedHiveBook(sqlite, "bk_existing", "Old Man's War", "John Scalzi");
        seedHiveBook(sqlite, "bk_new", "Europe in Autumn", "Dave Hutchinson");
        const value = {
          $type: "buzz.bookhive.book",
          hiveId: "bk_existing",
          title: "My edition",
          authors: "John Scalzi",
          createdAt: "2025-01-01T00:00:00.000Z",
          stars: 4,
          owned: false,
        };
        const uri = "at://did:plc:test123/buzz.bookhive.book/original";
        const post = mock(async (_name: string, _opts: any) =>
          conflict
            ? { ok: false, data: { error: "InvalidSwap" } }
            : { ok: true, data: { uri, cid: "saved" } },
        );
        const agent = {
          did: "did:plc:test123",
          post,
          get: async (method: string) => ({
            ok: true,
            data:
              method === "com.atproto.repo.listRecords"
                ? { records: [{ uri, cid: "old", value }] }
                : { cid: "edited", value: { ...value, review: "My edit" } },
          }),
        } as unknown as SessionClient;
        mockUpdateBookRecords.mockImplementationOnce(async () => {
          throw new Error("Batch rejected");
        });
        mockUpdateBookRecord.mockClear();
        const events: any[] = [];
        await processGoodreadsImport({
          csvData: new TextEncoder().encode(GOODREADS_CSV).buffer,
          ctx: createMockCtx(db),
          agent,
          onSSE: (data) => {
            events.push(JSON.parse(data));
          },
        });
        expect(post).toHaveBeenCalledTimes(1);
        expect(post.mock.calls[0]).toEqual([
          "com.atproto.repo.putRecord",
          {
            input: {
              repo: agent.did,
              collection: value.$type,
              rkey: "original",
              swapRecord: "old",
              record: { ...value, review: "Great book!" },
            },
          },
        ]);
        expect(mockUpdateBookRecord.mock.calls.map(([input]) => input.hiveId)).toEqual(["bk_new"]);
        expect(events.find((e) => e.event === "book-upload").book).toMatchObject({
          alreadyExists: true,
          stars: 4,
          review: conflict ? "My edit" : "Great book!",
        });
        const row = await db.selectFrom("user_book").select(["cid", "review"]).executeTakeFirst();
        expect(row).toEqual(conflict ? undefined : { cid: "saved", review: "Great book!" });
      } finally {
        await db.destroy();
      }
    });
  }
  for (const allFail of [false, true]) {
    it(`reports only confirmed fallback writes when ${allFail ? "all" : "one"} saves fail`, async () => {
      const { db, sqlite } = await createTestDb();
      mockUpdateBookRecords.mockClear();
      mockUpdateBookRecord.mockClear();
      mockUpdateBookRecords.mockImplementation(async () => {
        throw new Error("Synthetic batch rejection");
      });
      mockUpdateBookRecord.mockImplementation(async ({ hiveId }) => {
        if (allFail || hiveId === "bk_failed") throw new Error("Synthetic individual rejection");
        return saved({ hiveId });
      });
      try {
        seedHiveBook(sqlite, "bk_failed", "Old Man's War", "John Scalzi");
        seedHiveBook(sqlite, "bk_confirmed", "Europe in Autumn", "Dave Hutchinson");
        const events: any[] = [];
        await processGoodreadsImport({
          csvData: new TextEncoder().encode(
            GOODREADS_CSV.replace(",to-read,,,,0,0", ",currently-reading,,,,0,0"),
          ).buffer as ArrayBuffer,
          ctx: createMockCtx(db),
          agent: createMockAgent(),
          onSSE: (data) => {
            events.push(JSON.parse(data));
          },
        });
        expect(mockUpdateBookRecords).toHaveBeenCalledTimes(1);
        expect(mockUpdateBookRecord.mock.calls.map(([input]) => input.hiveId)).toEqual([
          "bk_failed",
          "bk_confirmed",
        ]);
        const uploads = events.filter((event) => event.event === "book-upload");
        expect(uploads.map((event) => event.book.hiveId)).toEqual(allFail ? [] : ["bk_confirmed"]);
        if (!allFail) expect(uploads[0].processed).toBe(2);
        const complete = events.find((event) => event.event === "import-complete");
        expect(complete.stageProgress.current).toBe(2);
        expect(complete.stageProgress.message).toBe(
          `Import complete! Successfully imported ${allFail ? 0 : 1} books (${allFail ? 2 : 1} failed)`,
        );
        expect(complete.failedBooks).toHaveLength(allFail ? 2 : 1);
        if (allFail)
          expect(complete.failedBookDetails[1]).toMatchObject({ status: READING, owned: false });
        expect(
          complete.failedBookDetails.every((entry: any) => entry.reason === "update_error"),
        ).toBe(true);
        expect(events.filter((event) => event.event === "import-error")).toHaveLength(1);
      } finally {
        mockUpdateBookRecords.mockImplementation(saveBatch);
        mockUpdateBookRecord.mockImplementation(async (input) => saved(input));
        await db.destroy();
      }
    });
  }
});

describe("PDS rate limits", () => {
  for (const phase of ["scan", "batch", "repair"]) {
    it(`stops during ${phase} without fallback or false completion`, async () => {
      const { db, sqlite } = await createTestDb();
      const agent = createMockAgent();
      const reset = Math.ceil(Date.now() / 1000) + 3600;
      const limited = async () => ({
        ok: false as const,
        status: phase === "scan" ? 429 : 400,
        data: { error: phase === "scan" ? "UnknownXRPCError" : "RateLimitExceeded" },
        headers: new Headers(
          phase === "scan" ? { "retry-after": "120" } : { "ratelimit-reset": String(reset) },
        ),
      });
      if (phase === "scan") agent.get = limited;
      agent.post = limited;
      mockUpdateBookRecords.mockClear();
      mockUpdateBookRecord.mockClear();
      if (phase === "batch")
        mockUpdateBookRecords.mockImplementationOnce(async ({ agent }) => {
          await agent.post("com.atproto.repo.applyWrites");
        });
      try {
        const rows = ["Book Id,Title,Author,My Review"];
        for (let i = 0; i < 10; i++) {
          seedHiveBook(sqlite, `bk_new${i}`, `Title ${i}`, "Author");
          rows.push(`${i + 1},Title ${i},Author,`);
        }
        rows.push("1,Title 0,Author,Recovered");
        const events: any[] = [];
        const start = Date.now();
        await processGoodreadsImport({
          ctx: createMockCtx(db),
          agent,
          csvData: new TextEncoder().encode(rows.join("\n")).buffer,
          onSSE: (data) => {
            events.push(JSON.parse(data));
          },
        });
        expect(events.at(-1)).toMatchObject({
          event: "import-error",
          stage: "error",
          code: "rate_limited",
        });
        expect(events.at(-1).retryAt).toBeGreaterThanOrEqual(start + 120000);
        if (phase !== "scan") expect(events.at(-1).retryAt).toBe(reset * 1000);
        expect(events.filter((e) => e.event === "import-error")).toHaveLength(1);
        expect(events.some((e) => e.event === "import-complete")).toBe(false);
        expect(events.filter((e) => e.event === "book-upload")).toHaveLength(
          phase === "repair" ? 10 : 0,
        );
        expect(mockUpdateBookRecord).not.toHaveBeenCalled();
      } finally {
        await db.destroy();
      }
    });
  }
});

describe("catalogue-first CSV matching", () => {
  for (const [name, processImport, csv, books] of [
    [
      "Goodreads",
      processGoodreadsImport,
      GOODREADS_CSV,
      [
        ["Old Man's War", "John Scalzi"],
        ["Europe in Autumn", "Dave Hutchinson"],
      ],
    ],
    [
      "StoryGraph",
      processStorygraphImport,
      STORYGRAPH_CSV,
      [
        ["Old Man's War", "John Scalzi"],
        ["The Left Hand of Darkness", "Ursula K. Le Guin"],
      ],
    ],
    [
      "Hardcover",
      processHardcoverImport,
      HARDCOVER_CSV,
      [
        ["2666", "Roberto Bolaño"],
        ["Burning Chrome", "William Gibson"],
        ["Hyperion", "Dan Simmons"],
      ],
    ],
  ] as const) {
    it(`${name} imports exact local matches without any external search`, async () => {
      const { db, sqlite } = await createTestDb();
      mockSearchBooks.mockClear();
      try {
        for (const [i, [title, author]] of books.entries()) {
          seedHiveBook(sqlite, `bk_local_${i}`, title, author);
        }
        const events: any[] = [];
        await processImport({
          csvData: new TextEncoder().encode(csv).buffer as ArrayBuffer,
          ctx: createMockCtx(db),
          agent: createMockAgent(),
          onSSE: (data) => {
            events.push(JSON.parse(data));
          },
        });
        expect(mockSearchBooks).not.toHaveBeenCalled();
        const complete = events.find((e) => e.event === "import-complete");
        expect(complete.stageProgress.current).toBe(books.length);
        expect(complete.failedBooks).toHaveLength(0);
        expect(events.filter((e) => e.event === "book-load").map((e) => e.title)).toEqual(
          books.map(([title]) => title),
        );
      } finally {
        await db.destroy();
      }
    });
  }

  it("searches only misses and rechecks the exact author rather than trusting search results", async () => {
    const { db, sqlite } = await createTestDb();
    // Same title is insufficient: this must still be searched and remain unmatched.
    seedHiveBook(sqlite, "bk_wrong_author", "Europe in Autumn", "Someone Else");
    mockSearchBooks.mockClear();
    let calls = 0;
    mockSearchBooks.mockImplementation(async () => {
      if (++calls === 1) seedHiveBook(sqlite, "bk_populated", "Old Man's War", "John Scalzi");
      return ["bk_wrong_author"];
    });
    try {
      const events: any[] = [];
      await processGoodreadsImport({
        csvData: new TextEncoder().encode(GOODREADS_CSV).buffer as ArrayBuffer,
        ctx: createMockCtx(db),
        agent: createMockAgent(),
        onSSE: (data) => {
          events.push(JSON.parse(data));
        },
      });
      expect(mockSearchBooks).toHaveBeenCalledTimes(2);
      const complete = events.find((e) => e.event === "import-complete");
      expect(complete.stageProgress.current).toBe(1);
      expect(complete.failedBooks.map((b: any) => b.title)).toEqual(["Europe in Autumn"]);
    } finally {
      mockSearchBooks.mockImplementation(async () => []);
      await db.destroy();
    }
  });

  it("preserves search failures instead of reporting a successful import", async () => {
    const { db } = await createTestDb();
    const failure = new Error("Catalogue search unavailable");
    mockSearchBooks.mockImplementation(async () => {
      throw failure;
    });
    const events: any[] = [];
    try {
      await expect(
        processGoodreadsImport({
          csvData: new TextEncoder().encode(GOODREADS_CSV).buffer as ArrayBuffer,
          ctx: createMockCtx(db),
          agent: createMockAgent(),
          onSSE: (data) => {
            events.push(JSON.parse(data));
          },
        }),
      ).rejects.toBe(failure);
      expect(events.some((e) => e.event === "import-complete")).toBe(false);
    } finally {
      mockSearchBooks.mockImplementation(async () => []);
      await db.destroy();
    }
  });
});

describe("processGoodreadsImport", () => {
  it("emits import-start, book-load, book-upload, and import-complete SSE events for matched books", async () => {
    const { db, sqlite } = await createTestDb();
    seedHiveBook(
      sqlite,
      "bk_omw",
      "Old Man's War",
      "John Scalzi",
      "https://covers.example/omw.jpg",
    );

    const ctx = createMockCtx(db);
    const agent = createMockAgent();
    const sseEvents: any[] = [];

    await processGoodreadsImport({
      csvData: new TextEncoder().encode(GOODREADS_CSV).buffer as ArrayBuffer,
      ctx,
      agent,
      onSSE: (data) => {
        sseEvents.push(JSON.parse(data));
      },
    });

    const eventTypes = sseEvents.map((e) => e.event);

    expect(eventTypes).toContain("import-start");
    expect(eventTypes).toContain("book-load");
    expect(eventTypes).toContain("import-complete");

    const complete = sseEvents.find((e) => e.event === "import-complete");
    expect(complete).toBeDefined();
    expect(complete.stage).toBe("complete");
    // 1 matched (Old Man's War), 1 unmatched (Europe in Autumn)
    expect(complete.stageProgress.current).toBe(1);
    expect(complete.stageProgress.total).toBe(2);

    expect(complete.failedBooks).toHaveLength(1);
    expect(complete.failedBooks[0].title).toBe("Europe in Autumn");
    expect(complete.failedBooks[0].author).toBe("Dave Hutchinson");
  });

  it("reports all books as failed when none match in the database", async () => {
    const { db } = await createTestDb(); // no hive_book rows seeded
    const ctx = createMockCtx(db);
    const agent = createMockAgent();
    const sseEvents: any[] = [];

    await processGoodreadsImport({
      csvData: new TextEncoder().encode(GOODREADS_CSV).buffer as ArrayBuffer,
      ctx,
      agent,
      onSSE: (data) => {
        sseEvents.push(JSON.parse(data));
      },
    });

    const complete = sseEvents.find((e) => e.event === "import-complete");
    expect(complete.failedBooks).toHaveLength(2);
    expect(complete.stageProgress.current).toBe(0);
  });

  it("streams across small parser chunks without changing totals, Unicode, order or full unmatched reports", async () => {
    const { db } = await createTestDb();
    const [header, template] = STORYGRAPH_CSV.split("\n");
    const titles = Array.from(
      { length: 301 },
      (_, i) => `José book ${i} ${"x".repeat(i === 150 ? 40 * 1024 : 30)}`,
    );
    const csv = [header, ...titles.map((title) => template!.replace("Old Man's War", title))].join(
      "\n",
    );
    const loaded: string[] = [];
    let complete: any;
    try {
      await processStorygraphImport({
        csvData: new TextEncoder().encode(csv).buffer as ArrayBuffer,
        ctx: createMockCtx(db),
        agent: createMockAgent(),
        onSSE: async (data) => {
          const event = JSON.parse(data);
          if (event.event === "book-load") {
            loaded.push(event.title);
            expect(event.total).toBe(301);
          } else if (event.event === "import-complete") complete = event;
          await Promise.resolve();
        },
      });
      expect(loaded).toEqual(titles);
      expect(complete.stageProgress.total).toBe(301);
      expect(complete.failedBooks.map((book: { title: string }) => book.title)).toEqual(titles);
    } finally {
      await db.destroy();
    }
  });

  it("handles empty CSV gracefully", async () => {
    const { db } = await createTestDb();
    const ctx = createMockCtx(db);
    const agent = createMockAgent();
    const sseEvents: any[] = [];
    const emptyCsv = `Book Id,Title,Author,Author l-f,Additional Authors,ISBN,ISBN13,My Rating,Average Rating,Publisher,Binding,Number of Pages,Year Published,Original Publication Year,Date Read,Date Added,Bookshelves,Bookshelves with positions,Exclusive Shelf,My Review,Spoiler,Private Notes,Read Count,Owned Copies\n`;

    await processGoodreadsImport({
      csvData: new TextEncoder().encode(emptyCsv).buffer as ArrayBuffer,
      ctx,
      agent,
      onSSE: (data) => {
        sseEvents.push(JSON.parse(data));
      },
    });

    const complete = sseEvents.find((e) => e.event === "import-complete");
    expect(complete).toBeDefined();
    expect(complete.stageProgress.current).toBe(0);
    expect(complete.stageProgress.total).toBe(0);
  });
});

describe("processStorygraphImport", () => {
  it("emits correct SSE lifecycle events for StoryGraph CSV", async () => {
    const { db, sqlite } = await createTestDb();
    seedHiveBook(
      sqlite,
      "bk_omw",
      "Old Man's War",
      "John Scalzi",
      "https://covers.example/omw.jpg",
    );

    const ctx = createMockCtx(db);
    const agent = createMockAgent();
    const sseEvents: any[] = [];

    await processStorygraphImport({
      csvData: new TextEncoder().encode(STORYGRAPH_CSV).buffer as ArrayBuffer,
      ctx,
      agent,
      onSSE: (data) => {
        sseEvents.push(JSON.parse(data));
      },
    });

    const eventTypes = sseEvents.map((e) => e.event);
    expect(eventTypes).toContain("import-start");
    expect(eventTypes).toContain("import-complete");

    const complete = sseEvents.find((e) => e.event === "import-complete");
    // 1 matched (Old Man's War), 1 unmatched (Left Hand of Darkness)
    expect(complete.stageProgress.current).toBe(1);
    expect(complete.stageProgress.total).toBe(2);
    expect(complete.failedBooks).toHaveLength(1);
    expect(complete.failedBooks[0].title).toBe("The Left Hand of Darkness");
  });
});

describe("processHardcoverImport", () => {
  it("emits correct SSE lifecycle events for Hardcover CSV", async () => {
    const { db, sqlite } = await createTestDb();
    seedHiveBook(sqlite, "bk_omw", "Hyperion", "Dan Simmons", "https://covers.example/omw.jpg");

    const ctx = createMockCtx(db);
    const agent = createMockAgent();
    const sseEvents: any[] = [];

    await processHardcoverImport({
      csvData: new TextEncoder().encode(HARDCOVER_CSV).buffer as ArrayBuffer,
      ctx,
      agent,
      onSSE: (data) => {
        sseEvents.push(JSON.parse(data));
      },
    });

    const eventTypes = sseEvents.map((e) => e.event);
    expect(eventTypes).toContain("import-start");
    expect(eventTypes).toContain("import-complete");

    const complete = sseEvents.find((e) => e.event === "import-complete");
    expect(complete.stageProgress.current).toBe(1);
    expect(complete.stageProgress.total).toBe(3);
    expect(complete.failedBooks).toHaveLength(2);
    expect(complete.failedBookDetails).toMatchObject([
      {
        title: "2666",
        author: "Roberto Bolaño",
        isbn10: "0374100144",
        isbn13: "9780374100148",
        status: "buzz.bookhive.defs#wantToRead",
        reason: "no_match",
      },
      {
        title: "Burning Chrome",
        author: "William Gibson",
        stars: 9,
        finishedAt: "2025-01-23T00:00:00.000Z",
        status: "buzz.bookhive.defs#finished",
        reason: "no_match",
      },
    ]);
  });
});

describe("CSV header validation", () => {
  for (const [name, process, validCsv] of [
    ["Goodreads", processGoodreadsImport, GOODREADS_CSV],
    ["StoryGraph", processStorygraphImport, STORYGRAPH_CSV],
    ["Hardcover", processHardcoverImport, HARDCOVER_CSV],
  ] as const) {
    it(`${name}: rejects unrecognized headers without reporting success or touching PDS`, async () => {
      const { db } = await createTestDb();
      try {
        const agent = createMockAgent();
        const events: any[] = [];
        await process({
          csvData: new TextEncoder().encode("unrecognized_column\nnot-a-book\n").buffer,
          ctx: createMockCtx(db),
          agent,
          onSSE: (data) => {
            events.push(JSON.parse(data));
          },
        });
        expect(events.map((event) => event.event)).toEqual(["import-start", "import-error"]);
        expect(events[1].error).toContain("missing");
        expect(agent.get).not.toHaveBeenCalled();
        expect(agent.post).not.toHaveBeenCalled();
      } finally {
        await db.destroy();
      }
    });
    it(`${name}: accepts a valid header-only empty export`, async () => {
      const { db } = await createTestDb();
      try {
        const events: any[] = [];
        await process({
          csvData: new TextEncoder().encode(validCsv.split("\n")[0] + "\n").buffer,
          ctx: createMockCtx(db),
          agent: createMockAgent(),
          onSSE: (data) => {
            events.push(JSON.parse(data));
          },
        });
        expect(events.some((event) => event.event === "import-error")).toBe(false);
        expect(events.some((event) => event.event === "import-complete")).toBe(true);
      } finally {
        await db.destroy();
      }
    });
  }
});
