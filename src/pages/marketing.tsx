import { Screenshot, ScreenshotScript } from "./components/Screenshot";
import type { FC } from "hono/jsx";
import { actorLinkId } from "./utils/actorLinkId";
import { TimeAgo } from "./components/TimeAgo";
import { StarDisplay } from "./components/cards/StarDisplay";
import type { ProfileViewDetailed } from "../types";
import type { CommunityStats } from "../data/communityStats";
import { feedVerbFor } from "../data/activityFeed";
import type { LandingHighlights } from "../data/landingHighlights";
import { avatarImageUrl, coverImageUrl, sourceCoverImageUrl } from "../core/imageUrl";
import { starsToDisplayRating } from "../core/rating";
import { ArrowRight, Bluesky } from "./components/icons";

import { ThemeToggle, ThemeToggleScript } from "./components/ThemeToggle";

type RecentActivityItem = LandingHighlights["recentRows"][number];

function CommunityStatsSummary({ stats }: { stats: CommunityStats }) {
  const items = [
    { label: "Readers", value: stats.readers },
    { label: "Books tracked", value: stats.booksTracked },
    { label: "Finished in the last 7 days", value: stats.booksFinishedLastWeek },
  ];

  return (
    <dl aria-label="Community statistics" class="story-stats">
      {items.map(({ label, value }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value.toLocaleString("en-US")}</dd>
        </div>
      ))}
    </dl>
  );
}

function RecentActivityCard({
  activities,
  profileByDid,
}: {
  activities: RecentActivityItem[];
  profileByDid: Record<string, ProfileViewDetailed>;
}) {
  // Keep the newest update per reader in view, even during a bulk import.
  const readers = new Map<string, RecentActivityItem[]>();
  for (const activity of activities) {
    const books = readers.get(activity.userDid);
    if (books) books.push(activity);
    else readers.set(activity.userDid, [activity]);
  }

  return (
    <div class="card min-w-0 gap-0 px-4 sm:px-6">
      <h3 class="card-title pb-4">Recent activity</h3>
      <ol
        aria-label="Recent reading activity"
        tabindex={0}
        class="focus-ring divide-border mt-2 max-h-[28rem] divide-y overflow-y-auto pr-3"
      >
        {Array.from(readers).map(([did, books]) => {
          const latest = books[0]!;
          const profile = profileByDid[did];
          const handle = actorLinkId(did, profile?.handle);
          const name =
            profile?.displayName?.trim() || (handle === did ? "BookHive reader" : `@${handle}`);
          const href = `/profile/${handle}`;
          const rating = starsToDisplayRating(latest.stars) ?? 0;
          return (
            <li key={did} class="flex items-center gap-3 py-5 first:pt-3 last:pb-1">
              <a
                href={href}
                aria-label={name}
                class="bg-primary/20 grid size-11 shrink-0 place-items-center overflow-hidden rounded-full font-semibold"
              >
                {profile?.avatar ? (
                  <img
                    src={avatarImageUrl(did, { size: 96 })}
                    alt=""
                    loading="lazy"
                    class="size-full object-cover"
                  />
                ) : (
                  name.replace(/^@/, "").slice(0, 1).toUpperCase()
                )}
              </a>
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-baseline gap-x-2">
                  <a href={href} class="truncate font-bold hover:underline">
                    {name}
                  </a>
                  <TimeAgo ts={latest.createdAt} />
                </div>
                <p class="text-muted-foreground mt-1 text-sm break-words line-clamp-3">
                  {feedVerbFor(latest)}{" "}
                  <a
                    href={`/books/${latest.hiveId}`}
                    class="text-foreground font-semibold hover:underline"
                  >
                    {latest.title}
                  </a>
                </p>
                {rating > 0 && <StarDisplay rating={rating} size="sm" class="mt-1" />}
                {latest.review && (
                  <p class="text-muted-foreground mt-1 line-clamp-2 text-sm break-words">
                    “{latest.review}”
                  </p>
                )}
                {books.length > 1 && (
                  <details class="text-sm">
                    <summary class="text-primary min-h-10 cursor-pointer py-2 font-semibold hover:underline">
                      {books.length - 1} more {books.length === 2 ? "book" : "books"}
                    </summary>
                    {books.slice(1).map((book) => (
                      <p key={book.uri} class="text-muted-foreground mb-2 break-words">
                        {feedVerbFor(book)}{" "}
                        <a
                          href={`/books/${book.hiveId}`}
                          class="text-foreground font-semibold hover:underline"
                        >
                          {book.title}
                        </a>
                      </p>
                    ))}
                  </details>
                )}
              </div>
              <a href={`/books/${latest.hiveId}`} aria-label={latest.title} class="reader-stack">
                {books.map((book) => (
                  <img
                    key={book.uri}
                    src={
                      book.cover || book.thumbnail
                        ? coverImageUrl(book.hiveId, { width: 120 })
                        : "/book.svg"
                    }
                    loading="lazy"
                    width="44"
                    height="66"
                    alt=""
                  />
                ))}
              </a>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function JoinLinks({ signupUrl }: { signupUrl: string }) {
  return (
    <div class="join-links">
      <a class="honey-link" href={signupUrl}>
        Join the hive <ArrowRight class="size-5" />
      </a>
      <a class="sky-link" href="/login">
        <Bluesky class="size-5 text-[#1185fe]" />
        Sign in with Bluesky
      </a>
    </div>
  );
}

const features = [
  {
    image: "shelf-stack",
    title: "Track your reads",
    copy: "Keep your shelves, ratings, and reading progress in one place.",
    href: "#tracking",
  },
  {
    image: "bookbee",
    title: "Read together",
    copy: "See what friends are reading and swap reviews on Bluesky.",
    href: "#community",
  },
  {
    image: "discover",
    title: "Discover books",
    copy: "Find your next favorite through genres, authors, and other readers.",
    href: "#discover",
  },
];

const picks: {
  mood: string;
  books: [title: string, author: string, art: string, color: string][];
}[] = [
  {
    mood: "Something cozy",
    books: [
      ["The Secret Garden", "Frances Hodgson Burnett", "garden", "#276354"],
      ["Anne of Green Gables", "L. M. Montgomery", "house", "#a13d31"],
      ["Little Women", "Louisa May Alcott", "women", "#524065"],
    ],
  },
  {
    mood: "An adventure",
    books: [
      ["Treasure Island", "Robert Louis Stevenson", "island", "#a14227"],
      ["Moby-Dick", "Herman Melville", "whale", "#203e64"],
      ["Around the World in Eighty Days", "Jules Verne", "world", "#316052"],
    ],
  },
  {
    mood: "A little magic",
    books: [
      ["The Wonderful Wizard of Oz", "L. Frank Baum", "castle", "#226454"],
      ["Alice’s Adventures in Wonderland", "Lewis Carroll", "rabbit", "#863858"],
      ["Peter Pan", "J. M. Barrie", "star", "#27365c"],
    ],
  },
];

function Bookshelf() {
  return (
    <section class="bookshop" id="discover">
      <div class="shop-copy">
        <h2>What are you in the mood for?</h2>
        <p>Pick a feeling, then pull a classic off the shelf.</p>
        <fieldset>
          <legend class="sr-only">Choose a reading mood</legend>
          {picks.map(({ mood }, i) => (
            <label key={mood}>
              <input type="radio" name="mood" checked={i === 0} value={mood} class="sr-only" />
              {mood}
            </label>
          ))}
        </fieldset>
      </div>
      <div class="ledge">
        {picks.map(({ mood, books }) => (
          <div class="editions" key={mood}>
            {books.map(([title, author, art, color]) => (
              <a
                key={title}
                href={`/search?q=${encodeURIComponent(title)}`}
                style={{ backgroundColor: color }}
              >
                <strong>{title}</strong>
                <img src={`/bookplates.svg#${art}`} alt="" width="100" height="100" />
                <span>{author}</span>
              </a>
            ))}
          </div>
        ))}
        <img src="/shelf-reader.svg" alt="" width="200" height="250" />
      </div>
      <a href="/explore/genres" class="browse-link">
        Browse all genres <ArrowRight class="size-5" />
      </a>
    </section>
  );
}

function Footer() {
  return (
    <footer class="bg-card border-border border-t px-4 py-6 lg:px-8">
      <div class="mx-auto max-w-6xl">
        <div class="grid items-center justify-items-center gap-2 md:grid-cols-[1fr_auto_1fr] md:gap-4">
          <a href="/" class="flex min-h-10 items-center gap-2 md:justify-self-start">
            <img src="/book.svg" alt="" width="20" height="26" />
            <span class="text-foreground font-bold">BookHive</span>
          </a>
          <nav class="flex flex-wrap justify-center gap-x-6 gap-y-2">
            {[
              { label: "GitHub", href: "https://github.com/nperez0111/bookhive" },
              { label: "Explore", href: "/explore/genres" },
              { label: "Privacy", href: "/privacy-policy" },
              { label: "Terms", href: "/legal" },
            ].map((link) => (
              <a
                key={link.href}
                href={link.href}
                class="text-muted-foreground hover:text-foreground min-h-10 inline-flex items-center text-sm transition-colors"
              >
                {link.label}
              </a>
            ))}
          </nav>
          <div class="flex items-center gap-3 md:justify-self-end">
            <p class="text-muted-foreground text-sm">© {new Date().getFullYear()} BookHive</p>
            <ThemeToggle class="size-10 flex items-center justify-center" />
          </div>
          <ThemeToggleScript />
          <ScreenshotScript />
        </div>
      </div>
    </footer>
  );
}

export const MarketingPage: FC<{
  communityStats: CommunityStats | null;
  signupUrl: string;
  recentActivity: RecentActivityItem[];
  profileByDid: Record<string, ProfileViewDetailed>;
  trendingBooks: LandingHighlights["trendingBooks"];
}> = ({ communityStats, signupUrl, recentActivity, profileByDid, trendingBooks }) => {
  return (
    <div class="marketing-page">
      <header class="story-nav story-width">
        <a href="/" class="story-logo">
          <img src="/book.svg" alt="" width="36" height="47" />
          BookHive
        </a>
        <nav aria-label="Explore BookHive">
          <a href="#features">Features</a>
          {recentActivity.length > 0 && <a href="#community">Recent activity</a>}
          <a href="/explore">Discover</a>
          <a href="/app">Get the app</a>
        </nav>
        <div>
          <a href="/login">Sign in</a>
          <a href={signupUrl} class="honey-link">
            Join free
          </a>
        </div>
      </header>
      <main>
        <section class="story-hero story-width">
          <div>
            <h1>
              Reading is
              <br />
              better{" "}
              <span>
                together
                <svg viewBox="0 0 310 20" preserveAspectRatio="none" aria-hidden="true">
                  <path
                    fill="#ffba24"
                    d="M2 14Q122-11 302 9Q315 14 303 15Q158 6 6 20Q-3 19 2 14Z"
                  />
                </svg>
              </span>
              .
            </h1>
            <p>
              Track your books, discover your next favorite, and see what your friends are reading.
            </p>
            <JoinLinks signupUrl={signupUrl} />
            {communityStats && communityStats.readers > 0 && (
              <CommunityStatsSummary stats={communityStats} />
            )}
          </div>
          <img
            class="story-art"
            src="/reading-hive.svg"
            width="640"
            height="500"
            fetchpriority="high"
            alt="Three bees reading open books in adjoining honeycomb nooks"
          />
        </section>
        <section id="features" aria-label="Features" class="butter">
          <div class="story-features story-width">
            {features.map(({ image, title, copy, href }) => (
              <a href={href} key={title}>
                <img src={`/${image}.svg`} width="86" height="80" alt="" />
                <div>
                  <h2>{title}</h2>
                  <p>{copy}</p>
                </div>
              </a>
            ))}
          </div>
        </section>
        <section class="story-row story-width" id="community">
          <div>
            <h2>What’s buzzing in the hive?</h2>
            <p>
              Follow readers you know on Bluesky, peek at their shelves, and leave a comment when
              you find a book you both love.
            </p>
            <a class="story-more" href="/explore">
              Explore the hive <ArrowRight class="size-5" />
            </a>
          </div>
          {recentActivity.length ? (
            <RecentActivityCard activities={recentActivity} profileByDid={profileByDid} />
          ) : (
            <div class="story-phones">
              <div>
                <Screenshot
                  name="profile"
                  width={560}
                  height={1218}
                  alt="Public profile with reading stats and recent books"
                />
              </div>
              <div>
                <Screenshot
                  name="book-details"
                  width={440}
                  height={957}
                  alt="A book’s ratings and activity"
                />
              </div>
            </div>
          )}
        </section>
        <Bookshelf />
        <section class="pocket" id="tracking">
          <div>
            <h2>Keep your shelves in your pocket.</h2>
            <p>
              Save a recommendation in the bookstore, log a chapter on the train, or share a review
              from the couch. Your books come with you on iPhone and iPad.
            </p>
            <a class="honey-link" href="/app">
              Explore the app <ArrowRight class="size-5" />
            </a>
          </div>
          <div class="pocket-phones">
            <div>
              <Screenshot
                name="home"
                alt="Currently reading and reading totals on iPhone"
                width={600}
                height={1304}
              />
            </div>
            <div>
              <Screenshot name="my-books" alt="My Books on iPhone" width={560} height={1218} />
            </div>
          </div>
        </section>
        <section class="story-reader">
          <div class="story-row story-width">
            <div>
              <img src="/shelf-stack.svg" alt="" width="94" height="88" class="mb-5" />
              <h2>From the hive to your e-reader.</h2>
              <p>
                Your ebooks stay private. The files live in your BookHive library and never go into
                your public AT Protocol records.
              </p>
            </div>
            <ol>
              {[
                [
                  "Upload your ebooks",
                  "Add EPUB, MOBI, AZW3, FB2, or CBZ files up to 100 MB each.",
                ],
                [
                  "Connect your reader",
                  "Enter your OPDS catalog URL in KOReader or another OPDS app to browse and download books.",
                ],
                [
                  "Pick up where you left off",
                  "Set up KOSync in KOReader to send your reading progress back to BookHive automatically.",
                ],
              ].map(([title, copy], index) => (
                <li key={title}>
                  <span>{index + 1}</span>
                  <div>
                    <h3>{title}</h3>
                    <p>{copy}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>
        <section class="story-width text-center py-16">
          <img class="mx-auto mb-4" src="/discover.svg" width="90" height="84" alt="" />
          <h2 class="mx-auto max-w-3xl text-balance">
            The best recommendations come from people you trust
          </h2>
          <p class="text-muted-foreground mx-auto mt-5 max-w-xl text-lg text-balance">
            Bumble onto books you'll love. No algorithms, just real people sharing what's on their
            shelves.
          </p>
          {trendingBooks.length > 0 && (
            <>
              <h3 class="mt-10 text-2xl font-bold">Trending on BookHive this week</h3>
              <div class="mt-6 grid grid-cols-2 gap-6 sm:grid-cols-3 lg:grid-cols-6">
                {trendingBooks.map((book) => (
                  <a key={book.id} href={`/books/${book.id}`} class="font-semibold hover:underline">
                    <img
                      class="book-cover mb-3 aspect-2/3 w-full rounded-lg object-cover shadow-md"
                      loading="lazy"
                      src={coverImageUrl(book.id) ?? sourceCoverImageUrl(book.thumbnail)}
                      alt=""
                    />
                    {book.title}
                  </a>
                ))}
              </div>
            </>
          )}
          <div class="flex flex-wrap justify-center gap-x-8">
            <a class="story-more" href="/explore/genres">
              Browse genres <ArrowRight class="size-5" />
            </a>
            <a class="story-more" href="/explore/authors">
              Find an author <ArrowRight class="size-5" />
            </a>
          </div>
        </section>
        <section class="story-panels story-width">
          <div>
            <h2>Bring your bookshelf.</h2>
            <p>
              Export a CSV from Goodreads, StoryGraph, or Hardcover. Bring your reading history,
              ratings, and reviews along with you.
            </p>
            <a class="story-more" href="/import">
              Import your books <ArrowRight class="size-5" />
            </a>
          </div>
          <div>
            <h2>Your data is yours.</h2>
            <p>
              Sign in with Bluesky or create a new account. Your public shelves and reviews live on
              your own AT Protocol account, so you can take them to other apps.
            </p>
            <a class="story-more" href="/privacy-policy">
              Read about privacy <ArrowRight class="size-5" />
            </a>
          </div>
          <div>
            <h2>Open by design.</h2>
            <p>
              From the code that runs BookHive to the book dataset behind it, the hive is open
              source. Peek inside or help build it.
            </p>
            <a class="story-more" href="https://github.com/nperez0111/bookhive">
              View on GitHub <ArrowRight class="size-5" />
            </a>
          </div>
        </section>
        <section class="butter story-end">
          <img class="mx-auto mb-5" src="/bookbee.svg" width="106" height="98" alt="" />
          <h2>Make yourself at home.</h2>
          <p>Join BookHive for free and start your first shelf.</p>
          <JoinLinks signupUrl={signupUrl} />
        </section>
      </main>
      <Footer />
    </div>
  );
};
