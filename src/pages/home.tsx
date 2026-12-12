import { type FC } from "hono/jsx";
import { useRequestContext } from "hono/jsx-renderer";
import { endTime, startTime } from "hono/timing";
import type { ShelfBook } from "../types";
import { BOOK_STATUS } from "../constants";
import { BookCard, normalizeBookData } from "./components/BookCard";
import { getReadingCounts, listShelf } from "../data/userShelves";
import { actorLinkId } from "./utils/actorLinkId";
import { ProgressMeter } from "./components/ProgressMeter";
import { BookOpen, ChevronDown } from "./components/icons";

const PREVIEW_SIZE = 6;

function ReadingProgress({ book }: { book: ShelfBook }) {
  const percent = book.bookProgress?.percent;
  if (book.status !== BOOK_STATUS.READING || percent == null) return null;
  return (
    <div class="mt-2 flex items-center gap-2 text-xs tabular-nums text-muted-foreground">
      <ProgressMeter class="flex-1" size="sm" percent={percent} barClass="bg-primary" />
      {percent}%
    </div>
  );
}

function BookGrid({ books }: { books: ShelfBook[] }) {
  return (
    <ul class="nightstand-grid">
      {books.map((book) => (
        <li key={book.hiveId} class="min-w-0">
          <BookCard variant="dense" showAuthor reserveTextSpace book={normalizeBookData(book)} />
          <ReadingProgress book={book} />
        </li>
      ))}
    </ul>
  );
}

function ReadingSection({
  title,
  description,
  books,
  emptyMessage,
  action,
}: {
  title: string;
  description: string;
  books: ShelfBook[];
  emptyMessage: string;
  action?: { href: string; label: string };
}) {
  return (
    <section aria-label={title}>
      <div class="mb-5">
        <div class="flex items-center gap-3">
          <h2 class="text-foreground text-xl font-semibold tracking-tight sm:text-2xl">{title}</h2>
          {books.length > 0 && (
            <span class="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">
              {books.length}
            </span>
          )}
        </div>
        {!books.length && <p class="mt-1 text-sm text-muted-foreground">{description}</p>}
      </div>
      {books.length ? (
        <>
          <BookGrid books={books.slice(0, PREVIEW_SIZE)} />
          {books.length > PREVIEW_SIZE && (
            <details class="nightstand-more">
              <summary class="btn btn-outline">
                <span>Show all {books.length} books</span>
                <span>Show fewer books</span>
                <ChevronDown class="size-4" />
              </summary>
              <BookGrid books={books.slice(PREVIEW_SIZE)} />
            </details>
          )}
        </>
      ) : (
        <div class="card empty">
          <p class="empty-description">{emptyMessage}</p>
          {action && (
            <a href={action.href} class="btn btn-outline mt-4 min-h-10">
              {action.label}
            </a>
          )}
        </div>
      )}
    </section>
  );
}

export const Home: FC = async () => {
  const c = useRequestContext();

  startTime(c, "profile");
  const profile = await c.get("ctx").getProfile();
  endTime(c, "profile");

  if (!profile) {
    return <div />;
  }

  const ctx = c.get("ctx");

  startTime(c, "homeQueries");
  const [currentlyReading, wantToRead, finished, stats] = await Promise.all([
    listShelf({ db: ctx.db, userDid: profile.did, status: BOOK_STATUS.READING }),
    // A queue, so ordered by when it was added — not by activity.
    listShelf({
      db: ctx.db,
      userDid: profile.did,
      status: BOOK_STATUS.WANTTOREAD,
      orderBy: "createdAt",
    }),
    listShelf({
      db: ctx.db,
      userDid: profile.did,
      status: BOOK_STATUS.FINISHED,
      orderBy: "finishedAt",
    }),
    getReadingCounts({ db: ctx.db, userDid: profile.did }),
  ]);
  endTime(c, "homeQueries");

  const emptyShelves = !currentlyReading.length && !wantToRead.length && !finished.length;
  const displayName = profile.displayName ?? profile.handle ?? "there";
  const currentPick = currentlyReading[0];

  return (
    <div class="reading-room space-y-8">
      <div
        class={`${emptyShelves ? "reading-welcome" : "room-title"} flex flex-wrap items-center justify-between gap-4`}
      >
        <div>
          <h1 class="text-foreground text-2xl font-bold tracking-tight text-balance sm:text-3xl">
            Welcome back, {displayName}
          </h1>
          {emptyShelves && <p class="mt-2 text-muted-foreground">What’s on your nightstand?</p>}
        </div>
        {emptyShelves && (
          <a href="/search" data-open-search class="btn btn-primary min-h-10">
            Find a book
          </a>
        )}
      </div>

      <div class={currentPick ? "nightstand-header" : ""}>
        {currentPick && (
          <section aria-label="Currently Reading" class="current-pick">
            <BookCard
              variant="row"
              size="medium"
              book={{ ...normalizeBookData(currentPick), rating: 0 }}
            >
              <h2 class="order-first mb-2 inline-flex items-center gap-2 text-sm text-primary">
                <BookOpen class="size-4" />
                Currently Reading
              </h2>
              <ReadingProgress book={currentPick} />
              <a
                class="btn btn-primary mt-4 min-h-10 self-start text-sm"
                href={`/books/${currentPick.hiveId}`}
              >
                Update progress →
              </a>
            </BookCard>
            <img class="room-mascot" src="/storytime.svg" width="230" alt="" />
          </section>
        )}
        <div class="reading-counts">
          <h2 class="card-title">Books finished</h2>
          <a
            href={`/profile/${actorLinkId(profile.did, profile.handle)}/stats`}
            class="focus-ring text-primary min-h-10 inline-flex items-center text-sm hover:underline active:scale-[0.96] transition-[transform] duration-150"
          >
            Full stats →
          </a>
          <dl class="grid grid-cols-3 divide-x divide-border text-center">
            <div>
              <dt class="text-muted-foreground text-xs">All time</dt>
              <dd class="text-foreground mt-1 text-2xl font-semibold tabular-nums">
                {stats.totalRead}
              </dd>
            </div>
            <div>
              <dt class="text-muted-foreground text-xs">This month</dt>
              <dd class="text-foreground mt-1 text-2xl font-semibold tabular-nums">
                {stats.thisMonth}
              </dd>
            </div>
            <div>
              <dt class="text-muted-foreground text-xs">This year</dt>
              <dd class="text-foreground mt-1 text-2xl font-semibold tabular-nums">
                {stats.thisYear}
              </dd>
            </div>
          </dl>
        </div>
      </div>

      <div class={emptyShelves ? "starter-shelves" : "nightstand space-y-10"}>
        {currentlyReading.length !== 1 && (
          <ReadingSection
            title={currentPick ? "Also Reading" : "Currently Reading"}
            description="Pick up where you left off."
            books={currentlyReading.slice(1)}
            emptyMessage="You're not reading anything right now. Your next chapter is waiting."
            action={
              wantToRead.length
                ? { href: "/my-books", label: "Choose from your books" }
                : { href: "/explore", label: "Discover your next read" }
            }
          />
        )}
        <ReadingSection
          title="Want to Read"
          description="Good books to look forward to."
          books={wantToRead}
          emptyMessage="Keep a book here whenever it catches your eye."
          action={{ href: "/explore", label: "Explore books" }}
        />
        <ReadingSection
          title="Finished Reading"
          description="Your latest finishes, most recent first."
          books={finished}
          emptyMessage="Already have a reading history? Bring your reviews and ratings along."
          action={{ href: "/import", label: "Import books" }}
        />
      </div>
    </div>
  );
};
