import { useCallback, useEffect, useRef, useState, type FC } from "hono/jsx/dom";

import type { HiveBook } from "../../types";
import { BOOK_STATUS, BOOK_STATUS_OPTIONS } from "../../constants";
import { SearchPalette } from "./SearchPalette";
import { PersonalBookCard } from "./library/PersonalBookCard";
import { ShelfTabs } from "./library/ShelfTabs";
import { AlsoTracking, UnaddedBooks, UnlinkedBooks } from "./library/SyncDocumentSections";
import {
  partitionSyncDocs,
  type PersonalBook,
  type Shelf,
  type SyncBookChoice,
  type SyncDoc,
  type SyncLinkAttempt,
  type SyncLinkResult,
} from "./library/types";
import { formatBytes } from "../../lib/formatBytes";
import { BookOpen } from "../../pages/components/icons";
import { ProgressMeter } from "../../pages/components/ProgressMeter";

const PAGE_SIZE = 24;

/** What the SearchPalette selection should be applied to once a book is picked. */
type LinkTarget = { kind: "book"; contentHash: string } | { kind: "document"; document: string };

const postJson = (url: string, body: unknown): Promise<Response> =>
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

// Bypass the browser cache — these endpoints sit behind the app's `etag` middleware, so a plain re-fetch after a mutation would replay pre-mutation state.
const getJson = (url: string): Promise<Response> => fetch(url, { cache: "no-store" });

/** Usage against the per-user quota. Warns from 80%. */
const StorageMeter: FC<{ storage: { usedBytes: number; quotaBytes: number } | null }> = ({
  storage,
}) => {
  if (!storage || storage.quotaBytes <= 0) return null;
  const ratio = Math.min(1, storage.usedBytes / storage.quotaBytes);
  const pct = Math.round(ratio * 100);
  const full = ratio >= 1;
  const barColor = full ? "bg-destructive" : ratio >= 0.8 ? "bg-amber-500" : "bg-primary";

  return (
    <div class="mt-4 flex flex-col gap-1.5 text-xs text-muted-foreground">
      <div class="flex items-center justify-between">
        <span>
          {formatBytes(storage.usedBytes)} of {formatBytes(storage.quotaBytes)} used
        </span>
        <span>{pct}%</span>
      </div>
      <ProgressMeter percent={pct} minWidth={1} barClass={barColor} label="Library storage used" />
      {full && <span class="text-destructive">Library full — delete a book to upload more.</span>}
    </div>
  );
};

/**
 * The personal library manager: the OPDS catalog and e-reader sync progress in
 * one view. Personal books and synced documents are keyed by the same
 * KOReader partial MD5, so a document with a matching file folds into the
 * grid card instead of being listed separately.
 */
export const LibraryManager: FC = () => {
  const [books, setBooks] = useState<PersonalBook[] | null>(null);
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(false);

  const [docs, setDocs] = useState<SyncDoc[]>([]);
  const [shelves, setShelves] = useState<Shelf[]>([]);
  const [shelvesLoaded, setShelvesLoaded] = useState(false);
  const [totalBooks, setTotalBooks] = useState(0);
  const [storage, setStorage] = useState<{ usedBytes: number; quotaBytes: number } | null>(null);

  const [activeShelfId, setActiveShelfId] = useState<number | null>(null);
  const [linkTarget, setLinkTarget] = useState<LinkTarget | null>(null);
  const [linkAttempts, setLinkAttempts] = useState<Record<string, SyncLinkAttempt>>({});
  const [linkResult, setLinkResult] = useState<SyncLinkResult | null>(null);
  const linkingDocuments = useRef(new Set<string>());
  const openPaletteRef = useRef<((initialQuery?: string) => void) | null>(null);

  // ── Fetching ──

  const libraryUrl = (shelfId: number | null, from?: string): string => {
    const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
    if (shelfId != null) params.set("shelfId", String(shelfId));
    if (from) params.set("cursor", from);
    return `/xrpc/buzz.bookhive.getPersonalLibrary?${params}`;
  };

  const fetchBooks = useCallback((shelfId: number | null) => {
    // Deliberately not clearing `books` — blanking the grid on tab switch causes a layout jump, so we dim instead.
    setRefreshing(true);
    setError(false);
    getJson(libraryUrl(shelfId))
      .then((r) => {
        if (!r.ok) throw new Error("Failed");
        return r.json();
      })
      .then(
        (d: {
          books: PersonalBook[];
          total?: number;
          cursor?: string;
          storage?: { usedBytes: number; quotaBytes: number };
        }) => {
          setBooks(d.books);
          setCursor(d.cursor);
          if (shelfId === null) setTotalBooks(d.total ?? d.books.length);
          // Rides along on the list refetch every mutation already triggers, so the usage bar stays current with no extra request.
          if (d.storage) setStorage(d.storage);
        },
      )
      .catch(() => setError(true))
      .finally(() => setRefreshing(false));
  }, []);

  const loadMore = () => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    getJson(libraryUrl(activeShelfId, cursor))
      .then((r) => {
        if (!r.ok) throw new Error("Failed");
        return r.json();
      })
      .then((d: { books: PersonalBook[]; cursor?: string }) => {
        setBooks((prev) => [...(prev ?? []), ...d.books]);
        setCursor(d.cursor);
      })
      .catch(() => {
        // leave the cursor in place so the user can retry
      })
      .finally(() => setLoadingMore(false));
  };

  const fetchShelves = useCallback(() => {
    getJson("/library/shelves")
      .then((r) => {
        if (!r.ok) throw new Error("Failed");
        return r.json();
      })
      .then((d: { shelves: Shelf[] }) => setShelves(d.shelves))
      .catch(() => {
        // a missing shelf list just means no tabs
      })
      .finally(() => setShelvesLoaded(true));
  }, []);

  const fetchDocs = useCallback(() => {
    getJson("/library/sync/documents")
      .then((r) => {
        if (!r.ok) throw new Error("Failed");
        return r.json();
      })
      .then((d: { documents: SyncDoc[] }) => setDocs(d.documents))
      .catch(() => {}); // Keep the last known documents if a refresh fails.
  }, []);

  useEffect(() => {
    fetchBooks(activeShelfId);
  }, [activeShelfId, fetchBooks]);

  useEffect(() => {
    fetchShelves();
    fetchDocs();
  }, [fetchShelves, fetchDocs]);

  // Uploading is a full form POST + redirect, so returning via bfcache would otherwise show a stale grid.
  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      fetchBooks(activeShelfId);
      fetchShelves();
      fetchDocs();
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, [activeShelfId, fetchBooks, fetchShelves, fetchDocs]);

  // ── Book actions ──

  const patchBook = (contentHash: string, patch: Partial<PersonalBook>) =>
    setBooks((prev) =>
      (prev ?? []).map((b) => (b.contentHash === contentHash ? { ...b, ...patch } : b)),
    );

  const handleUnlink = async (contentHash: string) => {
    try {
      const res = await postJson("/xrpc/buzz.bookhive.unlinkPersonalBook", { contentHash });
      if (!res.ok) throw new Error("Failed");
      patchBook(contentHash, { hiveId: null });
      fetchDocs();
    } catch {
      // the card stays linked and the user can retry
    }
  };

  const handleDelete = async (contentHash: string) => {
    const previous = books;
    setBooks((prev) => (prev ?? []).filter((b) => b.contentHash !== contentHash));
    setTotalBooks((n) => Math.max(0, n - 1));
    try {
      const res = await postJson("/xrpc/buzz.bookhive.deletePersonalBook", { contentHash });
      if (!res.ok) throw new Error("Failed");
      // Refetch rather than subtract the deleted size locally — `storage` is the server's SUM(sizeBytes), and the list response carries it for free.
      fetchBooks(activeShelfId);
      // The file is gone but its sync document may live on, so it can reappear in the triage/tracking sections.
      fetchDocs();
      fetchShelves();
    } catch {
      setBooks(previous);
      setTotalBooks((n) => n + 1);
    }
  };

  // ── Linking (shared by grid cards and sync document rows) ──

  const startLinkBook = (book: PersonalBook) => {
    setLinkTarget({ kind: "book", contentHash: book.contentHash });
    openPaletteRef.current?.(book.title);
  };

  const startLinkDoc = (doc: SyncDoc) => {
    setLinkTarget({ kind: "document", document: doc.document });
    openPaletteRef.current?.(doc.title || doc.filename || undefined);
  };

  const handleSelectBook = async (hiveBook: HiveBook) => {
    const target = linkTarget;
    setLinkTarget(null);
    if (!target) return;
    if (target.kind === "document") {
      await saveDocumentLink(target.document, { hiveId: hiveBook.id, bookTitle: hiveBook.title });
      return;
    }

    try {
      const res = await postJson("/xrpc/buzz.bookhive.linkPersonalBook", {
        contentHash: target.contentHash,
        hiveId: hiveBook.id,
      });
      if (!res.ok) throw new Error("Failed");
      // Re-fetch the linked catalogue fields while preserving the file's title/authors.
      fetchBooks(activeShelfId);
      fetchDocs();
    } catch {
      // nothing changes; the row keeps its "Link to book" button
    }
  };

  const saveDocumentLink = async (document: string, choice: SyncBookChoice) => {
    if (linkingDocuments.current.has(document)) return;
    linkingDocuments.current.add(document);
    setLinkResult(null);
    setLinkAttempts((previous) => ({ ...previous, [document]: { choice, state: "pending" } }));
    try {
      const res = await postJson("/library/sync/link", {
        document,
        hiveId: choice.hiveId,
      });
      if (!res.ok) throw new Error("Failed");
      const result: SyncLinkResult = await res.json();
      setDocs((previous) =>
        previous.map((doc) =>
          doc.document === document
            ? {
                ...doc,
                hiveId: result.hiveId,
                bookTitle: result.bookTitle,
                bookAuthors: result.bookAuthors,
                tracked: true,
                dismissed: false,
              }
            : doc.hiveId === result.hiveId
              ? { ...doc, tracked: true }
              : doc,
        ),
      );
      setLinkAttempts(({ [document]: _, ...remaining }) => remaining);
      setLinkResult(result);
      fetchDocs();
    } catch {
      setLinkAttempts((previous) => ({ ...previous, [document]: { choice, state: "failed" } }));
    } finally {
      linkingDocuments.current.delete(document);
    }
  };

  // ── Sync document actions ──

  // Mark a document as having no BookHive counterpart. There is no un-dismiss action — linking the document to a book overwrites the sentinel.
  const dismissDocument = async (document: string) => {
    const previous = docs;
    setDocs((prev) =>
      prev.map((d) => (d.document === document ? { ...d, dismissed: true, hiveId: null } : d)),
    );
    try {
      const res = await postJson("/library/sync/dismiss", { document, dismissed: true });
      if (!res.ok) throw new Error("Failed");
    } catch {
      setDocs(previous);
    }
  };

  const handleRenameDoc = async (document: string, title: string) => {
    const previous = docs;
    setDocs((prev) => prev.map((d) => (d.document === document ? { ...d, title } : d)));
    try {
      const res = await postJson("/library/sync/rename", { document, title });
      if (!res.ok) throw new Error("Failed");
    } catch {
      setDocs(previous);
    }
  };

  /** Discard the e-reader progress we hold for a document. */
  const handleDeleteDoc = async (document: string) => {
    const previous = docs;
    setDocs((prev) => prev.filter((d) => d.document !== document));
    try {
      const res = await postJson("/library/sync/delete", { document });
      if (!res.ok) throw new Error("Failed");
    } catch {
      setDocs(previous);
    }
  };

  // ── Shelf actions ──

  const handleCreateShelf = async (name: string): Promise<string | null> => {
    try {
      const res = await postJson("/xrpc/buzz.bookhive.createPersonalShelf", { name });
      if (!res.ok) {
        return res.status === 409 || res.status === 400
          ? "A shelf with that name already exists."
          : "Could not create shelf.";
      }
      const data = (await res.json()) as { shelf: Shelf };
      setShelves((prev) => [...prev, data.shelf].sort((a, b) => a.name.localeCompare(b.name)));
      return null;
    } catch {
      return "Could not create shelf.";
    }
  };

  const handleRenameShelf = async (id: number, name: string): Promise<string | null> => {
    try {
      const res = await postJson("/xrpc/buzz.bookhive.updatePersonalShelf", { id, name });
      if (!res.ok) {
        return res.status === 409 || res.status === 400
          ? "A shelf with that name already exists."
          : "Could not rename shelf.";
      }
      const data = (await res.json()) as { shelf: Shelf };
      setShelves((prev) =>
        prev
          .map((s) => (s.id === id ? data.shelf : s))
          .sort((a, b) => a.name.localeCompare(b.name)),
      );
      return null;
    } catch {
      return "Could not rename shelf.";
    }
  };

  const handleDeleteShelf = async (id: number): Promise<void> => {
    const previous = shelves;
    setShelves((prev) => prev.filter((s) => s.id !== id));
    if (activeShelfId === id) setActiveShelfId(null);
    setBooks((prev) =>
      (prev ?? []).map((b) => ({ ...b, shelfIds: (b.shelfIds ?? []).filter((s) => s !== id) })),
    );
    try {
      const res = await postJson("/xrpc/buzz.bookhive.deletePersonalShelf", { id });
      if (!res.ok) throw new Error("Failed");
    } catch {
      setShelves(previous);
      fetchBooks(activeShelfId);
    }
  };

  const setMembership = (contentHash: string, shelfId: number, member: boolean) => {
    setBooks((prev) =>
      (prev ?? []).map((b) => {
        if (b.contentHash !== contentHash) return b;
        const ids = new Set(b.shelfIds ?? []);
        if (member) ids.add(shelfId);
        else ids.delete(shelfId);
        return { ...b, shelfIds: [...ids] };
      }),
    );
    setShelves((prev) =>
      prev.map((s) =>
        s.id === shelfId ? { ...s, bookCount: Math.max(0, s.bookCount + (member ? 1 : -1)) } : s,
      ),
    );
  };

  const handleAddToShelf = async (shelfId: number, contentHash: string) => {
    setMembership(contentHash, shelfId, true);
    try {
      const res = await postJson("/xrpc/buzz.bookhive.addToPersonalShelf", {
        shelfId,
        contentHash,
      });
      if (!res.ok) throw new Error("Failed");
    } catch {
      setMembership(contentHash, shelfId, false);
    }
  };

  const handleRemoveFromShelf = async (shelfId: number, contentHash: string) => {
    setMembership(contentHash, shelfId, false);
    // When browsing that shelf, the book also leaves the current view.
    const wasVisible = activeShelfId === shelfId;
    if (wasVisible) setBooks((prev) => (prev ?? []).filter((b) => b.contentHash !== contentHash));
    try {
      const res = await postJson("/xrpc/buzz.bookhive.removeFromPersonalShelf", {
        shelfId,
        contentHash,
      });
      if (!res.ok) throw new Error("Failed");
    } catch {
      setMembership(contentHash, shelfId, true);
      if (wasVisible) fetchBooks(activeShelfId);
    }
  };

  // ── Partition the sync documents ──

  // Adding a matched book is always the user's explicit choice; a `hiveId`
  // alone only means we know which catalogue book the document is.
  const { unadded, unlinked, tracked: trackedDocs } = partitionSyncDocs(docs);

  const isEmptyGrid = !error && books !== null && books.length === 0;
  const linkedStatus =
    linkResult?.status === BOOK_STATUS.FINISHED
      ? "Finished"
      : BOOK_STATUS_OPTIONS.find(({ value }) => value === linkResult?.status)?.label;

  return (
    <div>
      <div role="status" aria-atomic="true">
        {linkResult && (
          <p class="mb-4 text-sm">
            <a
              class="inline-flex min-h-10 items-center underline"
              href={`/books/${linkResult.hiveId}`}
            >
              {linkResult.bookTitle}
            </a>{" "}
            {linkResult.added ? "added to My Books" : "linked to your e-reader"}
            {linkedStatus && ` · ${linkedStatus}`}
          </p>
        )}
      </div>
      <UnaddedBooks
        docs={unadded}
        attempts={linkAttempts}
        onSave={saveDocumentLink}
        onChoose={startLinkDoc}
      />
      <UnlinkedBooks
        docs={unlinked}
        attempts={linkAttempts}
        onSave={saveDocumentLink}
        onLink={startLinkDoc}
        onDismiss={(document) => void dismissDocument(document)}
      />

      {shelvesLoaded && (
        <ShelfTabs
          shelves={shelves}
          totalBooks={totalBooks}
          activeShelfId={activeShelfId}
          onSelect={setActiveShelfId}
          onCreate={handleCreateShelf}
          onRename={handleRenameShelf}
          onDelete={handleDeleteShelf}
        />
      )}

      <StorageMeter storage={storage} />

      {error && (
        <p class="mt-6 text-sm text-muted-foreground">
          Could not load your library. Try reloading the page.
        </p>
      )}

      {!error && books === null && (
        <p class="mt-6 text-sm text-muted-foreground">Loading your library...</p>
      )}

      {isEmptyGrid && (
        <div class="mt-6 rounded-lg border border-dashed border-border px-6 py-10 text-center">
          <BookOpen class="mx-auto size-10 text-muted-foreground/50" />
          <p class="mt-3 text-sm text-muted-foreground">
            {activeShelfId !== null
              ? 'No books on this shelf yet. Add them from the "All books" tab.'
              : 'No books in your library yet. Use "Upload books" to add one.'}
          </p>
        </div>
      )}

      {books !== null && books.length > 0 && (
        <>
          <ul
            class={`mt-6 grid grid-cols-2 gap-4 transition-opacity duration-150 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 ${
              refreshing ? "opacity-50" : ""
            }`}
          >
            {books.map((book) => (
              <PersonalBookCard
                key={book.contentHash}
                book={book}
                shelves={shelves}
                activeShelfId={activeShelfId}
                onLink={startLinkBook}
                onUnlink={(hash) => void handleUnlink(hash)}
                onDelete={(hash) => void handleDelete(hash)}
                onAddToShelf={(shelfId, hash) => void handleAddToShelf(shelfId, hash)}
                onRemoveFromShelf={(shelfId, hash) => void handleRemoveFromShelf(shelfId, hash)}
              />
            ))}
          </ul>

          {cursor && (
            <div class="mt-6 flex justify-center">
              <button
                type="button"
                class="btn btn-secondary min-h-10"
                disabled={loadingMore}
                onClick={loadMore}
              >
                {loadingMore ? "Loading..." : "Load more"}
              </button>
            </div>
          )}
        </>
      )}

      <AlsoTracking
        docs={trackedDocs}
        attempts={linkAttempts}
        onSave={saveDocumentLink}
        onLink={startLinkDoc}
        onRename={handleRenameDoc}
        onDelete={(document) => void handleDeleteDoc(document)}
      />

      <SearchPalette
        isLoggedIn={true}
        onRegisterOpen={(fn) => {
          openPaletteRef.current = fn;
        }}
        onSelectBook={(book) => void handleSelectBook(book)}
        placeholder="Search for the matching book..."
      />
    </div>
  );
};
