import { syncHiveBookGenres } from "../db";
import { scraperDuration, activeOperations, LABEL } from "../metrics";
import type { BookIdentifiers, HiveBook } from "../types";
import { getBookDetailedInfo } from "../scrapers/moreInfo";
import type { BookUtilContext } from "../context";
import { normalizeGoodreadsId, upsertBookIdentifiers } from "../data/bookIdentifiers";
import { Semaphore, withTimeout } from "../lib/semaphore";
import { errorMessage } from "../lib/errors";
import { deferVerdict, verdictFields } from "../core/enrichVerdict";

// Bounds enrichment for every caller — the backstop against reintroducing the
// unbounded fan-out that once caused a production OOM.
const enrichmentSemaphore = new Semaphore(4, { label: "enrichment" });

/** Ceiling on a single enrichment, measured after a slot is acquired (queue
 *  time doesn't count against it). */
const ENRICH_DEADLINE_MS = 45_000;

interface BookMeta {
  publisher: string;
  publicationYear: number;
  language: string;
  format?: string | undefined;
  isbn?: string;
  isbn13?: string;
  numPages?: number;
  authorBio: string;
  secondaryAuthors: Array<{
    name: string;
    role: string;
  }>;
  ratingsDistribution: number[];
}

export async function enrichBookWithDetailedData(
  book: HiveBook,
  ctx: Pick<BookUtilContext, "db" | "addWideEventContext">,
  options?: { force?: boolean },
): Promise<void> {
  try {
    // Skip if already enriched recently (within 30 days)
    if (!options?.force && book.enrichedAt) {
      const enrichedDate = new Date(book.enrichedAt);
      const thirtyDaysAgo = new Date();
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

      if (enrichedDate > thirtyDaysAgo) {
        ctx.addWideEventContext({
          enrichment: "skipped",
          bookId: book.id,
          reason: "already_enriched_recently",
        });
        return;
      }
    }

    if (book.source !== "Goodreads" || !book.sourceUrl) {
      ctx.addWideEventContext({
        enrichment: "skipped",
        bookId: book.id,
        reason: "not_goodreads_or_no_source_url",
        source: book.source,
      });
      return;
    }

    ctx.addWideEventContext({
      enrichment: "started",
      bookId: book.id,
      sourceUrl: book.sourceUrl,
    });

    // Slot acquisition is outside the deadline — waiting for a free scraper
    // is not the book's fault.
    const release = await enrichmentSemaphore.acquireSlot();
    const work = enrich(book, ctx);
    // Hold the slot until the work actually settles: withTimeout can't cancel
    // an in-flight scrape, so releasing on the deadline would let more than
    // `limit` scrapes run at once.
    void work.catch(() => {}).finally(release);
    await withTimeout(work, ENRICH_DEADLINE_MS, `enrich book ${book.id}`);
  } catch (error) {
    ctx.addWideEventContext({
      enrichment: "error",
      bookId: book.id,
      error: errorMessage(error),
      // Our own slowness or a thrown exception is not Goodreads' verdict on this book — never spend an attempt on it.
      ...verdictFields(deferVerdict("enrich_exception")),
    });
    // Don't throw - enrichment failures shouldn't break the app
  }
}

/** The actual scrape + write. Runs inside the semaphore and the deadline. */
async function enrich(
  book: HiveBook,
  ctx: Pick<BookUtilContext, "db" | "addWideEventContext">,
): Promise<void> {
  if (!book.sourceUrl) return;

  const endEnrich = scraperDuration.startTimer(LABEL.scraper.enrich);
  activeOperations.inc(LABEL.op.scrape);
  let detailedData: Awaited<ReturnType<typeof getBookDetailedInfo>>;
  try {
    detailedData = await getBookDetailedInfo(book.sourceUrl, ctx.addWideEventContext);
  } finally {
    endEnrich();
    activeOperations.dec(LABEL.op.scrape);
  }

  if (!detailedData) {
    ctx.addWideEventContext({
      enrichment: "failed",
      bookId: book.id,
      reason: "fetch_detailed_data_failed",
      sourceUrl: book.sourceUrl,
    });
    return;
  }

  const genres =
    detailedData.book.genres.length > 0 ? JSON.stringify(detailedData.book.genres) : null;

  const series = detailedData.book.series
    ? JSON.stringify({
        title: detailedData.book.series.title,
        position: detailedData.book.series.position,
        webUrl: detailedData.book.series.webUrl,
      })
    : null;

  const meta: BookMeta = {
    publisher: detailedData.book.details.publisher || "",
    publicationYear: detailedData.book.details.publicationYear || 0,
    language: detailedData.book.details.language || "",
    format: detailedData.book.details.format,
    isbn: detailedData.book.details.isbn,
    isbn13: detailedData.book.details.isbn13,
    authorBio: detailedData.book.primaryAuthor.description || "",
    secondaryAuthors: detailedData.book.secondaryContributors || [],
    ratingsDistribution: detailedData.work.ratingsDistribution || [],
    numPages: detailedData.book.details.numPages,
  };

  // Only use valid (numeric) Goodreads IDs; reject Amazon/Kindle identifiers like kca://book/amzn1.
  const existingIdentifiers: BookIdentifiers = book.identifiers ? JSON.parse(book.identifiers) : {};
  const validGoodreadsId =
    normalizeGoodreadsId(book.sourceId) ||
    normalizeGoodreadsId(detailedData.book.id) ||
    (existingIdentifiers.goodreadsId
      ? normalizeGoodreadsId(existingIdentifiers.goodreadsId)
      : null);
  const updatedIdentifiers: BookIdentifiers = {
    ...existingIdentifiers,
    hiveId: book.id,
    goodreadsId: validGoodreadsId ?? undefined,
    isbn10: detailedData.book.details.isbn || existingIdentifiers.isbn10,
    isbn13: detailedData.book.details.isbn13 || existingIdentifiers.isbn13,
  };

  const serializedMeta = JSON.stringify(meta);
  const language = meta.language || null;
  await ctx.db
    .updateTable("hive_book")
    .set({
      series,
      meta: serializedMeta,
      language,
      identifiers: JSON.stringify(updatedIdentifiers),
      description: detailedData.book.description || book.description,
      rating: Math.round(detailedData.work.averageRating * 1000), // hive_book.rating is stored ×1000
      ratingsCount: detailedData.work.ratingsCount,
      enrichedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })
    .where("id", "=", book.id)
    .execute();

  await syncHiveBookGenres(ctx.db, book.id, genres);

  // Prefer the numeric sourceId from the search API over the kca:// ID from the page scrape.
  const enrichedSourceId = normalizeGoodreadsId(detailedData.book.id)
    ? detailedData.book.id
    : book.sourceId;

  await upsertBookIdentifiers(ctx.db, {
    ...book,
    sourceId: enrichedSourceId,
    meta: serializedMeta,
  });

  ctx.addWideEventContext({
    enrichment: "completed",
    bookId: book.id,
    genres_count: detailedData.book.genres.length,
    has_series: !!detailedData.book.series,
    has_author_bio: !!detailedData.book.primaryAuthor.description,
  });
}
