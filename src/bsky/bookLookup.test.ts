import { describe, expect, it } from "bun:test";
import { Database as DatabaseSync } from "bun:sqlite";
import { Kysely, SqliteDialect } from "kysely";
import type { DatabaseSchema } from "../db";
import { wrapBunSqliteForKysely } from "../bun-sqlite-kysely";
import { findHiveBookByBookIdentifiersLookup } from "./bookLookup";

function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(
    "CREATE TABLE hive_book (id TEXT PRIMARY KEY, source TEXT, sourceId TEXT, sourceUrl TEXT, description TEXT)",
  );
  const adapter = wrapBunSqliteForKysely(sqlite);
  let materializedRows = 0;
  const db = new Kysely<DatabaseSchema>({
    dialect: new SqliteDialect({
      database: {
        ...adapter,
        prepare(query) {
          const statement = adapter.prepare(query);
          return {
            ...statement,
            get reader() {
              return statement.reader;
            },
            all(parameters) {
              const rows = statement.all(parameters);
              materializedRows += rows.length;
              return rows;
            },
          };
        },
      },
    }),
  });
  const lookup = (goodreadsId: string) =>
    findHiveBookByBookIdentifiersLookup({
      ctx: { db },
      hiveId: null,
      isbn10: null,
      isbn13: null,
      goodreadsId,
    });
  return { sqlite, db, lookup, materializedRows: () => materializedRows };
}

describe("legacy Goodreads book lookup", () => {
  it("materializes only the first match without changing legacy URL-prefix matching", async () => {
    const f = fixture();
    try {
      const insert = f.sqlite.prepare("INSERT INTO hive_book VALUES (?, ?, ?, ?, ?)");
      try {
        f.sqlite.transaction(() => {
          insert.run("other-source", "Other", "123", null, "");
          for (let i = 0; i < 100; i++) {
            insert.run(
              `bk_legacy-${i}`,
              "Goodreads",
              null,
              `https://example.test/book/show/123${i}-title`,
              "x".repeat(8192),
            );
          }
        })();
      } finally {
        insert.finalize();
      }
      const originalFirst = f.sqlite
        .query<{ id: string }, [string, string, string]>(
          "SELECT * FROM hive_book WHERE source = ? AND (sourceId = ? OR sourceUrl LIKE ?)",
        )
        .all("Goodreads", "123", "%/book/show/123%")[0];
      const result = await f.lookup("123");
      expect(String(result?.id)).toBe(originalFirst?.id ?? "");
      expect(result?.id).toBe("bk_legacy-0");
      expect(f.materializedRows()).toBe(1);
    } finally {
      await f.db.destroy();
    }
  });

  it("keeps exact sourceId matches, source filtering and absent-result behavior", async () => {
    const f = fixture();
    try {
      f.sqlite.exec(
        "INSERT INTO hive_book VALUES ('bk_exact', 'Goodreads', '42', NULL, ''), ('bk_wrong-source', 'Other', '99', 'https://example.test/book/show/99', '')",
      );
      expect((await f.lookup("42"))?.id).toBe("bk_exact");
      expect(await f.lookup("99")).toBeUndefined();
      expect(f.materializedRows()).toBe(1);
    } finally {
      await f.db.destroy();
    }
  });
});
