import type { listBookShelfPreviews } from "../../data/bookLists";
import { CoverImage } from "./BookCard";

export type ShelfSampleRows = Awaited<ReturnType<typeof listBookShelfPreviews>>;

export function ShelfSample({ books }: { books: ShelfSampleRows }) {
  if (!books.length) return null;
  return (
    <span class="shelf-sample">
      {books.map((row) => (
        <CoverImage
          book={{
            hiveId: row.hiveId,
            title: row.title || row.embeddedTitle || "Unknown book",
            cover: row.cover || row.embeddedCoverUrl,
            thumbnail: row.thumbnail,
          }}
          class="h-16 w-11 rounded object-cover shadow-sm"
        />
      ))}
    </span>
  );
}
