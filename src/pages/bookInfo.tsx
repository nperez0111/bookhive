import { actorLinkId } from "./utils/actorLinkId";
import { viewTransitionName } from "../lib/viewTransitionName";
import { format } from "date-fns";
import { type FC, Fragment } from "hono/jsx";
import { useRequestContext } from "hono/jsx-renderer";
import { endTime, startTime } from "hono/timing";
import { BOOK_STATUS, BOOK_STATUS_MAP } from "../constants";
import { buildCrossPostText } from "../bsky/crossPost";
import { env } from "../env";
import type { HiveBook } from "../types";
import { normalizeBookMeta } from "../core/bookMeta";
import { parseAuthors } from "../core/authors";
import { hiveRatingToDisplayRating, starsToDisplayRating } from "../core/rating";
import { toDateInputValue } from "../lib/dateInput";
import { loadGenresForHiveBook } from "../data/hiveBookGenres";
import { hydrateUserBook } from "../core/bookProgress";
import { toUserBookView } from "../core/userBookView";
import type { BookActionsProps } from "../client/components/book/userBookStore";
import { getUserLists } from "../services/lists";
import { listBookShelfPreviews } from "../data/bookLists";
import { ShelfSample } from "./components/ShelfSample";
import { getProfiles } from "../services/getProfile";
import { avatarImageUrl, coverImageUrl, sourceCoverImageUrl } from "../core/imageUrl";
import { CommentsSection } from "./comments";
import { StarDisplay } from "./components/cards";
import { BookTooltip, CoverImage, normalizeBookData } from "./components/BookCard";
import { Script } from "./utils/script";
import { ShareMenu } from "./components/ShareMenu";
import { Book, CheckSolid, ChevronDown } from "./components/icons";
import { ProgressMeter } from "./components/ProgressMeter";
import { TimeAgo } from "./components/TimeAgo";
import {
  countBookReviews,
  getViewerBook,
  listBookActivity,
  listOtherBooksByAuthor,
  listProgressHistory,
  listShelvesHoldingBook,
} from "../data/bookDetail";

// --- Recommendations (Who's Reading) ---

async function Recommendations({ book, did }: { book: HiveBook; did: string | null }) {
  const c = useRequestContext();
  startTime(c, "db_peer_books");
  const { rows: peerBooks, othersTotal: totalOthersCount } = await listBookActivity({
    db: c.get("ctx").db,
    hiveId: book.id,
    limit: 101,
    excludeDid: did,
  });
  endTime(c, "db_peer_books");

  startTime(c, "resolver_peer_profiles");
  const others = peerBooks.filter((r) => r.userDid !== did);
  const visible = others.slice(0, 100);
  const profiles = await getProfiles({
    ctx: c.get("ctx"),
    dids: visible.map((s) => s.userDid),
  });
  endTime(c, "resolver_peer_profiles");

  const profileMap = new Map<string, (typeof profiles)[number]>(profiles.map((p) => [p.did, p]));

  if (!peerBooks.length) {
    return <p class="empty-description text-center">Be the first to read this on BookHive!</p>;
  }

  if (peerBooks.every((related) => related.userDid === did)) {
    return (
      <p class="empty-description text-center">
        You are the only one to have added this on BookHive, so far!
      </p>
    );
  }

  const remaining = Math.max(0, totalOthersCount - 100);

  const readers = visible.map((related) => {
    const profile = profileMap.get(related.userDid);
    const handle = profile?.handle || related.userDid;
    const avatar = profile?.avatar;
    // Handles don't always resolve; a bare 32-char `did:plc:…` is unreadable and wraps
    // the row onto three lines. Shorten it but keep the full value in the title.
    const label = handle.startsWith("did:")
      ? `${handle.slice(0, 12)}…${handle.slice(-4)}`
      : `@${handle}`;
    return (
      <a
        key={related.userDid}
        href={`/profile/${actorLinkId(related.userDid, handle)}`}
        class="group flex min-h-16 items-center gap-3 py-2"
      >
        {avatar ? (
          <img
            src={avatarImageUrl(related.userDid, { size: 64 })}
            alt=""
            loading="lazy"
            class="size-11 shrink-0 rounded-full object-cover outline outline-1 outline-black/10 dark:outline-white/10"
          />
        ) : (
          <span class="grid size-11 shrink-0 place-items-center rounded-full bg-muted font-semibold">
            {(profile?.displayName || handle)[0]?.toUpperCase()}
          </span>
        )}
        <div class="min-w-0 flex-1">
          <span class="block truncate font-semibold group-hover:underline" title={handle}>
            {profile?.displayName || label}
          </span>
          <span class="block text-sm text-muted-foreground first-letter:uppercase">
            {related.status && related.status in BOOK_STATUS_MAP
              ? BOOK_STATUS_MAP[related.status as keyof typeof BOOK_STATUS_MAP]
              : related.status || "Added"}{" "}
            · <TimeAgo ts={related.indexedAt} />
            {related.review && " · Reviewed"}
          </span>
        </div>
        {!!related.stars && (
          <StarDisplay rating={starsToDisplayRating(related.stars) ?? 0} class="shrink-0" />
        )}
      </a>
    );
  });
  return (
    <div>
      {readers.slice(0, 6)}
      {readers.length > 6 && (
        <details>
          <summary class="cursor-pointer py-3 text-sm font-semibold text-primary">
            {readers.length - 6} more {readers.length === 7 ? "reader" : "readers"}
          </summary>
          {readers.slice(6)}
          {remaining > 0 && (
            <p class="py-2 text-sm text-muted-foreground">
              Showing the latest {readers.length} of {totalOthersCount} readers
            </p>
          )}
        </details>
      )}
    </div>
  );
}

// --- Main Component ---

export const BookInfo: FC<{
  book: HiveBook;
  reviewId?: string;
}> = async ({ book, reviewId }) => {
  const c = useRequestContext();
  const origin = new URL(c.req.url).origin;
  startTime(c, "get_session");
  const did = (await c.get("ctx").getSessionAgent())?.did ?? null;
  endTime(c, "get_session");

  // Split once, trimmed, and used for every author-keyed lookup and link on this page — an untrimmed split disagrees with hive_book_author and produces an /authors/ link that matches nothing.
  const authors = parseAuthors(book.authors);
  const firstAuthor = authors[0] ?? "";

  const recommendations = async () => {
    startTime(c, "book_recommendations");
    try {
      return await listOtherBooksByAuthor({
        db: c.get("ctx").db,
        author: firstAuthor,
        excludeHiveId: book.id,
        language: book.language,
      });
    } finally {
      endTime(c, "book_recommendations");
    }
  };

  // Run all independent queries in parallel
  startTime(c, "db_parallel_queries");
  const [
    rawUserBook,
    reviewCount,
    userLists,
    bookOnShelves,
    userHandle,
    otherBooksByAuthor,
    genres,
  ] = await Promise.all([
    getViewerBook({ db: c.get("ctx").db, userDid: did, hiveId: book.id }),
    // Only the count is rendered here; the reviews themselves are fetched and rendered by CommentsSection.
    countBookReviews({ db: c.get("ctx").db, hiveId: book.id }),
    did
      ? getUserLists({ db: c.get("ctx").db, userDid: did })
      : Promise.resolve([] as Awaited<ReturnType<typeof getUserLists>>),
    listShelvesHoldingBook({ db: c.get("ctx").db, userDid: did, hiveId: book.id }),
    did
      ? c
          .get("ctx")
          .resolver.resolveDidToHandle(did)
          .catch(() => did)
      : Promise.resolve(null),
    recommendations(),
    loadGenresForHiveBook(c.get("ctx").db, book.id),
  ]);
  endTime(c, "db_parallel_queries");
  const shelfOwners = [...new Set(bookOnShelves.slice(0, 12).map((s) => s.userDid))];
  const [shelfBooks, owners] = await Promise.all([
    listBookShelfPreviews(
      c.get("ctx").db,
      bookOnShelves.map((s) => s.uri),
    ),
    getProfiles({
      ctx: c.get("ctx"),
      dids: shelfOwners,
      publicOnly: true,
      waitForRefresh: false,
    }),
  ]);
  const shelfPreview = (shelf: (typeof bookOnShelves)[number]) => {
    const owner = owners.find((p) => p.did === shelf.userDid);
    const own = shelf.userDid === did;
    const actor = actorLinkId(shelf.userDid, own ? userHandle : owner?.handle);
    const path = `/shelves/${actor}/${shelf.uri.split("/").at(-1)}`;
    const recent = shelfBooks.filter((row) => row.listUri === shelf.uri);
    const others = recent.filter((row) => row.hiveId !== book.id);
    const covers = (others.length ? others : recent).slice(0, 3);
    return (
      <div key={shelf.uri} class="flex min-h-20 items-center gap-2 py-2">
        <div class="min-w-0 flex-1">
          <a href={path} class="font-semibold hover:underline [overflow-wrap:anywhere]">
            {shelf.name}
          </a>
          <a
            href={`/profile/${actor}`}
            class="mt-1 flex items-center gap-2 text-sm text-muted-foreground hover:underline"
          >
            {owner?.avatar && (
              <img
                src={avatarImageUrl(shelf.userDid, { size: 64 })}
                loading="lazy"
                alt=""
                class="size-6 shrink-0 rounded-full object-cover"
              />
            )}
            <span class="truncate">
              {own
                ? "Your shelf"
                : owner?.displayName || (owner?.handle ? `@${owner.handle}` : "View reader")}
            </span>
          </a>
        </div>
        {covers.length > 0 && (
          <a
            href={path}
            aria-label={`Preview ${shelf.name}: ${covers.map((row) => row.title || row.embeddedTitle).join(", ")}`}
            class="shrink-0"
          >
            <ShelfSample books={covers} />
          </a>
        )}
        {own && (
          <form method="post" action={`${path}/remove`}>
            <input type="hidden" name="itemUri" value={shelf.itemUri} />
            <input type="hidden" name="returnTo" value={`/books/${book.id}`} />
            <button
              type="submit"
              title={`Remove from ${shelf.name}`}
              aria-label={`Remove from ${shelf.name}`}
              class="icon-action btn-danger inline-flex text-xl"
            >
              ×
            </button>
          </form>
        )}
      </div>
    );
  };
  const usersBook = rawUserBook ? hydrateUserBook(rawUserBook) : undefined;
  const progressHistory = usersBook
    ? await listProgressHistory({ db: c.get("ctx").db, userDid: did, hiveId: book.id })
    : [];
  const meta = normalizeBookMeta(book.meta);
  const seriesData = book.series ? JSON.parse(book.series) : null;
  const bookUrl = `${env.PUBLIC_URL}/books/${book.id}`;

  const shareHref = usersBook
    ? `https://bsky.app/intent/compose?text=${encodeURIComponent(
        buildCrossPostText({
          title: usersBook.title,
          authors: usersBook.authors,
          status: usersBook.status ?? undefined,
          stars: usersBook.stars ?? undefined,
          review: usersBook.review ?? undefined,
          bookUrl,
          genres,
        }).text,
      )}`
    : null;

  const genericShareHref = `https://bsky.app/intent/compose?text=${encodeURIComponent(`Check out "${book.title}" by ${firstAuthor} on BookHive \u{1F4DA}\u{1F499} ${origin ? `${origin}/books/${book.id}` : ""}`)}`;

  const edition = [
    ["Pages", meta.numPages],
    ["Published", meta.publicationYear],
    ["Language", meta.language],
    ["Publisher", meta.publisher],
  ].filter(([, value]) => value);
  const rating = hiveRatingToDisplayRating(book.rating);

  // Initial state for the islands (src/client/components/book). The forms
  // below are the pre-hydration paint, and all a no-JS visitor gets.
  const actionProps: BookActionsProps | null = did
    ? {
        hiveId: book.id,
        title: book.title,
        authors: book.authors,
        numPages: meta?.numPages ? Number(meta.numPages) : null,
        userBook: usersBook ? toUserBookView(usersBook) : null,
      }
    : null;

  return (
    <div class="book-spread mx-auto max-w-5xl space-y-6">
      {/* ===== SECTION 1: Book Hero ===== */}
      <div class="book-front">
        <div class="book-opening">
          {/* Cover */}
          <div class="book-stage">
            <div class="book-binding">
              <img
                src={coverImageUrl(book.id) ?? sourceCoverImageUrl(book.cover || book.thumbnail)}
                alt={`Cover of ${book.title}`}
                decoding="async"
                /* The LCP element on /books/:id; aspect-2/3 already reserves the box, so this only affects fetch order, not layout. */
                fetchpriority="high"
                class="book-cover block aspect-2/3 w-full rounded-r-md object-cover"
                style={`--book-cover-name: book-cover-${book.id}`}
              />
            </div>
          </div>

          {/* Info */}
          <div class="book-imprint">
            <div class="flex items-center gap-2">
              {seriesData?.title && (
                <p class="font-semibold text-sm text-muted-foreground">
                  {seriesData.title}
                  {seriesData.position && ` · Book ${seriesData.position}`}
                </p>
              )}
              <ShareMenu
                class="ml-auto"
                buttonClass="btn-sm"
                blueskyHref={shareHref || genericShareHref}
                copyPath={`/books/${book.id}`}
                rssPath={`/rss/book/${book.id}`}
              />
            </div>
            <h1
              class="book-title text-foreground mb-1 font-bold"
              style={`--book-title-name: book-title-${book.id}; text-wrap: balance`}
            >
              {book.title}
            </h1>
            <p class="mb-3 text-lg text-muted-foreground">
              by{" "}
              {authors.map((author, index, array) => (
                <Fragment key={author}>
                  <a
                    href={`/authors/${encodeURIComponent(author)}`}
                    class="text-primary hover:text-primary/80 hover:underline"
                  >
                    {author}
                  </a>
                  {index < array.length - 1 && ", "}
                </Fragment>
              ))}
            </p>

            {/* Rating display */}
            <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm tabular-nums text-muted-foreground">
              {rating ? (
                <>
                  <strong class="text-2xl text-foreground">{rating}</strong>
                  <StarDisplay rating={rating} />
                </>
              ) : (
                <span>No ratings yet</span>
              )}
              <div class="flex flex-wrap gap-x-3">
                {!!book.ratingsCount && <span>{book.ratingsCount.toLocaleString()} ratings</span>}
                {book.sourceUrl && (
                  <a
                    href={book.sourceUrl}
                    class="text-primary hover:underline"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {book.source} ↗
                  </a>
                )}
              </div>
            </div>

            {edition.length > 0 && (
              <dl class="book-edition">
                {edition.map(([label, value]) => (
                  <div key={label}>
                    <dt class="text-sm text-muted-foreground">{label}</dt>
                    <dd class="font-semibold tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
            )}

            {/* === Action Row === */}
            <div class="book-controls">
              <div class="flex flex-wrap items-center gap-2">
                {actionProps && (
                  <div
                    id="mount-book-actions"
                    class="contents"
                    data-props={JSON.stringify(actionProps)}
                  >
                    {/* Status dropdown */}
                    <div class="relative">
                      <form action="/books" method="post" id="status-form">
                        <input type="hidden" name="authors" value={book.authors} />
                        <input type="hidden" name="title" value={book.title} />
                        <input type="hidden" name="hiveId" value={book.id} />
                        {book.cover && <input type="hidden" name="coverImage" value={book.cover} />}
                        {usersBook?.stars && (
                          <input type="hidden" name="stars" value={String(usersBook.stars)} />
                        )}
                        {usersBook?.review && (
                          <input type="hidden" name="review" value={usersBook.review} />
                        )}
                        {usersBook?.owned ? <input type="hidden" name="owned" value="1" /> : null}
                        {usersBook?.startedAt ? (
                          <input type="hidden" name="startedAt" value={usersBook.startedAt} />
                        ) : (
                          <input type="hidden" name="startedAt" id="auto-started-at" value="" />
                        )}
                        {usersBook?.finishedAt ? (
                          <input type="hidden" name="finishedAt" value={usersBook.finishedAt} />
                        ) : (
                          <input type="hidden" name="finishedAt" id="auto-finished-at" value="" />
                        )}

                        <button
                          type="button"
                          aria-haspopup="listbox"
                          aria-expanded="false"
                          id="status-dropdown"
                          class={`peer btn btn-outline ${usersBook?.status ? "is-selected" : ""}`}
                        >
                          <span class="flex items-center gap-1.5 capitalize">
                            <span>
                              {(usersBook?.status &&
                                (usersBook.status in BOOK_STATUS_MAP
                                  ? BOOK_STATUS_MAP[
                                      usersBook.status as keyof typeof BOOK_STATUS_MAP
                                    ]
                                  : usersBook.status)) ||
                                "Want to Read"}
                            </span>
                            <ChevronDown class="h-4 w-4 opacity-70" />
                          </span>
                        </button>

                        <div
                          role="listbox"
                          id="status-dropdown-menu"
                          class="invisible absolute z-10 mt-1 w-48 rounded-lg bg-card opacity-0 shadow-lg ring-1 ring-border transition-[opacity,visibility] duration-100 ease-in-out peer-aria-expanded:visible peer-aria-expanded:opacity-100"
                        >
                          <div class="p-1">
                            {[
                              { value: BOOK_STATUS.FINISHED, label: "Read" },
                              { value: BOOK_STATUS.READING, label: "Reading" },
                              { value: BOOK_STATUS.WANTTOREAD, label: "Want to Read" },
                              { value: BOOK_STATUS.ABANDONED, label: "Abandoned" },
                            ].map((status) => (
                              <button
                                key={status.value}
                                type="submit"
                                role="option"
                                aria-selected={usersBook?.status === status.value}
                                name="status"
                                value={status.value}
                                class={`focus-ring relative my-0.5 min-h-10 w-full cursor-pointer rounded-[4px] px-3 py-2 text-left text-sm ${
                                  usersBook?.status === status.value
                                    ? "bg-[var(--butter)] font-semibold text-foreground"
                                    : "text-foreground hover:bg-muted"
                                }`}
                              >
                                <span class="block truncate">{status.label}</span>
                                {usersBook?.status === status.value && (
                                  <span
                                    class="absolute inset-y-0 right-2 flex items-center"
                                    aria-hidden="true"
                                  >
                                    <CheckSolid class="h-4 w-4" />
                                  </span>
                                )}
                              </button>
                            ))}
                          </div>
                        </div>
                      </form>

                      {/* Makes the fallback dropdown work before the island
                            loads; hydration detaches these nodes. */}
                      <Script
                        script={(document) => {
                          const dropdown = document.getElementById("status-dropdown");
                          const menu = document.getElementById("status-dropdown-menu");
                          if (!dropdown || !menu) return;
                          dropdown.addEventListener("click", () => {
                            dropdown.setAttribute(
                              "aria-expanded",
                              dropdown.getAttribute("aria-expanded") === "true" ? "false" : "true",
                            );
                          });
                          document.addEventListener("click", (e) => {
                            if (
                              dropdown.getAttribute("aria-expanded") === "true" &&
                              !dropdown.contains(e.target as any) &&
                              !menu.contains(e.target as any)
                            ) {
                              dropdown.setAttribute("aria-expanded", "false");
                            }
                          });
                        }}
                      />
                    </div>

                    {/* Owned toggle */}
                    <form action="/books" method="post">
                      <input type="hidden" name="authors" value={book.authors} />
                      <input type="hidden" name="title" value={book.title} />
                      <input type="hidden" name="hiveId" value={book.id} />
                      {book.cover && <input type="hidden" name="coverImage" value={book.cover} />}
                      {usersBook?.status && (
                        <input type="hidden" name="status" value={usersBook.status} />
                      )}
                      {usersBook?.stars && (
                        <input type="hidden" name="stars" value={String(usersBook.stars)} />
                      )}
                      {usersBook?.review && (
                        <input type="hidden" name="review" value={usersBook.review} />
                      )}
                      {usersBook?.startedAt && (
                        <input type="hidden" name="startedAt" value={usersBook.startedAt} />
                      )}
                      {usersBook?.finishedAt && (
                        <input type="hidden" name="finishedAt" value={usersBook.finishedAt} />
                      )}
                      <button
                        type="submit"
                        name="owned"
                        value={usersBook?.owned ? "false" : "true"}
                        aria-pressed={usersBook?.owned ? "true" : "false"}
                        class="btn btn-outline"
                      >
                        <span class="flex items-center gap-1.5">
                          <Book class="h-4 w-4" />
                          {usersBook?.owned ? "Owned" : "Own"}
                        </span>
                      </button>
                    </form>
                  </div>
                )}

                {/* Logged-out CTA — without it the action row reads as an empty strip and an anonymous visitor has no way to act on the book. */}
                {!did && (
                  <a href="/login" class="btn btn-primary min-h-10">
                    Add to your library
                  </a>
                )}

                {did && (
                  <a class="btn btn-ghost btn-sm" href="#mount-book-activity">
                    Activity ↓
                  </a>
                )}
              </div>
            </div>

            {/* Timestamp for logged-in users */}
            {did && (
              <div id="mount-book-timestamp">
                {usersBook && (
                  <p class="mb-4 text-sm text-muted-foreground">
                    {usersBook.finishedAt ? "Finished" : usersBook.startedAt ? "Started" : "Added"}:{" "}
                    <TimeAgo
                      ts={usersBook.finishedAt ?? usersBook.startedAt ?? usersBook.createdAt}
                      class="text-sm"
                    />
                  </p>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Genre tags */}
        {genres.length > 0 && (
          <div class="book-subjects flex flex-wrap gap-1.5">
            {genres.map((genre: string, index: number) => (
              <a
                key={index}
                href={`/explore/genres/${encodeURIComponent(genre)}`}
                class="genre-name min-h-10 inline-flex items-center rounded-full bg-muted px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted/80"
                style={`--genre-name: ${viewTransitionName("genre", genre)}`}
              >
                {genre}
              </a>
            ))}
          </div>
        )}
      </div>

      {/* ===== SECTION 2: Description (clamped to 10 lines) ===== */}
      {book.description && (
        <section class="book-section book-synopsis">
          <h2 class="card-title mb-3">Description</h2>
          <div
            class="text-foreground/90 text-pretty"
            id="desc-content"
            dangerouslySetInnerHTML={{ __html: book.description }}
          />
          <button
            type="button"
            aria-controls="desc-content"
            aria-expanded="false"
            id="desc-toggle"
            class="focus-ring mt-2 hidden min-h-10 cursor-pointer text-sm font-medium text-primary hover:underline"
          >
            Show more
          </button>
          <Script
            script={(document) => {
              const content = document.getElementById("desc-content");
              const toggle = document.getElementById("desc-toggle");
              if (!content || !toggle) return;
              let expanded = false;
              const measure = () => {
                toggle.classList.toggle(
                  "hidden",
                  !expanded && content.scrollHeight <= content.clientHeight + 2,
                );
              };
              content.classList.add("line-clamp-10");
              measure();
              window.addEventListener("resize", measure);
              window.addEventListener("load", measure);
              toggle.addEventListener("click", () => {
                expanded = !expanded;
                content.classList.toggle("line-clamp-10", !expanded);
                toggle.setAttribute("aria-expanded", String(expanded));
                toggle.textContent = expanded ? "Show less" : "Show more";
                measure();
              });
            }}
          />
        </section>
      )}

      {/* ===== SECTION 3: Your Activity (auth'd, unified form) ===== */}
      {did && (
        <div class="card" id="mount-book-activity">
          <div class="card-body space-y-6">
            <h2 class="card-title">Your Activity</h2>

            <form action="/books" method="post" id="activity-form">
              {/* Hidden fields to preserve book identity */}
              <input type="hidden" name="authors" value={book.authors} />
              <input type="hidden" name="title" value={book.title} />
              <input type="hidden" name="hiveId" value={book.id} />
              {book.cover && <input type="hidden" name="coverImage" value={book.cover} />}
              {usersBook?.status && <input type="hidden" name="status" value={usersBook.status} />}
              <input
                type="hidden"
                name="stars"
                value={String(usersBook?.stars || 0)}
                id="rating-value"
              />

              <div class="space-y-6">
                {/* Star Rating */}
                <div>
                  <label class="mb-2 block text-sm font-semibold text-foreground">
                    Your Rating
                  </label>
                  <div
                    id="star-rating"
                    data-rating={usersBook?.stars}
                    class="flex cursor-pointer"
                  ></div>
                </div>

                {/* Review */}
                <div>
                  <label class="mb-2 block text-sm font-semibold text-foreground">
                    {usersBook?.review ? "Your Review" : "Write a Review"}
                  </label>
                  <div class="grid">
                    <textarea
                      class="col-start-1 row-start-1 min-h-[100px] w-full overflow-hidden rounded-md border-0 bg-card py-2 text-foreground shadow-xs ring-1 ring-border ring-inset placeholder:text-muted-foreground focus:ring-2 focus:ring-primary focus:ring-inset sm:text-sm"
                      style={{ resize: "none", gridArea: "1 / 1 / 2 / 2" }}
                      placeholder="What did you think of this book?"
                      name="review"
                    >
                      {usersBook?.review || ""}
                    </textarea>
                    <div
                      class="invisible col-start-1 row-start-1 overflow-hidden px-3 py-2 break-words whitespace-pre-wrap"
                      aria-hidden="true"
                    >
                      {usersBook?.review || " "}
                    </div>
                  </div>
                </div>

                {/* Reading Progress — completed summary for finished books, editable for others */}
                {usersBook?.status === BOOK_STATUS.FINISHED ? (
                  (() => {
                    const progress = usersBook.bookProgress;
                    const pages = progress?.totalPages ?? (meta?.numPages ? meta.numPages : null);
                    const chapters = progress?.totalChapters;
                    return (
                      <div>
                        <label class="mb-2 block text-sm font-semibold text-foreground">
                          Reading Progress
                        </label>
                        <ProgressMeter percent={100} class="mb-3" />
                        <p class="text-sm text-muted-foreground">
                          <span class="font-medium text-green-600 dark:text-green-400">
                            Finished!
                          </span>
                          {pages && <span class="ml-1">{pages} pages read</span>}
                          {pages && chapters && <span> · </span>}
                          {chapters && <span>{chapters} chapters</span>}
                        </p>
                      </div>
                    );
                  })()
                ) : (
                  <div>
                    <label class="mb-2 block text-sm font-semibold text-foreground">
                      Reading Progress
                    </label>
                    {!!usersBook?.bookProgress?.percent && (
                      <ProgressMeter
                        percent={usersBook.bookProgress.percent}
                        class="mb-3"
                        barClass="bg-primary"
                      />
                    )}
                    <div class="flex items-center gap-2">
                      <label class="text-sm text-muted-foreground">Page</label>
                      <input
                        type="number"
                        id="progress-pages-current"
                        name="currentPage"
                        value={usersBook?.bookProgress?.currentPage ?? ""}
                        min={1}
                        class="input focus-ring w-20 px-2 py-1.5 text-sm"
                        placeholder="0"
                      />
                      <span class="text-muted-foreground">/</span>
                      <input
                        type="number"
                        id="progress-pages-total"
                        name="totalPages"
                        value={
                          usersBook?.bookProgress?.totalPages ??
                          (meta?.numPages ? meta.numPages : "")
                        }
                        min={1}
                        class="input focus-ring w-20 px-2 py-1.5 text-sm"
                        placeholder="Total"
                      />
                    </div>

                    {/* Expandable: chapters & percent */}
                    <details class="mt-3">
                      <summary class="min-h-10 content-center cursor-pointer text-sm text-muted-foreground hover:text-foreground">
                        More options (chapters, manual %)
                      </summary>
                      <div class="mt-3 space-y-3">
                        <div class="flex items-center gap-2">
                          <label class="text-sm text-muted-foreground">Chapter</label>
                          <input
                            type="number"
                            id="progress-chapters-current"
                            name="currentChapter"
                            value={usersBook?.bookProgress?.currentChapter ?? ""}
                            min={1}
                            class="input focus-ring w-20 px-2 py-1.5 text-sm"
                            placeholder="0"
                          />
                          <span class="text-muted-foreground">/</span>
                          <input
                            type="number"
                            id="progress-chapters-total"
                            name="totalChapters"
                            value={usersBook?.bookProgress?.totalChapters ?? ""}
                            min={1}
                            class="input focus-ring w-20 px-2 py-1.5 text-sm"
                            placeholder="Total"
                          />
                        </div>
                        <div class="flex items-center gap-2">
                          <label class="text-sm text-muted-foreground">Percent</label>
                          <input
                            type="number"
                            id="progress-percent"
                            name="percent"
                            value={usersBook?.bookProgress?.percent ?? ""}
                            min={0}
                            max={100}
                            class="input focus-ring w-20 px-2 py-1.5 text-sm"
                            placeholder="Auto"
                          />
                          <span class="text-xs text-muted-foreground">
                            Auto-fills from pages or chapters
                          </span>
                        </div>
                      </div>
                    </details>
                  </div>
                )}

                {/* Reading Dates */}
                {usersBook && (
                  <div>
                    <label class="mb-2 block text-sm font-semibold text-foreground">
                      Reading Dates
                    </label>
                    <div class="flex flex-wrap items-center gap-4">
                      <div class="flex items-center gap-2">
                        <label class="text-sm text-muted-foreground">Started</label>
                        <input
                          type="date"
                          name="startedAt"
                          value={toDateInputValue(usersBook.startedAt)}
                          class="focus-ring min-h-10 min-w-0 rounded-md border border-border bg-card px-2 py-1.5 text-sm tabular-nums text-foreground shadow-sm"
                        />
                      </div>
                      <div class="flex items-center gap-2">
                        <label class="text-sm text-muted-foreground">Finished</label>
                        <input
                          type="date"
                          name="finishedAt"
                          value={toDateInputValue(usersBook.finishedAt)}
                          class="focus-ring min-h-10 min-w-0 rounded-md border border-border bg-card px-2 py-1.5 text-sm tabular-nums text-foreground shadow-sm"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* Save button */}
                <button type="submit" class="btn btn-primary w-full sm:w-auto">
                  Save
                </button>
              </div>
            </form>
            {usersBook?.previousReads && usersBook.previousReads.length > 0 && (
              <div>
                <p class="mb-2 block text-sm font-semibold text-foreground">Previously Read</p>
                <ul class="space-y-3 text-sm text-muted-foreground">
                  {[...usersBook.previousReads]
                    .sort(
                      (a, b) => new Date(b.finishedAt).getTime() - new Date(a.finishedAt).getTime(),
                    )
                    .map((r, i) => {
                      const finished = new Date(r.finishedAt);
                      const started = r.startedAt ? new Date(r.startedAt) : null;
                      return (
                        <li
                          key={`${r.finishedAt}-${i}`}
                          style={{ fontVariantNumeric: "tabular-nums" }}
                        >
                          <span class="text-foreground">
                            {started
                              ? `${format(started, "MMM d, yyyy")} \u2013 ${format(finished, "MMM d, yyyy")}`
                              : format(finished, "MMM d, yyyy")}
                          </span>
                        </li>
                      );
                    })}
                </ul>
              </div>
            )}

            {/* Delete - separated, with confirmation */}
            {usersBook && (
              <div class="border-t border-border pt-4">
                <button type="button" id="delete-book-btn" class="btn btn-danger btn-sm">
                  Remove from library
                </button>
                <dialog
                  id="delete-book-dialog"
                  class="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-card p-6 text-card-foreground shadow-lg backdrop:bg-black/50"
                >
                  <h3 class="mb-2 text-lg font-semibold">Remove book?</h3>
                  <p class="mb-4 text-sm text-muted-foreground" style={{ textWrap: "pretty" }}>
                    This will remove "{book.title}" from your library. This cannot be undone.
                  </p>
                  <div class="flex justify-end gap-2">
                    <button
                      type="button"
                      class="btn btn-ghost"
                      onclick="this.closest('dialog').close()"
                    >
                      Cancel
                    </button>
                    <form action={`/books/${book.id}`} method="post" class="inline">
                      <input type="hidden" name="_method" value="DELETE" />
                      <button type="submit" class="btn btn-destructive">
                        Remove
                      </button>
                    </form>
                  </div>
                </dialog>
                <Script
                  script={(document) => {
                    const btn = document.getElementById("delete-book-btn");
                    const dialog = document.getElementById(
                      "delete-book-dialog",
                    ) as HTMLDialogElement | null;
                    btn?.addEventListener("click", () => dialog?.showModal());
                  }}
                />
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===== SECTION 3b: Reading Timeline =====
          Outside #mount-book-activity: mountBookIslands replaces that element's
          children on hydration, and progressHistory isn't in BookActionsProps, so nesting it
          in there would make the timeline paint and then vanish. */}
      {did && progressHistory.length > 0 && (
        <section class="book-section">
          <h2 class="card-title mb-3">Reading Timeline</h2>
          <ul class="space-y-1.5 text-sm">
            {progressHistory.map((entry, i) => (
              <li
                key={`${entry.createdAt}-${i}`}
                class="flex items-baseline justify-between gap-2"
                style={{ fontVariantNumeric: "tabular-nums" }}
              >
                <span class="text-foreground">
                  Page {entry.currentPage}
                  {entry.totalPages ? ` of ${entry.totalPages}` : ""}
                  {entry.percent != null && (
                    <span class="text-muted-foreground ml-1">({entry.percent}%)</span>
                  )}
                </span>
                <time datetime={entry.createdAt} class="shrink-0 text-xs text-muted-foreground">
                  {format(new Date(entry.createdAt), "MMM d, yyyy")}
                </time>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* ===== SECTION 4: About the Author ===== */}
      {(meta.authorBio ||
        otherBooksByAuthor.length > 0 ||
        (meta.secondaryAuthors && meta.secondaryAuthors.length > 0)) && (
        <section class="book-section">
          <h2 class="card-title mb-3">
            About{" "}
            <a
              href={`/authors/${encodeURIComponent(firstAuthor)}`}
              class="text-primary hover:text-primary/80 hover:underline"
            >
              {firstAuthor}
            </a>
          </h2>
          <div class="space-y-4">
            {meta?.authorBio && (
              <>
                <input type="checkbox" id="author-expand" class="peer hidden" />
                <div
                  id="author-bio-content"
                  class="text-muted-foreground max-w-none text-sm leading-relaxed"
                  style="display: -webkit-box; -webkit-line-clamp: 5; -webkit-box-orient: vertical; overflow: hidden;"
                  dangerouslySetInnerHTML={{ __html: meta.authorBio }}
                />
                <label
                  htmlFor="author-expand"
                  id="author-bio-toggle"
                  class="hidden cursor-pointer text-sm font-medium text-primary hover:underline"
                >
                  Show more
                </label>
                <Script
                  script={(document) => {
                    const content = document.getElementById("author-bio-content");
                    const toggle = document.getElementById("author-bio-toggle");
                    const checkbox = document.getElementById("author-expand") as HTMLInputElement;
                    if (!content || !toggle || !checkbox) return;
                    if (content.scrollHeight > content.clientHeight + 2) {
                      toggle.classList.remove("hidden");
                    }
                    checkbox.addEventListener("change", () => {
                      if (checkbox.checked) {
                        content.style.display = "block";
                        content.style.webkitLineClamp = "unset";
                        content.style.overflow = "visible";
                        toggle.textContent = "Show less";
                      } else {
                        content.style.display = "-webkit-box";
                        content.style.webkitLineClamp = "5";
                        content.style.overflow = "hidden";
                        toggle.textContent = "Show more";
                      }
                    });
                  }}
                />
              </>
            )}
            {meta.secondaryAuthors &&
              meta.secondaryAuthors.length > 0 &&
              (() => {
                const authors = meta.secondaryAuthors!;
                return (
                  <div>
                    <h4 class="mb-1 text-sm font-semibold text-muted-foreground">
                      Additional Authors
                    </h4>
                    <p class="text-sm text-muted-foreground">
                      {authors.map((author, index) => (
                        <span key={index}>
                          {author.name}
                          {index < authors.length - 1 && ", "}
                        </span>
                      ))}
                    </p>
                  </div>
                );
              })()}
            {otherBooksByAuthor.length > 0 && (
              <div class="mt-6">
                <h4 class="mb-2 text-sm font-semibold text-foreground">Also by this author</h4>
                <div class="flex flex-wrap gap-3 pb-2">
                  {otherBooksByAuthor.slice(0, 5).map((other) => {
                    const bookData = normalizeBookData(other);
                    return (
                      <div key={other.id} class="group relative shrink-0">
                        <BookTooltip book={bookData} position="bottom" />
                        <a
                          href={`/books/${other.id}`}
                          class="block overflow-hidden rounded-lg outline outline-1 outline-black/10 transition-[transform,box-shadow] duration-200 group-hover:-translate-y-1 group-hover:shadow-lg dark:outline-white/10"
                        >
                          <CoverImage book={bookData} class="h-28 w-20 object-cover" />
                        </a>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {/* ===== SECTION 5: Community ===== */}
      <div class="book-section reader-community grid items-start gap-8">
        {/* Who's Reading */}
        <section>
          <h2 class="card-title mb-3">Who's Reading This</h2>
          <Recommendations book={book} did={did} />
        </section>

        {/* Shelves */}
        <section class="space-y-3">
          <h2 class="card-title">Shelves</h2>
          {bookOnShelves.length > 0 && (
            <div>
              {bookOnShelves.slice(0, 6).map(shelfPreview)}
              {bookOnShelves.length > 6 && (
                <details>
                  <summary class="cursor-pointer py-3 text-sm font-semibold text-primary">
                    {bookOnShelves.length - 6} more{" "}
                    {bookOnShelves.length === 7 ? "shelf" : "shelves"}
                  </summary>
                  {bookOnShelves.slice(6).map(shelfPreview)}
                </details>
              )}
            </div>
          )}

          {/* Add to shelf */}
          {did &&
            userLists.length > 0 &&
            (() => {
              const shelvesWithBook = new Set(
                bookOnShelves.filter((s) => s.userDid === did).map((s) => s.uri),
              );
              const availableShelves = userLists.filter((l) => !shelvesWithBook.has(l.uri));
              if (availableShelves.length === 0) return null;
              return (
                <div class="relative">
                  <form method="post" action="/shelves/add">
                    <input type="hidden" name="hiveId" value={book.id} />
                    <button
                      type="button"
                      aria-haspopup="listbox"
                      aria-expanded="false"
                      id="add-to-shelf-btn"
                      class="peer btn btn-outline w-full"
                    >
                      <span class="flex w-full items-center justify-between">
                        <span>Add to shelf...</span>
                        <ChevronDown class="text-muted-foreground h-4 w-4" />
                      </span>
                    </button>
                    <div
                      role="listbox"
                      id="add-to-shelf-menu"
                      class="invisible absolute z-10 mt-1 w-full rounded-md bg-card opacity-0 shadow-lg ring-1 ring-border transition-[opacity,visibility] duration-100 ease-in-out peer-aria-expanded:visible peer-aria-expanded:opacity-100"
                    >
                      <div class="p-1">
                        {availableShelves.map((list) => {
                          const rkey = list.uri.split("/").at(-1)!;
                          return (
                            <button
                              key={list.uri}
                              type="submit"
                              role="option"
                              name="shelfPath"
                              value={`${actorLinkId(list.userDid, userHandle)}/${rkey}`}
                              class="relative my-0.5 min-h-10 w-full cursor-pointer rounded-[4px] px-3 py-2 text-left text-sm text-foreground hover:bg-muted"
                            >
                              {list.name}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </form>
                  <Script
                    script={(document) => {
                      const btn = document.getElementById("add-to-shelf-btn");
                      const menu = document.getElementById("add-to-shelf-menu");
                      if (!btn || !menu) return;
                      btn.addEventListener("click", () => {
                        btn.setAttribute(
                          "aria-expanded",
                          btn.getAttribute("aria-expanded") === "true" ? "false" : "true",
                        );
                      });
                      document.addEventListener("click", (e) => {
                        if (
                          btn.getAttribute("aria-expanded") === "true" &&
                          !btn.contains(e.target as any) &&
                          !menu.contains(e.target as any)
                        ) {
                          btn.setAttribute("aria-expanded", "false");
                        }
                      });
                    }}
                  />
                </div>
              );
            })()}

          {/* Empty state */}
          {bookOnShelves.length === 0 && !did && (
            <a href="/login" class="text-sm text-primary hover:underline">
              Log in to explore readers’ shelves
            </a>
          )}
          {did && !userLists.length && (
            <a class="block text-sm font-semibold text-primary hover:underline" href="/shelves/new">
              Create your first shelf
            </a>
          )}
        </section>
      </div>

      {/* ===== SECTION 6: Reviews (always visible) ===== */}
      <CommentsSection book={book} did={did} reviewId={reviewId}>
        <h2 class="card-title mb-5">
          Reviews
          {reviewCount > 0 && (
            <span style={{ fontVariantNumeric: "tabular-nums" }}>{` (${reviewCount})`}</span>
          )}
        </h2>
        {reviewCount === 0 && (
          <p class="mb-4 text-sm text-muted-foreground">
            No reviews yet.
            {did ? " Be the first to share your thoughts!" : " Log in to write a review."}
          </p>
        )}
      </CommentsSection>
    </div>
  );
};
