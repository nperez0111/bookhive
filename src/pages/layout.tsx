import { Script } from "./utils/script";
import { installViewTransitions } from "./utils/viewTransitions";
import { html, raw } from "hono/html";

import { type FC, type PropsWithChildren } from "hono/jsx";
import { useRequestContext } from "hono/jsx-renderer";

import { BOOKHIVE_DID } from "../constants";
import { env } from "../env";
import type { BundleAssetUrls, PageStyle } from "../lib/manifest";
import { AtTags, type AtTagsProps } from "./components/AtTags";

const lightThemeColor = "#fffaee";

export const Layout: FC<
  PropsWithChildren<{
    title?: string;
    image?: string;
    description?: string;
    /** Pass from jsxRenderer when available so Layout doesn't need RequestContext */
    assetUrls?: BundleAssetUrls | null;
    pageStyles?: readonly PageStyle[];
    hydrate?: boolean;
    url?: string;
    ogType?: string;
    ogExtra?: any;
    /** AT Tags — ATProto records/identities this page corresponds to. */
    atTags?: AtTagsProps;
  }>
> = ({
  children,
  title = "Bookhive",
  // Must be `.jpg` — `/full_logo.png` does not exist, and the default og:image 404'd on pages that didn't pass their own.
  image = "/full_logo.jpg",
  description = "Goodreads but better. Built on top of Blue Sky.",
  assetUrls: assetUrlsProp,
  pageStyles = [],
  hydrate = true,
  url: urlProp,
  ogType = "website",
  ogExtra,
  atTags,
}) => {
  // Resolve `url` and `assetUrls` independently — sharing one branch meant call sites that pass `assetUrls` but omit `url` never reached the context lookup and fell back to the hardcoded origin.
  let url = urlProp;
  let assetUrls = assetUrlsProp;
  if (url === undefined || assetUrls === undefined) {
    try {
      const c = useRequestContext();
      url ??= c.req.url;
      assetUrls ??= c.get("assetUrls") ?? null;
    } catch {
      // Rendered outside a request (tests, OG worker) — fall back to the canonical origin.
    }
  }
  url ??= "https://bookhive.buzz";
  assetUrls ??= null;
  // TLS terminates at the proxy: the internal request can say http even when
  // PUBLIC_URL is https. Normalize our own URLs, not external image hosts or PDS domains.
  const publicOrigin = new URL(env.PUBLIC_URL);
  const publicUrl = (value: string) => {
    const parsed = new URL(value, url);
    if (parsed.hostname === publicOrigin.hostname) {
      parsed.protocol = publicOrigin.protocol;
      parsed.port = publicOrigin.port;
    }
    return parsed;
  };
  const pageUrl = publicUrl(url);
  // og:image/twitter:image must be absolute — crawlers do not resolve them against the page.
  const absoluteImage = publicUrl(image).toString();
  // Never put the raw request URL in crawler-facing metadata — some Layout call sites pass `url={c.req.url}` directly, which can carry OAuth `code`/`state` query params.
  for (const k of ["code", "state", "redirect_uri", "iss", "error", "error_description"]) {
    pageUrl.searchParams.delete(k);
  }
  const metaUrl = pageUrl.toString();
  // The JSON-LD below describes the *site*, not this page, so the SearchAction target uses the origin rather than `url`.
  const origin = pageUrl.origin;

  // Development needs a real stylesheet too: importing CSS from the client entry
  // applies it only after JavaScript loads, leaving SSR content unstyled at first paint.
  const cssUrls = assetUrls?.css ?? ["/assets/style.css"];
  const jsUrls = assetUrls?.js ?? ["/assets/index.js"];
  // In production, inline the built CSS into <head> to avoid a render-blocking stylesheet request.
  const inlineCss = assetUrls?.inlineCss;
  // When running behind Vite dev, assetUrls.js contains /src/ paths; plugin replaces this marker with Vite client
  const isDevVite = assetUrls?.js?.some((s) => s.startsWith("/src/")) ?? false;

  return html`<!doctype html>
    <html lang="en" class="bg-background text-foreground h-full">
      <head>
        <meta charset="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>${title}</title>
        ${isDevVite ? raw("<!-- INJECT_VITE_DEV -->") : ""}
        <style>
          @view-transition {
            navigation: auto;
          }
        </style>
        ${Script({ script: installViewTransitions, onDomContentLoaded: false })}
        <meta
          name="theme-color"
          content="${lightThemeColor}"
          data-light="${lightThemeColor}"
          data-dark="#271e19"
        />
        <script>
          (function () {
            const stored = localStorage.getItem("theme");
            const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
            const dark = stored === "dark" || (!stored && prefersDark);
            document.documentElement.classList.toggle("dark", dark);
            const meta = document.querySelector('meta[name="theme-color"]');
            if (meta) meta.content = meta.dataset[dark ? "dark" : "light"];
          })();
        </script>
        ${inlineCss
          ? html`<style>
              ${raw(inlineCss)}
            </style>`
          : cssUrls.map((href) => html`<link rel="stylesheet" href="${href}" />`)}
        ${isDevVite ? html`<link rel="stylesheet" href="/src/index.css?direct" />` : ""}
        ${pageStyles.map((name) => {
          const href = assetUrls?.pageCss?.[name];
          return href ? html`<link rel="stylesheet" href="${href}" />` : "";
        })}
        ${hydrate &&
        !isDevVite &&
        jsUrls.map((src) => html`<link rel="modulepreload" href="${src}" />`)}
        ${hydrate && jsUrls.map((src) => html`<script type="module" src="${src}"></script>`)}
        <meta property="og:url" content="${metaUrl}" />
        <meta property="og:type" content="${ogType}" />
        <meta property="og:title" content="${title}" />
        <meta property="og:site_name" content="BookHive" />
        <meta property="og:description" content="${description}" />
        <meta property="og:image" content="${absoluteImage}" />
        <meta property="og:logo" content="${new URL("/book.svg", pageUrl).toString()}" />
        ${ogExtra}
        <meta name="at:me" content="${`at://${BOOKHIVE_DID}`}" />
        ${AtTags(atTags ?? {})}
        <meta name="twitter:card" content="summary_large_image" />
        <meta property="twitter:domain" content="bookhive.buzz" />
        <meta property="twitter:url" content="${metaUrl}" />
        <meta name="twitter:title" content="${title}" />
        <meta name="twitter:description" content="${description}" />
        <meta name="twitter:image" content="${absoluteImage}" />
        <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png" />
        <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png" />
        <link rel="icon" type="image/png" sizes="16x16" href="/favicon-16x16.png" />
        <link rel="manifest" href="/site.webmanifest" />
        <meta name="description" content="${description}" />
        <meta name="robots" content="index, follow" />
        <meta name="author" content="BookHive" />
        <meta name="format-detection" content="telephone=no" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
        <link rel="canonical" href="${metaUrl}" />
        <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "WebSite",
            "name": "BookHive",
            "description": "${description}",
            "url": "${origin}",
            "potentialAction": {
              "@type": "SearchAction",
              "target": "${origin}/search?q={search_term_string}",
              "query-input": "required name=search_term_string"
            },
            "publisher": {
              "@type": "Organization",
              "name": "BookHive",
              "url": "${origin}"
            }
          }
        </script>
        ${raw(`<script type="speculationrules">
          {
            "prefetch": [{
              "where": {
                "and": [
                  { "href_matches": "/*" },
                  { "not": { "href_matches": "/logout" } },
                  { "not": { "href_matches": "/login" } },
                  { "not": { "href_matches": "/api/*" } },
                  { "not": { "href_matches": "/images/*" } },
                  { "not": { "selector_matches": "[download]" } },
                  { "not": { "selector_matches": "[target=_blank]" } }
                ]
              },
              "eagerness": "moderate"
            }]
          }
        </script>`)}
      </head>
      <body class="bg-background text-foreground min-h-full">
        ${children}
      </body>
    </html>`;
};
