import type { InferOutput } from "@atcute/lexicons";
import { isGenericUri, isLanguageCode } from "@atcute/lexicons/syntax";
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
import type { BookIdentifiersRow, HiveBook, HiveId } from "../types";
import { normalizeIsbn, normalizeIsbn13 } from "./bookIdentifiers";
import { hydrateSearchResults, listSearchBooks, pageLocalCatalogIds } from "./catalogBooks";

const BOOKHIVE = "bookhive.buzz";
const GOODREADS = "goodreads.com";
const ISBN13 = "isbn13";
const ISBN13_PATTERN = /^97[89]\d{10}$/;

// Goodreads stores language names rather than tags. Keep script-specific labels
// distinct, and omit unrecognized names instead of sending them as language codes.
const LANGUAGE_TAGS = new Map([
  ["arabic", "ar"],
  ["bengali", "bn"],
  ["chinese", "zh"],
  ["chinese simplified", "zh-Hans"],
  ["chinese traditional", "zh-Hant"],
  ["czech", "cs"],
  ["danish", "da"],
  ["dutch", "nl"],
  ["english", "en"],
  ["finnish", "fi"],
  ["french", "fr"],
  ["german", "de"],
  ["greek", "el"],
  ["hebrew", "he"],
  ["hindi", "hi"],
  ["hungarian", "hu"],
  ["indonesian", "id"],
  ["italian", "it"],
  ["japanese", "ja"],
  ["korean", "ko"],
  ["norwegian", "no"],
  ["persian", "fa"],
  ["polish", "pl"],
  ["portuguese", "pt"],
  ["romanian", "ro"],
  ["russian", "ru"],
  ["spanish", "es"],
  ["swedish", "sv"],
  ["thai", "th"],
  ["turkish", "tr"],
  ["ukrainian", "uk"],
  ["vietnamese", "vi"],
]);

const EDITION_FORMATS = new Map([
  ["hardcover", "physical"],
  ["paperback", "physical"],
  ["trade paperback", "physical"],
  ["mass market paperback", "physical"],
  ["ebook", "ebook"],
  ["kindle edition", "ebook"],
  ["audiobook", "audio"],
  ["audible audio", "audio"],
  ["audio cd", "audio"],
]);

function editionLanguage(value: string | null | undefined) {
  const language = value?.trim();
  if (!language) return undefined;
  return (
    LANGUAGE_TAGS.get(language.toLowerCase()) ??
    (/^[a-z]{2,3}(?:-|$)/i.test(language) && isLanguageCode(language) ? language : undefined)
  );
}

function editionSeries(value: string | null) {
  if (!value) return undefined;
  let series: { title?: unknown; position?: unknown } | null;
  try {
    series = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (typeof series?.title !== "string") return undefined;
  const name = series.title.trim();
  if (!name) return undefined;
  const position =
    typeof series.position === "string" || typeof series.position === "number"
      ? String(series.position).trim()
      : "";
  const numeric = /^\d+(?:\.\d+)?$/.test(position);
  return {
    name,
    position: numeric ? position : undefined,
    display: numeric ? undefined : position || undefined,
  };
}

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
  const goodreadsId = indexed?.goodreadsId;
  if (goodreadsId) {
    identifiers.push({
      issuer: GOODREADS,
      value: goodreadsId,
      url: /^\d+$/.test(goodreadsId)
        ? `https://www.goodreads.com/book/show/${goodreadsId}`
        : undefined,
    });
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
  const authors = new Set(parseAuthors(book.authors));
  for (const author of meta.secondaryAuthors ?? []) {
    if (!author.role || author.role === "Author") authors.add(author.name);
  }
  return {
    title: book.title,
    identifiers,
    contributors: Array.from(authors, (displayName) => ({ displayName, role: "A01" })),
    coverUrl: cover && isGenericUri(cover) ? cover : undefined,
    createdAt: book.createdAt,
    description: book.description ?? undefined,
    language: editionLanguage(book.language) ?? editionLanguage(meta.language),
    series: editionSeries(book.series),
    format: meta.format ? EDITION_FORMATS.get(meta.format.toLowerCase()) : undefined,
    pages: meta.numPages,
    publisher: meta.publisher ? { name: meta.publisher } : undefined,
    publishedDate:
      meta.publicationYear && meta.publicationYear >= 1000 && meta.publicationYear <= 9999
        ? String(meta.publicationYear)
        : undefined,
  };
}

/** Project either ranked search results or local structured matches into edition views. */
export async function listBookEditions({
  db,
  origin,
  q,
  seedIds,
  title,
  author,
  identifiers = [],
  offset = 0,
  limit = 25,
}: {
  db: Database;
  origin: string;
  q?: string | undefined;
  seedIds?: HiveId[] | undefined;
  title?: string | undefined;
  author?: string | undefined;
  identifiers?: readonly Identifier[] | undefined;
  offset?: number | undefined;
  limit?: number | undefined;
}): Promise<InferOutput<typeof editionResultsSchema>> {
  // Free-text search also accepts an ISBN; resolveEditions only takes exact pairs.
  const isbn10 = normalizeIsbn(q);
  const isbn = (isbn10 && isbn13FromIsbn10(isbn10)) || normalizeIsbn13(q);
  const hints =
    isbn && ISBN13_PATTERN.test(isbn)
      ? [...identifiers, { issuer: ISBN13, value: isbn }]
      : identifiers;
  const additionalRowIds = editionRowIds(hints);
  let books: HiveBook[];
  let hasMore: boolean;
  if (q && seedIds) {
    ({ books, hasMore } = await listSearchBooks({
      db,
      q,
      seedIds,
      additionalRowIds,
      offset,
      limit,
    }));
  } else {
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
    const ids = await pageLocalCatalogIds({
      db,
      match,
      additionalRowIds,
      offset,
      limit: limit + 1,
    });
    books = await hydrateSearchResults({ db, ids: ids.slice(0, limit) });
    hasMore = ids.length > limit;
  }
  if (!books.length) return { items: [], hasMore: false };

  const rows = await db
    .selectFrom("book_id_map")
    .selectAll()
    .where(
      "hiveId",
      "in",
      books.map(({ id }) => id),
    )
    .execute();
  const indexed = new Map(rows.map((row) => [row.hiveId, row]));
  const publicOrigin = new URL(origin).origin;
  const items = books.map((book) => editionView(book, indexed.get(book.id), publicOrigin));
  return { items, hasMore };
}
