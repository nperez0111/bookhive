import type { ProfileViewDetailed } from "../types";
import { useRequestContext } from "hono/jsx-renderer";
import type { HiveBook } from "../types";
import type { HiveId } from "../types";
import { getProfiles } from "../services/getProfile";
import { endTime, startTime } from "hono/timing";
import type { PropsWithChildren } from "hono/jsx";
import { UserBlock, StarDisplay } from "./components/cards";
import { Script } from "./utils/script";
import { parseHtmlToText } from "../lib/htmlToText";
import { MAX_DISPLAY_RATING, starsToDisplayRating } from "../core/rating";
import { TimeAgo } from "./components/TimeAgo";
import { listBookDiscussion } from "../data/bookDetail";

type CommentShape = {
  parentUri?: string;
  comment: string;
  cid: string;
  uri: string;
  userDid: string;
  createdAt: string;
  stars?: number | null;
};

function CommentForm({
  parentUri,
  parentCid,
  bookId,
}: {
  parentUri: string;
  parentCid: string;
  bookId: string;
}) {
  return (
    <form action="/comments" method="post" class="mt-4 space-y-4">
      <input type="hidden" name="parentUri" value={parentUri} />
      <input type="hidden" name="parentCid" value={parentCid} />
      <input type="hidden" name="hiveId" value={bookId} />

      <div class="field">
        <textarea
          name="comment"
          rows={3}
          class="input textarea w-full"
          placeholder="Write a reply..."
          required
        />
      </div>

      <div class="flex justify-end">
        <button type="submit" class="btn btn-primary">
          Reply
        </button>
      </div>
    </form>
  );
}

function Comment({
  comment,
  profiles,
  childrenByParent,
  bookId,
  did,
}: {
  comment: CommentShape;
  profiles: ProfileViewDetailed[];
  /** Replies pre-grouped by parentUri so each render is an O(1) Map lookup instead of an O(n) scan. */
  childrenByParent: Map<string, CommentShape[]>;
  bookId: HiveId;
  did?: string | null;
}) {
  const profile = profiles.find((p) => p.did === comment.userDid);
  const subComments = childrenByParent.get(comment.uri) ?? [];
  const rkey = comment.uri.split("/").pop() ?? "";
  const commentIdSafe = rkey.replace(/[^a-zA-Z0-9-]/g, "-");
  const reviewLinkPath = `/books/${bookId}?review-id=${encodeURIComponent(comment.uri)}`;

  const handle = profile?.handle ?? comment.userDid;

  return (
    <article id={`comment-${commentIdSafe}`} class="review-entry" data-review-uri={comment.uri}>
      <header class="flex items-center justify-between gap-3">
        <UserBlock
          did={comment.userDid}
          handle={handle}
          displayName={profile?.displayName ?? null}
          avatar={profile?.avatar ?? null}
          size={comment.parentUri ? "sm" : "md"}
        />
        <TimeAgo ts={comment.createdAt} class="shrink-0 text-sm text-muted-foreground" />
      </header>
      {comment.stars != null && (
        <div class="mt-3 flex items-center gap-2">
          <StarDisplay rating={starsToDisplayRating(comment.stars) ?? 0} />
          <span class="tabular-nums text-muted-foreground text-sm">
            {starsToDisplayRating(comment.stars)}/{MAX_DISPLAY_RATING}
          </span>
        </div>
      )}

      <p class="mt-3 whitespace-pre-wrap text-pretty leading-relaxed text-foreground [overflow-wrap:anywhere]">
        {parseHtmlToText(comment.comment)}
      </p>
      <div class="mt-1 flex flex-wrap items-center gap-x-1 text-sm text-muted-foreground">
        {did && (
          <>
            <input
              type="checkbox"
              id={`reply-${commentIdSafe}`}
              aria-controls={`form-${commentIdSafe}`}
              class="peer sr-only"
            />
            <label
              htmlFor={`reply-${commentIdSafe}`}
              class="btn btn-ghost btn-sm peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring"
            >
              Reply
            </label>
          </>
        )}
        <button type="button" class="btn btn-ghost btn-sm" data-copy-path={reviewLinkPath}>
          Copy link
        </button>

        {did === comment.userDid && (
          <>
            <button
              type="button"
              class="btn btn-danger btn-sm"
              onclick={`document.getElementById('delete-dialog-${commentIdSafe}').showModal()`}
            >
              Delete
            </button>
            <dialog
              id={`delete-dialog-${commentIdSafe}`}
              // `m-auto` restores the dialog centering Tailwind's preflight removes by resetting margin to 0.
              class="m-auto rounded-xl bg-card p-6 text-card-foreground shadow-xl backdrop:bg-black/50"
            >
              <h3 class="mb-2 text-lg font-semibold">Delete review?</h3>
              <p class="text-muted-foreground text-pretty mb-4">This cannot be undone.</p>
              <div class="flex justify-end gap-2">
                <button
                  type="button"
                  class="btn btn-ghost"
                  onclick="this.closest('dialog').close()"
                >
                  Cancel
                </button>
                <form action={`/comments/${rkey}`} method="post" class="inline">
                  <input type="hidden" name="_method" value="DELETE" />
                  <button type="submit" class="btn btn-destructive">
                    Delete
                  </button>
                </form>
              </div>
            </dialog>
          </>
        )}

        {did && (
          <div id={`form-${commentIdSafe}`} class="hidden w-full peer-checked:block">
            <CommentForm parentUri={comment.uri} parentCid={comment.cid} bookId={bookId} />
          </div>
        )}
      </div>
      {subComments.length > 0 && (
        <details open>
          <summary class="min-h-10 cursor-pointer py-2 text-sm font-medium text-muted-foreground">
            {subComments.length} {subComments.length === 1 ? "reply" : "replies"}
          </summary>
          {subComments.map((sub) => (
            <Comment
              comment={sub}
              profiles={profiles}
              childrenByParent={childrenByParent}
              bookId={bookId}
              did={did}
            />
          ))}
        </details>
      )}
    </article>
  );
}

export async function CommentsSection({
  book,
  children,
  did,
  reviewId,
}: PropsWithChildren<{
  book: HiveBook;
  did?: string | null;
  reviewId?: string;
}>) {
  const c = useRequestContext();

  startTime(c, "comments_queries");
  const { reviews: topLevelReviews, buzzes: comments } = await listBookDiscussion({
    db: c.get("ctx").db,
    hiveId: book.id,
  });
  endTime(c, "comments_queries");

  startTime(c, "fetch_profiles");
  const profiles = await getProfiles({
    ctx: c.get("ctx"),
    dids: comments.map((c) => c.userDid).concat(topLevelReviews.map((r) => r.userDid)),
  });
  endTime(c, "fetch_profiles");

  // Group all buzz replies by their parentUri once, so each Comment render is an O(1) Map lookup rather than scanning the full buzz list.
  const childrenByParent = new Map<string, CommentShape[]>();
  for (const comment of comments) {
    if (!comment.parentUri) continue;
    const existing = childrenByParent.get(comment.parentUri);
    if (existing) {
      existing.push(comment);
    } else {
      childrenByParent.set(comment.parentUri, [comment]);
    }
  }

  return (
    <section class="book-discussion">
      {children}
      {reviewId && (
        <p class="mb-4 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <span>Viewing one review.</span>
          <a href={`/books/${book.id}`} class="font-medium text-primary hover:underline">
            See all reviews
          </a>
        </p>
      )}
      {topLevelReviews.map((review) => (
        <Comment
          comment={review}
          profiles={profiles}
          childrenByParent={childrenByParent}
          bookId={book.id}
          did={did}
        />
      ))}
      <Script
        script={(document) => {
          const reviewIdParam = new URLSearchParams(document.location.search).get("review-id");
          if (reviewIdParam) {
            document.querySelectorAll("[data-review-uri]").forEach((el) => {
              if (el.getAttribute("data-review-uri") === reviewIdParam) {
                el.scrollIntoView({ behavior: "smooth", block: "center" });
                el.classList.add("ring-2", "ring-primary", "ring-offset-2");
              }
            });
          }
          document.querySelectorAll<HTMLButtonElement>("[data-copy-path]").forEach((btn) => {
            btn.addEventListener("click", (e) => {
              const path = btn.getAttribute("data-copy-path");
              if (path && navigator.clipboard?.writeText) {
                e.preventDefault();
                void navigator.clipboard.writeText(document.location.origin + path).then(() => {
                  const orig = btn.textContent;
                  btn.textContent = "Copied!";
                  setTimeout(() => {
                    btn.textContent = orig;
                  }, 1500);
                });
              }
            });
          });
        }}
      />
    </section>
  );
}
