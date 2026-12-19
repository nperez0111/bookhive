import { type FC } from "hono/jsx";
import { type ShelfBook } from "../types";
import type { BookListRow, ProfileViewDetailed } from "../types";
import { BookList } from "./components/book";
import { ProfileHeader } from "./components/ProfileHeader";
import { ShelfSample, type ShelfSampleRows } from "./components/ShelfSample";
import { BookReview } from "./components/BookReview";
import { BOOK_STATUS } from "../constants";
import { booksFinishedInYear } from "../core/readingYear";
import { UserBlock } from "./components/cards";
import { coverImageUrl } from "../core/imageUrl";
import { computeReadingStats } from "../data/readingStats";
import { ProgressMeter } from "./components/ProgressMeter";
import { TimeAgo } from "./components/TimeAgo";
import { actorLinkId } from "./utils/actorLinkId";

export const ProfilePage: FC<{
  handle: string;
  did: string;
  books: ShelfBook[];
  isBuzzer: boolean;
  profile: ProfileViewDetailed | null;
  isFollowing?: boolean;
  canFollow?: boolean;
  isOwnProfile?: boolean;
  followingCount?: number;
  followersCount?: number;
  followingProfiles?: ProfileViewDetailed[];
  followersProfiles?: ProfileViewDetailed[];
  genreStats?: { genre: string; count: number }[];
  userLists?: Array<BookListRow & { itemCount: number | null }>;
  shelfSamples?: ShelfSampleRows;
  progressHistory?: {
    hiveId: string;
    title: string;
    cover: string | null;
    thumbnail: string;
    currentPage: number | null;
    totalPages: number | null;
    percent: number | null;
    createdAt: string;
  }[];
}> = ({
  handle,
  did,
  profile,
  books,
  isBuzzer,
  isFollowing,
  canFollow,
  isOwnProfile,
  followingCount = 0,
  followersCount = 0,
  followingProfiles = [],
  followersProfiles = [],
  genreStats = [],
  userLists = [],
  shelfSamples = [],
  progressHistory = [],
}) => {
  const year = new Date().getUTCFullYear();
  const actor = actorLinkId(did, handle);
  const booksThisYear = booksFinishedInYear(books, year);
  const finishedWithRating = books.filter(
    (b) => b.status === BOOK_STATUS.FINISHED && b.stars != null,
  );
  const avgRating =
    finishedWithRating.length > 0
      ? (
          finishedWithRating.reduce((s, b) => s + (b.stars ?? 0), 0) /
          finishedWithRating.length /
          2
        ).toFixed(1)
      : "—";
  // Use the same finished-book scope and page-count precedence as detailed reading stats.
  const { pagesRead } = computeReadingStats(books, []);
  const totalBooksForGenre = genreStats.reduce((s, g) => s + g.count, 0);
  // Scaled against the top genre, not the sum — a book carries several genres, so the sum dwarfs any one count.
  const maxGenreCount = genreStats.reduce((m, g) => Math.max(m, g.count), 0);

  return (
    <div class="reader-profile mx-auto max-w-6xl space-y-9">
      <ProfileHeader
        handle={handle}
        did={did}
        isFollowing={isFollowing}
        canFollow={canFollow}
        isOwnProfile={isOwnProfile}
        profile={profile}
        books={books}
        followingCount={followingCount}
        followersCount={followersCount}
      />

      {isBuzzer ? (
        <>
          <div class="reader-overview">
            <section id="books" class="min-w-0">
              <h2 class="sr-only">Books</h2>
              <BookList books={books} />
            </section>
            <aside class="min-w-0">
              <h2 class="text-xl font-semibold">
                <a
                  class="inline-flex min-h-10 items-center hover:underline"
                  href={`/profile/${actor}/stats/${year}`}
                >
                  Reading stats →
                </a>
              </h2>
              <div class="mt-3 flex flex-wrap gap-x-6 gap-y-3">
                <div>
                  <div class="text-3xl font-bold text-foreground tabular-nums">{booksThisYear}</div>
                  <div class="text-muted-foreground text-sm">Books in {year}</div>
                </div>
                {finishedWithRating.length > 0 && (
                  <div>
                    <div class="text-3xl font-bold text-foreground tabular-nums">{avgRating}</div>
                    <div class="text-muted-foreground text-sm">Avg Rating</div>
                  </div>
                )}
                <div>
                  <div class="text-3xl font-bold text-foreground tabular-nums">
                    {pagesRead > 0 ? pagesRead.toLocaleString() : "—"}
                  </div>
                  <div class="text-muted-foreground text-sm">Pages Read</div>
                </div>
              </div>

              {genreStats.length > 0 && totalBooksForGenre > 0 && (
                <div class="mt-6 border-t border-border pt-5">
                  <h3 class="mb-3 text-xl font-semibold">Top genres</h3>
                  <div class="space-y-1">
                    {genreStats.map((g) => (
                      <div key={g.genre} class="flex min-h-8 items-center gap-2">
                        <a
                          href={`/explore/genres/${encodeURIComponent(g.genre)}`}
                          class="text-foreground hover:underline w-[48%] shrink-0 text-sm leading-tight [overflow-wrap:anywhere]"
                          title={g.genre}
                        >
                          {g.genre}
                        </a>
                        <ProgressMeter
                          percent={(g.count / maxGenreCount) * 100}
                          minWidth={2}
                          barClass="bg-primary"
                          class="min-w-0 flex-1"
                        />
                        <span class="text-muted-foreground w-8 shrink-0 text-right tabular-nums text-sm">
                          {g.count}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </aside>
          </div>

          {isOwnProfile && progressHistory.length > 0 && (
            <section>
              <h2 class="text-foreground mb-4 text-2xl font-bold tracking-tight">
                Recent Reading Activity
              </h2>
              <details>
                <summary class="cursor-pointer py-2 text-primary">View progress history</summary>
                <ol class="divide-border divide-y">
                  {progressHistory.map((entry, i) => (
                    <li key={`${entry.hiveId}-${i}`} class="flex items-center gap-3 py-2.5">
                      {/* Redundant with the title link below — hidden from AT and tab order. */}
                      <a
                        href={`/books/${entry.hiveId}`}
                        class="book-cover-frame shrink-0 overflow-hidden rounded"
                        aria-hidden="true"
                        tabindex={-1}
                      >
                        <img
                          src={coverImageUrl(entry.hiveId, { width: 64 })}
                          alt=""
                          loading="lazy"
                          width="32"
                          height="48"
                          class="book-cover h-12 w-8 rounded object-cover"
                        />
                      </a>
                      <div class="min-w-0 flex-1">
                        <p class="text-sm leading-snug">
                          <span class="tabular-nums text-foreground font-medium">
                            Page {entry.currentPage}
                            {entry.totalPages ? ` of ${entry.totalPages}` : ""}
                          </span>
                          {entry.percent != null && (
                            <span class="text-muted-foreground ml-1">({entry.percent}%)</span>
                          )}
                          <span class="text-muted-foreground"> &mdash; </span>
                          <a
                            href={`/books/${entry.hiveId}`}
                            class="text-foreground hover:text-primary font-semibold"
                          >
                            {entry.title}
                          </a>
                        </p>
                        <TimeAgo ts={entry.createdAt} class="mt-0.5 block" />
                      </div>
                    </li>
                  ))}
                </ol>
              </details>
            </section>
          )}

          {userLists.length > 0 && (
            <section>
              <div class="mb-4 flex items-center justify-between">
                <h2 class="text-2xl font-bold tracking-tight text-foreground">Shelves</h2>
                <a
                  href={`/shelves/${actor}`}
                  class="text-sm font-medium text-primary hover:underline"
                >
                  View all →
                </a>
              </div>
              <div class="profile-shelves">
                {userLists.slice(0, 6).map((list) => {
                  const rkey = list.uri.split("/").at(-1)!;
                  return (
                    <a
                      key={list.uri}
                      href={`/shelves/${actor}/${rkey}`}
                      class="group flex min-w-0 flex-col items-start gap-2"
                    >
                      <ShelfSample books={shelfSamples.filter((row) => row.listUri === list.uri)} />
                      <h3 class="text-lg font-semibold text-foreground group-hover:underline [overflow-wrap:anywhere]">
                        {list.name}
                      </h3>
                      {list.description && (
                        <p class="text-sm text-muted-foreground line-clamp-2 [overflow-wrap:anywhere]">
                          {list.description}
                        </p>
                      )}
                      <p class="mt-auto text-xs text-muted-foreground">
                        <span class="tabular-nums">{list.itemCount ?? 0}</span>{" "}
                        {(list.itemCount ?? 0) === 1 ? "book" : "books"}
                      </p>
                    </a>
                  );
                })}
              </div>
            </section>
          )}

          {books.some((book) => book.review) && (
            <section id="reviews">
              <h2 class="text-foreground mb-4 text-2xl font-bold tracking-tight">Reviews</h2>
              <div class="space-y-4">
                {books
                  .filter((book) => book.review)
                  .map((book) => (
                    <BookReview key={book.hiveId} book={book} />
                  ))}
              </div>
            </section>
          )}

          {/* Social — Following & Followers */}
          {(followingCount > 0 || followersCount > 0) && (
            <section
              id="social"
              class="grid scroll-mt-6 gap-8 border-t border-border pt-6 sm:grid-cols-2"
            >
              {followingCount > 0 && (
                <div>
                  <h3 class="text-foreground mb-3 text-xl font-semibold">
                    Following
                    <span class="text-muted-foreground ml-1 tabular-nums font-normal">
                      {followingCount}
                    </span>
                  </h3>
                  <div class="grid gap-3">
                    {followingProfiles.map((user) => (
                      <a
                        key={user.did}
                        href={`/profile/${actorLinkId(user.did, user.handle)}`}
                        class="flex min-h-10 min-w-0 items-center hover:underline"
                      >
                        <UserBlock
                          did={user.did}
                          handle={user.handle ?? user.did}
                          avatar={user.avatar ?? null}
                          displayName={user.displayName ?? null}
                          noLink
                        />
                      </a>
                    ))}
                  </div>
                </div>
              )}
              {followersCount > 0 && (
                <div>
                  <h3 class="text-foreground mb-3 text-xl font-semibold">
                    Followers
                    <span class="text-muted-foreground ml-1 tabular-nums font-normal">
                      {followersCount}
                    </span>
                  </h3>
                  <div class="grid gap-3">
                    {followersProfiles.map((user) => (
                      <a
                        key={user.did}
                        href={`/profile/${actorLinkId(user.did, user.handle)}`}
                        class="flex min-h-10 min-w-0 items-center hover:underline"
                      >
                        <UserBlock
                          did={user.did}
                          handle={user.handle ?? user.did}
                          avatar={user.avatar ?? null}
                          displayName={user.displayName ?? null}
                          noLink
                        />
                      </a>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}
        </>
      ) : (
        <div class="card">
          <div class="card-body">
            <div class="empty">
              <h2 class="empty-title">
                {/* "Shelves" means user-created lists elsewhere in the app; this empty state is about having no books at all. */}
                {isOwnProfile ? "Your library is empty" : "No books yet"}
              </h2>
              <p class="empty-description">
                {isOwnProfile
                  ? "Search for a book to add your first read, or bring your history over from Goodreads or StoryGraph or Hardcover."
                  : `@${handle} hasn't added any books to BookHive yet.`}
              </p>
              {isOwnProfile && (
                <div class="mt-4 flex flex-wrap justify-center gap-2">
                  <a href="/search" data-open-search class="btn btn-primary min-h-10">
                    Find a book
                  </a>
                  <a href="/import" class="btn btn-outline min-h-10">
                    Import your library
                  </a>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
