import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../context";
import { trackImagePreparation } from "../lib/imagePreparation";

// Segment-aware exclusions: these routes have separate streaming/admission lifetimes.
const EXCLUDED = [
  "/healthcheck",
  "/metrics",
  "/import",
  "/admin/export",
  "/library/books",
  "/opds/books",
  "/xrpc/buzz.bookhive.getPersonalBookFile",
  "/xrpc/buzz.bookhive.getPersonalBookCover",
];

// Fixed labels only: never retain a URL, actor, query, cookie or image source.
function routeGroup(path: string) {
  for (const group of [
    "images",
    "public",
    "profile",
    "og",
    "explore",
    "search",
    "books",
    "authors",
    "shelves",
  ]) {
    if (path === `/${group}` || path.startsWith(`/${group}/`)) return group;
  }
  if (path.startsWith("/xrpc/")) return "xrpc";
  return "other";
}

// Presence/known-token flags only. Do not retain header values or query strings.
function imageRequestShape(request: Request, path: string) {
  if (!path.startsWith("/images/")) return undefined;
  const cacheControl = request.headers.get("Cache-Control");
  const directive = (name: string) =>
    cacheControl?.split(",").some((part) => part.split("=")[0]?.trim().toLowerCase() === name) ??
    false;
  return {
    kind: path.startsWith("/images/books/")
      ? "book"
      : path.startsWith("/images/avatars/")
        ? "avatar"
        : "source_other",
    conditional: request.headers.has("If-None-Match") || request.headers.has("If-Modified-Since"),
    cache_control: cacheControl !== null,
    no_cache: directive("no-cache"),
    no_store: directive("no-store"),
    pragma_no_cache: request.headers.get("Pragma")?.trim().toLowerCase() === "no-cache",
    authorization: request.headers.has("Authorization"),
    query: request.url.includes("?"),
  };
}

export function createResponseAdmission(limit: number, now = () => performance.now()) {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new RangeError("RESPONSE_PREPARATION_CONCURRENCY must be a positive integer");
  }
  let active = 0;
  let rejected = 0;
  let anonymousActive = 0;
  let expensiveActive = 0;
  let expensiveAnonymousActive = 0;
  const anonymousLimit = Math.max(1, Math.floor(limit * 0.75));
  const expensiveLimit = Math.max(1, Math.floor(limit / 2));
  const expensiveAnonymousLimit = Math.max(1, Math.floor(expensiveLimit * 0.75));
  const rejectedByReason = { total: 0, anonymous: 0, expensive: 0, expensive_anonymous: 0 };
  const occupants = new Set<{
    group: string;
    anonymous: boolean;
    expensive: boolean;
    started: number;
    image: ReturnType<typeof imageRequestShape>;
    preparation: ReturnType<typeof trackImagePreparation> | undefined;
  }>();
  let lastDiagnosticAt = -Infinity;
  const middleware: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (
      !["GET", "HEAD"].includes(c.req.method) ||
      EXCLUDED.some((path) => c.req.path === path || c.req.path.startsWith(`${path}/`))
    ) {
      return next();
    }
    // A scheduling hint only: any nonempty Cookie header gets priority. Never
    // restore OAuth here; arbitrary/spoofed cookies still share the hard caps.
    const anonymous = !c.req.header("Cookie")?.trim();
    const path = c.req.path;
    const expensive =
      ["/profile", "/og", "/explore", "/search"].some(
        (prefix) => path === prefix || path.startsWith(`${prefix}/`),
      ) ||
      [
        "/xrpc/buzz.bookhive.searchBooks",
        "/xrpc/buzz.bookhive.getProfile",
        "/xrpc/buzz.bookhive.getExplore",
      ].includes(path);
    const reason =
      active >= limit
        ? "total"
        : anonymous && anonymousActive >= anonymousLimit
          ? "anonymous"
          : expensive && expensiveActive >= expensiveLimit
            ? "expensive"
            : expensive && anonymous && expensiveAnonymousActive >= expensiveAnonymousLimit
              ? "expensive_anonymous"
              : undefined;
    if (reason) {
      rejected++;
      rejectedByReason[reason]++;
      c.set("wideEventBag", {
        ...c.get("wideEventBag"),
        response_admission: "rejected",
        response_admission_reason: reason,
      });
      const logger = c.get("appLogger");
      const time = now();
      // A separate event is necessary: normal completion logs omit images/public.
      // Snapshot only on rejection, at most once per 30 seconds per worker.
      if (logger && time - lastDiagnosticAt >= 30_000) {
        lastDiagnosticAt = time;
        const groups: Record<
          string,
          { active: number; anonymous: number; expensive: number; oldest_ms: number }
        > = {};
        const imageRequests: Record<
          string,
          {
            active: number;
            conditional: number;
            cache_control: number;
            no_cache: number;
            no_store: number;
            pragma_no_cache: number;
            authorization: number;
            query: number;
          }
        > = {};
        const imagePhases: Record<string, { active: number; oldest_ms: number }> = {};
        for (const occupant of occupants) {
          const group = (groups[occupant.group] ??= {
            active: 0,
            anonymous: 0,
            expensive: 0,
            oldest_ms: 0,
          });
          group.active++;
          if (occupant.anonymous) group.anonymous++;
          if (occupant.expensive) group.expensive++;
          group.oldest_ms = Math.max(group.oldest_ms, Math.floor(time - occupant.started));
          if (occupant.image) {
            const state = occupant.preparation!.state;
            const phase = (imagePhases[state.phase] ??= { active: 0, oldest_ms: 0 });
            phase.active++;
            phase.oldest_ms = Math.max(phase.oldest_ms, Math.floor(time - state.since));
            const image = (imageRequests[occupant.image.kind] ??= {
              active: 0,
              conditional: 0,
              cache_control: 0,
              no_cache: 0,
              no_store: 0,
              pragma_no_cache: 0,
              authorization: 0,
              query: 0,
            });
            image.active++;
            for (const key of [
              "conditional",
              "cache_control",
              "no_cache",
              "no_store",
              "pragma_no_cache",
              "authorization",
              "query",
            ] as const) {
              if (occupant.image[key]) image[key]++;
            }
          }
        }
        logger.warn({
          msg: "response_admission_saturation",
          reason,
          rejected_group: routeGroup(path),
          active,
          anonymousActive,
          expensiveActive,
          expensiveAnonymousActive,
          limit,
          anonymousLimit,
          expensiveLimit,
          expensiveAnonymousLimit,
          rejected,
          rejectedByReason: { ...rejectedByReason },
          occupants: groups,
          image_requests: imageRequests,
          image_phases: imagePhases,
        });
      }
      c.header("Cache-Control", "private, no-store");
      c.header("Retry-After", "5");
      return c.text("Service busy. Please retry shortly.", 503);
    }
    active++;
    const image = imageRequestShape(c.req.raw, path);
    const occupant = {
      group: routeGroup(path),
      anonymous,
      expensive,
      started: now(),
      image,
      preparation: image ? trackImagePreparation(c.req.raw, now) : undefined,
    };
    occupants.add(occupant);
    if (anonymous) anonymousActive++;
    if (expensive) {
      expensiveActive++;
      if (anonymous) expensiveAnonymousActive++;
    }
    try {
      // Keep ownership through route rendering, cache extraction, ETag hashing and
      // compression setup. No timeout may release a slot while that work still runs.
      await next();
    } finally {
      occupants.delete(occupant);
      occupant.preparation?.dispose();
      active--;
      if (anonymous) anonymousActive--;
      if (expensive) {
        expensiveActive--;
        if (anonymous) expensiveAnonymousActive--;
      }
    }
  };
  return {
    middleware,
    getStats: () => ({
      active,
      limit,
      rejected,
      anonymousActive,
      anonymousLimit,
      expensiveActive,
      expensiveLimit,
      expensiveAnonymousActive,
      expensiveAnonymousLimit,
      rejectedByReason: { ...rejectedByReason },
    }),
  };
}
