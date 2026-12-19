import { type Child, type FC } from "hono/jsx";
import type { ShelfBook } from "../../types";
import { BOOK_STATUS } from "../../constants";
import { useRequestContext } from "hono/jsx-renderer";
import { BookCard, normalizeBookData } from "./BookCard";
import { listProfileBooks } from "../../data/userShelves";

const NO_BOOKS_FOUND = <p className="text-center text-lg">No books in this list</p>;

function ProfileGrid({ books }: { books: ShelfBook[] }) {
  const grid = (items: ShelfBook[]) => (
    <ul class="reader-covers">
      {items.map((book) => (
        <li class="min-w-0">
          <BookCard variant="dense" showAuthor book={normalizeBookData(book)} />
        </li>
      ))}
    </ul>
  );
  return (
    <>
      {grid(books.slice(0, 8))}
      {books.length > 8 && (
        <details class="reader-more">
          <summary class="cursor-pointer py-3 font-semibold text-primary">
            <span>Show all {books.length} books</span>
            <span>Show fewer books</span>
          </summary>
          {grid(books.slice(8))}
        </details>
      )}
    </>
  );
}

export const BookList: FC<{
  books?: ShelfBook[];
  fallback?: Child;
}> = async ({ books: booksFromProps, fallback }) => {
  const c = useRequestContext();
  const agent = await c.get("ctx").getSessionAgent();
  const books =
    booksFromProps ||
    (agent ? await listProfileBooks({ db: c.get("ctx").db, userDid: agent.did }) : []);

  if (!books?.length) {
    return (fallback || NO_BOOKS_FOUND) as any;
  }

  const readingBooks = (books ?? [])
    .filter((book) => book.status === BOOK_STATUS.READING)
    .sort((a, b) => {
      const aDate = a.bookProgress?.updatedAt || a.startedAt || a.createdAt;
      const bDate = b.bookProgress?.updatedAt || b.startedAt || b.createdAt;
      return new Date(bDate).getTime() - new Date(aDate).getTime();
    });
  const wantBooks = (books ?? []).filter((book) => book.status === BOOK_STATUS.WANTTOREAD);
  const readBooks = (books ?? [])
    .filter((book) => book.status === BOOK_STATUS.FINISHED)
    .sort((a, b) => {
      if (!a.finishedAt && !b.finishedAt) return 0;
      if (!a.finishedAt) return 1;
      if (!b.finishedAt) return -1;
      return new Date(b.finishedAt).getTime() - new Date(a.finishedAt).getTime();
    });

  if (!readingBooks.length && !wantBooks.length && !readBooks.length) {
    return (fallback || NO_BOOKS_FOUND) as any;
  }

  const defaultTab = readingBooks.length ? "reading" : wantBooks.length ? "want" : "read";

  return (
    // `overflow-clip-margin` lets the w-48 book tooltips overhang the grid edge without this panel propagating horizontal scrollable overflow.
    <div class="reader-books relative overflow-x-clip [overflow-clip-margin:5rem]">
      <input
        type="radio"
        id="tab-read"
        name="tabs"
        class="peer/read sr-only"
        disabled={!readBooks.length}
        checked={defaultTab === "read" || undefined}
      />
      <input
        type="radio"
        id="tab-want"
        name="tabs"
        class="peer/want sr-only"
        disabled={!wantBooks.length}
        checked={defaultTab === "want" || undefined}
      />
      <input
        type="radio"
        id="tab-reading"
        name="tabs"
        class="peer/reading sr-only"
        disabled={!readingBooks.length}
        checked={defaultTab === "reading" || undefined}
      />

      <div class="reader-tabs">
        {[
          { id: "reading", label: "Reading", count: readingBooks.length },
          { id: "want", label: "Want to Read", count: wantBooks.length },
          { id: "read", label: "Read", count: readBooks.length },
        ]
          .filter((tab) => tab.count)
          .map(({ id, label, count }) => (
            <label for={`tab-${id}`} id={`label-${id}`}>
              {label} <span class="text-sm tabular-nums">{count}</span>
            </label>
          ))}
      </div>

      {readBooks.length > 0 && (
        <div
          id="tab-read-panel"
          role="region"
          aria-labelledby="label-read"
          class="mt-5 hidden peer-checked/read:block"
        >
          <ProfileGrid books={readBooks} />
        </div>
      )}
      {readingBooks.length > 0 && (
        <div
          id="tab-reading-panel"
          role="region"
          aria-labelledby="label-reading"
          class="mt-5 hidden peer-checked/reading:block"
        >
          <ProfileGrid books={readingBooks} />
        </div>
      )}
      {wantBooks.length > 0 && (
        <div
          id="tab-want-panel"
          role="region"
          aria-labelledby="label-want"
          class="mt-5 hidden peer-checked/want:block"
        >
          <ProfileGrid books={wantBooks} />
        </div>
      )}
    </div>
  );
};
