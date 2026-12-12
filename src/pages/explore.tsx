import { viewTransitionName } from "../lib/viewTransitionName";
import { type FC } from "hono/jsx";
import { useRequestContext } from "hono/jsx-renderer";
import { endTime, startTime } from "hono/timing";
import { getEmoji } from "./genreEmoji";
import { getFeaturedAuthors } from "../data/authorStats";
import { getTopGenres } from "../data/exploreGenres";
import { StarDisplay } from "./components/cards/StarDisplay";
import { sourceCoverImageUrl } from "../core/imageUrl";
import { LanguageSelect } from "./components/LanguageSelect";
import { buildUrl } from "../lib/buildUrl";
import { formatCount } from "../lib/formatCount";

const TOP_GENRE_COUNT = 6;
const TOP_AUTHOR_COUNT = 8;

interface ExploreProps {
  lang?: string;
  languages: string[];
}

export const Explore: FC<ExploreProps> = async ({ lang, languages }) => {
  const c = useRequestContext();
  const { db, kv } = c.get("ctx");

  startTime(c, "explore-genres");
  startTime(c, "explore-authors");

  // Cached (SWR) inside their helpers and shared with /explore/authors and XRPC getExplore so the three callers can't drift to different TTLs.
  const [genres, topAuthors] = await Promise.all([
    getTopGenres(db, kv, TOP_GENRE_COUNT, lang).then((r) => {
      endTime(c, "explore-genres");
      return r;
    }),
    getFeaturedAuthors(db, kv, TOP_AUTHOR_COUNT, lang).then((r) => {
      endTime(c, "explore-authors");
      return r;
    }),
  ]);

  return (
    <div class="bg-background -mx-4 -my-4 min-h-full px-4 py-6 lg:-mx-6 lg:-my-6 lg:px-6 lg:py-8">
      <div class="discovery-room mx-auto max-w-5xl space-y-8">
        <div class="discover-banner flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 class="text-3xl font-bold tracking-tight text-foreground lg:text-4xl">Discover</h1>
            <p class="text-muted-foreground mt-2 text-base">
              Find your next read by genre or author.
            </p>
          </div>
          <LanguageSelect
            languages={languages}
            currentLang={lang}
            baseUrl="/explore"
            paramName="lang"
          />
        </div>

        {!genres.length && !topAuthors.length && (
          <div class="card empty">
            <img src="/bookbee.svg" width="84" height="78" alt="" />
            <h2 class="empty-title">No charts yet</h2>
            <p class="empty-description">
              There aren’t enough books here to rank genres and authors yet. Try searching by title
              or author instead.
            </p>
            <a class="btn btn-primary min-h-10" href="/search" data-open-search>
              Search books
            </a>
          </div>
        )}
        {genres.length > 0 && (
          <section>
            <div class="mb-3 flex items-baseline justify-between">
              <h2 class="text-foreground text-2xl font-bold">Top Genres</h2>
              <a
                href={buildUrl("/explore/genres", { lang })}
                class="min-h-10 inline-flex items-center text-primary hover:text-primary/80 text-sm transition-colors"
              >
                See all genres →
              </a>
            </div>
            <div class="genre-picks">
              {genres.map((genre) => (
                <a
                  href={buildUrl(`/explore/genres/${encodeURIComponent(genre.genre)}`, { lang })}
                  class="focus-ring group flex flex-col items-center gap-1 text-center transition-[translate,box-shadow] duration-150 ease-out hover:-translate-y-0.5 hover:shadow-md active:scale-[0.96]"
                  style={`--genre-name: ${viewTransitionName("genre", genre.genre)}`}
                >
                  {/* A large low-opacity watermark got sliced by overflow-hidden and read as a rendering artifact, so this is a plain icon instead. */}
                  <span class="text-2xl leading-none select-none" aria-hidden="true">
                    {getEmoji(genre.genre)}
                  </span>
                  <p class="genre-name mt-1 text-sm font-semibold text-foreground">{genre.genre}</p>
                  <div class="text-xs tabular-nums text-muted-foreground">
                    {formatCount(genre.count)} books
                  </div>
                </a>
              ))}
            </div>
          </section>
        )}

        {topAuthors.length > 0 && (
          <section>
            <div class="mb-3 flex items-baseline justify-between">
              <h2 class="text-foreground text-2xl font-bold">Top Authors</h2>
              <a
                href={buildUrl("/explore/authors", { lang })}
                class="min-h-10 inline-flex items-center text-primary hover:text-primary/80 text-sm transition-colors"
              >
                See all authors →
              </a>
            </div>
            <div class="author-picks">
              {topAuthors.map((author) => (
                <a
                  href={buildUrl(`/authors/${encodeURIComponent(author.author)}`, { lang })}
                  class="focus-ring group flex items-center gap-4 transition-[translate,box-shadow] hover:-translate-y-0.5 hover:shadow-md active:scale-[0.96]"
                >
                  {author.thumbnail ? (
                    <img
                      src={sourceCoverImageUrl(author.thumbnail)}
                      alt=""
                      class="author-cover shrink-0 rounded object-cover outline outline-1 outline-black/10 -outline-offset-1 dark:outline-white/10"
                      loading="lazy"
                    />
                  ) : (
                    <div class="author-cover bg-muted flex shrink-0 items-center justify-center rounded">
                      <span class="text-muted-foreground text-lg font-bold">
                        {author.author[0]?.toUpperCase() ?? "?"}
                      </span>
                    </div>
                  )}
                  <div class="min-w-0">
                    <p class="text-base font-semibold leading-tight text-foreground group-hover:text-primary">
                      {author.author}
                    </p>
                    <p class="text-muted-foreground mt-1 text-xs tabular-nums">
                      {formatCount(author.bookCount)} books
                    </p>
                    {author.avgRating && (
                      <div class="mt-0.5 flex items-center gap-1">
                        <StarDisplay rating={author.avgRating} size="sm" class="flex" />
                        <span class="text-muted-foreground text-xs tabular-nums">
                          {author.avgRating.toFixed(1)}
                        </span>
                      </div>
                    )}
                  </div>
                </a>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
};
