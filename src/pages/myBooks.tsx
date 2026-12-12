import type { FC } from "hono/jsx";
import type { TrackedBook } from "../types";
import { TrackedBooks } from "./components/TrackedBooks";

export const MyBooks: FC<{ books: TrackedBook[] }> = ({ books }) => (
  <div class="reading-desk space-y-6">
    <div class="desk-heading">
      <img src="/shelf-stack.svg" alt="" width="96" height="80" />
      <h1 class="text-foreground text-3xl font-bold tracking-tight">My Books</h1>
      <a href="/import" class="btn btn-outline min-h-10">
        Import books
      </a>
      <p class="text-muted-foreground col-span-2">
        Search your collection, rate books, and update your progress.
      </p>
    </div>
    {books.length ? (
      <TrackedBooks books={books} />
    ) : (
      <div class="card empty">
        <img src="/storytime.svg" width="245" height="191" alt="" />
        <h2 class="empty-title">Your reading starts here</h2>
        <p class="empty-description">
          Find your first book, or bring your reading history with you.
        </p>
        <div class="mt-4 flex flex-wrap justify-center gap-3">
          <a href="/search" data-open-search class="btn btn-primary min-h-10">
            Find a book
          </a>
          <a href="/import" class="btn btn-outline min-h-10">
            Import books
          </a>
        </div>
      </div>
    )}
  </div>
);
