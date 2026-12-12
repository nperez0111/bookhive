import { prometheus } from "@hono/prometheus";
import { Hono } from "hono";
import { compress } from "hono/compress";
import { etag } from "hono/etag";
import { jsxRenderer } from "hono/jsx-renderer";
import { prettyJSON } from "hono/pretty-json";
import { secureHeaders } from "hono/secure-headers";
import { markImagePreparation } from "./lib/imagePreparation";
import { endTime, startTime, timing } from "hono/timing";

import {
  loadViteManifest,
  getAssetUrlsFromManifest,
  getInlineCss,
  getAssetPreloadLinks,
  MARKETING_PAGE_STYLES,
} from "./lib/manifest";
import { hasSessionCookie, isPublicallyCachedRoute } from "./core/cacheHeaders";
import { createContextMiddleware, type AppDeps, type AppEnv, type HonoServer } from "./context";
import { env } from "./env";
import { getSessionCacheStats } from "./auth/session";
import { getLogShippingStats } from "./logger";
import { getExportWorkerStats } from "./workers/export-client";
import { registry, startRuntimeMetricsCollection } from "./metrics";
import { anonPageCache, getPageCacheMemoryStats } from "./middleware/anon-page-cache";
import { errorCaptureMiddleware } from "./middleware/error-capture";
import { opentelemetryMiddleware } from "./middleware/index.ts";
import { wideEventMiddleware } from "./middleware/wide-event";
import { createResponseAdmission } from "./middleware/response-admission";
import adminRoutes from "./routes/admin";
import debugRoutes from "./routes/debug";
import importRoutes, { getImportAdmissionState } from "./routes/import";
import { getMultipartUploadAdmissionState } from "./routes/library";
import { getSearchAdmissionState } from "./services/searchBooks";
import { mainRouter } from "./routes";

export type CreateAppOptions = {
  startTime: string;
  deps: AppDeps;
};

export function createApp({ startTime: serverStartTime, deps }: CreateAppOptions): HonoServer {
  const app = new Hono<AppEnv>();
  const responseStages = { preparing: 0, etag: 0 };
  const responseAdmission = createResponseAdmission(env.RESPONSE_PREPARATION_CONCURRENCY);

  app.use(timing({ autoEnd: false }));

  /**
   * Routes that stream a stored ebook file. Kept out of both `compress()` and
   * `etag()` — see the notes at each call site.
   */
  const BOOK_DOWNLOAD_PREFIXES = [
    "/library/books/",
    "/opds/books/",
    "/xrpc/buzz.bookhive.getPersonalBookFile",
  ];
  const isBookDownloadPath = (path: string) =>
    BOOK_DOWNLOAD_PREFIXES.some(
      (prefix) => path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`),
    );

  if (env.isDevelopment) {
    app.use(prettyJSON());
  }
  app.use("*", createContextMiddleware(deps));
  app.use("*", wideEventMiddleware());
  app.use("*", errorCaptureMiddleware());
  app.use("*", responseAdmission.middleware);
  app.use("*", async (c, next) => {
    startTime(c, "vite_manifest");
    const manifest = await loadViteManifest();
    const assetUrls = getAssetUrlsFromManifest(manifest);
    // Inline built CSS into <head> to remove the render-blocking stylesheet
    // request from the critical path (improves FCP/LCP). No-op in dev.
    const inlineCss = await getInlineCss(assetUrls);
    const resolvedAssets = inlineCss ? { ...assetUrls, inlineCss } : assetUrls;
    c.set("assetUrls", resolvedAssets);
    endTime(c, "vite_manifest");
    await next();
    const path = c.req.path;
    const marketingStyles =
      path === "/" || path === "/app" ? MARKETING_PAGE_STYLES[path] : undefined;
    // Cloudflare's hint cache ignores queries: only public build assets belong
    // here, never private data, dev URLs, or CSS that Layout already inlined.
    if (
      manifest &&
      c.req.method === "GET" &&
      c.res.status === 200 &&
      (marketingStyles || isPublicallyCachedRoute(path)) &&
      !hasSessionCookie(c.req.header("Cookie")) &&
      !c.req.raw.headers.has("Authorization") &&
      !c.res.headers.has("Set-Cookie") &&
      c.res.headers.get("Content-Type")?.includes("text/html")
    ) {
      const links = getAssetPreloadLinks(resolvedAssets, marketingStyles);
      if (links) c.res.headers.append("Link", links);
    }
  });
  // Public cover/avatar and OG images must be embeddable on other sites.
  // Override after secureHeaders() unwinds; keep its same-origin default elsewhere.
  for (const path of ["/images/*", "/og/*"]) {
    app.use(path, async (c, next) => {
      await next();
      c.header("Cross-Origin-Resource-Policy", "cross-origin");
    });
  }
  app.use(secureHeaders());

  // Historical enclosing timer: includes all downstream work, not compression CPU.
  app.use("*", async (c, next) => {
    startTime(c, "compress");
    await next();
    endTime(c, "compress");
  });
  const compressMiddleware = compress();
  app.use("*", async (c, next) => {
    // Ebook downloads are already-compressed containers, so gzipping burns CPU
    // for ~nothing — and for FB2, which does match hono's compressible-type
    // regex, it would drop the Content-Length a client's progress bar relies on.
    if (isBookDownloadPath(c.req.path)) return next();
    await next();
    startTime(c, "response_compress_setup");
    try {
      // Compression is streamed after this returns; this measures setup, not body delivery.
      return await compressMiddleware(c, async () => {});
    } finally {
      endTime(c, "response_compress_setup");
    }
  });

  app.use(jsxRenderer());

  app.use("*", opentelemetryMiddleware());

  app.use("*", async (c, next) => {
    await next();
    if (!c.res.headers.has("Cache-Control")) {
      c.header("Cache-Control", "private, no-store");
    }
  });

  app.get("/healthcheck", (c) =>
    c.json({
      status: "ok",
      sha: process.env["BUILD_SHA"] ?? "dev",
      startedAt: serverStartTime,
      // With SO_REUSEPORT, repeated curls land on different workers — handy
      // for verifying all WEB_CONCURRENCY workers are serving.
      workerIndex: env.WORKER_INDEX || "solo",
    }),
  );

  const { printMetrics, registerMetrics } = prometheus();
  app.use("*", registerMetrics);
  app.get("/metrics", async (c) => {
    // Combine @hono/prometheus default metrics with our custom metrics
    const honoResponse = await printMetrics(c);
    const honoText = await honoResponse.text();
    const customMetrics = registry.format();
    return c.text(honoText + "\n" + customMetrics, 200, {
      "Content-Type": "text/plain; charset=utf-8",
    });
  });

  startRuntimeMetricsCollection((fields) =>
    deps.logger.info(
      {
        ...fields,
        ...getPageCacheMemoryStats(),
        resources: {
          session_cache: getSessionCacheStats(),
          log_shipping: getLogShippingStats(),
          export_worker: getExportWorkerStats(),
          search: getSearchAdmissionState(),
          multipart_upload: getMultipartUploadAdmissionState(),
          csv_import: getImportAdmissionState(),
          response_stages: { ...responseStages },
          response_admission: responseAdmission.getStats(),
        },
        build_sha: env.BUILD_SHA,
      },
      "runtime_sample",
    ),
  );

  app.route("/admin", adminRoutes);
  app.route("/debug", debugRoutes);
  app.route("/import", importRoutes);

  // Kept for HTML, images and OG cards, which are small and benefit from 304s.
  // Not for ebook downloads: hono's etag() buffers the entire body in memory
  // to compute the digest, defeating streaming — those routes set their own
  // ETag from the stored contentHash instead (see streamPersonalBook).
  // `/import` is listed too, even though mounting it above this line already
  // keeps it out — a future reorder must not silently hang its never-ending
  // SSE stream. The two binary XRPC methods are listed by exact NSID rather
  // than a `/xrpc/` prefix, which would cost the other JSON methods their 304s.
  const ETAG_EXCLUDED_PREFIXES = [
    "/library/books/",
    "/opds/books/",
    "/import",
    "/xrpc/buzz.bookhive.getPersonalBookFile",
    "/xrpc/buzz.bookhive.getPersonalBookCover",
  ];
  const isEtagExcluded = (path: string) =>
    ETAG_EXCLUDED_PREFIXES.some(
      (prefix) =>
        // Exact or path-segment match, so "/importer" wouldn't be caught by
        // "/import" if such a route were ever added.
        path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`),
    );
  const etagMiddleware = etag();
  app.use("*", async (c, next) => {
    if (isEtagExcluded(c.req.path)) {
      return next();
    }
    responseStages.preparing++;
    startTime(c, "response_prepare");
    try {
      await next();
    } finally {
      responseStages.preparing--;
      endTime(c, "response_prepare");
    }
    // Hono's conditional 304 conversion drops Set-Cookie. Preserve session
    // changes and let the final Nitro hook enforce no-store on this response.
    if (c.res.headers.has("Set-Cookie")) return;
    responseStages.etag++;
    markImagePreparation(c.req.raw, "etag");
    startTime(c, "response_etag");
    try {
      return await etagMiddleware(c, async () => {});
    } finally {
      responseStages.etag--;
      endTime(c, "response_etag");
      markImagePreparation(c.req.raw, "response");
    }
  });

  // Serve anonymous traffic on bot-heavy public pages from the shared KV page
  // cache (one render per URL per hour serves all workers). Prod-only so page
  // edits show up immediately in dev and tests always exercise live renders.
  if (env.isProd) {
    const pageCache = anonPageCache(deps.kv);
    app.use("/", pageCache);
    // Note: in Hono, "/explore/*" also matches "/explore" itself.
    app.use("/books/*", pageCache);
    app.use("/explore/*", pageCache);
    app.use("/authors/*", pageCache);
  }

  app.route("/", mainRouter(deps));

  // Sitemap
  app.get("/sitemap.xml", async (c) => {
    const baseUrl = new URL(c.req.url).origin;
    const currentDate = new Date().toISOString();

    const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${baseUrl}/</loc>
    <lastmod>${currentDate}</lastmod>
    <changefreq>daily</changefreq>
    <priority>1.0</priority>
  </url>
  <url>
    <loc>${baseUrl}/app</loc>
    <lastmod>${currentDate}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.8</priority>
  </url>
  <url>
    <loc>${baseUrl}/privacy-policy</loc>
    <lastmod>${currentDate}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.5</priority>
  </url>
</urlset>`;

    return c.text(sitemap, 200, {
      "Content-Type": "application/xml",
      "Cache-Control": "public, max-age=86400, stale-while-revalidate=3600",
    });
  });

  // 404 handler
  app.notFound((c) => c.json({ message: "Not Found" }, 404));

  return app as HonoServer;
}

export type AppType = ReturnType<typeof createApp>;

export default createApp;
