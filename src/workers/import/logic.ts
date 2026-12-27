/**
 * Import processing logic — runs in a Bun Worker thread.
 *
 * Design: bounded concurrent lookups and repairs, CSV-ordered results,
 * flush PDS writes every BATCH_SIZE. Every step emits
 * SSE progress so the user always sees what's happening.
 */
import type { SessionClient } from "../../auth/client";
import { type BookIdentifiers, type HiveId } from "../../types";
import { Book as BookRecord } from "../../bsky/lexicon";
import {
  csvHeaderProblem,
  getGoodreadsCsvParser,
  getStorygraphCsvParser,
  getHardcoverCsvParser,
  type GoodreadsBook,
  type StorygraphBook,
  type HardcoverBook,
} from "../../core/csv";
import { updateBookRecords, updateBookRecord } from "../../services/getBook";
import { UnconfirmedBookBatch } from "../../services/bookRecordWrite";
import {
  repairImportBook,
  getImportBookRecords,
  legacyImportCandidates,
} from "../../services/importBookRecords";
import {
  normalizeStr,
  mapGoodreadsStatus,
  legacyGoodreadsRepair,
  goodreadsReplacement,
  type GoodreadsReplacement,
  type ReadingRepair,
  mapStorygraphStatus,
  mergeGoodreadsIdentifiers,
  mergeStorygraphIdentifiers,
  mergeHardcoverIdentifiers,
  buildGoodreadsBookRecord,
  buildStorygraphBookRecord,
  buildHardcoverBookRecord,
  deduplicateUnmatchedWithDetails,
  normalizeGoodreadsRating,
  normalizeStorygraphRating,
} from "../../core/importBook";
import { normalizeIsbn, normalizeIsbn13 } from "../../data/bookIdentifiers";
// Worker threads get isolated metric registries, so metrics here won't appear
// at the main /metrics endpoint — the main thread tracks import duration and
// active operations; per-book counts travel via SSE events instead.
import { searchBooks } from "../../services/searchBooks";
import type { ImportContext } from "./types";
import { errorMessage } from "../../lib/errors";
import { Semaphore } from "../../lib/semaphore";

/** Serialize an SSE payload with an auto-stamped ISO timestamp. */
function sseJSON(payload: Record<string, unknown>): string {
  return JSON.stringify({ ...payload, ts: new Date().toISOString() });
}

const BATCH_SIZE = 10;
const SEARCH_CONCURRENCY = 3;
const REPAIR_CONCURRENCY = 3;

/** Small views over the transferred input: no Blob copy or whole parsed-row array. */
function csvRows<T>(csvData: ArrayBuffer, parser: () => TransformStream<Uint8Array, T>) {
  const bytes = new Uint8Array(csvData);
  let offset = 0;
  return new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (offset >= bytes.length) {
          controller.close();
          return;
        }
        const end = Math.min(offset + 16 * 1024, bytes.length);
        controller.enqueue(bytes.subarray(offset, end));
        offset = end;
      },
    },
    { highWaterMark: 0 },
  ).pipeThrough(parser());
}

type BookUpdate = Partial<BookRecord.Record> & {
  coverImage?: string;
  alreadyExists?: boolean;
  reviewBackfilled?: boolean;
  readingRepaired?: boolean;
  readingRepair?: ReadingRepair;
  replacement?: GoodreadsReplacement;
  updatedFromGoodreads?: boolean;
  edition?: string;
};

type RepairResults = {
  updated: number;
  reviews: number;
  readings: number;
  failures: Map<
    string,
    {
      hiveId: string;
      title: string;
      author: string;
      reason: string;
      rowNumber?: number;
      canMatch?: boolean;
      review?: string;
      reviewCid?: string;
      targetTitle?: string;
      targetAuthors?: string;
      edition?: string;
    }
  >;
};

// Inspect the reader's responses before the write helpers translate XRPC errors.
// Share the stop signal across concurrent repairs, including queued requests.
function importSession(client: SessionClient) {
  let limited = false;
  let retryAt: number | undefined;
  const checkLimit = () => {
    if (limited) throw new Error("Import rate limited");
  };
  const request =
    (method: "get" | "post"): SessionClient["get"] =>
    async (name, opts) => {
      checkLimit();
      const response = await client[method](name, opts);
      if (!response.ok) {
        // SessionClient narrows away the transport metadata returned by @atcute/client.
        const { status, headers } = response as typeof response & {
          status?: number;
          headers?: Headers;
        };
        if (status === 429 || response.data.error === "RateLimitExceeded") {
          limited = true;
          const retry = headers?.get("retry-after")?.trim();
          const now = Date.now();
          const at = retry
            ? /^\d+$/.test(retry)
              ? now + Number(retry) * 1000
              : Date.parse(retry)
            : Number(headers?.get("ratelimit-reset")) * 1000;
          if (at > now && Number.isFinite(new Date(at).getTime()))
            retryAt = Math.max(at, retryAt ?? 0);
          checkLimit();
        }
      }
      return response;
    };
  return {
    did: client.did,
    get: request("get"),
    post: request("post"),
    checkLimit,
    get limited() {
      return limited;
    },
    get retryAt() {
      return retryAt;
    },
  };
}

/** Flush a batch of matched books to the user's PDS. */
async function flushBatch<TBook>({
  batch,
  ctx,
  agent,
  bookRecords,
  repairs,
  onSSE,
  id,
  matchedBooks,
  uploadedBooks,
  unmatchedBooks,
  totalBooks,
  batchRows,
}: {
  batch: Map<HiveId, BookUpdate>;
  ctx: ImportContext;
  agent: ReturnType<typeof importSession>;
  bookRecords: Awaited<ReturnType<typeof getImportBookRecords>>;
  repairs: RepairResults | undefined;
  onSSE: (data: string) => void | Promise<void>;
  id: { value: number };
  matchedBooks: { value: number };
  uploadedBooks: { value: number };
  unmatchedBooks: Array<{ book: TBook; reason: string }>;
  totalBooks: number;
  batchRows: Map<HiveId, TBook>;
}): Promise<void> {
  if (batch.size === 0) return;

  await onSSE(
    sseJSON({
      event: "batch-save",
      stage: "uploading",
      stageProgress: {
        current: matchedBooks.value,
        total: totalBooks,
        message: `Saving ${batch.size} books to your library…`,
      },
      id: id.value++,
    }),
  );

  const confirmed = new Set<HiveId>();
  const rememberCreate = (hiveId: HiveId, uri: string, cid: string, value: BookRecord.Record) => {
    if (!uri || !cid || value.hiveId !== hiveId) throw new Error("Missing import confirmation");
    bookRecords.books.set(uri.slice(uri.lastIndexOf("/") + 1), value);
    bookRecords.byHiveId.set(value.hiveId, { uri, cid, value });
    const edition = value.identifiers?.goodreadsId;
    if (edition) bookRecords.byGoodreadsId.set(edition, hiveId);
    confirmed.add(hiveId);
  };
  const creates = new Map<HiveId, BookUpdate>();
  // Each key occurs once per batch. Keep the CID check per record; emit results
  // in input order only after all of these independent writes have settled.
  const slots = new Semaphore(REPAIR_CONCURRENCY);
  const save = async ([hiveId, book]: [HiveId, BookUpdate]) => {
    const existing = bookRecords.byHiveId.get(hiveId);
    if (!existing) {
      creates.set(hiveId, book);
      return;
    }
    let reviewBackfilled = false;
    let readingRepaired = false;
    let updatedFromGoodreads = false;
    if (repairs && (book.replacement || book.review?.trim() || book.readingRepair)) {
      const failure = { hiveId, title: existing.value.title, author: existing.value.authors };
      try {
        const outcome = await slots.run(() =>
          repairImportBook(ctx, agent, existing, {
            review: book.review,
            reading: book.readingRepair,
            edition: book.edition,
            replacement: book.replacement,
          }),
        );
        if (outcome === "invalid") {
          repairs.failures.set(hiveId, {
            ...failure,
            reason: book.replacement || book.readingRepair ? "repair_error" : "review_invalid",
          });
          return;
        }
        if (outcome) {
          updatedFromGoodreads = !!book.replacement;
          if (updatedFromGoodreads) repairs.updated++;
          reviewBackfilled = outcome.reviewBackfilled;
          readingRepaired = outcome.readingRepaired;
          if (reviewBackfilled) repairs.reviews++;
          if (readingRepaired) repairs.readings++;
        }
        if (outcome || existing.value.review?.trim()) repairs.failures.delete(hiveId);
      } catch (error) {
        if (agent.limited) return;
        ctx.addWideEventContext({ import_repair: "failed", error: errorMessage(error), hiveId });
        repairs.failures.set(hiveId, {
          ...failure,
          reason: book.replacement || book.readingRepair ? "repair_error" : "review_error",
        });
        return;
      }
    }
    batch.set(hiveId, {
      ...existing.value,
      coverImage: book.coverImage,
      alreadyExists: true,
      reviewBackfilled,
      readingRepaired,
      updatedFromGoodreads,
    });
    confirmed.add(hiveId);
  };
  await Promise.all([...batch].map(save));
  agent.checkLimit();
  try {
    if (creates.size) {
      await updateBookRecords({
        ctx,
        agent,
        updates: creates,
        bookRecords: Promise.resolve(bookRecords),
        onConfirmed: rememberCreate,
        skipAutoDate: true,
      });
    }
  } catch (error) {
    agent.checkLimit();
    if (error instanceof UnconfirmedBookBatch) throw error;
    ctx.addWideEventContext({
      import_batch_update: "failed",
      error: errorMessage(error),
      book_count: creates.size,
    });
    let individualSuccesses = 0;
    let individualFailures = 0;
    for (const [hiveId, bookUpdate] of creates) {
      if (confirmed.has(hiveId)) continue;
      try {
        const { book, userBook } = await updateBookRecord({
          ctx,
          agent,
          hiveId,
          updates: bookUpdate,
          skipAutoDate: true,
          createOnly: true,
        });
        rememberCreate(hiveId, userBook.uri, userBook.cid, book);
        individualSuccesses++;
      } catch (individualError) {
        agent.checkLimit();
        individualFailures++;
        ctx.addWideEventContext({
          import_individual_book: "failed",
          error: errorMessage(individualError),
          hiveId,
        });
        unmatchedBooks.push({ book: batchRows.get(hiveId)!, reason: "update_error" });
      }
    }
    if (individualFailures > 0) {
      await onSSE(
        sseJSON({
          event: "import-error",
          stage: "uploading",
          stageProgress: {
            current: matchedBooks.value,
            total: totalBooks,
            message: `Individual save completed: ${individualSuccesses} succeeded, ${individualFailures} failed`,
          },
          error: `Individual save: ${individualSuccesses} succeeded, ${individualFailures} failed`,
          id: id.value++,
        }),
      );
    }
  }

  // Emit per-book upload events after the PDS write confirms
  const startProcessed = matchedBooks.value;
  let idx = 0;
  for (const [hiveId, book] of batch.entries()) {
    const processed = startProcessed + ++idx;
    if (!confirmed.has(hiveId)) continue;
    const alreadyExists = !!(book as { alreadyExists?: boolean })["alreadyExists"];
    if (!alreadyExists) {
      uploadedBooks.value++;
    }
    await onSSE(
      sseJSON({
        title: book?.["title"],
        author: book?.["authors"],
        uploaded: 1,
        processed,
        failed: unmatchedBooks.length + (repairs?.failures.size ?? 0),
        total: totalBooks,
        event: "book-upload",
        stage: "uploading",
        stageProgress: {
          current: processed,
          total: totalBooks,
          message: `Uploading books to your library (${processed}/${totalBooks})`,
        },
        book: book
          ? {
              hiveId: book["hiveId"],
              title: book["title"],
              authors: book["authors"],
              coverImage: book["coverImage"],
              status: book["status"],
              finishedAt: book["finishedAt"],
              stars: book["stars"],
              review: book["review"],
              alreadyExists: book["alreadyExists"],
              reviewBackfilled: book.reviewBackfilled,
              readingRepaired: book.readingRepaired,
              updatedFromGoodreads: book.updatedFromGoodreads,
            }
          : undefined,
        id: id.value++,
      }),
    );
  }
  matchedBooks.value += batch.size;
}

// ─── Goodreads ───────────────────────────────────────────────────────────────

// ─── The one import pipeline ─────────────────────────────────────────────────

/**
 * Everything a CSV source has to supply. The three importers below are
 * descriptors over this one loop rather than near-identical copies — the
 * three had already drifted (differing rating math, ISBN cleanup, and array
 * conversion) before being unified.
 */
type CsvImportSource<TBook> = {
  /** Wire label, used in wide events. */
  name: string;
  requiredHeaders: string[];
  parser: () => TransformStream<Uint8Array, TBook>;
  title: (book: TBook) => string;
  /** The author string as stored in `hive_book.authors` for this source. */
  author: (book: TBook) => string;
  goodreadsId?: (book: TBook) => string;
  readingRepair?: (book: TBook, record: BookRecord.Record) => ReadingRepair | undefined;
  replacement?: (book: TBook) => GoodreadsReplacement | undefined;
  mergeIdentifiers: (
    book: TBook,
    existingIdentifiers: BookIdentifiers,
    hiveBookId: string,
  ) => { identifiers: BookIdentifiers; changed: boolean };
  buildRecord: (args: {
    book: TBook;
    hiveBook: { id: string; title: string; cover: string | null };
    existingHiveIds: Set<string>;
  }) => BookUpdate;
  /** The per-book payload the client renders in the "couldn't match these" table. */
  toDetails: (entry: { book: TBook; reason: string }) => Record<string, unknown>;
};

type CsvImportOptions<TBook> = {
  csvData: ArrayBuffer;
  ctx: ImportContext;
  agent: SessionClient;
  onSSE: (data: string) => void | Promise<void>;
  source: CsvImportSource<TBook>;
};

async function processCsvImport<TBook>(options: CsvImportOptions<TBook>): Promise<void> {
  const agent = importSession(options.agent);
  try {
    await runCsvImport(options, agent);
  } catch (error) {
    if (!agent.limited) throw error;
    options.ctx.addWideEventContext({ import_rate_limited: true });
    await options.onSSE(
      sseJSON({
        event: "import-error",
        stage: "error",
        code: "rate_limited",
        retryAt: agent.retryAt,
        error:
          "Your account reached a temporary limit. Upload the same file again later to finish.",
      }),
    );
  }
}

async function runCsvImport<TBook>(
  { csvData, ctx, onSSE, source }: CsvImportOptions<TBook>,
  agent: ReturnType<typeof importSession>,
): Promise<void> {
  const id = { value: 0 };
  const matchedBooks = { value: 0 };
  const uploadedBooks = { value: 0 };
  const repairs: RepairResults | undefined =
    source.name === "goodreads"
      ? { updated: 0, reviews: 0, readings: 0, failures: new Map() }
      : undefined;
  const unmatchedBooks: Array<{ book: TBook; reason: string }> = [];
  const unmatchedSet = new Set<string>();

  await onSSE(
    sseJSON({
      event: "import-start",
      stage: "initializing",
      stageProgress: { message: "Reading CSV file..." },
      id: id.value++,
    }),
  );

  const headerProblem = csvHeaderProblem(csvData, source.requiredHeaders, source.name);
  if (headerProblem) {
    await onSSE(
      sseJSON({
        event: "import-error",
        stage: "error",
        error: headerProblem,
        stageProgress: { message: headerProblem },
        id: id.value++,
      }),
    );
    return;
  }

  // Detect conflicting editions before either row can write, even across batches.
  // Keep only identity keys, never reviews, notes or whole parsed rows.
  const editions = new Map<string, string | null>();
  const duplicateEditions = new Set<string>();
  const seenEditions = new Set<string>();
  const identity = (book: TBook) => JSON.stringify([source.title(book), source.author(book)]);
  let totalBooks = 0;
  for await (const book of csvRows(csvData, source.parser)) {
    totalBooks++;
    if (!source.goodreadsId) continue;
    const edition = source.goodreadsId(book);
    const key = identity(book);
    if (!editions.has(key)) editions.set(key, edition);
    else if (editions.get(key) !== edition) editions.set(key, null);
    if (seenEditions.has(edition)) duplicateEditions.add(edition);
    seenEditions.add(edition);
  }

  const bookRecords = await getImportBookRecords({ agent });
  const existingHiveIds = new Set(bookRecords.byHiveId.keys());
  const candidates = source.readingRepair
    ? await legacyImportCandidates(ctx, agent.did, bookRecords.byHiveId)
    : undefined;

  // Phase 2: search in groups of SEARCH_CONCURRENCY, process results in order.
  let currentBatch = new Map<HiveId, BookUpdate>();
  // Keep the original rows for manual retries, separate from the PDS payload.
  const batchRows = new Map<HiveId, TBook>();

  const rows = csvRows(csvData, source.parser).getReader();
  try {
    for (let i = 0; i < totalBooks; i += SEARCH_CONCURRENCY) {
      const chunk: TBook[] = [];
      for (let j = 0; j < SEARCH_CONCURRENCY; j++) {
        const { done, value } = await rows.read();
        if (done) break;
        chunk.push(value);
      }
      // Exact catalogue hits must not wait on an external search. Keep the same
      // predicates after a miss: search results are not themselves a
      // match. Observe failures immediately even while SSE backpressure or earlier
      // rows hold up ordered consumption of the rest of this bounded chunk.
      const searches = chunk.map((book) => {
        const findExactMatch = async () => {
          const exact = await ctx.db
            .selectFrom("hive_book")
            .select(["id", "title", "cover", "identifiers", "source", "sourceId"])
            .where("hive_book.rawTitle", "=", source.title(book))
            .where("authors", "=", source.author(book))
            .limit(source.goodreadsId ? 3 : 1)
            .execute();
          const edition = source.goodreadsId?.(book);
          const first = exact[0];
          if (!source.goodreadsId) return first;
          // A catalogue row can represent another edition of the same work.
          // Prefer the reader's own edition on an exact title + author match.
          // Three or more hits mean the candidate list may have been truncated.
          if (edition && exact.length < 3) {
            const personalId = bookRecords.byGoodreadsId.get(edition);
            const personal = exact.find(({ id }) => id === personalId);
            if (personal) return { ...personal, personal: true };
          }
          if (first && exact.length > 1) return { ...first, ambiguous: true };
          if (!edition || !/^\d+$/.test(edition)) return first;

          // Series punctuation can change. Use the catalogue's original edition
          // ID, not book_id_map (other imports can overwrite that mapping).
          // sourceId alone is unindexed; narrow to the exact author first.
          const matches = await ctx.db
            .selectFrom("hive_book_author")
            .innerJoin("hive_book", "hive_book.id", "hive_book_author.hiveId")
            .select(["id", "title", "cover", "identifiers", "source", "sourceId"])
            .where("hive_book_author.author", "=", source.author(book))
            .where("hive_book.source", "=", "Goodreads")
            .where("hive_book.sourceId", "=", edition)
            .limit(2)
            .execute();
          const match = matches[0];
          if (match && (matches.length > 1 || (first && first.id !== match.id))) {
            return { ...match, ambiguous: true };
          }
          return first ?? match;
        };
        return (async () => {
          const local = await findExactMatch();
          if (local) return local;
          await searchBooks({ query: source.title(book), ctx });
          return findExactMatch();
        })().then(
          (book) => ({ ok: true as const, book }),
          (error: unknown) => ({ ok: false as const, error }),
        );
      });

      for (let j = 0; j < chunk.length; j++) {
        const book = chunk[j]!;
        const title = source.title(book);
        const author = source.author(book);

        await onSSE(
          sseJSON({
            title,
            author,
            processed: matchedBooks.value,
            failed: unmatchedBooks.length,
            total: totalBooks,
            event: "book-load",
            stage: "searching",
            stageProgress: {
              current: i + j + 1,
              total: totalBooks,
              message: `Looking up "${title}"…`,
            },
            id: id.value++,
          }),
        );

        const result = await searches[j]!;
        if (!result.ok) throw result.error;
        const hiveBook = result.book;

        if (!hiveBook) {
          const key = `${normalizeStr(title)}::${normalizeStr(author)}`;
          if (!unmatchedSet.has(key)) {
            unmatchedSet.add(key);
            unmatchedBooks.push({ book, reason: "no_match" });
          }
          continue;
        }

        const hiveId = hiveBook.id as HiveId;
        const existing = bookRecords.byHiveId.get(hiveId);
        const edition = source.goodreadsId?.(book);
        const catalogueEdition =
          hiveBook.source?.toLowerCase() === "goodreads" ? hiveBook.sourceId : undefined;
        const pdsEdition = existing?.value.identifiers?.goodreadsId;
        // All Goodreads writes, including identifier changes, require one identity.
        const personal = "personal" in hiveBook;
        const knownEditions = new Set(
          [edition, personal ? undefined : catalogueEdition, pdsEdition].filter(Boolean),
        );
        const replacement = source.replacement?.(book);
        const personalId = edition ? bookRecords.byGoodreadsId.get(edition) : undefined;
        const conflict =
          "ambiguous" in hiveBook ||
          (personalId !== undefined && personalId !== hiveId) ||
          existing?.ambiguous ||
          editions.get(identity(book)) === null ||
          knownEditions.size > 1 ||
          (source.replacement && edition && duplicateEditions.has(edition));
        if (
          repairs &&
          (conflict ||
            bookRecords.invalidHiveIds.has(hiveId) ||
            (source.replacement && (!edition || !replacement)) ||
            (edition && !/^\d+$/.test(edition)))
        ) {
          matchedBooks.value++;
          const review = source.buildRecord({ book, hiveBook, existingHiveIds }).review;
          const rowNumber = i + j + 1;
          // A catalogue conflict can still be resolved by choosing a new book.
          // Never replay the full row as a repair of a personal record.
          const canMatch =
            conflict &&
            !existing &&
            personalId === undefined &&
            !bookRecords.invalidHiveIds.has(hiveId) &&
            !currentBatch.has(hiveId) &&
            (!edition || /^\d+$/.test(edition)) &&
            (!source.replacement || replacement);
          repairs.failures.set(`row:${rowNumber}`, {
            ...(canMatch
              ? { ...source.toDetails({ book, reason: "edition_conflict" }), canMatch: true }
              : {}),
            rowNumber,
            edition,
            ...(conflict &&
            existing &&
            !existing.ambiguous &&
            !existing.value.review?.trim() &&
            review?.trim() &&
            !bookRecords.invalidHiveIds.has(hiveId)
              ? {
                  review,
                  reviewCid: existing.cid,
                  targetTitle: existing.value.title,
                  targetAuthors: existing.value.authors,
                }
              : {}),
            hiveId,
            title,
            author,
            reason: conflict ? "edition_conflict" : "repair_error",
          });
          continue;
        }

        const update: BookUpdate = source.buildRecord({ book, hiveBook, existingHiveIds });
        if (source.goodreadsId) {
          // Carry only the CSV edition's identifiers through batch and fallback.
          if (!existing && edition)
            update.identifiers = source.mergeIdentifiers(book, {}, hiveId).identifiers;
        } else {
          const previous = hiveBook.identifiers ? JSON.parse(hiveBook.identifiers) : {};
          const { identifiers, changed } = source.mergeIdentifiers(book, previous, hiveId);
          if (changed) await persistMergedIdentifiers(ctx, hiveId, identifiers);
        }
        update.edition = edition || catalogueEdition || pdsEdition;
        if (existing) update.replacement = replacement;
        if (
          existing &&
          edition &&
          !duplicateEditions.has(edition) &&
          candidates?.get(existing.uri) === existing.cid
        ) {
          update.readingRepair = source.readingRepair?.(book, existing.value);
        }
        const prior = currentBatch.get(hiveId);
        if (repairs && prior?.review?.trim()) update.review = prior.review;
        batchRows.set(
          hiveId,
          repairs && prior?.review?.trim() ? { ...book, myReview: prior.review } : book,
        );
        currentBatch.set(hiveId, update);

        if (currentBatch.size >= BATCH_SIZE) {
          await flushBatch({
            batch: currentBatch,
            ctx,
            agent,
            bookRecords,
            repairs,
            onSSE,
            id,
            matchedBooks,
            uploadedBooks,
            unmatchedBooks,
            totalBooks,
            batchRows,
          });
          currentBatch = new Map();
          batchRows.clear();
        }
      }
    }
  } finally {
    await rows.cancel();
  }

  await flushBatch({
    batch: currentBatch,
    ctx,
    agent,
    bookRecords,
    repairs,
    onSSE,
    id,
    matchedBooks,
    uploadedBooks,
    unmatchedBooks,
    totalBooks,
    batchRows,
  });

  const failures = deduplicateUnmatchedWithDetails(
    unmatchedBooks,
    (b) => source.title(b),
    (b) => source.author(b),
    source.toDetails,
  );
  // Repair failures are not catalogue misses. Never offer a full-row manual retry.
  for (const failure of repairs?.failures.values() ?? []) {
    failures.failedBooks.push({ title: failure.title, author: failure.author });
    failures.failedBookDetails.push(failure);
  }
  const failed = failures.failedBooks.length;
  const conflicts = failures.failedBookDetails.filter(
    (row) => row["reason"] === "edition_conflict",
  ).length;
  const misses = failures.failedBookDetails.filter((row) => row["reason"] === "no_match").length;
  const errors = failed - conflicts - misses;
  ctx.addWideEventContext({
    import_edition_conflicts: conflicts,
    import_unmatched: misses,
    import_errors: errors,
  });
  await onSSE(
    sseJSON({
      event: "import-complete",
      stage: "complete",
      reviewsBackfilled: repairs?.reviews ?? 0,
      readingsRepaired: repairs?.readings ?? 0,
      updatedFromGoodreads: repairs?.updated ?? 0,
      stageProgress: {
        current: matchedBooks.value,
        total: totalBooks,
        message: `Import complete! Successfully imported ${uploadedBooks.value} books${repairs?.updated ? ` · Updated from Goodreads: ${repairs.updated}` : ""}${repairs?.reviews ? ` · Reviews added: ${repairs.reviews}` : ""}${repairs?.readings ? ` · Reading records corrected: ${repairs.readings}` : ""}${conflicts ? ` · Check edition: ${conflicts}` : ""}${misses ? ` · No match: ${misses}` : ""}${errors ? ` (${errors} failed)` : ""}`,
      },
      ...failures,
      id: id.value++,
    }),
  );
}

/**
 * Write merged identifiers back onto `hive_book` and keep `book_id_map` in
 * sync so `findBookIdentifiersByLookup` sees them.
 */
async function persistMergedIdentifiers(
  ctx: ImportContext,
  hiveId: HiveId,
  identifiers: BookIdentifiers,
): Promise<void> {
  const updatedAt = new Date().toISOString();
  await ctx.db
    .updateTable("hive_book")
    .set({ identifiers: JSON.stringify(identifiers), updatedAt })
    .where("id", "=", hiveId)
    .execute();
  await ctx.db
    .insertInto("book_id_map")
    .values({
      hiveId,
      isbn: identifiers.isbn10 ?? null,
      isbn13: identifiers.isbn13 ?? null,
      goodreadsId: identifiers.goodreadsId ?? null,
      updatedAt,
    })
    .onConflict((oc) =>
      oc.column("hiveId").doUpdateSet((eb) => ({
        isbn: eb.ref("excluded.isbn"),
        isbn13: eb.ref("excluded.isbn13"),
        goodreadsId: eb.ref("excluded.goodreadsId"),
        updatedAt: eb.ref("excluded.updatedAt"),
      })),
    )
    .execute();
}

// ─── Sources ─────────────────────────────────────────────────────────────────

const goodreadsSource: CsvImportSource<GoodreadsBook> = {
  name: "goodreads",
  requiredHeaders: ["Book Id", "Title", "Author"],
  parser: getGoodreadsCsvParser,
  goodreadsId: (b) => b.bookId,
  readingRepair: legacyGoodreadsRepair,
  title: (b) => b.title,
  author: (b) => b.author,
  mergeIdentifiers: (book, existingIdentifiers, hiveBookId) =>
    mergeGoodreadsIdentifiers({
      bookId: book.bookId,
      isbn: normalizeIsbn(book.isbn) ?? "",
      isbn13: normalizeIsbn13(book.isbn13) ?? "",
      existingIdentifiers,
      hiveBookId,
    }),
  buildRecord: ({ book, hiveBook, existingHiveIds }) =>
    buildGoodreadsBookRecord({ book, hiveBook, existingHiveIds }),
  toDetails: (b) => ({
    title: b.book.title,
    author: b.book.author,
    isbn10: normalizeIsbn(b.book.isbn) ?? undefined,
    isbn13: normalizeIsbn13(b.book.isbn13) ?? undefined,
    stars: normalizeGoodreadsRating(b.book.myRating),
    owned: b.book.ownedCopies > 0,
    review: b.book.myReview || undefined,
    finishedAt:
      b.book.dateRead && Number.isFinite(b.book.dateRead.getTime())
        ? b.book.dateRead.toISOString()
        : undefined,
    status: mapGoodreadsStatus(b.book),
    reason: b.reason,
  }),
};

const storygraphSource: CsvImportSource<StorygraphBook> = {
  name: "storygraph",
  requiredHeaders: ["Title", "Authors"],
  parser: getStorygraphCsvParser,
  title: (b) => b.title,
  author: (b) => b.authors,
  mergeIdentifiers: (book, existingIdentifiers, hiveBookId) =>
    mergeStorygraphIdentifiers({ isbn: book.isbn, existingIdentifiers, hiveBookId }),
  buildRecord: ({ book, hiveBook, existingHiveIds }) =>
    buildStorygraphBookRecord({ book, hiveBook, existingHiveIds }),
  // StoryGraph ships one `isbn` column that may hold either width.
  toDetails: (b) => ({
    title: b.book.title,
    author: b.book.authors,
    isbn10: normalizeIsbn(b.book.isbn) ?? undefined,
    isbn13: normalizeIsbn13(b.book.isbn) ?? undefined,
    stars: normalizeStorygraphRating(b.book.starRating),
    review: b.book.review || undefined,
    finishedAt: b.book.lastDateRead ? b.book.lastDateRead.toISOString() : undefined,
    status: mapStorygraphStatus(b.book),
    reason: b.reason,
  }),
};

const hardcoverSource: CsvImportSource<HardcoverBook> = {
  name: "hardcover",
  requiredHeaders: ["Title", "Author", "Status"],
  parser: getHardcoverCsvParser,
  title: (b) => b.title,
  author: (b) => b.author,
  mergeIdentifiers: (book, existingIdentifiers, hiveBookId) =>
    mergeHardcoverIdentifiers({ book, existingIdentifiers, hiveBookId }),
  buildRecord: ({ book, hiveBook, existingHiveIds }) =>
    buildHardcoverBookRecord({ book, hiveBook, existingHiveIds }),
  toDetails: (b) => ({
    title: b.book.title,
    author: b.book.author,
    isbn10: normalizeIsbn(b.book.isbn10) ?? undefined,
    isbn13: normalizeIsbn13(b.book.isbn13) ?? undefined,
    stars: b.book.rating || undefined,
    review: b.book.review || undefined,
    finishedAt: b.book.dateFinished ? b.book.dateFinished.toISOString() : undefined,
    status: b.book.status,
    reason: b.reason,
  }),
};

type ImportArgs = {
  csvData: ArrayBuffer;
  ctx: ImportContext;
  agent: SessionClient;
  onSSE: (data: string) => void | Promise<void>;
};

const replaceGoodreadsSource: CsvImportSource<GoodreadsBook> = {
  ...goodreadsSource,
  requiredHeaders: [
    ...goodreadsSource.requiredHeaders,
    "My Rating",
    "Date Read",
    "Exclusive Shelf",
    "My Review",
  ],
  readingRepair: undefined,
  replacement: goodreadsReplacement,
};

export const processGoodreadsImport = (a: ImportArgs & { preferGoodreads?: boolean }) =>
  processCsvImport({ ...a, source: a.preferGoodreads ? replaceGoodreadsSource : goodreadsSource });
export const processStorygraphImport = (a: ImportArgs) =>
  processCsvImport({ ...a, source: storygraphSource });
export const processHardcoverImport = (a: ImportArgs) =>
  processCsvImport({ ...a, source: hardcoverSource });
