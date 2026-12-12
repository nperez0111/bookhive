import { afterEach, beforeEach, expect, it } from "bun:test";
import type { Database as Sqlite } from "bun:sqlite";
import type { Database } from "../db";
import { createTestDb } from "../test/db";
import { recentCandidates, recentActivity } from "./landingHighlights";

let db: Database;
let sqlite: Sqlite;
beforeEach(async () => {
  ({ db, sqlite } = await createTestDb());
});
afterEach(async () => {
  await db.destroy();
});

it("limits the creation-date index scan before joining books", async () => {
  const query = recentCandidates(db).compile();
  const plan = (
    sqlite.query(`EXPLAIN QUERY PLAN ${query.sql}`).all(...(query.parameters as never[])) as {
      detail: string;
    }[]
  )
    .map(({ detail }) => detail)
    .join("\n");
  expect(plan).toContain("idx_user_book_created_at");
  expect(plan).not.toContain("idx_user_book_hive_feed");
  for (let i = 0; i < 15; i++) {
    sqlite.exec(
      `INSERT INTO user_book (uri, cid, userDid, hiveId, title, authors, createdAt, indexedAt)
      VALUES (?, 'cid', 'did:plc:test', 'bk_missing', 'Title', 'Author', ?, ?)`,
      [
        `at://test/${String(i).padStart(2, "0")}`,
        i < 5 ? "2026-01-01" : "2026-02-01",
        `2026-03-${String(15 - i).padStart(2, "0")}`,
      ],
    );
  }
  // A single burst must not push an older reader out of the preview.
  sqlite.exec(`UPDATE user_book SET userDid = 'did:plc:other' WHERE uri = 'at://test/00'`);
  const rows = await recentActivity(db);
  expect(rows.map((row) => row.uri)).toEqual([
    "at://test/14",
    "at://test/13",
    "at://test/12",
    "at://test/00",
  ]);
  expect(rows[0]).toMatchObject({ title: "Title", cover: null, thumbnail: null });
});
