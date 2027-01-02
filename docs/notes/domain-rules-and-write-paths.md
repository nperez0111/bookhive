# Domain Rules & Write Paths

Background for `src/core/`, the PDS-write "core + adapters" pattern, and the presentation
primitives in `src/pages/components/`. The through-line: a fact or a write rule restated at every
call site is a chance for the copies to disagree, and in every case below they already had.

## Domain encodings — each asserted in exactly one place

- **Authors are tab-separated** → `core/authors.ts`. `parseAuthors` **trims**, matching migration
  020's trigger (`trim(substr(...))`) — an untrimmed split disagrees with `hive_book_author` and
  yields an `/authors/` link that matches nothing. Never write `split("\t").join(", ")`; that
  spelling rendered `"A\t\tB"` as "A, , B".
- **One status enum**, `BOOK_STATUS` in `src/constants.ts`. A second copy in `types.ts` had lost
  `abandoned`, which is why `csv.ts` imported it and mapped Hardcover's "Stopped" shelf — a
  did-not-finish — to want-to-read.
- **Three rating scales** → `core/rating.ts`. `user_book.stars` is 1–10, `hive_book.rating` is
  ×1000, display is 0–5 — three orders of magnitude apart, so confusing the latter two is not a
  rounding error. `StarDisplay` takes a _display_ rating. Stats' domain average is
  already 0–5, but `getReadingStats` encodes `averageRating` as fixed-point ×10
  (`42 = 4.2 stars`); native stats decode `/ 10`, whereas user `stars` decode `/ 2`.
- **A `HiveId` from the wire must be narrowed, not cast** → `core/hiveId.ts`. `as HiveId` asserts
  the fact without checking it; that's how `/books/null` reached the database.
- **`resolveActorDid`** (`services/actor.ts`) is the one handle→DID. `isDid(x) ? x : resolve(x)`
  appeared verbatim at 12 sites, plus a multi-line ternary in `rss.ts`, plus
  `handle.startsWith("did:")` in `xrpc/router.ts` — which accepts `did:` alone or `did:%%%` and
  passes them straight to the resolver and a `userDid = ?` filter. Returns `null`, never throws:
  callers answer a miss differently. `GET /profile/:handle` was the worst prior answer — a bare
  `c.render(<Fragment>…)` with no `c.status()`, serving **200 OK** with "not found" in the body.
- **One JSON 401 body** — `authFailureBody` (`src/routes/authResponse.ts`). There were nine
  variants across four shapes (`{error}`, `{success,message}`, `{success,error}`,
  `{success,message:"Not authenticated"}`). The body now carries all four keys deliberately — its
  readers don't agree on which to read, and each is load-bearing somewhere (`bookApi.ts` reads
  `success`+`message`, the iOS uploader reads `error` verbatim, `code` is what a caller should
  branch on). It's prose rather than a bare code because it reaches installed iOS builds with
  nothing shipped.

## Every PDS-write pair is one core plus two adapters

A JSON handler for the hydrated UI and a form handler for the no-JS path are written separately,
and the _form_ copy is reliably the one missing a check — nobody exercises it. This has bitten four
times: `POST /books/` had no `progress_history` write; `POST /comments` had no Server-Timing/its
own wide-event keys; `/api/follow-form` mirrored a follow into `user_follows` **without checking
the PDS write succeeded**; `/api/unfollow-form` cleared `isActive` when `listRecords` had _failed_.

The cores are `updateBookRecord`, `upsertBuzz` (`services/buzzWrite.ts`) and
`followUser`/`unfollowUser` (`services/followGraph.ts`). Adapters own status codes and redirects;
the cores own the rules without throwing HTTP-shaped exceptions. `upsertBuzz` and the follow cores
return discriminated results; `updateBookRecord` throws `BookWriteError` for invalid inputs and
other errors for write failures, which its two adapters catch and translate.

The unfollow core scans PDS `listRecords` pages (100 records each) with a 50-page request ceiling.
If the ceiling is reached while a cursor remains, absence has **not** been established: return a
failure and keep `user_follows` active. The same applies to a failed PDS request or an anomalous
empty page with a cursor. Both cores translate transport/DB exceptions into failure results so the
form adapters can still redirect and the JSON adapters can report a rejected write.

- **A `user_book` strongRef lookup must filter on `userDid`.** Both buzz writers used to select
  `user_book` by `hiveId` alone, so the `book` ref published into the author's PDS pointed at
  whichever row SQLite returned first — a stranger's record.
- **The two book-write routes are adapters over one core.** `POST /books/` (form) and
  `POST /api/update-book` (JSON) both call `updateBookRecord`; the progress bounds check
  (`bookProgressProblem`), the progress ⇒ Reading/Finished inference (`nextReadingState`), and the
  `progress_history` append all live at or below it. Each used to live in only one of the two
  routes, so "does finishing a book stick when I save a page count?" depended on whether JS was on.
  Explicit progress saves finish a book at the exact final page/chapter, or at 100% when
  no exact counts are supplied. Exact counts take precedence over rounded percentages: 657/658
  can display 100% but must remain Reading. The shared lifecycle stamps the finish date in both
  the PDS write and optimistic paint, preserves explicit status choices and terminal statuses,
  and only rotates a re-read on an explicit Reading selection. The sync bridge uses the same
  `nextReadingState`, so 100% infers Finished with a finish date and other progress infers Reading
  with a start date; Finished/Abandoned books keep their dates. A rounded percentage without exact
  counts cannot distinguish a nearly finished page count from actual completion. A matched but
  untracked book is not added automatically; the sync list's Add action runs
  `POST /library/sync/link` with the stored progress and the same inference. A sync link doesn't
  assert ownership: new entries use `owned: false` (the ebook may be borrowed), and existing
  entries keep their ownership setting.
- **Empty values clear, absent values keep.** On both write adapters `""` clears status, review
  and dates and `stars: 0` clears the rating; the web table, search palette and native app all send
  these. `nextReadingState` and `buildBookRecord` must tell them apart from `undefined`, never
  with `||`, or the edit paints and then silently reverts.
- **The `book_lock` is enforced by the core, checked by the client.** `withBookLock`
  (`services/getBook.ts`) owns check-then-set-then-release and returns `{locked}` rather than
  throwing (adapters answer differently: an error page for the form, a JSON 429 for the API route).
  It is keyed by reader **and** book: clients serialize per book and save different books in
  parallel, which a reader-wide lock refuses.
  Only `POST /books/` used to check it, so a 429 could only ever be produced on the path nobody
  uses. On the client, `bookApi.ts` is the one write helper (`bookActions.updateBook`, used by
  `LibraryTable` and the import table for every status/rating/date/delete write) — it used to be
  `try { await fetch(…) } catch {}` with `res.ok` never read, so a refused write was silently
  swallowed and the table kept showing a value the server had rejected. `bookApi.ts` returns a
  discriminated result; it requires an explicit `success: true` response (and a canonical
  `userBook` for updates), so an empty/malformed 2xx cannot confirm an optimistic edit.
  The book-detail store and `LibraryTable` both use it; they roll edits back on failure and
  keep deletions visible until the server confirms them.
- **A book or comment deletion must be confirmed by the PDS before deleting its local mirror.**
  `DELETE /books/:hiveId` and `DELETE /comments/:commentId` check `deleteRecord.ok` before removing
  `user_book` or `buzz`; an HTTP-successful
  XRPC response can still contain a rejected PDS operation. Clearing the mirror in that case
  made the deleted book reappear on the next re-sync. Comment deletion negotiates HTML/JSON for
  rejected operations and transport exceptions as well as success; JSON Accept lists and quality
  values must not accidentally receive a redirect or a generic HTML error.
- **A re-sync's cleanup must handle the empty case** — `pruneMirroredRecords`
  (`data/repoMirror.ts`). A re-sync deletes `user_book`/`buzz` mirrors the PDS didn't return, and
  `uri not in ()` isn't expressible — the admin backfill used to guard the whole delete on
  `keepUris.length > 0`, silently turning "the user deleted every record of this kind" into "change
  nothing". Empty is not a no-op; it's the strongest possible instruction.
- **The import worker is one pipeline, not three.** `processGoodreads/Storygraph/HardcoverImport`
  are descriptors over `processCsvImport` (`workers/import/logic.ts`), differing only in parser,
  accessors, identifier merge, record builder, fallback row, and unmatched payload. The three
  copies had drifted: StoryGraph's matched path used `normalizeStorygraphRating` while its
  unmatched-retry path open-coded `starRating * 2`, so a quarter-star row imported as `9` matched
  and `8.5` unmatched — into an integer column.

## Ranked shelf order lives on the list

Shelf directory previews are deliberately **recent additions**, not ranked order. The shared
`data/bookLists.ts` reader selects at most ten item URIs per shelf before catalogue joins;
migration 035 supplies `(listUri, addedAt DESC, uri ASC)` for those bounded probes. Equal-date
cutoffs now use URI ascending rather than an unspecified tie. Counts still include all items,
and full shelf reads/reordering retain their complete ranked order. Summary and edit-metadata
reads do not load the potentially large `itemOrder` JSON. The index has a one-time build cost
and ongoing storage/write cost; it is not a cap on shelf size or the number of shelves.

Popfeed's canonical order is the list record's `itemOrder`, not the items' `position` fields.
Migration 029 adds `book_list.itemOrder` (JSON); discovery backfill, Jetstream and `refetchLists` mirror it.
`getListWithItems` applies it for ranked shelves, appending new/unlisted books in stable
position/date/URI order. Existing mirrors use the old position order until the list re-syncs.
Writing positions alone appeared to work locally but vanished on item re-sync, and ignored
orders authored in Popfeed. `reorderListItems` validates a complete, duplicate-free permutation
of this shelf's mirrored books before any PDS call, preserves other record fields, and updates
the list mirror/CID only after a confirmed PDS update. Both web and XRPC use that core.
Reordering mirrors all canonical metadata alongside the confirmed CID so a successful write
does not leave the local shelf description, tags or ranked flag stale.
`core/listRecord.ts` owns that metadata mapping for every list writer. Partial list edits preserve
unspecified fields from the canonical PDS record, not the potentially stale mirror. Jetstream
list-item ingestion and authenticated shelf re-sync share `bookListItemUpsertSet`; it leaves the original
owner and `addedAt` untouched on conflict.
`addBookToList` has a different conflict rule: after confirming the exact requested
PDS create URI, insert only if that URI is absent. Ingestion can mirror it before
the write ACK arrives, even with a newer revision; an update-on-conflict would
roll that revision back. The insert and owner/shelf identity check share a short
transaction (no network awaits); an unrelated mirror conflict still fails.
Both form adapters and XRPC share this core. Never retry the remote create to
repair a local conflict.
The web controller (`pages/utils/shelfOrdering.ts`) is stringified by `Script`, not a new island;
its helpers must remain inside its function. Controls initialize hidden, numbers follow the
draft DOM order, Cancel restores the confirmed order, and failed saves keep the draft editable.

## Upsert `ON CONFLICT` sets are shared, not copied

- **`userBookUpsertSet`** (`src/db.ts`) — four writers (`upsertUserBook`, `refetchBooks`, the admin
  backfill, the Jetstream ingester) each kept their own 15-line `c.ref("excluded.…")` list and had
  already drifted (`upsertUserBook` omitted `userDid` and `createdAt`). Lives next to
  `feedActivityIndexedAt` (see `docs/notes/activity-feed.md`) since that expression is the most
  load-bearing part of the clause. Jetstream wraps it with `ingestedUserBookUpsertSet`
  so an echo of the same revision or an unchanged PDS ownership/progress field cannot
  undo local ebook ownership or pending sync progress during a review repair.
- **`buzzUpsertSet`** — four writers, two drifted. The admin backfill's set was four columns, so
  re-indexing an edited buzz left `bookUri`/`bookCid` stale — the strongRef that had already once
  published a stranger's record — and omitted `userDid`, so a backfill couldn't repair a
  mis-attributed row. The ingester omitted `createdAt` while `refetchBuzzes` included it, so an
  edited comment's date depended on whether the firehose or a re-sync indexed it last.

## Popfeed shelf sync recovery

Popfeed stores ranked order on the **list's `itemOrder`**, not item positions. Jetstream,
discovery backfill and login/manual re-sync must all mirror it; `bookListUpsertSet` (`src/db.ts`)
is their shared conflict-update set. Backfill updates existing list metadata rather than leaving
stale descriptions/ranking untouched, but leaves existing books, buzzes and items alone.
Failed PDS scans must not set the backfill completion marker. Worker recovery and backfill
limits are described in `ingestion-and-reconciliation.md`; there are no periodic PDS scans.

Login and Settings → Book sync (`/refresh-books`) re-sync books, buzzes and shelves/items
to repair missed creates, updates and deletes. Buzzes run after books so their references can
resolve. `routes/lib.ts` shares one cursor traversal across all four collections. Follow the PDS cursor even when a page
has fewer than 100 records, and only prune a collection after all its pages succeed.
Reject repeated cursors and cap each collection scan at 500 pages before pruning.
Failed/malformed scans reject so manual refresh can report failure; login observes failures
without blocking authentication. Earlier page upserts are not rolled back on a later scan failure.
This is a recovery path for stream gaps, not proof that a particular Jetstream outage caused one.
Buzz pruning keeps every validated remote URI even when its book reference cannot currently be
resolved; failure to hydrate a comment is not evidence of remote deletion. Book re-sync also
narrows wire `hiveId` values before mirroring or scheduling identifier backfills.

Login and manual refresh use `refetchBooksAndBuzzes`: only a completed book mirror scan/prune
permits buzz recovery. A later optional `hiveBookUri` backfill failure is wrapped separately so
buzzes still recover, then the operation rejects for truthful logging/manual-refresh failure.
If buzz recovery also fails, both errors survive in an `AggregateError`. A book scan or mirror/prune
failure still prevents buzz recovery. Successful backfill batches retain their acknowledged
CID/record updates; failed batches are not retried or rewritten. Rate limiting and missing blobs
have both rejected this optional path in production; neither means the completed book scan failed.

### Follow synchronization stages before committing

`services/getFollows.ts` collects the remote follows before modifying the mirror. Full sync
atomically marks/upserts/prunes in a SQLite transaction only after cursor exhaustion. Non-OK
responses, repeated cursors, empty cursor-bearing pages and the 500-page ceiling fail without
pruning or advancing freshness. There is no separate row cutoff: full scans must exhaust the
cursor even for users following more than 1,000 accounts. Short pages do not imply completion.
Incremental sync stages only the prefix before the first already-active follow; inactive rows
before that boundary are reactivated. Existing rows retain their `syncedAt` ordering timestamp.
A failed incremental scan publishes none of its staged rows.
Completion telemetry distinguishes fetched records from the staged prefix actually synchronized.
Login follow-sync failures emit an independent application error log, since the request's wide
event may already have been emitted when this nonblocking recovery work fails.

`follow_sync_state` (migration 034) stores a durable per-user revision, independent of graph rows
so even an empty graph has a publication fence. Each scan reads its baseline before remote I/O;
its short SQL transaction compare-and-increments that revision before touching the mirror.
Every successful scan advances the revision, even if its snapshot changes no rows. A concurrent
scan or an acknowledged `followGraph` follow/unfollow advances the same revision atomically with
its mirror mutation. A scan whose baseline no longer matches rejects without publishing rows or
advancing freshness. This works across processes, preserves interactive writes during a scan,
and prevents an older scan from overwriting a newer scan that committed first. Scans are not
serialized: the first successful publisher wins; losing scans retry on a later sync opportunity.
Interactive unfollow advances the revision even when the mirror row was already inactive/absent.
Malformed follow arrays/entries and non-string/empty cursors also reject before publication.

The fence coordinates local mirror publishers, not AppView freshness or a remote snapshot: an
AppView response obtained after a local write may still lag that write. Account cleanup also
advances (and retains) the revision, fencing scans already in flight; this is not a tombstone
against newly started scans. External PDS changes and overlapping interactive writes require
their own ordering/ownership policy.
Do not delete/reset a revision row while scans may still be running (that would permit ABA).
Freshness is stored in KV after the DB commit, not atomically with it; a KV failure can cause
a safe redundant re-sync.

### Pending edits and background work retain their owners

Book-detail hydration also retains a confirmed view plus ordered pending edits. A response replaces
the confirmed view and then replays remaining edits; failure removes only its own edit. A delete
blocks new saves while waiting for the existing queue and for its entire network operation.
Background `userBookFollowUp` keeps both its slot and per-URI dedupe until the underlying work
settles, not merely until the bounded caller promise times out. Late completion must not permit
a second cover/catalogue operation alongside the first.

### Account deletion requires complete enumeration

`services/deleteAccount.ts` follows each collection's cursor regardless of page size and rejects
non-OK requests, cursor cycles and scans exceeding 500 pages. Local data is removed only after
all PDS collection cleanups succeed. The local deletions, including `progress_history`, share a
transaction. File removal errors propagate rather than claiming success; the settings adapter
retains the session so the user can retry. Earlier PDS deletions are not rolled back on a later
collection failure. Cleanup also deletes `sync_write_queue` entries and sets the durable legacy
import marker, preventing old KV progress from being re-imported. It then removes the legacy
`sync_pending:<did>` payload before filesystem cleanup; KV removal failure propagates and retains
the session for retry, rather than treating logical invalidation as physical account-data deletion.
This is not a lease against
concurrent ingestion/uploads or a PDS write already running; those need separate deletion ownership.

## Listing order — every paginated listing ends on a unique key

- **`personal_book`**: every OPDS feed and `getPersonalLibrary` end their `ORDER BY` on
  `personal_book.id`. Neither `createdAt` (millisecond ISO) nor `title` is unique, and SQLite may
  order ties differently between two `LIMIT`/`OFFSET` pages — serving one book twice, another
  never, which an e-reader can't detect.
- **Catalogue listings** (`data/catalogBooks.ts`): all four consumers end on `hive_book.id`. They
  used to stop at `ratingsCount, rating`, neither unique (`ratingsCount = 0` is the common case
  across 356k books). `src/data/catalogBooks.test.ts` pins it by paging through an all-tied set.
- Counting stays index-only where possible: `listBooksByAuthor` counts `hive_book_author` alone
  (a prior XRPC copy joined `hive_book`, fetching a row from the 1.62 GB table per counted row for
  a number the index already has); `listBooksByGenre` only joins when a `q` filter forces it, and
  in that case the count and data query must share the same predicate or the pager advertises a
  last page that renders empty.

## The cover a user sees is their own, on every transport

OPDS points each entry at `/opds/books/:hash/cover`, serving the local cover and falling back to
the catalogue's. The four XRPC personal-library methods used to do the opposite
(`hiveCover ?? hiveThumbnail ?? local`), so the same file showed a stock catalogue thumbnail in the
iOS app and web library, and the user's own cover only on their e-reader. Local wins now on all
four; `hasLocalCover` travels with the result because `coverUrl`'s local form needs a session
cookie a service-auth client doesn't have.

`JSON.parse(progressData)` for sync documents is guarded once, in the shared read layer
(`data/syncDocuments.ts`), rather than at each of the five readers — it used to be unguarded in
four of them, so one malformed blob 500'd both KOSync routes and both XRPC methods while the web
page silently rendered 0%.

## Presentation primitives — asserted once, drift is visible not latent

Same lifting rule, one layer up: what it catches here is a user noticing one page doesn't look like
another. All live in `src/pages/components/` and are the only correct source for their thing:

- **`icons.tsx`** — 102 inline `<svg>` elements across 38 files, 40 of them copies (two magnifiers
  in two text inputs, three star glyphs on one page). `Icon` (stroked) / `SolidIcon` (filled) is
  the attribute recipe, written out ~35 times in two spellings before this. `bookInfo.tsx` had
  spelled `fill-rule`/`clip-rule` as React's `fillRule`/`clipRule`, which hono/jsx passes through
  verbatim — the attribute never applied.
- **`ProgressMeter.tsx`** — eight rails at three heights; two had lost the width transition, and
  "finished is green" was open-coded at four of them.
- **`TimeAgo.tsx`** — strict wording, `<time datetime>` carrying the absolute time in `title`. Only
  one prior site obeyed this; six others emitted a bare fuzzy string.
- **`FilterableDirectory.tsx`** — `/explore/genres` and `/explore/authors` are the same page; their
  rows had different tap-target heights and transition properties.
- **`ShareMenu.tsx`, `ThemeToggle.tsx`, `Pagination.tsx`** — same story, each documented in its own
  file.
- **`cards/StarDisplay.tsx`** — the five-star rating display keeps one SVG path for a full or empty
  star; only partial stars need the muted base plus clipped amber overlay. Large profiles repeat
  this primitive thousands of times, so invisible full/empty layers materially inflate rendered
  HTML and downstream body preparation. Keep the same five SVG boxes, size classes and fractional
  clipping; do not replace the rating scale or remove book content to reduce page size.
  Common half-step ratings (0–5) in the two sizes use exactly 22 pre-rendered glyph strings to
  avoid reconstructing identical SVG trees on every card. Only trusted, internally generated
  glyph markup is marked raw; the outer custom class still goes through JSX escaping. It is set
  with `dangerouslySetInnerHTML` because `LibraryTable` also renders it in the browser, where a
  `raw()` child throws and leaves the whole island unmounted. Arbitrary
  fractions/nonfinite/out-of-range ratings keep the same rendering fallback. Never grow this
  into a user-props/page cache or retain shared JSX nodes with render-context state.

`ShareMenu` and `FilterableDirectory` render their own `<Script>`/`<script>` and bind idempotently
over data attributes rather than ids — forced, not stylistic: `Script` stringifies its callback, so
a handler can't close over a per-instance name. `ShareMenu` awaits clipboard writes before
announcing success and reports rejection through its live status region; denied clipboard access
must never flash ‘Copied!’. Escape closes an expanded menu and returns focus to its trigger.

## Islands mount through `client/islands.ts`, which owns the guard

Six islands used to be bootstrapped six ways in the same `DOMContentLoaded` listener; one guarded
its `JSON.parse` and `.catch`ed its import, the next block didn't, so a malformed `data-books`
threw out of it and skipped every island registered after. `jsonAttr` also takes a validator —
`data-books="null"` parses fine and then throws inside `[...books].sort()` at render time, inside a
promise nobody was catching. Failure policy is uniform and quiet: an island that can't mount leaves
the server-rendered markup, which is a working page and all a no-JS visitor ever gets.

## Profile pages-read total uses the detailed stats calculation

The profile's all-time Pages Read uses `computeReadingStats(books, []).pagesRead`, the same
finished-book filter and page-count precedence as detailed reading stats. Summing `getPageCount`
over the whole library inflated the total with want-to-read, currently-reading and abandoned
books. User-recorded edition totals take precedence over catalogue metadata; missing page counts
contribute zero. Keep this scope shared rather than reintroducing a profile-only sum.

## CSV imports validate headers before permissive row parsing

The shared worker pipeline calls `csvHeaderProblem` before invoking any service parser or
fetching/writing PDS records. Goodreads requires Book Id/Title/Author, StoryGraph Title/Authors,
and Hardcover Title/Author/Status. Missing or unreadable headers emit actionable `import-error`
and stop; otherwise the lenient parsers silently dropped every row and reported successful zero
imports for unrelated CSV files. Validate identity columns, not the resulting book count:
header-only exports are valid empty libraries, and valid all-existing imports are still success.

Hardcover field helpers in `core/csv.ts` accept strings, not CSV records. Dates use date-fns
`parseISO`/`isValid`, rejecting impossible calendar days rather than letting JavaScript roll
them into the next month. Date-only and timezone-less timestamps are explicitly UTC so imports
do not depend on the server's timezone; explicit offsets retain their meaning. Author cleanup
removes narrator/translator credits and empty names. Rows without a title or remaining author
are skipped in both the streaming and final flush paths. Keep the shared Hardcover export sample
unchanged; synthetic date/credit/invalid-row cases belong in the parser tests, not that fixture.

Import error events distinguish terminal failures with `stage: "error"`; partial batch-save
errors keep `stage: "uploading"`. The import island stops progress/spinner and offers Try again
only for terminal failures, while retaining partial-save errors alongside ongoing progress.
The browser's network/stream catch also emits the terminal stage. Retry uses the same clear-and-
reload action as Import more after success, restoring the service/file chooser.

## Profile library writes reconcile and serialize per book

`client/components/libraryTableStore.ts` keeps a confirmed row and ordered optimistic edits
for each book. Writes for one book run serially; each canonical `UserBookView` replaces confirmed
status/dates/progress before later pending edits are replayed. A rejection drops only that edit,
so an earlier response cannot erase a newer choice. Deletion waits behind saves and blocks new
edits until it completes. A pending delete leaves the latest confirmed row and dialog visible; a
failed delete keeps both available for retry, while only a successful response removes the row. Progress payloads
assert only progress, letting the shared lifecycle infer Reading/Finished; resending the row's
old status suppressed that inference. `PageInput` follows replaced progress props for rollback.

## Native clients and account maintenance

The Expo app follows the same canonical book-write contract as the web islands:
serialize writes/deletion per book, send boolean ownership, do not resend stale
status with a progress-only save, require `success:true` plus `userBook`, and
reconcile that response rather than treating HTTP 200 as confirmation. Explicit
empty review/status/date values clear fields; absent values leave them alone.
See `mobile-feature-parity.md` for the audit and native session/cancellation tests.

`services/deleteAccount.ts` is shared by the web form and the `deleteAccount` XRPC
procedure. Account XRPC procedures require live OAuth (`pdsWrite`), not just a DID.
The service deletes the four BookHive book/buzz/list/listItem collections on the PDS first,
then local rows in one SQLite transaction (including `progress_history`), then
uploaded files. Failed PDS listing/deletion or filesystem cleanup is not success.
There is no atomic transaction across PDS/SQLite/filesystem; partial completion
can happen and retries resume cleanup. Concurrent writes are not fenced. Do not
describe this action as deleting the user's Bluesky account or unrelated posts.
