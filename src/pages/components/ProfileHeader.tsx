import { type FC } from "hono/jsx";
import { actorLinkId } from "../utils/actorLinkId";
import type { ProfileViewDetailed } from "../../types";
import { formatDistanceToNow } from "date-fns";
import type { Book } from "../../types";
import { BOOK_STATUS } from "../../constants";
import { avatarImageUrl } from "../../core/imageUrl";
import { ShareMenu } from "./ShareMenu";
import { Bluesky } from "./icons";

export const ProfileHeader: FC<{
  handle: string;
  did: string;
  profile: ProfileViewDetailed | null;
  books: Pick<Book, "status" | "review" | "createdAt">[];
  isFollowing?: boolean;
  canFollow?: boolean;
  isOwnProfile?: boolean;
  followingCount?: number;
  followersCount?: number;
}> = ({
  handle,
  did,
  profile,
  books,
  isFollowing,
  canFollow,
  isOwnProfile,
  followingCount = 0,
  followersCount = 0,
}) => {
  const booksRead = books.filter((b) => b.status === BOOK_STATUS.FINISHED).length;
  const reviewCount = books.filter((b) => b.review?.trim()).length;
  const joinDate =
    books.length > 0
      ? formatDistanceToNow(new Date(books.map((b) => b.createdAt).sort()[0]!), { addSuffix: true })
      : null;

  const actor = actorLinkId(did, handle);
  const name = profile?.displayName || handle;
  const bskyShareHref = `https://bsky.app/intent/compose?text=${encodeURIComponent(`Check out @${handle}'s reading profile on BookHive! https://bookhive.buzz/profile/${actor}`)}`;

  return (
    <header class="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-3 py-2 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-start sm:gap-x-5 sm:gap-y-1 lg:gap-x-6">
      <div class="size-16 rounded-full bg-muted outline outline-1 -outline-offset-1 outline-black/10 sm:row-span-2 sm:size-24 lg:size-28 dark:outline-white/10">
        {profile?.avatar ? (
          <img
            src={avatarImageUrl(did, { size: 224 })}
            alt=""
            width="112"
            height="112"
            decoding="async"
            fetchpriority="high"
            /* Not `loading="lazy"`: this avatar is always above the fold, so deferring it just
               delays the page's visual anchor and flashes an empty circle first. */
            class="size-full rounded-full object-cover"
          />
        ) : (
          <span
            aria-hidden="true"
            class="grid size-full place-items-center text-3xl font-bold uppercase sm:text-5xl"
          >
            {Array.from(name.trim())[0]}
          </span>
        )}
      </div>
      <div class="col-span-full min-w-0 [overflow-wrap:anywhere] sm:col-span-1 sm:col-start-2">
        <h1 class="text-3xl leading-tight font-bold tracking-tight text-balance text-foreground lg:text-4xl">
          {name}
        </h1>
        {!isOwnProfile && (
          <div class="flex flex-wrap items-center gap-x-4 text-sm text-muted-foreground">
            <a
              href={`https://bsky.app/profile/${actor}`}
              class="focus-ring inline-flex min-h-10 items-center gap-1.5 rounded-sm underline-offset-4 hover:text-foreground hover:underline"
            >
              <Bluesky class="size-4 shrink-0" />
              <span>
                @{handle}
                <span class="sr-only"> on Bluesky</span>
              </span>
            </a>
            {joinDate && <span>Joined {joinDate}</span>}
          </div>
        )}
      </div>
      <div class="col-start-2 row-start-1 flex flex-wrap items-center justify-end gap-2 sm:col-start-3">
        {isOwnProfile ? (
          <a href="/settings" class="btn btn-outline">
            Settings
          </a>
        ) : (
          canFollow && (
            <form action={isFollowing ? "/api/unfollow-form" : "/api/follow-form"} method="post">
              <input type="hidden" name="did" value={did} />
              <button type="submit" class={isFollowing ? "btn btn-outline" : "btn btn-primary"}>
                {isFollowing ? "Unfollow" : "Follow"}
                <span class="sr-only"> @{handle}</span>
              </button>
            </form>
          )
        )}
        <ShareMenu
          blueskyHref={bskyShareHref}
          copyPath={`/profile/${actor}`}
          rssPath={`/rss/user/${actor}`}
        />
      </div>
      <div class="col-span-full min-w-0 space-y-2 sm:col-start-2">
        {!isOwnProfile && profile?.description && (
          <p class="max-w-prose leading-relaxed text-pretty whitespace-pre-line [overflow-wrap:anywhere]">
            {profile.description}
          </p>
        )}
        <ul class="grid grid-cols-2 items-center gap-x-3 text-sm text-muted-foreground tabular-nums min-[24rem]:flex min-[24rem]:flex-wrap sm:gap-x-6">
          <li>
            <strong class="text-base text-foreground">{booksRead}</strong>{" "}
            {booksRead === 1 ? "book" : "books"} read
          </li>
          <li>
            <strong class="text-base text-foreground">{reviewCount}</strong>{" "}
            {reviewCount === 1 ? "review" : "reviews"}
          </li>
          {followingCount > 0 && (
            <li>
              <a
                href="#social"
                class="focus-ring inline-flex min-h-10 items-baseline gap-1 rounded-sm py-2 underline-offset-4 hover:text-foreground hover:underline"
              >
                <strong class="text-base text-foreground">{followingCount}</strong> following
              </a>
            </li>
          )}
          {followersCount > 0 && (
            <li>
              <a
                href="#social"
                class="focus-ring inline-flex min-h-10 items-baseline gap-1 rounded-sm py-2 underline-offset-4 hover:text-foreground hover:underline"
              >
                <strong class="text-base text-foreground">{followersCount}</strong>{" "}
                {followersCount === 1 ? "follower" : "followers"}
              </a>
            </li>
          )}
        </ul>
      </div>
    </header>
  );
};
