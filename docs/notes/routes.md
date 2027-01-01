# Routes Reference

Full route-by-route breakdown. `AGENTS.md`'s Routes section has the prefix → router-file map and
the cross-cutting gotchas (etag, caching policy); this is where to look once you know which router
you're touching.

Public image responses under `/images/*` and `/og/*` override the global security middleware
with `Cross-Origin-Resource-Policy: cross-origin` so other sites can embed them. The override
must unwind after `secureHeaders()`; other routes retain `same-origin`. This does not add CORS
headers, which ordinary image embedding does not require.

`src/app.ts` mounts infra/admin routes, then `/` → `src/routes/main.tsx` (`mainRouter`). `mainRouter` registers standalone pages, the image proxy, feature route modules, and the XRPC router.

`src/pages/layout.tsx` normalizes same-host crawler URLs to the scheme/port in `PUBLIC_URL`.
TLS termination can leave `c.req.url` as HTTP: using it verbatim advertised HTTP OG/Twitter
images, logos and page URLs on HTTPS pages. Both relative and absolute same-site images are
normalized; external images and distinct PDS hosts keep their own origins. OAuth query secrets
remain stripped from page metadata. Local HTTP origins remain HTTP when configured that way.

### Mounted in `src/app.ts` (infra/admin, before `mainRouter`)

- `/healthcheck` → JSON status + git sha
- `/metrics` → Prometheus
- `/admin/*` → `src/routes/admin.ts` (gated by `EXPORT_SHARED_SECRET`). `GET /admin/backfill-catalog/progress` reads through the KV, not just process memory — the backfill runs for hours on the primary worker while the request can land on any of the three. Persist the status object directly, never `JSON.stringify` of it (unstorage runs `destr` on read; a stored JSON string reads back as an object and any `JSON.parse` of it throws).
- `/debug/*` → `src/routes/debug.ts` (gated by `EXPORT_SHARED_SECRET`)
- `/import` (POST `/goodreads`, `/storygraph`, `/hardcover`) → `src/routes/import.ts` — CSV import handler;
  `importLifecycle.ts` owns worker/timer cleanup; route-level `finally` releases metrics exactly
  once. Worker/heartbeat cleanup is immediate. Success drains ordered SSE output, still bounded
  by timeout/disconnect. Terminal errors drain before returning (Hono closes on callback return),
  with at most 1s grace; abort or the original deadline interrupts an existing drain. A timeout
  starting its own error drain gets only that 1s grace, never an unbounded wait. Error delivery
  remains best effort when output is blocked; abort/write failure returns without draining.
  Interrupted drains explicitly call Hono's supported `stream.abort()` before callback return,
  cancelling its underlying reader so blocked writes settle without client consumption. Merely
  returning would leave Hono's `close()` blocked and disable its later disconnect cancellation.
  Hono observes disconnects via `onAbort` (its underlying writer swallows transport rejections).
  Client EOF without a terminal event is an error, not completion. The first terminal event
  stops client reads and triggers best-effort cancellation without waiting for transport
  settlement; trailing events or cancellation errors cannot overwrite that terminal UI.
  Worker progress messages await acknowledgement after each SSE write, bounding the cross-thread
  backlog for slow clients; heartbeat writes also allow only one outstanding write.

`/admin/export` prepares its sanitized files in a short-lived worker and streams tar/gzip.
A dedicated SQLite lock spans preparation, download, child termination and cleanup across
web processes; contention returns `503` with `Retry-After: 60`. Cancellation waits for the
worker to acknowledge native SQLite completion rather than assuming termination stopped it.
Unexpected worker failure keeps ownership fail-closed; see `memory-and-runtime.md` before
clearing crash leftovers or restarting a holder. Authentication and auth-table exclusion remain
unchanged.

Multipart ebook uploads and CSV imports authenticate and acquire separate, zero-wait,
one-job-per-web-process admissions before parsing their bodies. Actual received bytes are
bounded before `formData()` materializes a file, including requests without Content-Length.
Admissions span upload processing or the import worker/SSE lifetime, not just parsing.

`importCapture.ts` saves the entire uploaded file after size, form and session checks,
before parsing or transferring the buffer. This includes failed imports, private notes and
unused columns. The unstorage `fs-lite` root is private (0700), outside the public directory
and durable KV. In the container look under
`/tmp/bookhive-imports/did%3Aplc%3A…/<epoch-ms>-<source>[-replace]-<uuid>.csv`
(`os.tmpdir()` on other hosts; `-replace` means `preferGoodreads`). Use `docker cp`
with the exact path to extract a support copy. Treat it as private, delete extracted copies
after troubleshooting and remove the DID directory on a deletion request. No download
endpoint or automatic expiry. Container replacement discards these files; a restart can
preserve them. Only `import_capture` outcome goes to telemetry. Writes are best effort:
skip unsafe directories or less than 1 GiB remaining after the write. A `.part` file is
incomplete and should be ignored.

CSV processing counts in a first pass, then processes bounded row groups; its unmatched report
is still complete. All three importers check the existing exact raw-title/author catalogue match
before searching externally, and recheck after a miss is searched. Goodreads also accepts
a unique numeric `Goodreads` sourceId with an exact indexed author when titles change;
the mutable `book_id_map` is not proof of edition identity. On an exact title and author
match, automatic Goodreads creates carry the CSV edition ID and normalized ISBNs
through both batch and individual writes. They leave shared catalogue identifiers
alone. Later book edits retain the record's identifiers. Otherwise the shared map
could change the edition and cause a conflict on the very next import. On an exact
match, a single matching edition in the reader's PDS takes priority over shared catalogue
IDs without changing them. Three or more exact catalogue matches are ambiguous (bounded lookup),
as are multiple personal records for an edition, even across different titles.
Conflicting CSV editions for
one title/author, conflicting catalogue or PDS edition IDs and ambiguous matches are
reported before changing identifiers. A missing ID alone doesn't preclude a unique
title/author review match. Search
results alone never establish a match. Searches remain bounded to three rows and results/events
are consumed in CSV order; up to three independent CID-checked repairs run at once per
batch. Failures are observed immediately even behind SSE backpressure.
This avoids spending the five-minute job budget on searches for books already in the catalogue;
it does not make the job resumable or remove its total deadline. Previously confirmed ten-book
batches remain saved after interruption, so a timeout can leave a partially imported library.
Manual retries use the original CSV row for status and other details, never a reconstructed shelf.
Goodreads calendar dates use noon UTC regardless of the worker timezone. Date Read supplies
the finish date; Date Added is never a substitute for a start or finish. The hydrated web
date inputs display automatic timestamps in local time, preserving exact noon and midnight
UTC as calendar dates for current and legacy imports.
The Goodreads parser converts My Review markup to plain text before matching or writing.
The web review editor and resumed queues also handle older HTML reviews. Opening the
editor does not rewrite a record; default imports still preserve nonblank reviews.
Goodreads columns are mapped by header: removing Average Rating shifted My Review into
Exclusive Shelf and Date Added into Date Read in the original positional parser.
Malformed row widths or missing titles/authors abort the counting pass before any writes.
New Goodreads books (including manual matches) are owned only for a positive Owned Copies
count. Existing ownership is preserved. Goodreads ratings can be decimal; convert once to the nearest half star. `did-not-finish`
maps to Abandoned. The web-only checkbox “Use my Goodreads version” sends the optional
multipart field `preferGoodreads=true` to `/import/goodreads` for one upload. This mode
requires all four export columns and replaces status, finish date, rating and review on
unique matches. Zero stars and empty reviews clear those fields; only `read` keeps a
finish date. Skip finish dates before the retained start, unsupported shelves, malformed values and duplicate editions. Never retry
an explicit replacement after a CID conflict. Leave start, progress, history, ownership and
other PDS fields alone. `updatedFromGoodreads` counts changed records, excluding no-ops.

By default, re-import fills blank reviews and can repair legacy reading state without counting books as new.
The worker keeps existing books outside both batch creates and their individual fallback:
replaying a full CSV row there could overwrite later edits. Repairs share a single write
against the original PDS key and CID. Only a missing review can retry after a conflict.

The reading correction is intentionally narrower than a shelf sync. Require five or more
distinct unambiguous records created in one minute in 2026 before the June 17 parser fix
(`2f9e2e2`), finished at 22:00/23:00 UTC (observed local midnight) and marked owned by
the old writer. A whole shelf can share a Date Added. Each correction also requires the
same Goodreads ID and rating, completion at that Date Added, zero CSV owned copies, and
a matching mirror CID, status, finish and `indexedAt == createdAt`. Skip starts, progress
and reread history. Only unread `to-read` rows with no Date Read lose the false finish;
single-read `read` rows need a distinct explicit Date Read predating import to replace it.
Never infer a missing date. `readingRepaired` and `readingsRepaired` report these changes.
Missing or malformed ratings, blank or malformed counts, invalid calendar dates and repeated edition IDs cannot authorize
a correction. Before writing, `goodreads_bursts:<did>` records eligible URI/CID pairs
in SQLite KV so an interrupted run can resume even after fewer than five candidates
remain. All other checks still apply. Subsequent scans drop stale revisions; account
deletion clears the key. The import island deletes the old shared localStorage entry
without reading it. “More options” holds the book picker and permanent skip for this
import. Confirming “Save for later” opts into one unfinished queue per browser and
viewer (`bookhive:matching:v1:<DID>`). The same queue holds matches, review-only choices
and books that can only be inspected and left unchanged. Unfinished rows including
review text persist alongside the original total. The meter counts automatic successes
plus manual decisions across all three kinds of rows.
Skipping and jumping leave the count unchanged. Older array-only saves start with
the remaining list as their total. When matching ends, replace the meter with the
counts of new, existing and deliberately unchanged books. A resumed queue only
reports outcomes since the reader returned.
Restore in saved order (current first), never
replay writes on load. Skip keeps a row; leaving it out removes it. “Keep my copy”
removes the pending row as unchanged without writing to the existing book. Successful writes
remove resolved rows and invalidate sibling review revisions. Clearing or finishing
removes the saved list. Sign-out does not erase it; account scoping prevents accidental
cross-account display, not access by someone with local browser storage access.

Duplicate Goodreads rows retain the first nonblank review in a batch. Ambiguous PDS
records, invalid merged records and failed writes are reported separately from
catalogue misses: manual matching would replay the full CSV row. The mirror patch
checks the prior CID and preserves local ownership and pending reading progress.
`reviewBackfilled` on the uploaded book and `reviewsBackfilled` on completion
distinguish these writes from new books and unchanged matches.
Batch acknowledgements and individual create-only fallback saves extend the in-job record
index so a later row targets the same key and CID. Manual matching uses `createOnly` on
`POST /api/update-book` under the book lock, rejecting existing library entries and
skipping automatic date stamps. For edition conflicts the worker includes `canMatch`
and the original retry fields only for new candidates without a known personal edition,
invalid target or pending create, and with valid replacement data if requested. Search
starts automatically for the current matchable row only and remains editable. Search
by title first: including the author often returns study guides. Retry with both if
needed. Only a unique title and primary author match gets a single suggestion. If
automatic search finds it in My Books, `getBook` must confirm the viewer's record,
book ID and supplied reading details before advancing without a write. Preserve any
earlier success for that book. Ambiguous or unverified results stay open. “Choose”
saves immediately; advance only after the server returns the saved book. Skipping
cancels the outstanding search. Review-only and inspection rows never start searches.

The web report separates unmatched titles, edition conflicts and errors. Keep CSV row
numbers on conflicts so two editions of a title can show distinct reviews. When the
candidate has a single valid library record with an empty review the reader can inspect
the text and choose **Add review only**. `POST /api/update-book` with `reviewOnlyCid`
requires the signed-in reader's mirror and current PDS record to match that revision,
ignores other edits and never retries a failed swap. Manual catalogue selection for
unmatched titles uses the selected book's identifiers, since it may be a different edition.
Only explicit XRPC validation rejections permit batch fallback. Lost or incomplete batch responses stop
the job rather than blindly creating again. Only confirmed saves emit `book-upload`
events or increase the imported count. Failed attempts still advance processed-row accounting
and remain in the failure report; an attempted write is never reported as a successful upload.
The import worker stops new reader PDS requests on HTTP 429 or `RateLimitExceeded`,
including during enumeration, repairs and individual fallback. In-flight repairs can
finish. One terminal `import-error` (`code: rate_limited`) tells the reader to upload
the same file later, using `Retry-After` or `RateLimit-Reset` when supplied. This is
a fresh scan of saved records, not an automatic resume. Jetstream runs independently;
mirror lag and the five-minute timeout do not establish a rate limit.
Imports enumerate only book records from the PDS in pages, preserving their
original record keys. Worker progress messages await SSE acknowledgement, so slow readers
cannot accumulate an unbounded cross-thread message queue. Remaining retained input/report
limits and runtime resource counters are described in `memory-and-runtime.md`.

### XRPC CORS (`src/xrpc/router.ts`)

All `/xrpc/*` paths answer preflight before dispatch or authentication, with a wildcard
origin and `GET`/`POST`. Browser clients can send `Authorization`, `Content-Type`,
and the conditional/range headers used by file downloads. Responses, including XRPC
errors, carry the wildcard origin header; file metadata headers are exposed. Browser
credentialed requests are disabled, and methods retain their existing auth requirements.

### Account XRPC procedures (`src/xrpc/router.ts`)

- `POST /xrpc/buzz.bookhive.resyncAccount` accepts strict JSON `{}`.
- `POST /xrpc/buzz.bookhive.deleteAccount` accepts strict JSON `{confirmHandle}`
  matching the current handle (DID fallback). Both require a live OAuth session
  (`pdsWrite`), reuse existing services and return `{success:true}` only after
  completion. Errors use XRPC `{error,message}`. Deletion revokes/destroys the
  session after cleanup and removes BookHive PDS records, not a Bluesky
  account/posts. These are general client APIs, not mobile-specific routes.
- CSV imports retain the shared browser/native multipart/SSE `/import` endpoints
  with multipart `export` uploads; OAuth browser handoffs remain transport-specific.

XRPC handlers obtain their typed application context and narrowly scoped response
capabilities (`setRequestError`, `destroySession`) from one request-local store.
Keep these capabilities request-bound: overlapping account requests must not write
another response's cookie or error context. Authentication has its own caller store.

### Community book XRPC procedures (`src/xrpc/router.ts`)

- `POST /xrpc/community.lexicon.media.book.resolveEditions` matches any exact
  `issuer`/`value` pair in the required `identifiers` array and ignores identifier URLs.
- `POST /xrpc/community.lexicon.media.book.searchEditions` accepts `q`, `title`, `author`,
  and `identifiers`. Plain `q` searches use the same cached Goodreads-first discovery
  and bounded local backfill as XRPC `searchBooks`, with local ISBN matching as well.
  Structured searches use the local catalogue: `title` and `author` scope text matches
  to those fields, and exact identifier matches can qualify independently.
  Empty or whitespace-only searches return `InvalidQuery`.
- Both are public and return `{items, hasMore}`. Structured searches and exact
  resolution use local popularity order with a stable ID tie-breaker.
  `offset` defaults to 0; `limit` defaults to 25 and is
  bounded to 1–100. Each item represents a canonical BookHive catalogue row, with its
  `bookhive.buzz` ID and any indexed `goodreads.com` or `isbn13` identifiers. The
  BookHive ID and numeric Goodreads ID include links to their respective book pages.
  Edition views include stored descriptions, known language tags, series placement,
  co-author credits, and recognized edition formats when available. They omit unknown
  optional metadata and keep publication dates at the precision the catalogue stores.
  Upstream schemas are vendored under `lexicons/community/lexicon/media/book/`.

### Mounted in `src/app.ts` (after `mainRouter`)

- `/sitemap.xml` → static sitemap

### Standalone pages in `src/routes/main.tsx`

- `/privacy-policy` → `src/pages/privacy-policy.tsx`
- `/legal` → `src/pages/terms.tsx`
- `/pds` → `src/pages/pds.tsx` (redirects to `/` if PDS disabled); repository enumeration and profile reads use bounded SWR caches — `data-and-caching.md`
- `/` → `src/pages/marketing.tsx` — landing for signed-out visitors; loads SWR-cached highlights (`src/data/landingHighlights.ts`) and community totals (`src/data/communityStats.ts`); **302s to `/home` when the `sid` cookie is present**, which is why `Vary: Cookie` matters on this route
- `/images/*` → signing reverse-proxy to **imgproxy** (`src/routes/imageProxy.ts`). Three route shapes:
  - `/images/books/:hiveId?w=N` — ID-keyed canonical (preferred). Helpers: `coverImageUrl`, `avatarImageUrl`
  - `/images/avatars/:did?s=N` — ID-keyed avatar
  - `/images/{modifiers}/{source}` — source-embedded catch-all (used by OG render, iOS app). Helpers: `sourceCoverImageUrl`, `sourceAvatarImageUrl`
- `/login`, `/logout`, `/oauth/callback` → `src/auth/router.tsx`
- `/mobile/login`, `/mobile/oauth/callback`, `/mobile/refresh-token` → the same
  auth router. Mobile refresh uses guarded OAuth restore: terminal credentials
  return JSON 401, including SDK missing/deleted-session errors; transient PDS
  failures and timeouts return 503 without destroying the sid. The shared guard
  checks SDK terminal error types and structured OAuth codes before legacy prose.

The image proxy allowlist is checked before the narrow Goodreads cover-filename repair shared
with ingestion; historical malformed sources are repaired without DB writes or arbitrary retries.
See `enrichment-and-scraping.md`.

The login handle suggestions use `public/js/actor-typeahead.js`, calling
`https://typeahead.waow.tech/xrpc/tech.waow.typeahead.searchActors` directly from the browser
with `q`/`limit` and `X-Client: bookhive.buzz`. Only handles and optional avatars are consumed;
the service does not provide authenticated `viewer` state. This changes discovery only, not
OAuth handle resolution.

### `src/routes/pages.tsx` (mounted at `/`)

- `/my-books` → `src/pages/myBooks.tsx` — authenticated tracked-book management, private/no-store; reads `listAllUserBooks` for the viewer only
- `/home` → `src/pages/home.tsx` — authenticated home (redirects to `/login` if no profile)
- `/feed` → `src/pages/feed.tsx` — activity feed (friends/all/tracking, keyset-paginated 25/page via `?cursor=`). A thin adapter over `getActivityFeed` (`src/data/activityFeed.ts`) — see `docs/notes/activity-feed.md`
- `/app` → `src/pages/app.tsx` — iPhone/iPad app landing: four primary tabs, reading
  tracking/history, discovery, public community/shelves and separate private ebooks.
  Genuine optimized phone/iPad captures and provenance live in `public/screenshots/app/`;
  no in-app reader or Android store release is advertised. Keeps the App Store destination,
  `/og/app?v=20261119` image and explicit `Layout url={c.req.url}` metadata. The app
  preview uses the shared brown/cream brand palette and genuine, revisioned My Books
  and book-detail captures with the App Store download badge. Bump the image revision when changing the card so cached
  social previews can request a fresh image. `/` on
  `app.bookhive.buzz` (or with a truthy `?app=`) redirects here in `mainRouter`.
  AppPage owns its own header, semantic main, local editorial styling and shared theme toggle;
  render it directly in Layout rather than nesting it in the ordinary SimpleNavbar/content shell.
  The refined captures include local responsive work; deploying this page does not release
  those native changes, which still require the mobile release checks.
- `/import` → `src/pages/import.tsx` — CSV import page, SSE progress
- `/search` → `src/pages/searchResults.tsx` (zValidator query `q`/`page`/`lang`)
- `/explore` → `src/pages/explore.tsx` — Discover hub (`?lang=`)
- `/explore/genres` → `src/pages/genres.tsx`; `/explore/genres/:genre` → `src/pages/genreBooks.tsx`
- `/explore/authors` → `src/pages/authorDirectory.tsx` (`?lang=`)
- `/authors/:author` → `src/pages/authorBooks.tsx`
- `/genres`, `/genres/:genre` → 301 redirects to `/explore/genres`
- `/.well-known/atproto-did` → returns DID constant

`?lang=` on all of the above is validated against `getAvailableLanguages` via `resolveLanguage` (`src/data/getLanguages.ts`), never passed through — it keys a cached aggregate and sits in the anon page cache's `ALLOWED_QUERY_PARAMS`. See `docs/notes/data-and-caching.md`.

### `src/routes/profile.tsx` (mounted at `/`)

- `/refresh-books` → re-sync books, then buzzes, alongside Popfeed shelves/items from PDS (auth), linked from Settings → Book sync. This repairs missed Jetstream events without deleting/recreating shelves. Incomplete/failed scans return an error rather than a successful refresh; each collection prunes only after cursor exhaustion. Login runs these recovery scans without blocking and logs rejected work.
  Both sync operations settle before responding, including on failure; rejected syncs still produce a 500.
  Login and manual refresh share `refetchBooksAndBuzzes`: a completed book mirror permits buzz
  recovery even if its later optional `hiveBookUri` backfill fails. Backfill errors still reject
  after buzz recovery (both errors are retained if buzzes also fail); failed book scans never
  proceed to buzz recovery. See `domain-rules-and-write-paths.md`.
- `/profile` → redirects to the resolved usable handle, with DID fallback on invalid/unavailable identity
- `/profile/:handle` → `src/pages/profile.tsx` — profile, shelves, follow counts, lists, genre stats
- `/profile/:handle/image` → redirect to avatar
- `/profile/:handle/stats` → redirect to current year; `/profile/:handle/stats/:year` → `src/pages/readingStats.tsx`

### `src/routes/books.tsx` (mounted at `/books`)

- GET `/:hiveId` → `src/pages/bookInfo.tsx` — book detail. `hiveId` must match `^bk_[A-Za-z0-9]+$`. Stale books (>30d) queued for enrichment; `?force-refresh=true` enriches inline with 15s ceiling
- DELETE `/:hiveId` → delete book from PDS + DB
- POST `/` → add/update book (zValidator form). Answers `{ success, userBook: UserBookView }` when `Accept` includes `application/json`, otherwise a 302 back to the book (the no-JS path)
- GET `/:hiveId/comments` → `src/pages/comments.tsx`

**`UserBookView`** (`src/core/userBookView.ts`) is the one shape every book-state write returns and read answers with — the `user_book` row minus `userDid`/`record`, with `owned` as a boolean — so a client can reconcile an optimistic update against what was actually written.

### `src/routes/comments.tsx` (mounted at `/comments`)

- POST `/` → create/update buzz; DELETE `/:commentId` → delete buzz
  Deletion negotiates HTML/JSON consistently for success, PDS rejection and transport errors.
  Accept ranges, quality values and explicit `q=0` exclusions are respected, with HTML as the
  fallback. Failed remote deletion leaves the local mirror intact.

### `src/routes/shelves.tsx` (mounted at `/shelves`)

User book lists ("shelves"). Uses **popfeed** lexicons (`social.popfeed.feed.list`/`.listItem`). Delegates to `src/services/lists.ts`.
Profile/shelf parameters accept handles or DIDs; generated navigation and forms prefer a usable
handle for readability, falling back to the owner's DID when invalid or unavailable.

- GET/POST `/new` → create list
- GET `/:handle` → user's shelves; GET `/:handle/:rkey` → single shelf
- GET/POST `/:handle/:rkey/edit`, POST `/:handle/:rkey/delete`
- POST `/add`, POST `/:handle/:rkey/add`, POST `/:handle/:rkey/remove`
- POST `/:handle/:rkey/reorder` → validated JSON `{ itemUris }`, owner-only; calls the same
  `reorderListItems` core as XRPC. Ranked shelves expose inline-JS earlier/later controls with
  explicit Save/Cancel; failed saves retain the draft and report an inline error.

### `src/routes/settings.tsx` (mounted at `/settings`)

- GET `/` → `src/pages/settings.tsx` (auth)
- POST `/delete-account` → delete account + revoke OAuth + destroy session
- `/sync/*` → `syncCredentialRoutes` (`src/routes/syncCredentials.tsx`), also mounted under `/library`
- GET `/sync/documents`, POST `/sync/link` → sync document management

### `src/routes/library.tsx` (mounted at `/library`)

Ebooks & Devices (the existing personal-library URLs): ebook uploads, e-reader credentials, sync documents. All auth-required.

- GET `/` → `src/pages/library.tsx`
- POST `/upload` → multipart upload. A thin adapter over `uploadPersonalBook` (`src/services/uploadPersonalBook.ts`) — the same core the XRPC procedure calls. Content-negotiated: JSON for mobile, `302 /library?error=<code>` for browsers. No `bodyLimit()` middleware.
- GET `/covers/:hash` → cover image; GET `/books/:hash/download` → file download (shares `streamPersonalBook` with OPDS)
- GET `/shelves` → JSON shelf list with counts
- `/sync/password`, `/sync/rotate` → the same `syncCredentialRoutes` router `/settings` mounts (iOS calls `/settings`, web calls `/library`)
- GET `/sync/documents`, POST `/sync/link`, POST `/sync/dismiss`, POST `/sync/rename`, POST `/sync/delete`
  - `/sync/documents` includes the proposed catalogue title and authors separately from device metadata.
  - `/sync/link` confirms or corrects a match and returns `{ hiveId, bookTitle, bookAuthors, status, added }`.
    `added` distinguishes new My Books entries from already-tracked books.

### `src/routes/api.tsx` (mounted at `/api`)

- GET `/user-book?hiveId=` → `{ userBook: UserBookView | null }` for the signed-in viewer. Cookie DID only (`getSessionDid`) — no OAuth restore, never touches the PDS
- POST `/update-book` → JSON write; returns `{ success, message, userBook: UserBookView }`
- POST `/update-comment` → create/update a buzz on a book
- POST `/follow`, `/follow-form`, `/unfollow`, `/unfollow-form`

### `src/routes/rss.ts` (mounted at `/rss`)

- GET `/user/:handle`, `/book/:hiveId`, `/friends/:handle` → RSS 2.0 feeds. All three share `activityRows` + `rssFeed` + `rssItem`, ordered and dated by `indexedAt` — see `docs/notes/activity-feed.md`.

### `src/routes/opds.ts` (mounted at `/opds`) — e-reader catalog

Serves personal library to e-readers. Auth via `src/middleware/opds-auth.ts` (HTTP Basic, same derived password as KOSync). **Dual-format**: OPDS 1.2 XML or 2.0 JSON based on `Accept` header.
Acquisition entries keep the file URN as their primary ID and include alternate catalog and ISBN identifiers for linked files; see `docs/notes/e-reader-and-sync.md`.

- GET `/` → root navigation feed
- GET `/all`, `/shelves/:id`, `/search/results` → acquisition feeds (paginated at 24)
- GET `/search` → OpenSearch description. Accepts both `q` and `query` params.
- GET `/books/:hash/download/{name}.ext`, `/books/:hash/cover`

The trailing `{name}` is required (no name-less fallback) and produced by `core/downloadFilename.ts`'s `canonicalDownloadFilename`; the acquisition rel is `.../acquisition/open-access`, not the bare form; feed links use the request's own origin except the download link, which honours `OPDS_DOWNLOAD_BASE_URL`. Full reasoning: `docs/notes/e-reader-and-sync.md`.

### `src/routes/og.tsx` (mounted at `/og`) — OG images

- `/marketing`, `/book/:hiveId`, `/profile/:handle`, `/profile/:handle/stats/:year`, `/author/:author`, `/genre/:genre`, `/app` → `image/webp`

Failed renders serve `public/og-fallback.png` at 200, never 500. `renderOnce` deduplicates concurrent requests for the same card. **No server-side OG cache** — Cloudflare is the cache; don't add one without measuring the repeat rate (historically ~4%).

### `src/routes/sync/kosync.ts` (mounted at `/kosync`) — KOReader sync

Auth: `x-auth-user` (handle) + `x-auth-key` (md5 of HMAC-derived password). Progress stored in `sync_document`, bridged to `user_book.bookProgress`. Deferred PDS writes queued in KV and flushed when a session agent is available.

- POST `/users/create` → 403 (directs to BookHive Settings)
- GET `/users/auth` → validate credentials
- PUT `/syncs/progress` → push progress; GET `/syncs/progress/:document` → pull progress
- GET `/syncs/documents` → list all synced documents

A KOSync `document` id isn't necessarily a content hash, and the client's `metadata` payload (when sent at all) uses its own separators and may send a filename as `title`. Matching runs through `matchSyncDocumentForUser` → `matchSyncDocument`'s three tiers, where a wrong link is treated as worse than no link. Full account: `docs/notes/e-reader-and-sync.md`.

### Shared route helpers

`src/routes/lib.ts` — `cacheControl`, `searchBooks`, `ensureBookIdentifiersCurrent`, `refetchBooks`, `refetchBuzzes`, `refetchLists`, `syncFollowsIfNeeded`.

`src/routes/syncCredentials.tsx` — the KOSync/OPDS derived password, mounted at both `/settings/sync` and `/library/sync` (iOS calls the first, web the second).

`src/routes/errorPage.tsx` — **`renderError(c, {status, message, description?, title?})`**, and it sets the status once. `ErrorPage`'s `statusCode` prop is display-only, so a route that skips `c.status()` can serve a page reading "404" with a 200 OK status line — always call `renderError`, not a bare render of `ErrorPage`.
