import { describe, it, expect, mock } from "bun:test";
import { Database as DatabaseSync } from "bun:sqlite";
import { Kysely, SqliteDialect } from "kysely";
import { wrapBunSqliteForKysely } from "../../bun-sqlite-kysely";
import { migrateToLatest, type DatabaseSchema } from "../../db";
import type { ImportContext } from "./types";
import type { SessionClient } from "../../auth/client";
import { HARDCOVER_CSV } from "./__fixtures__/hardcover-csv";

// Mock getUserRepoRecords to avoid needing valid CAR data from a real PDS
const mockGetUserRepoRecords = mock(async () => ({
  books: new Map(),
  buzzes: new Map(),
}));

const mockUpdateBookRecords = mock(async () => {});
const mockUpdateBookRecord = mock(async (_input: { hiveId: string }) => ({
  book: {},
  userBook: {},
}));

void mock.module("../../services/getBook", () => ({
  getUserRepoRecords: mockGetUserRepoRecords,
  updateBookRecords: mockUpdateBookRecords,
  updateBookRecord: mockUpdateBookRecord,
  getUserBook: mock(async () => null),
  updateUserBook: mock(async () => {}),
  getBookRecord: mock(async () => null),
}));

void mock.module("../../services/importBookRecords", () => ({
  getImportBookRecords: mockGetUserRepoRecords,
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
        return { book: {}, userBook: {} };
      });
      try {
        seedHiveBook(sqlite, "bk_failed", "Old Man's War", "John Scalzi");
        seedHiveBook(sqlite, "bk_confirmed", "Europe in Autumn", "Dave Hutchinson");
        const events: any[] = [];
        await processGoodreadsImport({
          csvData: new TextEncoder().encode(GOODREADS_CSV).buffer as ArrayBuffer,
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
        expect(
          complete.failedBookDetails.every((entry: any) => entry.reason === "update_error"),
        ).toBe(true);
        expect(events.filter((event) => event.event === "import-error")).toHaveLength(1);
      } finally {
        mockUpdateBookRecords.mockImplementation(async () => {});
        mockUpdateBookRecord.mockImplementation(async () => ({ book: {}, userBook: {} }));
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
        const callsBefore = mockGetUserRepoRecords.mock.calls.length;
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
        expect(mockGetUserRepoRecords.mock.calls.length).toBe(callsBefore);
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
