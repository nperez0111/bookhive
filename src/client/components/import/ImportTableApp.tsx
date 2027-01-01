import { useEffect, useMemo, useRef, useState, type FC } from "hono/jsx/dom";

import { BOOK_STATUS_MAP } from "../../../constants";
import { reviewText } from "../../../lib/htmlToText";
import { displayAuthors, primaryAuthor } from "../../../core/authors";
import { starsGlyphs, starsToDisplayRating } from "../../../core/rating";
import {
  StatusSelect,
  RatingSelect,
  DeleteButton,
  BookCover,
  updateBook as updateBookApi,
  deleteBook as deleteBookApi,
} from "../bookActions";
import type {
  ImportEvent,
  ImportBookFailure,
  ImportRow,
  BookLoadEvent,
  BookUploadEvent,
  BookFailedEvent,
  ImportErrorEvent,
} from "./types";
import { Spinner } from "../../../pages/components/icons";
import { ProgressMeter } from "../../../pages/components/ProgressMeter";
import { writeBook } from "../bookApi";

// --- Failed row with manual matching ---

type Candidate = {
  id: string;
  title: string;
  authors: string;
  cover?: string;
  thumbnail?: string;
  inLibrary?: boolean;
};

export function importAction(row: ImportBookFailure) {
  if (row.reason === "edition_conflict") {
    if (row.hiveId && row.reviewCid && row.review) return "review";
    return row.canMatch ? "match" : "inspect";
  }
  return row.reason === "no_match" || row.reason === "update_error" ? "match" : "inspect";
}

// Searching for the author as part of the title often returns study guides.
// Compare the actual author field instead, without guessing between editions.
export function rankMatches(row: Pick<ImportBookFailure, "title" | "author">, books: Candidate[]) {
  const title = normalizeStr(row.title);
  const author = normalizeStr(row.author);
  const exact = books.filter(
    (b) =>
      title &&
      author &&
      normalizeStr(b.title) === title &&
      normalizeStr(primaryAuthor(b.authors)) === author,
  );
  return {
    books: [...exact, ...books.filter((b) => !exact.includes(b))],
    exactCount: exact.length,
  };
}

type SavedDetails = {
  userBookUri?: string;
  book?: { id: string };
  status?: string;
  owned?: boolean;
  finishedAt?: string;
  stars?: number;
  review?: string;
};

// Search reports membership, but only getBook can confirm the reader's details.
export function alreadySaved(
  row: ImportBookFailure,
  ranked: ReturnType<typeof rankMatches>,
  viewer: string,
  saved: SavedDetails,
) {
  const match = ranked.books[0];
  if (
    ranked.exactCount !== 1 ||
    !match?.inLibrary ||
    importAction(row) !== "match" ||
    (row.hiveId && row.hiveId !== match.id) ||
    !saved.userBookUri?.startsWith(`at://${viewer}/buzz.bookhive.book/`) ||
    saved.book?.id !== match.id ||
    (row.status && saved.status !== row.status) ||
    (row.owned && !saved.owned) ||
    (row.stars && saved.stars !== row.stars) ||
    (row.finishedAt && saved.finishedAt !== row.finishedAt) ||
    (row.review?.trim() && reviewText(saved.review ?? "").trim() !== row.review.trim())
  )
    return;
  return {
    success: true as const,
    alreadyExists: true,
    hiveId: match.id,
    title: match.title,
    authors: match.authors,
    coverImage: match.cover ?? match.thumbnail,
    status: saved.status,
    stars: saved.stars,
    finishedAt: saved.finishedAt,
    review: saved.review,
  };
}

export function matchInstructions(
  row: ImportBookFailure,
  results: Candidate[],
  suggested: boolean,
) {
  const details = [
    row.finishedAt && "finish date",
    row.stars && "rating",
    row.review && "review",
  ].filter((detail): detail is string => !!detail);
  const intro = results.some((b) => b.inLibrary)
    ? "Already have the right book? Select “Keep my copy” to move on without changing your dates, rating or review."
    : suggested
      ? "Same title and author."
      : "Check the title and author.";
  if (results.every((b) => b.inLibrary)) return intro;
  const extra = details.length ? ` with your ${new Intl.ListFormat("en").format(details)}` : "";
  return `${intro} Select “Choose” to add a new book to My Books${extra}.`;
}

export const FailedRow: FC<{
  viewer?: string;
  row: ImportBookFailure;
  onSkip?: () => void;
  onKeep: () => void;
  onSaving: (busy: boolean) => void;
  onResolved: (success: Extract<ImportRow, { success: true }>) => void;
}> = ({ row, viewer, onResolved, onSaving, onSkip, onKeep }) => {
  // Save for later and table edits can change the parent while a search is running.
  const resolveLatest = useRef(onResolved);
  resolveLatest.current = onResolved;
  const reasonText =
    row.reason === "edition_conflict"
      ? "The cover or edition may be different."
      : row.reason === "update_error"
        ? "We couldn’t save this book. Check My Books before trying again."
        : "";
  const initialQuery = row.title.trim() || row.author.trim();
  const [suggested, setSuggested] = useState(false);
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<Candidate[]>([]);
  const [limit, setLimit] = useState(3);
  const [loading, setLoading] = useState(Boolean(initialQuery.trim()));
  const request = useRef<AbortController | null>(null);
  const choosing = useRef<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [saveError, setSaveError] = useState("");

  // `res.ok` matters here because the empty case has its own UI — without it a 5xx would tell the user "No results" for a search the server never ran.
  const searchOnce = async (q: string, signal: AbortSignal): Promise<Candidate[]> => {
    const res = await fetch(`/xrpc/buzz.bookhive.searchBooks?q=${q}&limit=20`, { signal });
    if (!res.ok) throw new Error(`search failed (${res.status})`);
    const data = await res.json();
    return Array.isArray(data)
      ? data
      : (data?.books ?? []).map((book: Candidate) => ({
          ...book,
          inLibrary: !!data.userStatuses?.[book.id],
        }));
  };

  const search = async (automatic = false) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setLimit(3);
    setSuggested(false);
    setLoading(true);
    setFailed(false);
    setSaveError("");
    try {
      let found = await searchOnce(encodeURIComponent(query.trim()), signal);
      if (
        automatic &&
        !signal.aborted &&
        row.author.trim() &&
        row.title.trim() &&
        !rankMatches(row, found).exactCount
      ) {
        try {
          const extra = await searchOnce(encodeURIComponent(`${row.title} ${row.author}`), signal);
          found = found.concat(extra.filter((b) => !found.some((first) => first.id === b.id)));
        } catch {
          if (!found.length) throw new Error("Search failed");
        }
      }
      if (signal.aborted) return;
      const ranked = rankMatches(row, found);
      const first = ranked.books[0];
      if (automatic && viewer && ranked.exactCount === 1 && first?.inLibrary) {
        try {
          const res = await fetch(
            `/xrpc/buzz.bookhive.getBook?id=${encodeURIComponent(first.id)}`,
            { signal },
          );
          if (res.ok) {
            const existing = alreadySaved(row, ranked, viewer, await res.json());
            if (!signal.aborted && existing) {
              resolveLatest.current(existing);
              return;
            }
          }
        } catch {
          // Keep the search results if the extra check failed.
        }
        if (signal.aborted) return;
      }
      setResults(ranked.books);
      setSuggested(automatic && ranked.exactCount === 1);
    } catch {
      if (signal.aborted) return;
      setResults([]);
      setFailed(true);
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  };

  // Each queue entry mounts with its own key. Edits search only on submit.
  useEffect(() => {
    if (importAction(row) === "match" && initialQuery.trim()) void search(true);
    return () => request.current?.abort();
  }, []);

  const [saving, setBusy] = useState(false);
  const setSaving = (busy: boolean) => {
    setBusy(busy);
    onSaving(busy);
  };
  const resolveImport = async (hiveId: string, coverImage?: string) => {
    if (choosing.current) return;
    choosing.current = hiveId;
    setSaving(true);
    setSaveError("");
    try {
      const res = await writeBook(hiveId, {
        createOnly: true,
        owned: row.owned,
        status: row.status,
        finishedAt: row.finishedAt,
        stars: row.stars,
        review: row.review,
      });
      if (!res.ok || !res.userBook) {
        setSaveError(res.ok ? "Check your library before retrying." : res.message);
        return;
      }
      const saved = res.userBook;
      onResolved({
        success: true,
        hiveId: saved.hiveId,
        title: saved.title,
        authors: saved.authors,
        coverImage,
        stars: saved.stars ?? undefined,
        status: saved.status ?? undefined,
        finishedAt: saved.finishedAt ?? undefined,
        review: saved.review ?? undefined,
      });
    } catch {
      setSaveError("Couldn’t save this book. Check your library before retrying.");
    } finally {
      choosing.current = null;
      setSaving(false);
    }
  };

  const attachReview = async () => {
    if (!row.hiveId || !row.reviewCid || !row.review || saving) return;
    setSaving(true);
    setSaveError("");
    const result = await writeBook(row.hiveId, {
      reviewOnlyCid: row.reviewCid,
      review: row.review,
    });
    setSaving(false);
    if (!result.ok || !result.userBook) {
      setSaveError(result.ok ? "Check the book before retrying." : result.message);
      return;
    }
    const book = result.userBook;
    onResolved({
      success: true,
      hiveId: book.hiveId,
      title: book.title,
      authors: book.authors,
      stars: book.stars ?? undefined,
      status: book.status ?? undefined,
      alreadyExists: true,
      reviewBackfilled: true,
    });
  };

  if (importAction(row) !== "match") {
    return (
      <div className="p-4 [overflow-wrap:anywhere]">
        <h3 className="font-semibold">{row.title}</h3>
        <p>{row.author}</p>
        {row.hiveId && (
          <a
            className="focus-ring inline-flex min-h-10 items-center underline"
            href={`/books/${row.hiveId}`}
            target="_blank"
            rel="noopener"
          >
            Open book in a new tab ↗
          </a>
        )}
        <div className="text-muted-foreground">
          {row.reason === "edition_conflict"
            ? importAction(row) === "review"
              ? "We found a different edition in My Books. You can add your review without changing the book."
              : "We couldn’t tell which edition you meant. We left this book unchanged. You can open the book to check it, or leave it as it is."
            : row.reason === "repair_error"
              ? "Couldn’t correct this book. Check its reading status and review before re-importing."
              : row.reason === "review_invalid"
                ? "Review not saved. Shorten it to 15,000 characters or fewer and import your list again."
                : row.reason === "review_error"
                  ? "Couldn’t save the review. Check the book and import your list again if the review is missing."
                  : "We couldn’t import this entry. Check the title and author in your file before trying again."}
        </div>
        {importAction(row) === "review" && (
          <div className="mt-3">
            <p className="mt-2">
              From {row.title} by {row.author}:
            </p>
            <blockquote className="my-2 max-h-40 overflow-auto whitespace-pre-wrap break-words border-l-2 pl-3">
              {row.review}
            </blockquote>
            <p>
              Add only this review to <strong>{row.targetTitle}</strong> by{" "}
              {displayAuthors(row.targetAuthors ?? "")} in your library? All other details stay the
              same.
            </p>
            <button
              type="button"
              className="btn btn-primary mt-2 min-h-10"
              disabled={saving}
              onClick={attachReview}
            >
              {saving ? "Saving…" : "Add review only"}
            </button>
            {saveError && (
              <p role="alert" className="text-destructive">
                {saveError}
              </p>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="p-4 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-xl font-semibold">{row.title}</h3>
          <p>{row.author}</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {[
              BOOK_STATUS_MAP[row.status as keyof typeof BOOK_STATUS_MAP],
              row.stars ? `${starsToDisplayRating(row.stars)} out of 5 stars` : "",
              row.finishedAt ? `Finished ${row.finishedAt.slice(0, 10)}` : "",
              row.owned && "Owned",
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {reasonText && <p className="mt-2 text-muted-foreground">{reasonText}</p>}
          {row.review && (
            <details className="mt-2 text-sm">
              <summary className="cursor-pointer py-3 font-medium underline">
                Read your review
              </summary>
              <blockquote className="my-2 max-h-40 overflow-auto whitespace-pre-wrap break-words border-l-2 pl-3">
                {row.review}
              </blockquote>
            </details>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {onSkip && (
            <button
              type="button"
              className="btn btn-ghost min-h-11"
              disabled={saving}
              onClick={onSkip}
            >
              Skip for now
            </button>
          )}
        </div>
      </div>
      <div className="mt-4 space-y-3">
        {saveError && (
          <p role="alert" className="text-destructive">
            {saveError}{" "}
            <a className="underline" href="/my-books" target="_blank" rel="noopener">
              Check My Books
            </a>
          </p>
        )}
        {!suggested && !loading && (
          <>
            <label htmlFor="match-query" className="sr-only">
              Search by title or author
            </label>
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!loading && !saving && query.trim()) void search();
              }}
            >
              <input
                type="search"
                id="match-query"
                className="input min-h-11 min-w-0 flex-1 text-base"
                value={query}
                placeholder="Search by title or author"
                disabled={loading || saving}
                onInput={(e) => {
                  setQuery((e.target as HTMLInputElement).value);
                  setResults([]);
                  setFailed(false);
                }}
              />
              <button
                type="submit"
                className="btn btn-outline min-h-11"
                disabled={loading || saving || !query.trim()}
              >
                Search
              </button>
            </form>
          </>
        )}
        {loading ? (
          <p role="status">Searching…</p>
        ) : failed ? (
          <p role="alert" className="text-destructive">
            We couldn’t search just now. Press Search to try again.
          </p>
        ) : results.length === 0 ? (
          <p role="status">
            Try just a few words from the title, then press Search. You can also skip this book.
          </p>
        ) : (
          <>
            <p role="status" className="text-sm text-muted-foreground">
              {matchInstructions(row, results.slice(0, suggested ? 1 : limit), suggested)}
            </p>
            <ul className="space-y-2">
              {results.slice(0, suggested ? 1 : limit).map((b) => (
                <li
                  key={b.id}
                  className="flex flex-col gap-2 rounded-lg bg-muted/50 p-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    {(b.thumbnail || b.cover) && (
                      <img
                        src={b.thumbnail || b.cover}
                        className="h-24 w-16 rounded object-cover shrink-0"
                        loading="lazy"
                        alt=""
                      />
                    )}
                    <div className="min-w-0">
                      <div className="font-semibold">{b.title}</div>
                      <div className="text-muted-foreground">{displayAuthors(b.authors)}</div>
                      <a
                        href={`/books/${b.id}`}
                        target="_blank"
                        rel="noopener"
                        className="focus-ring inline-flex min-h-10 items-center text-sm text-muted-foreground underline underline-offset-4"
                      >
                        {b.inLibrary ? "Already in My Books ↗" : "Details ↗"}
                      </a>
                    </div>
                  </div>
                  {b.inLibrary ? (
                    <button
                      type="button"
                      className="btn btn-outline min-h-11 shrink-0"
                      aria-label={`Keep my copy of ${b.title} and move on`}
                      disabled={saving}
                      onClick={onKeep}
                    >
                      Keep my copy
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary min-h-11 shrink-0 sm:min-w-28"
                      aria-label={`Choose ${b.title} by ${displayAuthors(b.authors)}`}
                      disabled={saving}
                      onClick={() => resolveImport(b.id, b.cover ?? b.thumbnail)}
                    >
                      {choosing.current === b.id ? "Adding…" : "Choose"}
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {suggested ? (
              <button
                type="button"
                className="btn btn-ghost min-h-11"
                disabled={saving}
                onClick={() => {
                  setSuggested(false);
                  requestAnimationFrame(() =>
                    (document.getElementById("match-query") as HTMLInputElement | null)?.select(),
                  );
                }}
              >
                Find a different book
              </button>
            ) : (
              results.length > limit && (
                <button
                  className="btn btn-outline min-h-11"
                  type="button"
                  onClick={() => setLimit(limit + 5)}
                >
                  Show more results
                </button>
              )
            )}
          </>
        )}
      </div>
    </div>
  );
};

// --- Successfully imported books ---

type SuccessfulRow = Extract<ImportRow, { success: true }>;
type RowEdit = Partial<Pick<SuccessfulRow, "status" | "stars">>;

/** Replace an optimistic edit with what was stored, unless the reader has edited it again. */
export function settleRowEdit(row: SuccessfulRow, sent: RowEdit, stored: RowEdit): SuccessfulRow {
  const next = { ...row };
  if ("status" in sent && row.status === sent.status) next.status = stored.status;
  if ("stars" in sent && row.stars === sent.stars) next.stars = stored.stars;
  return next;
}

const SuccessRow: FC<{
  row: SuccessfulRow;
  onUpdate: (next: RowEdit) => void;
  onDelete: () => void;
}> = ({ row, onUpdate, onDelete }) => {
  const { hiveId, title, authors, coverImage, stars, status } = row;
  return (
    <tr className="transition-colors hover:bg-foreground/5 focus-within:bg-foreground/5">
      <td className="px-5 py-2.5">
        <a
          className="focus-ring flex items-center gap-3 hover:underline"
          href={`/books/${hiveId}`}
          target="_blank"
          rel="noopener"
        >
          <div className="h-15 w-10 shrink-0 overflow-hidden rounded-sm shadow-sm">
            <BookCover src={coverImage} alt="" />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="line-clamp-2 text-sm leading-snug font-semibold text-foreground">
              {title}
            </h3>
            <p className="mt-0.5 truncate text-sm text-muted-foreground">
              {displayAuthors(authors)}
            </p>
          </div>
        </a>
      </td>
      <td className="px-2 py-2">
        <StatusSelect status={status} onChange={(nextStatus) => onUpdate({ status: nextStatus })} />
      </td>
      <td
        className={
          stars ? "px-2 py-2 text-amber-800 dark:text-amber-400" : "px-2 py-2 text-muted-foreground"
        }
      >
        <RatingSelect stars={stars} onChange={(rating) => onUpdate({ stars: rating })} />
      </td>
      <td className="pr-4 text-right [&_button:not(:hover,:focus-visible)]:text-muted-foreground">
        <DeleteButton onDelete={onDelete} />
      </td>
    </tr>
  );
};

// --- Mobile card for success rows ---

const SuccessCard: FC<{ row: SuccessfulRow }> = ({ row }) => {
  const { hiveId, title, authors, coverImage, stars, status } = row;
  return (
    <a
      href={`/books/${hiveId}`}
      target="_blank"
      rel="noopener"
      className="focus-ring flex items-center gap-3 px-4 py-3 hover:bg-foreground/5 transition-colors"
    >
      <div className="h-15 w-10 shrink-0 overflow-hidden rounded-sm shadow-sm">
        <BookCover src={coverImage} alt={`Cover of ${title}`} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="line-clamp-2 text-sm font-semibold text-foreground">{title}</div>
        <div className="line-clamp-1 text-xs text-muted-foreground">{displayAuthors(authors)}</div>
        <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
          {status && (
            <span className="capitalize">
              {BOOK_STATUS_MAP[status as keyof typeof BOOK_STATUS_MAP] || status}
            </span>
          )}
          {!!stars && (
            <span className="text-amber-800 dark:text-amber-400">
              {starsGlyphs(stars)}
              {stars % 2 === 1 ? "½" : ""}
            </span>
          )}
        </div>
      </div>
    </a>
  );
};

const normalizeStr = (s: string) =>
  (s || "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

// --- Progress display ---

export type ProgressState = {
  stage: "starting" | "matching" | "saving" | "complete" | "error";
  current: number;
  total: number;
  message?: string;
  bookTitle?: string;
  bookAuthor?: string;
  shareText?: string;
  uploadedCount?: number;
  rateLimited?: boolean;
  retryAt?: number;
};

/** Batch errors are recoverable; only an explicit terminal stage ends the import. */
export function progressAfterImportError(
  previous: ProgressState | null,
  error: ImportErrorEvent,
): ProgressState | null {
  if (error.stage !== "error") return previous;
  return {
    stage: "error",
    current: previous?.current ?? 0,
    total: previous?.total ?? 0,
    uploadedCount: previous?.uploadedCount ?? 0,
    message: error.error,
    rateLimited: error.code === "rate_limited",
    retryAt: error.retryAt,
  };
}

export const ProgressCard: FC<{ progress: ProgressState; onImportMore: () => void }> = ({
  progress,
  onImportMore,
}) => {
  const pct =
    progress.total > 0 ? Math.min(100, Math.round((progress.current / progress.total) * 100)) : 0;
  const isError = progress.stage === "error";

  if (progress.stage === "complete") return null;
  if (progress.rateLimited) {
    const retry =
      progress.retryAt && progress.retryAt > Date.now()
        ? new Date(progress.retryAt).toLocaleString()
        : undefined;
    return (
      <div role="alert" className="card">
        <div className="card-body space-y-3">
          <h2 className="card-title">Finish your import later</h2>
          <p>
            Your import stopped because your account reached a temporary limit on how many books we
            can check or save. The books you’ve already saved are safe.
          </p>
          <p>
            <strong>{retry ? `Come back after ${retry}.` : "Come back later."}</strong> Go to My
            Books → Import books and upload the same file again. BookHive will check which books you
            already have before adding more.
          </p>
        </div>
      </div>
    );
  }
  const stageLabel = {
    starting: "Starting import...",
    matching: "Matching books...",
    saving: "Saving to library...",
    error: "Import failed",
  }[progress.stage];

  return (
    <div className={isError ? "card border-destructive/30" : "card border-primary/30"}>
      <div className="card-body">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-foreground flex items-center gap-2">
            {stageLabel}
            {!isError && <Spinner class="h-4 w-4 animate-spin text-primary" />}
          </span>
          <div className="flex items-center gap-2">
            {progress.total > 0 && (
              <span className="text-sm text-muted-foreground">
                {progress.current}/{progress.total}
              </span>
            )}
            {isError && (
              <button type="button" className="btn btn-outline min-h-10" onClick={onImportMore}>
                Try again
              </button>
            )}
          </div>
        </div>
        {!isError && (
          <div className="mt-3 space-y-2">
            <p>Keep this page open while we check and save your books.</p>
            <div className="progress">
              <div
                className="progress-bar transition-[width] duration-300"
                style={{ width: `${pct}%` }}
              />
            </div>
            {progress.message && (
              <div className="rounded-md bg-muted/50 px-3 py-2 text-sm text-muted-foreground truncate">
                {progress.message}
              </div>
            )}
          </div>
        )}
        {isError && progress.message && (
          <p className="mt-2 text-sm text-destructive">{progress.message}</p>
        )}
      </div>
    </div>
  );
};

export function ImportOutcome({
  added,
  existing,
  unchanged,
  resumed,
  errors,
}: {
  added: number;
  existing: number;
  unchanged: number;
  resumed: boolean;
  errors: boolean;
}) {
  return (
    <div role="status" className="space-y-1">
      {resumed && <p>Since you came back:</p>}
      <h2 className="text-xl font-semibold">
        {added
          ? `${added} ${added === 1 ? "book" : "books"} added to My Books`
          : existing
            ? `${existing} ${existing === 1 ? "book was" : "books were"} already in My Books`
            : "No new books added"}
      </h2>
      {added > 0 && existing > 0 && (
        <p>
          {existing} {existing === 1 ? "book was" : "books were"} already there.
        </p>
      )}
      {errors && <p>Some books couldn’t be imported.</p>}
      {unchanged > 0 && (
        <p>
          You left {unchanged} {unchanged === 1 ? "book" : "books"} unchanged.
        </p>
      )}
    </div>
  );
}

// --- Main component ---

type Pending = Extract<ImportRow, { success: false }>;

const comparePending = (a: Pending, b: Pending) =>
  Number(!!b.review) - Number(!!a.review) ||
  a.title.localeCompare(b.title, undefined, { sensitivity: "base" });

export function readQueue(raw: string | null): { list: Pending[]; total: number } {
  const empty = { list: [], total: 0 };
  if (!raw) return empty;
  try {
    const saved = JSON.parse(raw);
    const list = Array.isArray(saved) ? saved : saved?.list;
    if (
      !Array.isArray(list) ||
      !list.every(
        (row) =>
          row?.success === false &&
          typeof row.title === "string" &&
          typeof row.author === "string" &&
          [
            "review",
            "finishedAt",
            "targetAuthors",
            "targetTitle",
            "edition",
            "hiveId",
            "reviewCid",
          ].every((k) => row[k] == null || typeof row[k] === "string") &&
          (row.canMatch == null || typeof row.canMatch === "boolean") &&
          typeof row.reason === "string",
      )
    )
      return empty;
    const total =
      Number.isSafeInteger(saved.total) && saved.total >= list.length ? saved.total : list.length;
    for (const row of list) {
      if (row.review) row.review = reviewText(row.review);
    }
    return { list, total };
  } catch {
    return empty;
  }
}

export const MatchingProgress: FC<{ total: number; left: number }> = ({ total, left }) => (
  <div className="mt-2 space-y-2">
    <p className="flex flex-wrap justify-between gap-2 text-sm tabular-nums text-muted-foreground">
      <span>
        {total - left} of {total} done
      </span>
      <span>{left} left</span>
    </p>
    <ProgressMeter
      percent={(100 * (total - left)) / total}
      label="Book matching progress"
      class="!bg-foreground/10"
    />
  </div>
);

export const ImportTableApp: FC<{ viewer?: string }> = ({ viewer }) => {
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [progress, setProgress] = useState<ProgressState | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [position, setPosition] = useState(0);
  const [matchingTotal, setMatchingTotal] = useState<number | null>(null);
  const [unchanged, setUnchanged] = useState(0);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [remember, setRemember] = useState(false);
  const [storageError, setStorageError] = useState("");
  const heading = useRef<HTMLDivElement>(null);
  const storageKey = viewer ? `bookhive:matching:v1:${viewer}` : null;
  const lastSaved = useRef<string | null>(null);
  // The reader can reopen the picker below the report. Don't let another
  // import replace the rows while a manual save is still being confirmed.
  useEffect(() => {
    const picker = document.getElementById("import-card");
    if (picker) picker.inert = busy;
  }, [busy]);
  const goTo = (index: number, message = "") => {
    setOptionsOpen(false);
    setPosition(index);
    setNotice(message);
    requestAnimationFrame(() => {
      heading.current?.focus();
      heading.current?.scrollIntoView({ block: "start" });
    });
  };

  useEffect(() => {
    try {
      // Older versions persisted reviews under a shared, viewer-independent key.
      localStorage.removeItem("bookhive_import_results");
      if (!storageKey) return;
      const raw = localStorage.getItem(storageKey);
      const { list: pending, total } = readQueue(raw);
      if (pending.length) {
        setMatchingTotal(total);
        lastSaved.current = raw;
        setRemember(true);
        setRows(pending);
        document.getElementById("import-table")?.classList.remove("hidden");
        document.getElementById("import-card")?.classList.add("hidden");
      }
    } catch {}
  }, [storageKey]);

  useEffect(() => {
    const handler = (e: Event) => {
      const ce = e as CustomEvent<ImportEvent>;
      const data = ce.detail;
      if (!data) return;
      switch (data.event) {
        case "import-start": {
          setOptionsOpen(false);
          setMatchingTotal(null);
          setUnchanged(0);
          setRemember(false);
          setPosition(0);
          setNotice("");
          setStorageError("");
          lastSaved.current = null;
          setRows([]);
          setErrors([]);
          setProgress({
            stage: "starting",
            current: 0,
            total: 0,
            message: data.stageProgress?.message as string,
          });
          break;
        }
        case "book-load": {
          const ev = data as BookLoadEvent;
          const sp = ev.stageProgress;
          setProgress({
            stage: "matching",
            current: Number(sp?.current ?? 0),
            total: Number(sp?.total ?? 0),
            message: sp?.message as string,
            bookTitle: ev.title,
            bookAuthor: ev.author,
          });
          break;
        }
        case "book-upload": {
          const ev = data as BookUploadEvent;
          setProgress((prev) => ({
            stage: "saving",
            current: ev.processed,
            total: ev.total,
            message: ev.stageProgress?.message as string,
            uploadedCount: (prev?.uploadedCount ?? 0) + (ev.book && !ev.book.alreadyExists ? 1 : 0),
          }));
          if (ev.book) {
            setRows((prev) => {
              const matches = (r: ImportRow) => r.success && r.hiveId === ev.book.hiveId;
              if (!prev.some(matches)) return prev.concat([{ success: true, ...ev.book }]);
              return ev.book.reviewBackfilled ||
                ev.book.readingRepaired ||
                ev.book.updatedFromGoodreads
                ? prev.map((r) =>
                    r.success && matches(r)
                      ? {
                          ...r,
                          ...ev.book,
                          success: true,
                          alreadyExists: r.alreadyExists,
                          reviewBackfilled: r.reviewBackfilled || ev.book.reviewBackfilled,
                          readingRepaired: r.readingRepaired || ev.book.readingRepaired,
                          updatedFromGoodreads:
                            r.updatedFromGoodreads || ev.book.updatedFromGoodreads,
                        }
                      : r,
                  )
                : prev;
            });
          }
          break;
        }
        case "book-failed": {
          const ev = data as BookFailedEvent;
          setRows((prev) => {
            const newTitle = normalizeStr(ev.failedBook.title);
            const newAuthor = normalizeStr(ev.failedBook.author);
            const exists = prev.some(
              (r) =>
                !r.success &&
                r.rowNumber === ev.failedBook.rowNumber &&
                r.hiveId === ev.failedBook.hiveId &&
                normalizeStr(r.title) === newTitle &&
                normalizeStr((r as any).author) === newAuthor,
            );
            return exists ? prev : prev.concat([{ success: false, ...ev.failedBook }]);
          });
          break;
        }
        case "import-error": {
          const ev = data as ImportErrorEvent;
          if (ev.code !== "rate_limited") setErrors((prev) => [...prev, ev.error]);
          setProgress((prev) => progressAfterImportError(prev, ev));
          break;
        }
        case "import-complete": {
          const sp = data.stageProgress;
          setProgress((prev) => ({
            stage: "complete",
            current: Number(sp?.current ?? 0),
            total: Number(sp?.total ?? 0),
            message: sp?.message as string,
            uploadedCount: prev?.uploadedCount ?? 0,
            shareText: (data as any).shareText,
          }));
          break;
        }
      }
    };
    window.addEventListener("bookhive:import-event" as any, handler);
    return () => window.removeEventListener("bookhive:import-event" as any, handler);
  }, []);

  const [saveError, setSaveError] = useState("");
  const deleting = useRef(new Set<string>());
  const mapRow = (hiveId: string, change: (row: SuccessfulRow) => SuccessfulRow) => {
    setRows((prev) => prev.map((r) => (r.success && r.hiveId === hiveId ? change(r) : r)));
  };
  const updateRow = async (row: SuccessfulRow, sent: RowEdit) => {
    setSaveError("");
    mapRow(row.hiveId, (r) => ({ ...r, ...sent }));
    const result = await updateBookApi(row.hiveId, sent);
    const stored = result.ok && result.userBook ? result.userBook : row;
    mapRow(row.hiveId, (r) =>
      settleRowEdit(r, sent, {
        status: stored.status ?? undefined,
        stars: stored.stars ?? undefined,
      }),
    );
    if (!result.ok) setSaveError(`Your change to ${row.title} could not be saved.`);
  };
  const deleteRow = async ({ hiveId, title }: SuccessfulRow) => {
    if (deleting.current.has(hiveId)) return;
    deleting.current.add(hiveId);
    setSaveError("");
    const result = await deleteBookApi(hiveId);
    deleting.current.delete(hiveId);
    if (result.ok) setRows((prev) => prev.filter((r) => !(r.success && r.hiveId === hiveId)));
    else setSaveError(`${title} could not be removed.`);
  };

  const successRows = useMemo(
    () =>
      rows
        .filter((r) => r.success)
        .sort((a, b) =>
          (a as any).title.localeCompare((b as any).title, undefined, {
            sensitivity: "base",
          }),
        ),
    [rows],
  );
  const pending = useMemo(() => {
    const failures = rows.filter((r) => !r.success);
    // The first saved row is the reader's place in the queue.
    if (!progress) return failures;
    return failures.sort(comparePending);
  }, [rows, progress]);

  const alreadyCount = successRows.filter((r) => r.alreadyExists).length;
  const ready = !progress || progress.stage === "complete" || progress.stage === "error";
  const current = pending[position];
  // Freeze the starting count: deleting a book or leaving one out must not move the goal.
  const total = matchingTotal ?? successRows.length + pending.length;
  useEffect(() => {
    if (ready && pending.length && matchingTotal === null) setMatchingTotal(total);
  }, [ready, pending.length, matchingTotal, total]);
  const store = (list: Pending[], explicit = false) => {
    if (!storageKey) return;
    try {
      const previous = localStorage.getItem(storageKey);
      if (previous !== lastSaved.current) {
        if (!explicit) {
          setRemember(false);
          setStorageError(
            "Your saved list changed in another tab. Open Import books again to see it.",
          );
          return;
        }
        if (
          previous &&
          !window.confirm(
            "Replace your earlier unfinished list on this browser? Your books in My Books will stay the same.",
          )
        )
          return;
      }
      const value = list.length ? JSON.stringify({ list, total }) : null;
      if (value) localStorage.setItem(storageKey, value);
      else localStorage.removeItem(storageKey);
      lastSaved.current = value;
      setRemember(!!value);
      setStorageError("");
    } catch {
      setRemember(false);
      setStorageError(
        "We couldn’t update this browser’s copy. Keep this page open to continue. An earlier copy may still be saved.",
      );
    }
  };
  const saveList = (list: Pending[], index: number, explicit = false) =>
    store([...list.slice(index), ...list.slice(0, index)], explicit);
  const skipCurrent = () => {
    if (!current || busy) return;
    if (remember) saveList(pending, position + 1);
    goTo(position + 1, `Skipped ${current.title} for now. It’s still on your list to match.`);
  };
  const leaveUnchanged = () => {
    if (!current || busy) return;
    const next = pending.filter((r) => r !== current);
    if (remember) saveList(next, position);
    setUnchanged((n) => n + 1);
    setRows(rows.filter((r) => r !== current));
    goTo(position, next.length || !progress ? `Left ${current.title} unchanged.` : "");
  };
  const reviewsAdded = successRows.filter((r) => r.reviewBackfilled).length;
  const readingsRepaired = successRows.filter((r) => r.readingRepaired).length;
  const updated = successRows.filter((r) => r.updatedFromGoodreads).length;

  const onImportMore = () => {
    if (
      busy ||
      (pending.length &&
        !remember &&
        !window.confirm(
          "Leave without saving your unfinished list? Choose Cancel, then Save for later to keep it.",
        ))
    )
      return;
    const upload = document.getElementById("import-card");
    upload?.classList.remove("hidden");
    upload?.scrollIntoView({ block: "start" });
  };

  return (
    <div className="space-y-6">
      {/* Progress */}
      {progress && <ProgressCard progress={progress} onImportMore={onImportMore} />}

      {/* Errors */}
      {errors.length > 0 && (
        <div className="rounded-md border border-destructive/50 bg-destructive/10 p-4">
          <div className="flex items-start gap-3">
            <svg
              className="mt-0.5 h-5 w-5 shrink-0 text-destructive"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="2"
                d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L3.34 16.5c-.77.833.192 2.5 1.732 2.5z"
              />
            </svg>
            <div className="min-w-0 flex-1 space-y-1">
              <div className="text-sm font-medium text-destructive">
                Import errors ({errors.length})
              </div>
              <div className="max-h-32 overflow-y-auto">
                {errors.map((err, i) => (
                  <div key={i} className="text-sm text-destructive/80">
                    {err}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {ready && !pending.length && (progress || notice || storageError) && (
        <div
          ref={heading}
          tabIndex={-1}
          className="scroll-mt-24 space-y-2 [overflow-wrap:anywhere]"
        >
          {progress?.stage !== "error" && (
            <ImportOutcome
              added={successRows.length - alreadyCount}
              existing={alreadyCount}
              unchanged={unchanged}
              resumed={!progress}
              errors={!!errors.length}
            />
          )}
          {notice && <p>{notice}</p>}
          {storageError && (
            <p role="alert" className="text-destructive">
              {storageError}
            </p>
          )}
          <div>
            {updated > 0 && (
              <div className="text-sm tabular-nums text-muted-foreground">
                Updated from Goodreads: {updated}
              </div>
            )}
            {reviewsAdded > 0 && (
              <div className="text-sm tabular-nums text-muted-foreground">
                Reviews added: {reviewsAdded}
              </div>
            )}
            {readingsRepaired > 0 && (
              <div className="text-sm tabular-nums text-muted-foreground">
                Reading records corrected: {readingsRepaired}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Failed imports */}
      {ready && pending.length > 0 && (
        <div
          ref={heading}
          tabIndex={-1}
          className="flex scroll-mt-24 flex-wrap items-start rounded-xl bg-card p-2 shadow-sm [overflow-wrap:anywhere]"
        >
          <div className="w-full px-4 pt-3">
            <p role="status" className="font-medium">
              {notice}
            </p>
            {current && importAction(current) !== "inspect" && (
              <h2 className="font-semibold">
                {importAction(current) === "review" ? "Add your review?" : "Match your books"}
              </h2>
            )}
            {total > 0 && <MatchingProgress total={total} left={pending.length} />}
            {storageError && (
              <p role="alert" className="text-destructive">
                {storageError}
              </p>
            )}
          </div>
          {current ? (
            <>
              <div className="w-full min-w-0">
                <FailedRow
                  viewer={viewer}
                  key={JSON.stringify([
                    current.rowNumber,
                    current.hiveId,
                    current.title,
                    current.author,
                    current.reason,
                    current.reviewCid,
                  ])}
                  row={current}
                  onSkip={skipCurrent}
                  onKeep={leaveUnchanged}
                  onSaving={setBusy}
                  onResolved={(success) => {
                    if (success.alreadyExists && !success.reviewBackfilled) {
                      const next = pending.filter((r) => r !== current);
                      if (remember) saveList(next, position);
                      const remaining = rows.filter((r) => r !== current);
                      setRows(
                        remaining.some((r) => r.success && r.hiveId === success.hiveId)
                          ? remaining
                          : [...remaining, success],
                      );
                      goTo(position, `${success.title} was already in My Books. Nothing changed.`);
                      return;
                    }
                    const remaining = rows
                      .filter((r) => r !== current && !(r.success && r.hiveId === success.hiveId))
                      .map((r) =>
                        !r.success && r.hiveId === success.hiveId && r.reviewCid
                          ? { ...r, reviewCid: undefined }
                          : r,
                      );
                    const next = remaining.filter((r) => !r.success);
                    if (progress) next.sort(comparePending);
                    const index = position;
                    if (remember) saveList(next, index);
                    setRows([...remaining, success]);
                    goTo(
                      index,
                      !next.length && progress?.stage === "complete"
                        ? ""
                        : success.reviewBackfilled
                          ? `Review added to ${success.title}.`
                          : `Added ${success.title} to My Books.`,
                    );
                  }}
                />
              </div>
              <div className="flex min-w-0 flex-auto flex-wrap items-center gap-3 px-4">
                {importAction(current) === "inspect" && (
                  <button
                    type="button"
                    className="btn btn-primary min-h-11"
                    disabled={busy}
                    onClick={leaveUnchanged}
                  >
                    Leave unchanged and {pending.length === 1 ? "finish" : "continue"}
                  </button>
                )}
                {importAction(current) !== "match" && (
                  <button
                    type="button"
                    className="btn btn-outline min-h-11"
                    disabled={busy}
                    onClick={skipCurrent}
                  >
                    Skip for now
                  </button>
                )}
                {(pending.length > 1 || importAction(current) !== "inspect") && (
                  <button
                    type="button"
                    className="focus-ring min-h-11 text-sm text-muted-foreground"
                    aria-expanded={optionsOpen}
                    aria-controls="matching-options"
                    onClick={() => setOptionsOpen(!optionsOpen)}
                  >
                    <span aria-hidden="true">{optionsOpen ? "▾ " : "▸ "}</span>More options
                  </button>
                )}
              </div>
              <div
                id="matching-options"
                hidden={!optionsOpen}
                className="order-last w-full min-w-0 px-4 pb-3"
              >
                <div className="flex flex-col-reverse items-start gap-2 rounded-lg bg-muted/50 p-3 text-sm">
                  {importAction(current) !== "inspect" && (
                    <button
                      type="button"
                      className="min-h-11 underline"
                      disabled={busy}
                      onClick={() => {
                        if (
                          !window.confirm(
                            `Leave “${current.title}” off this list? It won’t come up again in this import. Nothing in My Books will change.`,
                          )
                        )
                          return;
                        leaveUnchanged();
                      }}
                    >
                      Leave out of import
                    </button>
                  )}
                  {pending.length > 1 && (
                    <label className="flex w-full min-w-0 flex-col gap-2">
                      Jump to another book
                      <select
                        className="min-h-11 w-full min-w-0 rounded-md border border-foreground/20 bg-card pl-2 pr-8"
                        disabled={busy}
                        value={String(position)}
                        onChange={(e) => {
                          const index = Number((e.target as HTMLSelectElement).value);
                          if (remember) saveList(pending, index);
                          goTo(index);
                        }}
                      >
                        {pending.map((row, i) => (
                          <option key={i} value={String(i)}>
                            {i + 1}. {row.title} — {row.author}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              </div>
            </>
          ) : (
            pending.length > 0 && (
              <div className="w-full p-4">
                <p>
                  You’ve reached the end. You can try the skipped books again whenever you’re ready.
                </p>
                <button
                  type="button"
                  className="btn btn-primary mt-3 min-h-11"
                  onClick={() => goTo(0)}
                >
                  Try skipped books again
                </button>
              </div>
            )
          )}
          {pending.length > 0 && storageKey && (
            <div className="px-4 pb-2 text-sm">
              {remember ? (
                <>
                  <p>
                    Progress saved in this browser. Come back through{" "}
                    <strong>My Books → Import books</strong>.
                  </p>
                  <button
                    type="button"
                    className="min-h-11 underline"
                    disabled={busy}
                    onClick={() => {
                      if (
                        window.confirm(
                          "Remove the saved list from this browser? You can keep matching until you leave this page. My Books won’t change.",
                        )
                      )
                        store([]);
                    }}
                  >
                    Remove saved list
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="min-h-11 underline underline-offset-4"
                    disabled={busy}
                    onClick={() => {
                      if (
                        window.confirm(
                          "Save the remaining books and their reviews in this browser? Only do this on a device you trust.",
                        )
                      )
                        saveList(pending, position, true);
                    }}
                  >
                    Save for later
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}
      {ready && (progress || rows.length > 0 || notice) && (
        <div className="flex flex-wrap items-center gap-3">
          <a
            className={pending.length ? "btn btn-outline min-h-11" : "btn btn-primary min-h-11"}
            href="/my-books"
            target={pending.length ? "_blank" : undefined}
            rel="noopener"
          >
            {pending.length ? "Open My Books in a new tab" : "Go to My Books"}
          </a>
          {(!progress || progress.stage === "complete") && (
            <button
              className="btn btn-outline min-h-11"
              type="button"
              disabled={busy}
              onClick={onImportMore}
            >
              Import another list
            </button>
          )}
          {progress?.stage === "complete" && progress.shareText && successRows.length > 0 && (
            <a
              className="inline-flex min-h-11 items-center underline"
              href={`https://bsky.app/intent/compose?text=${progress.shareText}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Share on Bluesky
            </a>
          )}
        </div>
      )}

      {/* Keep the report open when readers check a book. */}
      {successRows.length > 0 && (
        <section className="overflow-hidden rounded-xl bg-card shadow-sm">
          <h2 className="flex items-baseline gap-2 px-5 pt-5 pb-2 text-lg font-semibold">
            Books in library
            <span className="text-sm font-normal text-muted-foreground tabular-nums">
              {successRows.length}
            </span>
          </h2>
          {saveError && (
            <p role="alert" className="px-5 pb-2 text-sm text-destructive">
              {saveError}
            </p>
          )}
          {/* Desktop: table view */}
          <div className="hidden md:block max-h-[480px] overflow-y-auto">
            <table className="w-full table-fixed text-left [&_select]:border-0 [&_select]:bg-transparent [&_select]:pr-8 [&_select]:text-sm [&_select]:text-inherit [&_select]:shadow-none [&_select:hover]:bg-foreground/5 [&_option]:text-foreground [&_option]:bg-card">
              <thead className="sticky top-0 z-10 bg-card text-sm text-muted-foreground [&_th]:py-2 [&_th]:font-medium">
                <tr>
                  <th scope="col" className="px-5">
                    Book
                  </th>
                  <th scope="col" className="w-40 px-4">
                    Status
                  </th>
                  <th scope="col" className="w-44 px-4">
                    Rating
                  </th>
                  <th scope="col" className="w-16">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {successRows.map((row) => (
                  <SuccessRow
                    key={row.hiveId}
                    row={row}
                    onUpdate={(next) => void updateRow(row, next)}
                    onDelete={() => void deleteRow(row)}
                  />
                ))}
              </tbody>
            </table>
          </div>
          {/* Mobile: compact card list */}
          <div className="md:hidden max-h-[480px] overflow-y-auto">
            {successRows.map((row) => (
              <SuccessCard key={row.hiveId} row={row} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
