import type { Database } from "../db";
import { readThroughCache } from "../lib/readThroughCache";
import type { Storage } from "unstorage";

/**
 * What the signed-out landing page (`/`) shows: what people are reading this
 * week, and the most recent activity.
 *
 * Stale-while-revalidate, not a plain TTL — a plain TTL makes every expiry a
 * blocking recompute, and `bun:sqlite` is synchronous, so that request stalls
 * its whole worker on the highest-traffic route in the app.
 */

/** How far back "trending" looks before falling back to all-time. */
const TRENDING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const TRENDING_LIMIT = 10;

/** Matches `authorStats` / `exploreGenres`: a day of life, refreshed after an hour. */
const CACHE_OPTS = { ttl: 86_400_000, revalidateAfter: 3_600_000 } as const;

function listTrendingBooks(db: Database, since: string | null) {
  return (
    db
      .selectFrom("hive_book as hb")
      .innerJoin("user_book as ub", "hb.id", "ub.hiveId")
      .select([
        "hb.id",
        "hb.title",
        "hb.thumbnail",
        (eb) => eb.fn.count<number>("ub.userDid").distinct().as("readerCount"),
      ])
      .$if(since !== null, (qb) => qb.where("ub.createdAt", ">", since!))
      .groupBy("hb.id")
      .orderBy("readerCount", "desc")
      .orderBy("hb.ratingsCount", "desc")
      // Unique final key: readerCount and ratingsCount both tie heavily, so without this the trending row reshuffled between cache fills.
      .orderBy("hb.id", "asc")
      .limit(TRENDING_LIMIT)
      .execute()
  );
}

export type LandingHighlights = {
  trendingBooks: Awaited<ReturnType<typeof listTrendingBooks>>;
  recentRows: Awaited<ReturnType<typeof recentActivity>>;
};

// Bulk imports can occupy hundreds of consecutive rows. Sample only keys before
// loading covers and reviews, and keep profile lookups bounded to ten readers.
export function recentCandidates(db: Database) {
  return db
    .selectFrom("user_book")
    .select(["uri", "userDid"])
    .orderBy("createdAt", "desc")
    .orderBy("uri", "desc")
    .limit(500);
}

export async function recentActivity(db: Database) {
  const counts = new Map<string, number>();
  const uris: string[] = [];
  for (const { uri, userDid } of await recentCandidates(db).execute()) {
    const count = counts.get(userDid) ?? 0;
    if (count === 3 || (!count && counts.size === 10)) continue;
    counts.set(userDid, count + 1);
    uris.push(uri);
  }
  if (!uris.length) return [];
  return db
    .selectFrom("user_book")
    .leftJoin("hive_book", "user_book.hiveId", "hive_book.id")
    .select([
      "user_book.uri",
      "user_book.userDid",
      "user_book.hiveId",
      "user_book.title",
      "user_book.createdAt",
      "user_book.status",
      "user_book.stars",
      "user_book.review",
      "hive_book.cover",
      "hive_book.thumbnail",
    ])
    .where("user_book.uri", "in", uris)
    .orderBy("user_book.createdAt", "desc")
    .orderBy("user_book.uri", "desc")
    .execute();
}

/**
 * The landing page's two lists. Cached inside the helper, the same way
 * `getAuthorStats` and `getTopGenres` are — so a second consumer cannot wrap
 * it in a different policy, which is how `/explore` ended up with three.
 */
export async function getLandingHighlights({
  db,
  kv,
}: {
  db: Database;
  kv: Storage;
}): Promise<LandingHighlights> {
  return await readThroughCache<LandingHighlights>(
    kv as Storage<LandingHighlights>,
    "marketing:landing:v3",
    async () => {
      const since = new Date(Date.now() - TRENDING_WINDOW_MS).toISOString();
      const [recentWindow, recentRows] = await Promise.all([
        listTrendingBooks(db, since),
        recentActivity(db),
      ]);
      // A quiet week should still fill the shelf, so fall back to all-time — but only then, and only once.
      const trendingBooks =
        recentWindow.length >= TRENDING_LIMIT ? recentWindow : await listTrendingBooks(db, null);
      return { trendingBooks, recentRows };
    },
    { trendingBooks: [], recentRows: [] },
    CACHE_OPTS,
  );
}
