import { sql, type Expression, type RawBuilder, type SqlBool } from "kysely";

import type { Database } from "../db";
import type { HiveBook, HiveId } from "../types";
import { calculatePagination, pageOffset } from "../lib/pagination";
import { ftsMatchQuery, isUsefulFtsQuery } from "../core/ftsQuery";

/**
 * **The one** "list catalogue books by author or genre" — `/authors/:author`,
 * `/explore/genres/:genre`, XRPC `getAuthorBooks` and the genre branch of
 * XRPC `searchBooks` all use this rather than their own copies.
 *
 * Every sort ends on `hive_book.id` as a unique tiebreaker. Counting goes
 * against the join table alone whenever it can — it's index-only there, and
 * migration 020's triggers guarantee every join-table row has a book.
 */

export type CatalogSort = "popularity" | "relevance" | "reviews";

export type CatalogPage = {
  books: HiveBook[];
  totalBooks: number;
  totalPages: number;
  currentPage: number;
};

/** Matching-language books sort first. Nothing is filtered out. */
function languagePreference(language: string): Expression<number> {
  return sql<number>`CASE WHEN hive_book.language = ${language} THEN 0 ELSE 1 END`;
}

function finish(
  rows: HiveBook[],
  total: number | undefined,
  page: number,
  pageSize: number,
): CatalogPage {
  const totalBooks = Number(total ?? 0);
  const { totalPages, validPage } = calculatePagination(totalBooks, pageSize, page);
  return { books: rows, totalBooks, totalPages, currentPage: validPage };
}

export async function listBooksByAuthor({
  db,
  author,
  page,
  pageSize,
  sort,
  language,
}: {
  db: Database;
  author: string;
  page: number;
  pageSize: number;
  sort: CatalogSort;
  language?: string | undefined;
}): Promise<CatalogPage> {
  const [count, selected] = await Promise.all([
    db
      .selectFrom("hive_book_author")
      .select(sql<number>`COUNT(*)`.as("count"))
      .where("author", "=", author)
      .executeTakeFirst(),
    buildAuthorBookIdsQuery({
      author,
      sort,
      language,
      limit: pageSize,
      offset: pageOffset(page, pageSize),
    }).execute(db),
  ]);
  const books = await hydrateSearchResults({ db, ids: selected.rows.map(({ id }) => id) });

  return finish(books, count?.count, page, pageSize);
}

/** Shared ID-only selection for author pages and same-author recommendations. */
export function buildAuthorBookIdsQuery({
  author,
  sort = "popularity",
  language,
  excludeHiveId,
  limit,
  offset = 0,
}: {
  author: string;
  sort?: CatalogSort;
  language?: string | null | undefined;
  excludeHiveId?: HiveId;
  limit: number;
  offset?: number;
}) {
  // As with genres, the explicit covering index avoids reading descriptions and
  // metadata for every candidate (Unknown Author alone has over 32,000 books).
  const preferredLanguage = language ? sql`${languagePreference(language)} ASC, ` : sql``;
  const exclude = excludeHiveId ? sql`AND hive_book.id != ${excludeHiveId}` : sql``;
  // Relevance intentionally falls back to popularity for an author listing.
  const ordering =
    sort === "reviews"
      ? sql`hive_book.rating DESC, hive_book.ratingsCount DESC`
      : sql`hive_book.ratingsCount DESC, hive_book.rating DESC`;
  return sql<{ id: HiveId }>`
    SELECT hive_book.id
    FROM hive_book INDEXED BY idx_hive_book_stats
    JOIN hive_book_author ON hive_book.id = hive_book_author.hiveId
    WHERE hive_book_author.author = ${author} ${exclude}
    ORDER BY ${preferredLanguage}${ordering}, hive_book.id ASC
    LIMIT ${limit} OFFSET ${offset}
  `;
}

/** ID-only page selection, exported so plan tests exercise the live SQL. */
export function buildGenreBookIdsQuery({
  genre,
  sort,
  language,
  q,
  limit,
  offset,
}: {
  genre: string;
  sort: CatalogSort;
  language?: string | undefined;
  q?: string | undefined;
  limit: number;
  offset: number;
}) {
  const pattern = q ? `%${q}%` : null;
  // With no substring predicate, all referenced book columns are in migration
  // 024's small covering index. The no-ANALYZE planner otherwise chooses the
  // UNIQUE id index and reads a wide table row for every genre candidate.
  // q needs rawTitle/authors, so let that path use the normal table lookup.
  const index = pattern ? sql`` : sql`INDEXED BY idx_hive_book_stats`;
  const filter = pattern
    ? sql`AND (hive_book.rawTitle LIKE ${pattern} OR hive_book.authors LIKE ${pattern})`
    : sql``;
  const preferredLanguage = language ? sql`${languagePreference(language)} ASC, ` : sql``;
  // Lower genre rowid means earlier scrape insertion. UNIQUE (hiveId, genre)
  // guarantees one row per book; keep ASC, even when a language is preferred.
  const ordering =
    sort === "relevance"
      ? sql`hive_book_genre.rowid ASC`
      : sort === "reviews"
        ? sql`hive_book.rating DESC, hive_book.ratingsCount DESC`
        : sql`hive_book.ratingsCount DESC, hive_book.rating DESC`;

  return sql<{ id: HiveId }>`
    SELECT hive_book.id
    FROM hive_book ${index}
    JOIN hive_book_genre ON hive_book.id = hive_book_genre.hiveId
    WHERE hive_book_genre.genre = ${genre} ${filter}
    ORDER BY ${preferredLanguage}${ordering}, hive_book.id ASC
    LIMIT ${limit} OFFSET ${offset}
  `;
}

export async function listBooksByGenre({
  db,
  genre,
  page,
  offset,
  pageSize,
  sort,
  language,
  q,
}: {
  db: Database;
  genre: string;
  page: number;
  /** Raw offset for cursor-style callers such as XRPC. Takes precedence over page. */
  offset?: number | undefined;
  pageSize: number;
  sort: CatalogSort;
  language?: string | undefined;
  /** Substring filter on title/authors. */
  q?: string | undefined;
}): Promise<CatalogPage> {
  // HTML uses numbered pages while XRPC's lexicon promises a raw offset. Keep
  // both transports on this query rather than rounding an arbitrary offset down
  // to a page boundary (which repeats earlier books).
  const queryOffset = offset ?? pageOffset(page, pageSize);
  const pattern = q ? `%${q}%` : null;
  const matchesQ = (eb: {
    or: (e: Expression<SqlBool>[]) => Expression<SqlBool>;
    (lhs: "hive_book.rawTitle" | "hive_book.authors", op: "like", rhs: string): Expression<SqlBool>;
  }) =>
    eb.or([eb("hive_book.rawTitle", "like", pattern!), eb("hive_book.authors", "like", pattern!)]);

  // Without `q` the count is index-only on `hive_book_genre`. With it the
  // filter names `hive_book` columns, so the count has to join — but it must
  // match the data query's predicate exactly or the pager lies about the last
  // page.
  const countQuery = pattern
    ? db
        .selectFrom("hive_book_genre")
        .innerJoin("hive_book", "hive_book.id", "hive_book_genre.hiveId")
        .select(sql<number>`COUNT(*)`.as("count"))
        .where("hive_book_genre.genre", "=", genre)
        .where(matchesQ)
    : db
        .selectFrom("hive_book_genre")
        .select(sql<number>`COUNT(*)`.as("count"))
        .where("hive_book_genre.genre", "=", genre);

  const [count, selected] = await Promise.all([
    countQuery.executeTakeFirst(),
    buildGenreBookIdsQuery({
      genre,
      sort,
      language,
      q,
      limit: pageSize,
      offset: queryOffset,
    }).execute(db),
  ]);
  // Never sort/hydrate wide descriptions and metadata for the entire genre.
  // Language preference was applied before LIMIT, so only preserve this order.
  const books = await hydrateSearchResults({ db, ids: selected.rows.map(({ id }) => id) });

  return finish(books, count?.count, page, pageSize);
}

// A bounded probe chooses the access path, never the set of eligible matches.
const DIRECT_FTS_MATCHES = 512;

function catalogMatchRowIds(
  match: string | null,
  additionalRowIds?: RawBuilder<{ rowid: number }>,
) {
  const textMatches = sql`SELECT rowid FROM hive_book_fts WHERE hive_book_fts MATCH ${match}`;
  if (!additionalRowIds) return textMatches;
  // The result query uses IN, so overlapping matches can only make the
  // bounded probe choose the covering plan earlier.
  return match ? sql`${textMatches} UNION ALL ${additionalRowIds}` : additionalRowIds;
}

export function buildFtsBookIdsQuery(
  match: string | null,
  limit: number,
  direct = false,
  language?: string,
  offset = 0,
  additionalRowIds?: RawBuilder<{ rowid: number }>,
) {
  return sql<{ id: HiveId }>`
    SELECT b.id FROM hive_book b
    ${direct ? sql`` : language ? sql`INDEXED BY idx_hive_book_stats` : sql`INDEXED BY idx_hive_book_search_rank`}
    WHERE b.rowid IN (${catalogMatchRowIds(match, additionalRowIds)})
    ORDER BY ${language ? sql`CASE WHEN b.language = ${language} THEN 0 ELSE 1 END,` : sql``}
      b.ratingsCount DESC, b.rating DESC, b.id ASC
    LIMIT ${limit} OFFSET ${offset}
  `;
}

/** Page ranked row IDs without hydrating metadata. Additional matches are unioned before paging. */
export async function pageLocalCatalogIds({
  db,
  match,
  limit,
  offset = 0,
  language,
  additionalRowIds,
}: {
  db: Database;
  match: string | null;
  limit: number;
  offset?: number;
  language?: string | undefined;
  additionalRowIds?: RawBuilder<{ rowid: number }> | undefined;
}): Promise<HiveId[]> {
  if ((!match && !additionalRowIds) || limit <= 0) return [];
  const candidates = await sql<{ rowid: number }>`
    SELECT rowid FROM (${catalogMatchRowIds(match, additionalRowIds)})
    LIMIT ${DIRECT_FTS_MATCHES + 1}
  `.execute(db);
  if (!candidates.rows.length) return [];

  // Evaluate MATCH again: writes between the probe and selection must not
  // leave stale rowids eligible after a title change.
  const { rows } = await buildFtsBookIdsQuery(
    match,
    limit,
    candidates.rows.length <= DIRECT_FTS_MATCHES,
    language,
    offset,
    additionalRowIds,
  ).execute(db);
  return rows.map(({ id }) => id);
}

/**
 * **The one** "which books in our catalogue match this string" — uses the
 * FTS5 index rather than an open-coded `LIKE '%…%'` scan.
 *
 * Returns ids in popularity order; pair with `hydrateSearchResults` for rows.
 */
export async function searchLocalCatalog({
  db,
  q,
  limit = 20,
  exclude = [],
  language,
  additionalRowIds,
}: {
  db: Database;
  q: string;
  limit?: number;
  /** Ids already found elsewhere, so the backfill does not repeat them. */
  exclude?: HiveId[];
  /** Preference, not a filter. Apply before limiting for stable growing prefixes. */
  language?: string | undefined;
  additionalRowIds?: RawBuilder<{ rowid: number }> | undefined;
}): Promise<HiveId[]> {
  const match = isUsefulFtsQuery(q) ? ftsMatchQuery(q) : null;
  if (limit <= 0) return [];
  const ids = await pageLocalCatalogIds({
    db,
    match,
    limit: limit + exclude.length,
    language,
    additionalRowIds,
  });

  const skip = new Set(exclude);
  const out: HiveId[] = [];
  for (const id of ids) {
    if (skip.has(id)) continue;
    out.push(id);
    if (out.length >= limit) break;
  }
  return out;
}

/** Bounded discovery, not an exhaustive export of every FTS match. */
export const MAX_SEARCH_CANDIDATES = 1000;
export const MAX_SEARCH_PAGE_SIZE = 100;

/**
 * Page cached search seeds plus local FTS matches, without scraping per page.
 * Rank language before LIMIT so growing local prefixes retain stable ordering.
 * Only the final page hydrates full descriptions, metadata and covers.
 */
export async function listSearchBooks({
  db,
  q,
  seedIds,
  offset = 0,
  limit = 25,
  language,
  additionalRowIds,
}: {
  db: Database;
  q: string;
  seedIds: HiveId[];
  offset?: number;
  limit?: number;
  language?: string | undefined;
  additionalRowIds?: RawBuilder<{ rowid: number }> | undefined;
}): Promise<{ books: HiveBook[]; offset: number; hasMore: boolean }> {
  const start = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : MAX_SEARCH_CANDIDATES;
  const size = Number.isFinite(limit)
    ? Math.min(MAX_SEARCH_PAGE_SIZE, Math.max(0, Math.floor(limit)))
    : 0;
  if (start >= MAX_SEARCH_CANDIDATES || size === 0 || !q.trim()) {
    return { books: [], offset: start, hasMore: false };
  }
  const end = Math.min(start + size, MAX_SEARCH_CANDIDATES);
  const seeds = [...new Set(seedIds)].slice(0, MAX_SEARCH_CANDIDATES);
  const localIds = await searchLocalCatalog({
    db,
    q,
    limit: Math.min(end + 1, MAX_SEARCH_CANDIDATES),
    exclude: seeds,
    language,
    additionalRowIds,
  });
  const ids = [...seeds, ...localIds];
  if (!ids.length) return { books: [], offset: start, hasMore: false };

  // Ranking needs only identity and language, never the wide catalogue rows.
  const candidates = await db
    .selectFrom("hive_book")
    .select(["id", "language"])
    .where("id", "in", ids)
    .execute();
  const rank = new Map(ids.map((id, index) => [id, index]));
  candidates.sort((a, b) => {
    if (language) {
      const preference = Number(b.language === language) - Number(a.language === language);
      if (preference) return preference;
    }
    return rank.get(a.id)! - rank.get(b.id)!;
  });
  const pageIds = candidates.slice(start, end).map(({ id }) => id);
  const books = await hydrateSearchResults({ db, ids: pageIds });
  return {
    books,
    offset: start + books.length,
    hasMore: end < MAX_SEARCH_CANDIDATES && candidates.length > end,
  };
}

/**
 * Turn an ordered list of ids from `searchBooks` into rows, preserving search
 * relevance and sorting a preferred language to the front. Shared by
 * `/search` and XRPC `searchBooks` so the two can't disagree on truncation
 * order.
 */
export async function hydrateSearchResults({
  db,
  ids,
  language,
}: {
  db: Database;
  /** In relevance order. */
  ids: HiveId[];
  language?: string | undefined;
}): Promise<HiveBook[]> {
  if (!ids.length) return [];
  const rows = await db.selectFrom("hive_book").selectAll().where("id", "in", ids).execute();
  const rank = new Map(ids.map((id, i) => [id, i]));
  return rows.sort((a, b) => {
    if (language) {
      const aMatch = a.language === language ? 0 : 1;
      const bMatch = b.language === language ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
    }
    return (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0);
  });
}
