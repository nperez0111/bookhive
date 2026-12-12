import type { FC, Child } from "hono/jsx";
import type { Book, HiveBook } from "../../types";
import { BOOK_STATUS_MAP } from "../../constants";
import { FallbackCover } from "./fallbackCover";
import { StarDisplay } from "./cards/StarDisplay";
import { coverImageUrl, sourceCoverImageUrl } from "../../core/imageUrl";
import { displayAuthors } from "../../core/authors";
import { hiveRatingToDisplayRating, starsToDisplayRating } from "../../core/rating";

// --- Shared types ---

export type BookCardData = {
  hiveId: string | null;
  title: string;
  authors: string;
  cover?: string | null;
  thumbnail?: string | null;
  rating: number;
  status?: string | null;
  stars?: number | null;
  review?: string | null;
};

type CardBook = Pick<
  Book,
  "hiveId" | "title" | "authors" | "cover" | "thumbnail" | "stars" | "status" | "review"
> & { rating?: number | null };

export function normalizeBookData(book: CardBook | HiveBook): BookCardData {
  const isUserBook = "hiveId" in book;
  const hiveId = isUserBook ? book.hiveId : book.id;
  const stars = isUserBook ? book.stars : null;
  // `rating` on the card is always a *display* rating (0-5) regardless of which stored scale it came from — the only place either conversion happens for a card, so consumers pass it to `StarDisplay` unconverted.
  const rating =
    starsToDisplayRating(stars) ??
    ("rating" in book ? (hiveRatingToDisplayRating(book.rating) ?? 0) : 0);

  return {
    hiveId,
    title: book.title,
    authors: book.authors,
    cover: book.cover,
    thumbnail: book.thumbnail,
    rating,
    status: "status" in book ? book.status : null,
    stars,
    review: "review" in book ? book.review : null,
  };
}

/** Re-exported under its old name for the card components that already import it. */
export const authorsDisplay = displayAuthors;

// --- Shared sub-components ---

export const CoverImage: FC<{
  book: Pick<BookCardData, "hiveId" | "title" | "cover" | "thumbnail">;
  class?: string;
}> = ({ book, class: className }) => {
  if (book.cover || book.thumbnail) {
    return (
      <img
        src={coverImageUrl(book.hiveId) ?? sourceCoverImageUrl(book.cover || book.thumbnail)}
        alt={book.title}
        class={`book-cover ${className ?? ""}`}
        style={book.hiveId ? `--book-cover-name: book-cover-${book.hiveId}` : undefined}
        loading="lazy"
      />
    );
  }
  return (
    <FallbackCover
      className={`book-cover ${className ?? ""}`}
      style={book.hiveId ? `--book-cover-name: book-cover-${book.hiveId}` : undefined}
    />
  );
};

/** Tooltip that appears above or below a book cover on hover. Must be inside a `group` parent. */
export const BookTooltip: FC<{
  book: BookCardData;
  position?: "top" | "bottom";
  showChips?: boolean;
}> = ({ book, position = "top", showChips = true }) => {
  const positionClasses =
    position === "top"
      ? "bottom-full left-1/2 pb-2 -translate-x-1/2"
      : "top-full left-1/2 pt-2 -translate-x-1/2";

  return (
    <div
      class={`pointer-events-none absolute z-20 w-48 max-w-[min(12rem,calc(100vw-2rem))] text-left opacity-0 transition-opacity delay-150 duration-200 group-hover:opacity-100 ${positionClasses}`}
    >
      <div class="relative rounded-lg bg-card px-3 py-2 shadow-lg ring-1 ring-border">
        <h3 class="text-sm font-bold leading-tight text-foreground line-clamp-2">{book.title}</h3>
        <p class="mt-0.5 text-xs text-muted-foreground line-clamp-1">
          By {authorsDisplay(book.authors)}
        </p>
        {book.rating > 0 && (
          <div class="mt-1 flex items-center gap-1.5">
            <StarDisplay rating={book.rating} size="sm" class="flex" />
            <span class="text-xs text-muted-foreground">{book.rating.toFixed(1)}</span>
          </div>
        )}
        {showChips && <StatusChips book={book} />}
        {/* Arrow with border */}
        {position === "top" ? (
          <div class="absolute top-full left-1/2 -translate-x-1/2">
            <div class="border-x-[6px] border-t-[6px] border-x-transparent border-t-border" />
            <div class="-mt-[7px] border-x-[5px] border-t-[5px] border-x-transparent border-t-card" />
          </div>
        ) : (
          <div class="absolute bottom-full left-1/2 -translate-x-1/2">
            <div class="border-x-[6px] border-b-[6px] border-x-transparent border-b-border" />
            <div class="-mt-[5px] border-x-[5px] border-b-[5px] border-x-transparent border-b-card" />
          </div>
        )}
      </div>
    </div>
  );
};

/** Small status/rated/reviewed chip badges */
export const StatusChips: FC<{ book: BookCardData }> = ({ book }) => {
  if (book.status == null && book.stars == null && book.review == null) return null;
  return (
    <div class="mt-1 flex flex-wrap gap-1">
      {book.status != null && book.status in BOOK_STATUS_MAP && (
        <span class="rounded-full bg-muted px-2 py-0.5 text-xs capitalize text-muted-foreground">
          {BOOK_STATUS_MAP[book.status as keyof typeof BOOK_STATUS_MAP]}
        </span>
      )}
      {book.stars != null && (
        <span class="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">rated</span>
      )}
      {book.review != null && (
        <span class="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
          reviewed
        </span>
      )}
    </div>
  );
};

// --- Dense variant ---
// Cover + title below. Tooltip above on hover.

type DenseProps = {
  variant: "dense";
  book: BookCardData;
  class?: string;
  badge?: Child;
  overlay?: Child;
  tooltipPosition?: "top" | "bottom";
  /** Show the author under the title — needed wherever a grid can contain several editions or translations of the same work, or those rows are indistinguishable without hovering. */
  showAuthor?: boolean;
  /** Reserve two title lines and one author line so workspace controls align across a row. */
  reserveTextSpace?: boolean;
};

const DenseCard: FC<DenseProps> = ({
  book,
  class: className,
  badge,
  overlay,
  tooltipPosition = "top",
  showAuthor = false,
  reserveTextSpace = false,
}) => {
  const href = book.hiveId ? `/books/${book.hiveId}` : undefined;
  const Tag = href ? "a" : "div";

  return (
    // `hover:z-30` raises the whole card above unlayered sibling grid items while hovered, so the z-20 tooltip isn't painted under later cards' covers.
    <div class={`relative hover:z-30 ${className ?? ""}`}>
      <div class="group relative">
        <BookTooltip book={book} position={tooltipPosition} />

        <div class="book-cover-frame relative block aspect-[2/3] w-full overflow-hidden rounded-lg shadow-sm transition-[transform,box-shadow] duration-200 group-hover:-translate-y-1 group-hover:shadow-md">
          <Tag {...(href ? { href } : {})} class="block h-full w-full">
            <CoverImage book={book} class="h-full w-full object-cover" />
            {badge}
          </Tag>
          {overlay && (
            <div class="pointer-events-none absolute inset-0 flex flex-col justify-end bg-gradient-to-t from-black/80 via-black/30 to-transparent p-3 opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 [&>*]:pointer-events-auto">
              {overlay}
            </div>
          )}
        </div>
      </div>

      {href ? (
        <a href={href} class="block">
          <h3
            class={`book-title mt-2 text-sm font-semibold leading-tight text-foreground line-clamp-2 ${reserveTextSpace ? "h-[2.5em]" : ""}`}
            style={book.hiveId ? `--book-title-name: book-title-${book.hiveId}` : undefined}
          >
            {book.title}
          </h3>
        </a>
      ) : (
        <h3
          class={`book-title mt-2 text-sm font-semibold leading-tight text-foreground line-clamp-2 ${reserveTextSpace ? "h-[2.5em]" : ""}`}
        >
          {book.title}
        </h3>
      )}
      {showAuthor && (book.authors || reserveTextSpace) && (
        <p
          class={`mt-0.5 text-xs leading-tight text-muted-foreground line-clamp-1 ${reserveTextSpace ? "h-[1.25em]" : ""}`}
        >
          {authorsDisplay(book.authors)}
        </p>
      )}
    </div>
  );
};

// --- List variant ---
// Cover + children below (user info, etc). Tooltip above on hover. No title shown inline.

type ListProps = {
  variant: "list";
  book: BookCardData;
  class?: string;
  children?: Child;
};

const ListCard: FC<ListProps> = ({ book, class: className, children }) => {
  return (
    <div class={`relative hover:z-30 ${className ?? ""}`}>
      <div class="group relative">
        <BookTooltip book={book} position="top" showChips={false} />

        <a
          href={book.hiveId ? `/books/${book.hiveId}` : undefined}
          class="book-cover-frame block overflow-hidden rounded-lg transition-[transform,box-shadow] duration-200 group-hover:-translate-y-1 group-hover:shadow-lg"
        >
          <div class="aspect-[2/3] w-full">
            <CoverImage book={book} class="h-full w-full object-cover" />
          </div>
        </a>
      </div>
      {children && <div class="mt-2">{children}</div>}
    </div>
  );
};

// --- Row variant ---
// Horizontal: cover + title + author + rating. Children slot for extra content.

const rowSizeMap = {
  compact: { cover: "h-16 w-12", titleClamp: "line-clamp-2", textSize: "text-sm" },
  small: { cover: "h-24 w-16", titleClamp: "line-clamp-2", textSize: "text-sm" },
  medium: { cover: "h-36 w-24", titleClamp: "line-clamp-2", textSize: "text-base" },
} as const;

type RowProps = {
  variant: "row";
  book: BookCardData;
  size?: "compact" | "small" | "medium";
  class?: string;
  showStatus?: boolean;
  children?: Child;
};

const RowCard: FC<RowProps> = ({
  book,
  size = "compact",
  class: className,
  showStatus = false,
  children,
}) => {
  const config = rowSizeMap[size];
  const statusLabel =
    showStatus && book.status != null && book.status in BOOK_STATUS_MAP
      ? BOOK_STATUS_MAP[book.status as keyof typeof BOOK_STATUS_MAP]
      : null;

  return (
    <div class={`flex gap-3 min-w-0 ${className ?? ""}`}>
      <a href={book.hiveId ? `/books/${book.hiveId}` : undefined} class="shrink-0">
        <CoverImage book={book} class={`${config.cover} rounded object-cover shrink-0`} />
      </a>
      <div class="min-w-0 flex-1 flex flex-col justify-center">
        <a
          href={book.hiveId ? `/books/${book.hiveId}` : undefined}
          class={`text-foreground hover:text-primary font-semibold ${config.titleClamp} ${config.textSize}`}
        >
          {book.title}
        </a>
        <div class="text-muted-foreground text-xs mt-0.5">{authorsDisplay(book.authors)}</div>
        {(book.rating > 0 || statusLabel) && (
          <div class="mt-1 flex flex-wrap items-center gap-2">
            {book.rating > 0 && <StarDisplay rating={book.rating} size="sm" class="flex" />}
            {statusLabel && <span class="badge">{statusLabel}</span>}
          </div>
        )}
        {children}
      </div>
    </div>
  );
};

// --- Unified export ---

type BookCardProps = DenseProps | ListProps | RowProps;

export const BookCard: FC<BookCardProps> = (props) => {
  switch (props.variant) {
    case "dense":
      return <DenseCard {...props} />;
    case "list":
      return <ListCard {...props} />;
    case "row":
      return <RowCard {...props} />;
  }
};
