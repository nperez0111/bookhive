# BookHive Server — Architecture

How `src/` is organized below the transport layer: the four-layer module split, the shared read
layer that keeps HTML/XRPC/OPDS/RSS/KOSync from re-deriving the same queries, and the specific
modules whose reasons for existing aren't obvious from their names. See `AGENTS.md` for the route
map, page/component tables, and DB schema; see `docs/notes/*.md` for the incident-level detail
behind individual rules.

The November 2026 lifecycle audit fix status and remaining work are tracked in
`docs/notes/state-machine-remediation.md`; mobile redesign findings are a separate handoff.

Image preparation diagnostics use `src/lib/imagePreparation.ts`: request-keyed, fixed-phase
state is owned and disposed by response admission. Image routes and the ETag wrapper only mark
transitions; they never release slots. Privacy and timing caveats: `docs/notes/memory-and-runtime.md`.

## The four layers (`src/lib`, `src/core`, `src/data`, `src/services`)

`src/utils/` no longer exists — it was four layers wearing one name, and nothing stopped a page
component from transitively importing `node:crypto` and the imgproxy signing key.

**One allowed direction, and only this one:**

```
routes │ xrpc │ pages │ client │ middleware        (transports & view)
        └──────────────► services ──► data ──► core ──► lib
                             │          │
                             └──► workers/ scrapers/ bsky/ auth/
                                  platform: db.ts, sqlite-kv.ts, context.ts,
                                  types.ts, constants.ts, env.ts
```

KV page-cache schema/short-timeout connection and batched maintenance live in `sqlite-kv.ts` /
`context.ts`; optional cache failures preserve rendered responses. See `docs/notes/data-and-caching.md`.
Runtime/active-request samples (`metrics.ts`, wide-event middleware) complement independent
supervisor procfs/cgroup sampling; see `docs/notes/memory-and-runtime.md` for diagnostic boundaries.
`middleware/response-admission.ts` bounds concurrent GET/HEAD preparation before rendering/cache
work, holding ownership through ETag hashing and compression setup; it does not queue excess work.
Follow synchronization stages remote pages before a revision-fenced atomic mirror commit; cursor completion,
freshness and concurrency boundaries are in `docs/notes/domain-rules-and-write-paths.md`.

**Which bucket a new file goes in — answer the first question that is "yes":**

1. Does it build a `Response`, read `c.req`, or choose a status code? → **not** a util; it belongs
   in `routes/`, `xrpc/` or `middleware/`, or needs splitting into a core plus an adapter.
2. Does it take a `SessionClient`, spawn a Worker, or call a scraper? → **`services/`**. Must
   return a discriminated result and never throw an HTTP-shaped exception.
3. Does it read or write application tables (takes a `Database`) or a named KV mount? →
   **`data/`**. (A bare `Storage` parameter with no mount name — e.g. `readThroughCache.ts` — is
   mechanism, not this; it's `lib/`.)
4. Does it name a BookHive concept — a book status, a hiveId, a rating scale, the author separator,
   a lexicon field? → **`core/`**.
5. Otherwise → **`lib/`**.

| Layer           | May import                              | Contents                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/`      | nothing of ours                         | `semaphore` `circuitBreaker` `readThroughCache` `batchTransform` `lazy` `pagination` `dateInput` `xml` `htmlToText` `formatBytes` `formatCount` `viewTransitionName` `buildUrl` `contentDisposition` `errors` `manifest`                                                                                                                                                                                 |
| `src/core/`     | `lib`, `types`, `constants`             | `authors` `rating` `hiveId` `bookProgress` `bookMeta` `userBookView` `imageUrl` `goodreadsCoverUrl` `filenameMatching` `bookMatching` `downloadFilename` `importBook` `csv` `ftsQuery` `cacheHeaders` `generateInitialsAvatar` `bookLifecycle` `readingYear` `enrichVerdict` `bookMetadata/` `listRecord`                                                                                                |
| `src/data/`     | `core`, `lib`, `db`                     | `activityFeed` `activeUsers` `authorStats` `communityStats` `exploreGenres` `readingStats` `catalogBooks` `personalBooks` `personalLibrary` `syncDocuments` `syncMatching` `syncBridge` `bookIdentifiers` `enrichQueue` `hiveBookGenres` `getLanguages` `dbExport` `dbExportLock` `bookDetail` `bookLists` `profileBooks` `profileSummary` `socialCards` `landingHighlights` `userShelves` `rssActivity` |
| `src/services/` | all of the above + workers/scrapers/PDS | `getBook` `userBookStore` `bookRecordWrite` `userBookFollowUp` `buzzWrite` `followGraph` `lists` `getFollows` `getProfile` `deleteAccount` `catalogBookService` `ensureBookCataloged` `uploadImageBlob` `uploadPersonalBook` `convertToEpub` `enrichBookData` `searchBooks` `dbExport` `importBookRecords`                                                                                               |

Deferred sync also uses `data/syncWriteQueue` and `services/syncWriteDrain`.

Two deliberate exceptions: `core/bookMetadata/` moves whole even though sub-files need
`@resvg/resvg-js`/`Bun.file` (a cohesive parser package); `data/personalLibrary.ts` touches the
filesystem (splitting "where the file is" from "which bytes we serve" would undo why
`streamPersonalBook` exists).

`imageProxy` is the shape to copy when splitting a file like this: URL builders live in
`core/imageUrl.ts`, the `Response`-building proxy in `routes/imageProxy.ts` next to its only caller
— most importers only ever wanted the URL builders. `core/goodreadsCoverUrl.ts` owns the narrow
Goodreads source-filename repair shared by scraper ingestion and proxy reads; it has no signing
keys, network access, or database writes. See `docs/notes/enrichment-and-scraping.md`.

**`mock.module()` paths are strings, so a directory move doesn't update them** — grep for stale
`mock.module("../../utils/...")` paths after any move; failures surface in unrelated files that
pass in isolation, since `mock.module` is process-wide.

`core/genreEmoji.ts` owns genre artwork for web and native Discover. The page-level
`pages/genreEmoji.ts` re-export preserves existing website imports.

## Shared read layer (`src/data/`)

**Every read that more than one transport answers lives here, and the transports are thin adapters
over it.** BookHive has five transports — HTML pages, XRPC, OPDS, RSS, KOSync — and a query written
directly into whichever transport needed it first is a query the others will independently
re-derive and eventually disagree with.

The rule: if two transports show the same thing, the query and the row→wire shaping belong here;
only pagination, status codes, and wire field names stay in the adapter.

| File                   | Owns                                                                                                                                                                                                           |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bookDetail.ts`        | `getViewerBook`, `listBookActivity`, `countBookReviews`, `listOtherBooksByAuthor`, `listProgressHistory`, `listShelvesHoldingBook`, `listBookDiscussion` — `/books/:id`, `/books/:id/comments`, XRPC `getBook` |
| `profileSummary.ts`    | `isBuzzer`, `isFollowing`, `getFollowCounts`, `getFollowDids`, `getGenreCounts`, `listRecentProgress` — `/profile/:handle`, the stats page, XRPC `getProfile`                                                  |
| `bookLists.ts`         | Shelf metadata, counts and at most ten recent preview items per shelf, selected before catalogue hydration; full ranked reads stay in `services/lists.ts`                                                      |
| `profileBooks.ts`      | XRPC profile book projections: retain every wire field without loading unused catalogue metadata                                                                                                               |
| `socialCards.ts`       | `getBookCardStats`, `getProfileCardStats`, `getAuthorCardStats`, `getGenreCardStats` — the five `/og/*` cards                                                                                                  |
| `landingHighlights.ts` | `getLandingHighlights` — `/`'s trending + recent lists, SWR-cached inside the helper                                                                                                                           |
| `communityStats.ts`    | `getCommunityStats` — `/`'s reader, tracked-book and recently-finished totals, SWR-cached inside the helper                                                                                                    |
| `userShelves.ts`       | `listShelf`, `listAllUserBooks`, `getReadingCounts` — `/home`, `/my-books` and the profile shelf tabs                                                                                                          |
| `catalogBooks.ts`      | `listBooksByAuthor`, `listBooksByGenre`, `hydrateSearchResults` — `/authors/:author`, `/explore/genres/:genre`, XRPC `getAuthorBooks`, the genre branch of XRPC `searchBooks`, `/search`                       |
| `bookEditions.ts`      | `listBookEditions` — projects local catalogue rows and indexed identifiers for community XRPC `resolveEditions` and `searchEditions`; shares `catalogBooks` ranking and hydration                              |
| `personalBooks.ts`     | `listPersonalBooks`, `getPersonalBookRow`, `personalBookView`, `shelfIdsForBooks` — the three OPDS acquisition feeds and four XRPC methods                                                                     |
| `syncDocuments.ts`     | `listSyncDocuments`, `getSyncDocument`, `syncProgressView`, `parseSyncProgress` — both KOSync REST routes, both XRPC methods, `/library/sync/documents`                                                        |

No SQL lives in `src/pages/` — a query inside a JSX component is structurally unreachable by
XRPC/OPDS/RSS. `listShelf` takes its sort key as a parameter rather than unifying it: **Currently
reading** sorts by `indexedAt` (an activity list), **Want to read** by `createdAt` (a queue) — see
`docs/notes/activity-feed.md`. Catalogue `ORDER BY` tie-breaking, cover-selection precedence, and
the guarded `JSON.parse(progressData)`: `docs/notes/domain-rules-and-write-paths.md`.

`userShelves.ts` also owns `listProfileBooks`, `listTrackedBooks` and `listReadingStatsBooks`:
purpose-specific projections avoid hydrating catalogue descriptions and histories a consumer does
not use. The full `listAllUserBooks` remains for XRPC profile and mirror/export contracts.
`data/rssActivity.ts` reads RSS activity directly from `user_book`, without an unused catalogue
join. Feed pagination limits IDs before its narrow hydration; cursor and burst rules remain in
`docs/notes/activity-feed.md`. Follow membership uses indexed `EXISTS` probes plus migration 032's
reverse-active follow index, rather than materializing every book owner's DID.

`services/dbExport.ts` coordinates preparation/download ownership; `data/dbExport.ts` owns bounded
file/SQLite copying and tar streaming, and `data/dbExportLock.ts` owns the dedicated cluster lock.
The short-lived `workers/export-worker.ts` uses an acknowledgement-based client, not forced
termination of a possibly running native VACUUM. Bounds and fail-closed cancellation are described
in `docs/notes/memory-and-runtime.md`. Session retention is isolated in `auth/sessionCache.ts`;
`logger/openObserve.ts` owns parent/worker byte credits and bounded shipping rather than adding
another unbounded logging queue.

`routes/boundedMultipart.ts` counts actual request bytes before multipart materialization.
`services/importBookRecords.ts` pages only the book collection, retaining original keys and CIDs
for conditional Goodreads repairs. `core/importBook.ts` identifies shifted dates and defines
the four-field opt-in replacement. The service retains viewer-scoped burst evidence and checks
the local mirror before automatic reading corrections. The worker indexes confirmed batch and
fallback creates for subsequent rows. `getBook` keeps record or imported identifiers
ahead of shared lookups. Confirmed review-only updates use `repairImportBook` with
an exact revision requirement (see `docs/notes/routes.md`);
the CSV worker uses bounded processing groups and acknowledges streamed progress. Admission and
remaining whole-file/report allocations are documented in `docs/notes/memory-and-runtime.md`.

## Modules with a note worth keeping

Native clients may import platform-neutral `core`/`lib` modules, never server dependency
graphs. The deliberate byte-identical quota formatter copy remains in the app.
`data/authorStats.ts` also owns the shared bounded XRPC `listAuthors` directory.
`data/catalogBooks.ts` owns `listSearchBooks`: cached seeds plus bounded local pagination
(1,000-result cap, at most 100 full books hydrated per request). XRPC calls the ordinary
concurrency-limited `services/searchBooks.ts` seed lookup, never scrape-per-page fan-out.
`services/deleteAccount.ts` is shared by web and XRPC: PDS records, transactional local
rows (including progress history and sync cleanup), then files; partial failures propagate.
Book discussion orderings end on `uri` for stable pagination.

The layer table above lists every file. These are the ones whose _why_ isn't guessable from the
name — full stories in the linked `docs/notes/*.md`.

| File                             | Note                                                                                                                                                                             |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services/getBook.ts`            | Book record CRUD against the PDS; interactive write core (`domain-rules-and-write-paths.md`); deferred sync opts into fenced mirror/history publication (`e-reader-and-sync.md`) |
| `bsky/jetstream.ts`              | Jetstream v2 lifecycle, per-instance sequence replay and live-tip cutover — `ingestion-and-reconciliation.md`                                                                    |
| `services/getProfile.ts`         | Viewer-isolated LRU/SWR, bounded refresh + verified identity repair, cached failure fallback — `data-and-caching.md`                                                             |
| `pds/repoCache.ts`               | Public repository directory SWR, whole-traversal deadline and singleton transport guard — `data-and-caching.md`                                                                  |
| `data/catalogBooks.ts`           | Covering catalogue pages/recommendations; shared FTS selects direct or covering rank lookup — `data-and-caching.md`                                                              |
| `scrapers/waf/solver-worker.ts`  | Worker solve logic; `protocol.ts` validates envelopes — `src/scrapers/waf/README.md`                                                                                             |
| `services/userBookStore.ts`      | `user_book` row read/upsert + `recordFromUserBook`; split from `getBook.ts` to avoid an import cycle                                                                             |
| `services/bookRecordWrite.ts`    | CAS write of a book record (`putRecord`/`swapRecord`, `createRecord` for new) — no unguarded variant                                                                             |
| `services/userBookFollowUp.ts`   | Deferred cover-blob upload + `hiveBookUri` patch after the response; CAS'd, 3 re-apply attempts on conflict                                                                      |
| `data/enrichQueue.ts`            | Producer + primary-worker drain + `retry`/`defer`/`dead` accounting — `enrichment-and-scraping.md`                                                                               |
| `lib/circuitBreaker.ts`          | Three-state breaker, **`auth/restore-guard.ts` only** — wrong for scraping — `enrichment-and-scraping.md`                                                                        |
| `lib/readThroughCache.ts`        | KV read-through, TTL + optional SWR `revalidateAfter`; prefer SWR for anything expensive                                                                                         |
| `data/activityFeed.ts`           | The one activity-feed implementation — `activity-feed.md`                                                                                                                        |
| `data/authorStats.ts`            | `/explore` author aggregates, SWR-cached, `INDEXED BY idx_hive_book_stats` — `data-and-caching.md`                                                                               |
| `data/activeUsers.ts`            | Distinct readers with a shelfed book, SWR-cached for the landing-page community totals — `data-and-caching.md`                                                                   |
| `data/communityStats.ts`         | The landing page's aggregate totals; composes `activeUsers` and degrades to `null` on a cold failure — `data-and-caching.md`                                                     |
| `services/uploadPersonalBook.ts` | The one "put this ebook in this user's library" — both upload adapters call it                                                                                                   |
| `data/syncMatching.ts`           | KOReader document → book matching (3 tiers) — `e-reader-and-sync.md`                                                                                                             |
| `core/filenameMatching.ts`       | Filename-derived identity: `koreaderFilenameHash`, `filenameKey`, `titlesEquivalent`, `authorsMatch`                                                                             |
| `core/bookMatching.ts`           | Fuzzy title scoring (`similarityScore`, `contentWords`), ported from MIT-licensed shelfcheck                                                                                     |
| `lib/errors.ts`                  | `errorMessage`/`toErrorPayload`/`truncateForLog` — the one "unknown thrown" shape, bounded at `MAX_LOG_CHARS`                                                                    |
| `core/authors.ts`                | Tab-separated authors encoding, `parseAuthors` trims — `domain-rules-and-write-paths.md`                                                                                         |
| `core/listRecord.ts`             | The shared list-record → mirror metadata mapping for writes, ingestion and re-sync                                                                                               |
| `core/rating.ts`                 | The three rating scales and their conversions                                                                                                                                    |
| `core/bookProgress.ts`           | `bookProgressProblem` (bounds) + `statusFromProgress` (progress ⇒ Reading/Finished)                                                                                              |
| `core/enrichVerdict.ts`          | `retry`/`defer`/`dead` verdict type + `verdictFields`, defaults to `defer` — `enrichment-and-scraping.md`                                                                        |
| `core/readingYear.ts`            | "Books finished in year N" — UTC boundaries, re-reads count — `activity-feed.md`                                                                                                 |
| `core/bookLifecycle.ts`          | `nextReadingState` — the one reading-state transition, owns re-read rotation                                                                                                     |
| `services/actor.ts`              | `resolveActorDid` — the one handle→DID, returns `null` rather than throwing                                                                                                      |
| `data/repoMirror.ts`             | `pruneMirroredRecords` — re-sync cleanup; handles the empty-keep-list case — `domain-rules-and-write-paths.md`                                                                   |
| `routes/authResponse.ts`         | The one JSON 401 body — `domain-rules-and-write-paths.md`                                                                                                                        |
| `routes/importLifecycle.ts`      | Import worker/stream terminal ownership and exactly-once resource cleanup — `docs/notes/routes.md`                                                                               |
| `services/searchBooks.ts`        | The one catalogue-ensure + concurrency ceiling — `enrichment-and-scraping.md`                                                                                                    |
| `data/bookDetail.ts`             | `/books/:id`, comments, XRPC `getBook`; author recommendations share catalogue ID selection — `data-and-caching.md`                                                              |
| `core/hiveId.ts`                 | `HIVE_ID_PATTERN`/`isHiveId`/`asHiveId` — narrow the wire value, don't cast it                                                                                                   |
| `core/cacheHeaders.ts`           | The one caching rule (signed-in vs signed-out)                                                                                                                                   |
| `data/exploreGenres.ts`          | `getTopGenres`, SWR-cached, four consumers including XRPC `listGenres`                                                                                                           |
| `data/readingStats.ts`           | `getReadingStatsForYear` + the `MIN_BOOKS_FOR_YEAR_STATS` fallback                                                                                                               |
| `data/syncBridge.ts`             | Document upsert and optimistic progress bridge — `e-reader-and-sync.md`                                                                                                          |
| `data/syncWriteQueue.ts`         | Deferred progress persistence and ownership — `e-reader-and-sync.md`                                                                                                             |
| `services/syncWriteDrain.ts`     | Session-opportunity PDS drain — `e-reader-and-sync.md`                                                                                                                           |
| `data/personalLibrary.ts`        | Library paths, `streamPersonalBook` — `e-reader-and-sync.md`                                                                                                                     |
| `services/buzzWrite.ts`          | The one buzz create/update — `domain-rules-and-write-paths.md`                                                                                                                   |
| `services/followGraph.ts`        | The one follow/unfollow — PDS write first, `user_follows` mirrored only on success                                                                                               |
| `lib/formatBytes.ts`             | Quota byte formatting; `app/utils/personalLibrary.ts` holds a deliberate byte-identical copy (Metro can't import from `src/`)                                                    |

## Reading navigation

`/my-books` reads the signed-in viewer's books through the narrow `listTrackedBooks` and renders
`pages/myBooks.tsx`. `pages/components/TrackedBooks.tsx` owns the LibraryTable mount,
serialized props, and server-renders the same `client/components/LibraryTable.tsx` workspace
with a CSS-responsive initial grid/table and disabled editing controls; there is no new island.
Its linked books remain usable without scripts, with a `noscript` edit hint and JS-only controls
hidden. This presentation component is deliberately shared across server and client to prevent
first-paint markup drift (it does not perform reads or writes during SSR). The workspace has local
title/author search, status filters (including abandoned and status-less), cover-grid/table
views and the existing per-book serialized write queue. The owner's public profile uses
the same read-only `BookList` presentation as other visitors, not a second management table.
Home is a reading overview: currently reading (`indexedAt`), want to read (`createdAt`),
then finished reading (`finishedAt` descending, undated last, URI tie-breaker). Reading Stats
is a separate history destination with basic counts even below the Year in Books threshold.
