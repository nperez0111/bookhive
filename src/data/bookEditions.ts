import type { InferOutput } from "@atcute/lexicons";
import { isGenericUri } from "@atcute/lexicons/syntax";
import { sql } from "kysely";
import type {
  Identifier,
  editionResultsSchema,
  editionViewSchema,
} from "../bsky/lexicon/generated/types/community/lexicon/media/book/defs";
import { parseAuthors } from "../core/authors";
import { normalizeBookMeta } from "../core/bookMeta";
import { ftsMatchQuery } from "../core/ftsQuery";
import { coverImageUrl } from "../core/imageUrl";
import type { Database } from "../db";
import type { BookIdentifiersRow, HiveBook } from "../types";
import { normalizeIsbn, normalizeIsbn13 } from "./bookIdentifiers";
import { hydrateSearchResults, pageLocalCatalogIds } from "./catalogBooks";

const BOOKHIVE = "bookhive.buzz";
const GOODREADS = "goodreads.com";
const ISBN13 = "isbn13";
const ISBN13_PATTERN = /^97[89]\d{10}$/;

function isbnCheckDigit(prefix: string, weight: (index: number) => number, modulus: number) {
  const sum = Array.from(prefix).reduce(
    (total, digit, index) => total + Number(digit) * weight(index),
    0,
  );
  return (modulus - (sum % modulus)) % modulus;
}

function isbn13FromIsbn10(value: string) {
  if (!/^\d{9}[\dX]$/.test(value)) return undefined;
  const prefix = value.slice(0, 9);
  const check = isbnCheckDigit(prefix, (index) => 10 - index, 11);
  if (value[9] !== (check === 10 ? "X" : String(check))) return undefined;
  const base = `978${prefix}`;
  return `${base}${isbnCheckDigit(base, (index) => (index % 2 === 0 ? 1 : 3), 10)}`;
}

function isbn10FromIsbn13(value: string) {
  if (!/^978\d{10}$/.test(value)) return undefined;
  const prefix = value.slice(3, 12);
  const check = isbnCheckDigit(prefix, (index) => 10 - index, 11);
  const isbn10 = `${prefix}${check === 10 ? "X" : check}`;
  return isbn13FromIsbn10(isbn10) === value ? isbn10 : undefined;
}

function editionRowIds(identifiers: readonly Identifier[]) {
  const values = (issuer: string) => [
    ...new Set(
      identifiers.filter((identifier) => identifier.issuer === issuer).map(({ value }) => value),
    ),
  ];
  const hiveIds = values(BOOKHIVE);
  const goodreadsIds = values(GOODREADS);
  const isbn13s = values(ISBN13).filter((value) => ISBN13_PATTERN.test(value));
  const isbnColumnValues = [
    ...isbn13s,
    ...isbn13s.flatMap((value) => isbn10FromIsbn13(value) ?? []),
  ];

  // The isbn column can hold either format. Reverse the ISBN-10 projection
  // for indexed lookups without normalizing caller input.
  const queries = [];
  if (hiveIds.length) {
    queries.push(
      sql`SELECT id FROM hive_book WHERE id IN (SELECT value FROM json_each(${JSON.stringify(hiveIds)}))`,
    );
  }
  if (goodreadsIds.length) {
    queries.push(
      sql`SELECT hiveId FROM book_id_map WHERE goodreadsId IN (SELECT value FROM json_each(${JSON.stringify(goodreadsIds)}))`,
    );
  }
  if (isbn13s.length) {
    queries.push(
      sql`SELECT hiveId FROM book_id_map WHERE isbn13 IN (SELECT value FROM json_each(${JSON.stringify(isbn13s)}))`,
    );
  }
  if (isbnColumnValues.length) {
    queries.push(
      sql`SELECT hiveId FROM book_id_map WHERE isbn IN (SELECT value FROM json_each(${JSON.stringify(isbnColumnValues)}))`,
    );
  }
  if (!queries.length) return undefined;
  return sql<{ rowid: number }>`
    SELECT rowid FROM hive_book WHERE id IN (${sql.join(queries, sql` UNION ALL `)})
  `;
}

function editionView(
  book: HiveBook,
  indexed: BookIdentifiersRow | undefined,
  origin: string,
): InferOutput<typeof editionViewSchema> {
  const url = new URL(`/books/${encodeURIComponent(book.id)}`, origin).href;
  const cover = book.cover || book.thumbnail ? coverImageUrl(book.id, { origin }) : undefined;
  const identifiers: Identifier[] = [
    { issuer: BOOKHIVE, value: book.id, url: isGenericUri(url) ? url : undefined },
  ];
  if (indexed?.goodreadsId) {
    identifiers.push({ issuer: GOODREADS, value: indexed.goodreadsId });
  }
  const isbn13s = new Set<string>();
  if (indexed?.isbn13 && ISBN13_PATTERN.test(indexed.isbn13)) isbn13s.add(indexed.isbn13);
  if (indexed?.isbn) {
    const isbn13 = ISBN13_PATTERN.test(indexed.isbn)
      ? indexed.isbn
      : isbn13FromIsbn10(indexed.isbn);
    if (isbn13) isbn13s.add(isbn13);
  }
  for (const value of isbn13s) identifiers.push({ issuer: ISBN13, value });

  const meta = normalizeBookMeta(book.meta);
  return {
    title: book.title,
    identifiers,
    contributors: parseAuthors(book.authors).map((displayName) => ({ displayName, role: "A01" })),
    coverUrl: cover && isGenericUri(cover) ? cover : undefined,
    createdAt: book.createdAt,
    description: book.description ?? undefined,
    pages: meta.numPages,
    publisher: meta.publisher ? { name: meta.publisher } : undefined,
    publishedDate:
      meta.publicationYear && meta.publicationYear >= 1000 && meta.publicationYear <= 9999
        ? String(meta.publicationYear)
        : undefined,
  };
}

/** Both procedures page the same local edition views; no scraper or catalogue writes. */
export async function listBookEditions({
  db,
  origin,
  q,
  title,
  author,
  identifiers = [],
  offset = 0,
  limit = 25,
}: {
  db: Database;
  origin: string;
  q?: string | undefined;
  title?: string | undefined;
  author?: string | undefined;
  identifiers?: readonly Identifier[] | undefined;
  offset?: number | undefined;
  limit?: number | undefined;
}): Promise<InferOutput<typeof editionResultsSchema>> {
  const broad = ftsMatchQuery(q ?? "");
  const titleMatch = ftsMatchQuery(title ?? "");
  const authorMatch = ftsMatchQuery(author ?? "");
  const match =
    [
      broad,
      titleMatch && `{title rawTitle} : ${titleMatch}`,
      authorMatch && `authors : ${authorMatch}`,
    ]
      .filter(Boolean)
      .join(" AND ") || null;

  // Free-text search also accepts an ISBN; resolveEditions only takes exact pairs.
  const isbn10 = normalizeIsbn(q);
  const isbn = (isbn10 && isbn13FromIsbn10(isbn10)) || normalizeIsbn13(q);
  const hints =
    isbn && ISBN13_PATTERN.test(isbn)
      ? [...identifiers, { issuer: ISBN13, value: isbn }]
      : identifiers;
  const ids = await pageLocalCatalogIds({
    db,
    match,
    additionalRowIds: editionRowIds(hints),
    offset,
    limit: limit + 1,
  });
  const pageIds = ids.slice(0, limit);
  if (!pageIds.length) return { items: [], hasMore: false };

  const [books, rows] = await Promise.all([
    hydrateSearchResults({ db, ids: pageIds }),
    db.selectFrom("book_id_map").selectAll().where("hiveId", "in", pageIds).execute(),
  ]);
  const indexed = new Map(rows.map((row) => [row.hiveId, row]));
  const publicOrigin = new URL(origin).origin;
  const items = books.map((book) => editionView(book, indexed.get(book.id), publicOrigin));
  return { items, hasMore: items.length > 0 && ids.length > limit };
}
