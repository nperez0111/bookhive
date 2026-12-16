import { BOOK_STATUS, type BookStatus } from "../constants";
import type { BookIdentifiers } from "../types";
import type { Book as BookRecord } from "../bsky/lexicon";
import { displayRatingToStars } from "./rating";
import type { GoodreadsBook, StorygraphBook, HardcoverBook } from "./csv";
import { normalizeGoodreadsId } from "../data/bookIdentifiers";

export function normalizeStr(s: string): string {
  return s?.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

export function mapGoodreadsStatus(
  book: Pick<GoodreadsBook, "dateRead" | "exclusiveShelf">,
): BookStatus {
  switch (book.exclusiveShelf?.toLowerCase()) {
    case "read":
      return BOOK_STATUS.FINISHED;
    case "currently-reading":
      return BOOK_STATUS.READING;
    case "to-read":
      return BOOK_STATUS.WANTTOREAD;
    case "did-not-finish":
      return BOOK_STATUS.ABANDONED;
    default:
      return book.dateRead ? BOOK_STATUS.FINISHED : BOOK_STATUS.WANTTOREAD;
  }
}

export function mapStorygraphStatus(book: Pick<StorygraphBook, "readStatus">): BookStatus {
  switch (book.readStatus?.toLowerCase()) {
    case "read":
      return BOOK_STATUS.FINISHED;
    case "currently-reading":
      return BOOK_STATUS.READING;
    default:
      return BOOK_STATUS.WANTTOREAD;
  }
}

/** Goodreads and StoryGraph both rate 1–5; `user_book.stars` is 1–10. */
export function normalizeGoodreadsRating(myRating: number): number | undefined {
  return myRating ? displayRatingToStars(myRating) : undefined;
}

export type ReadingRepair = { status: BookStatus; finishedAt: string | null };

/** Only the four fields a Goodreads export can explicitly replace. */
export type GoodreadsReplacement = ReadingRepair & { stars: number | null; review: string | null };

export function goodreadsReplacement(book: GoodreadsBook): GoodreadsReplacement | undefined {
  if (
    !["read", "currently-reading", "to-read", "did-not-finish"].includes(book.exclusiveShelf) ||
    !Number.isFinite(book.myRating) ||
    book.myRating < 0 ||
    book.myRating > 5 ||
    (book.myRating > 0 && !normalizeGoodreadsRating(book.myRating)) ||
    typeof book.myReview !== "string" ||
    (book.dateRead !== null && !Number.isFinite(book.dateRead?.getTime()))
  )
    return;
  const status = mapGoodreadsStatus(book);
  return {
    status,
    finishedAt:
      status === BOOK_STATUS.FINISHED && book.dateRead ? book.dateRead.toISOString() : null,
    stars: normalizeGoodreadsRating(book.myRating) ?? null,
    review: book.myReview.trim() ? book.myReview : null,
  };
}

/** Before 2f9e2e2, Date Added became Date Read. Target only the observed
 * Central European midnight signature, not arbitrary same-day completions. */
export function legacyImportMinute(record: BookRecord.Record): string | undefined {
  if (
    record.status === BOOK_STATUS.FINISHED &&
    record.owned &&
    record.identifiers?.goodreadsId &&
    record.createdAt.startsWith("2026-") &&
    Date.parse(record.createdAt) < Date.parse("2026-06-17T20:23:38Z") &&
    record.finishedAt &&
    /T2[23]:00:00\.000Z$/.test(record.finishedAt)
  ) {
    return record.createdAt.slice(0, 16);
  }
  return;
}

export function legacyGoodreadsRepair(
  book: GoodreadsBook,
  record: BookRecord.Record,
): ReadingRepair | undefined {
  if (
    !/^\d+$/.test(book.bookId) ||
    record.identifiers?.goodreadsId !== book.bookId ||
    !legacyImportMinute(record) ||
    !record.finishedAt ||
    book.ownedCopies !== 0 ||
    record.startedAt ||
    record.bookProgress ||
    record.previousReads?.length ||
    !Number.isFinite(book.myRating) ||
    record.stars !== normalizeGoodreadsRating(book.myRating) ||
    !book.dateAdded
  ) {
    return;
  }

  // CSV dates are parsed in the worker's local time; compare calendar days
  // independently of the timezone the worker is running in today.
  const added = Date.UTC(
    book.dateAdded.getFullYear(),
    book.dateAdded.getMonth(),
    book.dateAdded.getDate(),
  );
  const offset = added - Date.parse(record.finishedAt);
  if (offset !== 3_600_000 && offset !== 7_200_000) return;
  if (book.exclusiveShelf === "to-read" && book.readCount === 0 && book.dateRead === null) {
    return { status: BOOK_STATUS.WANTTOREAD, finishedAt: null };
  }
  if (
    book.exclusiveShelf === "read" &&
    book.readCount === 1 &&
    book.dateRead &&
    book.dateRead.getTime() !== book.dateAdded.getTime() &&
    book.dateRead.getTime() < Date.parse(record.createdAt)
  ) {
    return { status: BOOK_STATUS.FINISHED, finishedAt: book.dateRead.toISOString() };
  }
  return;
}

export function normalizeStorygraphRating(starRating: number): number | undefined {
  return starRating ? displayRatingToStars(starRating) : undefined;
}

export function mergeGoodreadsIdentifiers(params: {
  bookId: string;
  isbn: string;
  isbn13: string;
  existingIdentifiers: BookIdentifiers;
  hiveBookId: string;
}): { identifiers: BookIdentifiers; changed: boolean } {
  const { bookId, isbn, isbn13, existingIdentifiers, hiveBookId } = params;
  const validGoodreadsId =
    normalizeGoodreadsId(bookId) ||
    (existingIdentifiers.goodreadsId
      ? normalizeGoodreadsId(existingIdentifiers.goodreadsId)
      : null);
  const newIdentifiers: BookIdentifiers = {
    ...existingIdentifiers,
    hiveId: hiveBookId,
    goodreadsId: validGoodreadsId ?? undefined,
    isbn10: isbn || existingIdentifiers.isbn10,
    isbn13: isbn13 || existingIdentifiers.isbn13,
  };
  const changed =
    newIdentifiers.goodreadsId !== existingIdentifiers.goodreadsId ||
    newIdentifiers.isbn10 !== existingIdentifiers.isbn10 ||
    newIdentifiers.isbn13 !== existingIdentifiers.isbn13 ||
    !existingIdentifiers.hiveId;
  return { identifiers: newIdentifiers, changed };
}

export function mergeStorygraphIdentifiers(params: {
  isbn: string;
  existingIdentifiers: BookIdentifiers;
  hiveBookId: string;
}): { identifiers: BookIdentifiers; changed: boolean } {
  const { isbn, existingIdentifiers, hiveBookId } = params;
  if (!isbn) {
    return { identifiers: existingIdentifiers, changed: false };
  }
  const cleanIsbn = isbn.replace(/[-\s]/g, "");
  const newIdentifiers: BookIdentifiers = {
    ...existingIdentifiers,
    hiveId: hiveBookId,
    ...(cleanIsbn.length === 13
      ? { isbn13: cleanIsbn }
      : cleanIsbn.length === 10
        ? { isbn10: cleanIsbn }
        : {}),
  };
  const changed =
    newIdentifiers.isbn10 !== existingIdentifiers.isbn10 ||
    newIdentifiers.isbn13 !== existingIdentifiers.isbn13 ||
    !existingIdentifiers.hiveId;
  return { identifiers: newIdentifiers, changed };
}

export function mergeHardcoverIdentifiers(params: {
  book: HardcoverBook;
  existingIdentifiers: BookIdentifiers;
  hiveBookId: string;
}): { identifiers: BookIdentifiers; changed: boolean } {
  const { book, existingIdentifiers, hiveBookId } = params;
  const { isbn10, isbn13 } = book;
  const newIdentifiers: BookIdentifiers = {
    ...existingIdentifiers,
    hiveId: hiveBookId,
    ...(isbn10.length === 10 ? { isbn10 } : {}),
    ...(isbn13.length === 13 ? { isbn13 } : {}),
  };
  const changed =
    newIdentifiers.isbn10 !== existingIdentifiers.isbn10 ||
    newIdentifiers.isbn13 !== existingIdentifiers.isbn13 ||
    !existingIdentifiers.hiveId;
  return { identifiers: newIdentifiers, changed };
}

type HiveBookInfo = { id: string; title: string; cover: string | null };

export function buildGoodreadsBookRecord(params: {
  book: GoodreadsBook;
  hiveBook: HiveBookInfo;
  existingHiveIds: Set<string>;
}) {
  const { book, hiveBook, existingHiveIds } = params;
  const status = mapGoodreadsStatus(book);
  return {
    authors: book.author,
    title: hiveBook.title,
    status,
    hiveId: hiveBook.id,
    coverImage: hiveBook.cover ?? undefined,
    finishedAt:
      status === BOOK_STATUS.FINISHED && book.dateRead && Number.isFinite(book.dateRead.getTime())
        ? book.dateRead.toISOString()
        : undefined,
    stars: normalizeGoodreadsRating(book.myRating),
    review: book.myReview || undefined,
    // Interactive adds default to owned. A Goodreads shelf isn't proof of ownership.
    owned: book.ownedCopies > 0,
    alreadyExists: existingHiveIds.has(hiveBook.id),
  };
}

export function buildStorygraphBookRecord(params: {
  book: StorygraphBook;
  hiveBook: HiveBookInfo;
  existingHiveIds: Set<string>;
}) {
  const { book, hiveBook, existingHiveIds } = params;
  const status = mapStorygraphStatus(book);
  return {
    authors: book.authors,
    title: hiveBook.title,
    status,
    hiveId: hiveBook.id,
    coverImage: hiveBook.cover ?? undefined,
    finishedAt:
      status === BOOK_STATUS.FINISHED ? (book.lastDateRead?.toISOString() ?? undefined) : undefined,
    stars: normalizeStorygraphRating(book.starRating),
    review: book.review || undefined,
    owned: book.owned ? true : undefined,
    alreadyExists: existingHiveIds.has(hiveBook.id),
  };
}

export function buildHardcoverBookRecord(params: {
  book: HardcoverBook;
  hiveBook: HiveBookInfo;
  existingHiveIds: Set<string>;
}) {
  const { book, hiveBook, existingHiveIds } = params;
  return {
    title: hiveBook.title,
    authors: book.author,
    status: book.status,
    hiveId: hiveBook.id,
    coverImage: hiveBook.cover ?? undefined,
    finishedAt:
      book.status === BOOK_STATUS.FINISHED
        ? (book.dateFinished?.toISOString() ?? undefined)
        : undefined,
    stars: book.rating,
    review: book.review,
    owned: book.owned,
    alreadyExists: existingHiveIds.has(hiveBook.id),
  };
}

export function deduplicateUnmatched<T>(
  unmatchedBooks: Array<{ book: T; reason: string }>,
  getTitle: (book: T) => string,
  getAuthor: (book: T) => string,
): Array<{ title: string; author: string }> {
  return Array.from(
    new Map(
      unmatchedBooks.map((b) => [
        `${normalizeStr(getTitle(b.book))}::${normalizeStr(getAuthor(b.book))}`,
        { title: getTitle(b.book), author: getAuthor(b.book) },
      ]),
    ).values(),
  );
}

/**
 * Deduplicates unmatched books and returns aligned failedBooks + failedBookDetails arrays.
 * The client zips these by index, so they must have the same length and order.
 */
export function deduplicateUnmatchedWithDetails<T, D>(
  unmatchedBooks: Array<{ book: T; reason: string }>,
  getTitle: (book: T) => string,
  getAuthor: (book: T) => string,
  toDetails: (entry: { book: T; reason: string }) => D,
): { failedBooks: Array<{ title: string; author: string }>; failedBookDetails: D[] } {
  const bookMap = new Map<string, { title: string; author: string }>();
  const detailsMap = new Map<string, D>();
  for (const entry of unmatchedBooks) {
    const key = `${normalizeStr(getTitle(entry.book))}::${normalizeStr(getAuthor(entry.book))}`;
    bookMap.set(key, { title: getTitle(entry.book), author: getAuthor(entry.book) });
    detailsMap.set(key, toDetails(entry));
  }
  return {
    failedBooks: Array.from(bookMap.values()),
    failedBookDetails: Array.from(detailsMap.values()),
  };
}
