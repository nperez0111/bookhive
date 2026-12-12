import { Screenshot, ScreenshotScript } from "./components/Screenshot";
import { type FC } from "hono/jsx";
import { ArrowRight, Check, ChevronDown } from "./components/icons";
import { env } from "../env";
import { ThemeToggle, ThemeToggleScript } from "./components/ThemeToggle";

function AppStoreBadge() {
  return (
    <a
      href="https://apps.apple.com/us/app/bookhive-a-better-goodreads/id6749799032"
      aria-label="Download on the App Store"
      class="app-store-link focus-ring inline-flex min-h-10 items-center rounded-lg"
      rel="noopener noreferrer"
    >
      <img
        src="/download_app_store.svg"
        alt="Download on the App Store"
        width="120"
        height="40"
        class="h-12 w-auto"
        decoding="async"
      />
    </a>
  );
}

const tabs = [
  {
    title: "My Books",
    name: "my-books",
    description:
      "That ever-growing book pile, sorted. Search your collection, filter by reading status, and switch between lists and covers.",
    alt: "My Books on iPhone with title and author search, reading statuses and half-star ratings",
  },
  {
    title: "Discover",
    name: "discover",
    description:
      "Find your next “just one more chapter.” Search by title, author or ISBN, browse genres, or see what the hive is reading.",
    alt: "Discover on iPhone with search, genre and author browsing, language selection and Community",
  },
  {
    title: "Profile",
    name: "profile",
    description:
      "Show off your shelves and leave a few reviews. Your reading history and stats live here too, under your own identity.",
    alt: "BookHive reader profile showing public shelves, reviews and reading statistics",
  },
];

export const AppPage: FC = () => (
  <div class="marketing-page app-site">
    <header class="story-nav story-width">
      <a href={env.PUBLIC_URL || "/"} class="story-logo focus-ring" aria-label="BookHive home">
        <img src="/book.svg" alt="" width="36" height="47" />
        BookHive
      </a>
      <nav aria-label="App overview">
        <a href="#inside-the-app">Inside the app</a>
        <a href="#on-ipad">On iPad</a>
        <a href="#questions">FAQ</a>
      </nav>
      <div>
        <ThemeToggle />
        <a href="#download" class="honey-link">
          Get the app
        </a>
      </div>
    </header>
    <main>
      <section aria-labelledby="app-title" class="story-hero story-width app-hero">
        <div>
          <h1 id="app-title">
            A little more buzz.
            <br />
            <span>
              A lot more books.
              <svg viewBox="0 0 310 20" preserveAspectRatio="none" aria-hidden="true">
                <path fill="#ffba24" d="M2 14Q122-11 302 9Q315 14 303 15Q158 6 6 20Q-3 19 2 14Z" />
              </svg>
            </span>
          </h1>
          <p>
            Keep your book pile close. Track what you read, share your verdict, and find your next
            favorite on iPhone and iPad.
          </p>
          <div class="app-actions">
            <AppStoreBadge />
            <a href="#inside-the-app" class="honey-link">
              Take a look inside <ChevronDown class="size-5" />
            </a>
          </div>
          <p class="app-account">Sign in with your Bluesky or AT Protocol account.</p>
          <a href={env.PUBLIC_URL || "/"} class="story-more focus-ring">
            Continue on the web <ArrowRight class="size-5" />
          </a>
        </div>
        <figure class="app-scene">
          <img class="app-shelf" src="/pocket-shelf.svg" width="560" height="520" alt="" />
          <div class="app-device">
            <Screenshot
              name="home"
              alt="BookHive Home on iPhone with currently reading covers, reading totals, shelves and the four main tabs"
              width={600}
              height={1304}
              priority
            />
          </div>
          <img class="app-bee" src="/shelf-reader.svg" width="200" height="250" alt="" />
        </figure>
      </section>
      <section id="inside-the-app" aria-labelledby="tabs-title" class="butter app-tour">
        <h2 id="tabs-title">Inside the hive</h2>
        <div class="app-gallery story-width">
          {tabs.map((tab) => (
            <figure key={tab.name}>
              <figcaption>
                <h3>{tab.title}</h3>
                <p>{tab.description}</p>
              </figcaption>
              <div class="app-device">
                <Screenshot name={tab.name} alt={tab.alt} width={560} height={1218} />
              </div>
            </figure>
          ))}
        </div>
      </section>
      <section aria-labelledby="tracking-title" class="story-row story-width app-tracking">
        <div>
          <img src="/discover.svg" width="90" height="84" alt="" class="mb-5" />
          <h2 id="tracking-title">Your reading, chapter by chapter.</h2>
          <p>
            Loved it? Left it halfway? Set a reading status, mark books you own, and give your
            verdict with half-star ratings and reviews.
          </p>
          <ul class="mt-6 space-y-3">
            {[
              "Update pages, chapters, or a percentage.",
              "Record reading dates and revisit previous reads.",
              "See yearly reading stats and all-time totals.",
            ].map((text) => (
              <li key={text} class="flex items-start gap-3">
                <Check class="text-primary size-6 shrink-0" />
                {text}
              </li>
            ))}
          </ul>
        </div>
        <div class="story-phones">
          <div>
            <Screenshot
              name="book-details"
              alt="Dune book details with owned status, reading status, rating, review and reading dates"
              width={440}
              height={957}
            />
          </div>
          <div>
            <Screenshot
              name="progress"
              alt="Reading progress editor with pages, chapters, percentage and Save progress"
              width={440}
              height={957}
            />
          </div>
        </div>
      </section>
      <section id="on-ipad" aria-labelledby="ipad-title" class="story-reader">
        <div class="story-row story-width app-ipad">
          <div>
            <h2 id="ipad-title">More room for your book pile.</h2>
            <p>
              Spread out on iPad. Browse covers and look up book details side by side, or check your
              current reads and recent activity at a glance.
            </p>
            <img src="/tablet-reader.svg" width="300" height="230" alt="" class="mt-5 w-3/5" />
          </div>
          <div class="app-device">
            <Screenshot
              name="ipad-home"
              alt="iPad Home with a two-column reading dashboard, public shelves and recent activity"
              width={1240}
              height={1653}
            />
          </div>
        </div>
      </section>
      <section aria-labelledby="beyond-title" class="app-beyond story-width">
        <h2 id="beyond-title" class="text-center">
          Share the book talk.
          <br />
          Keep your files private.
        </h2>
        <div class="story-row">
          <article>
            <img src="/bookbee.svg" width="84" height="78" alt="" />
            <h3>See what the hive is reading.</h3>
            <p>
              Arrange your public shelves, visit reader profiles, and follow friends. Find a new
              book in the community feed, share a review, or join the conversation with comments and
              replies.
            </p>
            <p>
              Your public book records and catalogue shelves live in your own AT Protocol
              repository. You can use the same account you use for Bluesky.
            </p>
          </article>
          <article>
            <img src="/shelf-stack.svg" width="86" height="78" alt="" />
            <h3>Bring your ebooks along.</h3>
            <p>
              Upload ebooks to your private library, organize them on private shelves, and download
              or share them to your favorite reading app. BookHive does not include an in-app ebook
              reader.
            </p>
            <p>
              Browse your library on a compatible e-reader with OPDS. Link your documents to books
              and use KOSync to send progress from KOReader back to BookHive.
            </p>
          </article>
        </div>
      </section>
      <section
        id="questions"
        aria-labelledby="questions-title"
        class="story-row story-width app-questions"
      >
        <h2 id="questions-title">Before you dive in</h2>
        <div>
          <details class="py-4">
            <summary class="focus-ring min-h-10 cursor-pointer py-2 font-semibold">
              Can I bring my existing reading history?
            </summary>
            <p class="pt-3 pb-2 leading-relaxed text-muted-foreground">
              Yes. Open Import on your Profile to import a CSV export from Goodreads, The StoryGraph
              or Hardcover.
            </p>
          </details>
          <details class="py-4">
            <summary class="focus-ring min-h-10 cursor-pointer py-2 font-semibold">
              Are my uploaded ebooks public?
            </summary>
            <p class="pt-3 pb-2 leading-relaxed text-muted-foreground">
              No. Ebook files and private ebook shelves are stored by BookHive for your account.
              They are not published to your AT Protocol repository. Your tracked books, reviews and
              public catalogue shelves are public.
            </p>
          </details>
          <details class="py-4">
            <summary class="focus-ring min-h-10 cursor-pointer py-2 font-semibold">
              Do I need to start over on the app?
            </summary>
            <p class="pt-3 pb-2 leading-relaxed text-muted-foreground">
              No. Use the same account on BookHive’s website and the app to access your reading
              collection, public shelves and private ebook library.
            </p>
          </details>
        </div>
      </section>

      <section id="download" aria-labelledby="download-title" class="butter story-end">
        <img class="mx-auto mb-4" src="/book-pile.svg" width="285" height="247" alt="" />
        <h2 id="download-title">Take your book pile with you.</h2>
        <div class="app-actions justify-center">
          <AppStoreBadge />
          <a href={env.PUBLIC_URL || "/"} class="honey-link">
            Explore BookHive on the web <ArrowRight class="size-5" />
          </a>
        </div>
      </section>
    </main>
    <footer class="story-width app-footer">
      <a href={env.PUBLIC_URL || "/"} class="story-logo focus-ring">
        <img src="/book.svg" width="26" height="34" alt="" />
        BookHive
      </a>
      <p>
        Open source, built with care by <a href="https://nickthesick.com">Nick The Sick</a>.
      </p>
      <nav aria-label="BookHive links" class="flex gap-6">
        <a href="https://github.com/nperez0111/bookhive">GitHub</a>
        <a href="/privacy-policy">Privacy</a>
        <a href="/legal">Terms</a>
      </nav>
    </footer>
    <ThemeToggleScript />
    <ScreenshotScript />
  </div>
);
