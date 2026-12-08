import { expect, test } from "bun:test";
import { Hono } from "hono";
import pino from "pino";
import type { AppEnv } from "../context";
import { markImagePreparation } from "../lib/imagePreparation";
import { createResponseAdmission } from "./response-admission";

test("mixed image waits identify occupants, throttle diagnostics and retain slots through downstream work", async () => {
  let time = 0;
  const admission = createResponseAdmission(4, () => time);
  const events: Array<Record<string, unknown>> = [];
  const logger = pino(
    { base: null, timestamp: false },
    {
      write: (line: string) => {
        events.push(JSON.parse(line));
      },
    },
  );
  const app = new Hono<AppEnv>();
  app.use(async (c, next) => {
    c.set("appLogger", logger);
    await next();
  });
  app.use(admission.middleware);
  const releases: Array<() => void> = [];
  const imageRequests: Request[] = [];
  // Model preparation still waiting after the handler has produced its response,
  // as happens with downstream cache extraction/ETag/compression middleware.
  app.use(async (_, next) => {
    await next();
    await new Promise<void>((resolve) => releases.push(resolve));
  });
  app.all("*", (c) => {
    if (c.req.path.startsWith("/images/")) imageRequests.push(c.req.raw);
    return c.text("ready");
  });
  const pending = [
    "/images/private-source?token=secret",
    "/images/another-source",
    "/books/private-title",
  ].map((path) => Promise.resolve(app.request(path)));
  await Bun.sleep(0);
  try {
    time = 1200;
    markImagePreparation(imageRequests[0], "upstream_headers");
    markImagePreparation(imageRequests[1], "etag");
    time += 75;
    expect((await app.request("/profile/private-actor?secret=yes")).status).toBe(503);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      msg: "response_admission_saturation",
      reason: "anonymous",
      rejected_group: "profile",
      active: 3,
      image_phases: {
        upstream_headers: { active: 1, oldest_ms: 75 },
        etag: { active: 1, oldest_ms: 75 },
      },
      occupants: {
        images: { active: 2, anonymous: 2, expensive: 0, oldest_ms: 1275 },
        books: { active: 1, anonymous: 1, expensive: 0, oldest_ms: 1275 },
      },
    });
    for (let i = 0; i < 100; i++) expect((await app.request("/public/secret")).status).toBe(503);
    expect(events).toHaveLength(1);
    time += 30_000;
    markImagePreparation(imageRequests[0], "response");
    markImagePreparation(imageRequests[1], "response");
    time += 5;
    expect((await app.request("/images-not-a-group/secret")).status).toBe(503);
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ rejected_group: "other", rejected: 102 });
    expect(events[1]!["image_phases"]).toEqual({ response: { active: 2, oldest_ms: 5 } });
    const serialized = JSON.stringify(events);
    for (const secret of ["private", "secret", "token", "another-source", "actor"]) {
      expect(serialized).not.toContain(secret);
    }
    expect(admission.getStats().active).toBe(3);
  } finally {
    for (const release of releases.splice(0)) release();
    await Promise.all(pending);
  }
  expect(admission.getStats().active).toBe(0);
  // Late updates after settlement cannot create tracked state.
  for (const request of imageRequests) markImagePreparation(request, "etag");
  time += 30_000;
  const recovered = app.request("/explore");
  await Bun.sleep(0);
  // limit=4 allows one expensive anonymous request.
  expect((await app.request("/search")).status).toBe(503);
  expect(events[2]).toMatchObject({
    reason: "expensive_anonymous",
    occupants: { explore: { active: 1, oldest_ms: 0 } },
  });
  expect(Object.keys(events[2]!["occupants"] as object)).toEqual(["explore"]);
  expect(events[2]!["image_phases"]).toEqual({});
  releases[0]!();
  await recovered;
});

test("image request-shape counts retain no values and clear with preparation ownership", async () => {
  let time = 0;
  const admission = createResponseAdmission(8, () => time);
  const events: Array<Record<string, unknown>> = [];
  const logger = pino(
    { base: null, timestamp: false },
    {
      write: (line: string) => events.push(JSON.parse(line)),
    },
  );
  const app = new Hono<AppEnv>();
  app.use(async (c, next) => {
    c.set("appLogger", logger);
    await next();
  });
  app.use(admission.middleware);
  const releases: Array<() => void> = [];
  app.use(async (_, next) => {
    await next();
    await new Promise<void>((resolve) => releases.push(resolve));
  });
  app.all("*", (c) => c.text("ready"));
  const requests: Array<[string, Record<string, string>]> = [
    [
      "/images/books/private-book?w=secret",
      {
        "If-None-Match": "private-etag",
        "Cache-Control": 'No-Cache="private-field", no-store',
        Authorization: "Bearer private-token",
      },
    ],
    ["/images/books/another-private", { "If-Modified-Since": "private-date" }],
    ["/images/avatars/private-actor?s=secret", { Pragma: "no-cache" }],
    ["/images/avatars/another-private", { "Cache-Control": "x-no-cache=private-value" }],
    ["/images/w_440/https://private-provider/private-cover", { "Cache-Control": "max-age=0" }],
    ["/images/books-not-canonical/private?private-query", {}],
  ];
  const pending = requests.map(([path, headers]) =>
    Promise.resolve(app.request(path, { headers })),
  );
  await Bun.sleep(0);
  try {
    time = 91;
    expect(
      (
        await app.request("/images/books/private-rejected", {
          headers: { "Cache-Control": "no-cache" },
        })
      ).status,
    ).toBe(503);
    expect(events[0]).toMatchObject({
      occupants: { images: { active: 6, anonymous: 6, oldest_ms: 91 } },
      image_requests: {
        book: {
          active: 2,
          conditional: 2,
          cache_control: 1,
          no_cache: 1,
          no_store: 1,
          pragma_no_cache: 0,
          authorization: 1,
          query: 1,
        },
        avatar: {
          active: 2,
          conditional: 0,
          cache_control: 1,
          no_cache: 0,
          no_store: 0,
          pragma_no_cache: 1,
          authorization: 0,
          query: 1,
        },
        source_other: {
          active: 2,
          conditional: 0,
          cache_control: 1,
          no_cache: 0,
          no_store: 0,
          pragma_no_cache: 0,
          authorization: 0,
          query: 1,
        },
      },
    });
    expect((await app.request("/books/overflow")).status).toBe(503);
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events)).not.toMatch(/private|secret|Bearer|https:|max-age|x-no-cache/);
    expect(admission.getStats().active).toBe(6);
  } finally {
    for (const release of releases.splice(0)) release();
    expect((await Promise.all(pending)).every((response) => response.status === 200)).toBe(true);
  }
  expect(admission.getStats().active).toBe(0);
  time += 30_000;
  const held = app.request("/images-not-canonical/private");
  await Bun.sleep(0);
  const other = Array.from({ length: 5 }, () => Promise.resolve(app.request("/books/held")));
  await Bun.sleep(0);
  try {
    expect((await app.request("/books/overflow")).status).toBe(503);
    expect(events[1]!["image_requests"]).toEqual({});
  } finally {
    for (const release of releases.splice(0)) release();
    await Promise.all([held, ...other]);
  }
});

test("expensive bursts leave cheap-read capacity and cookie requests have reserved headroom", async () => {
  const admission = createResponseAdmission(32);
  const app = new Hono<AppEnv>();
  app.use(admission.middleware);
  const releases: Array<() => void> = [];
  const pending: Array<Promise<Response>> = [];
  app.all("*", async (c) => {
    await new Promise<void>((resolve) => releases.push(resolve));
    return c.text("ready");
  });
  const hold = async (path: string, cookie?: string, method = "GET") => {
    pending.push(
      Promise.resolve(
        app.request(path, {
          method,
          headers: cookie === undefined ? {} : { Cookie: cookie },
        }),
      ),
    );
    await Bun.sleep(0);
  };
  try {
    for (let i = 0; i < 12; i++) await hold(`/profile/fixture-${i}`);
    expect((await app.request("/og/book/overflow")).status).toBe(503);
    for (let i = 0; i < 4; i++) await hold("/xrpc/buzz.bookhive.getProfile", "unverified=1");
    expect((await app.request("/search", { headers: { Cookie: "unverified=1" } })).status).toBe(
      503,
    );
    // Segment-aware route classification: this is not /profile.
    for (let i = 0; i < 12; i++) await hold("/profile-not-expensive");
    expect(
      (await app.request("/books/anonymous-overflow", { headers: { Cookie: "" } })).status,
    ).toBe(503);
    for (let i = 0; i < 4; i++) await hold("/books/fixture", "anything=1", "HEAD");
    expect(
      (await app.request("/books/total-overflow", { headers: { Cookie: "anything=1" } })).status,
    ).toBe(503);
    expect(admission.getStats()).toMatchObject({
      active: 32,
      anonymousActive: 24,
      expensiveActive: 16,
      expensiveAnonymousActive: 12,
      rejectedByReason: { total: 1, anonymous: 1, expensive: 1, expensive_anonymous: 1 },
    });
  } finally {
    for (const release of releases) release();
    expect((await Promise.all(pending)).every((response) => response.status === 200)).toBe(true);
  }
  expect(admission.getStats()).toMatchObject({
    active: 0,
    anonymousActive: 0,
    expensiveActive: 0,
    expensiveAnonymousActive: 0,
  });
});

test("a distributed burst has no admission queue and recovers after actual work settles", async () => {
  const admission = createResponseAdmission(2);
  const app = new Hono<AppEnv>();
  app.use(admission.middleware);
  const releases: Array<() => void> = [];
  app.get("/page/:id", async (c) => {
    await new Promise<void>((resolve) => releases.push(resolve));
    return c.html("ready");
  });
  app.get("/healthcheck", (c) => c.text("ok"));
  const first = app.request("/page/first");
  const second = app.request("/page/second", { headers: { Cookie: "fixture=1" } });
  await Bun.sleep(0);
  const burst = await Promise.all(
    Array.from({ length: 100 }, (_, i) =>
      Promise.resolve(
        app.request(`/page/burst-${i}`, { headers: { "X-Forwarded-For": `192.0.2.${i}` } }),
      ),
    ),
  );
  expect(burst.every((response) => response.status === 503)).toBe(true);
  expect(burst[0]!.headers.get("Cache-Control")).toBe("private, no-store");
  expect(burst[0]!.headers.get("Retry-After")).toBe("5");
  expect(admission.getStats()).toMatchObject({ active: 2, limit: 2, rejected: 100 });
  expect((await app.request("/healthcheck")).status).toBe(200);
  for (const release of releases.splice(0)) release();
  expect((await first).status).toBe(200);
  expect((await second).status).toBe(200);
  expect(admission.getStats().active).toBe(0);
  const recovered = app.request("/page/recovered");
  await Bun.sleep(0);
  releases[0]!();
  expect((await recovered).status).toBe(200);
});

test("exceptions release admission and stream/write exemptions are segment-aware", async () => {
  const admission = createResponseAdmission(1);
  const app = new Hono<AppEnv>();
  app.onError((_, c) => c.text("failed", 500));
  app.use(admission.middleware);
  let release!: () => void;
  app.get("/hold", async (c) => {
    await new Promise<void>((resolve) => (release = resolve));
    return c.text("done");
  });
  app.get("/profile/throw", () => {
    throw new Error("fixture");
  });
  app.all("*", (c) => c.text("exempt"));
  expect((await app.request("/profile/throw")).status).toBe(500);
  expect(admission.getStats()).toMatchObject({
    active: 0,
    anonymousActive: 0,
    expensiveActive: 0,
    expensiveAnonymousActive: 0,
  });
  const held = app.request("/hold");
  await Bun.sleep(0);
  for (const path of [
    "/metrics",
    "/import",
    "/admin/export",
    "/library/books/hash",
    "/opds/books/hash",
    "/xrpc/buzz.bookhive.getPersonalBookFile",
  ]) {
    expect((await app.request(path)).status).toBe(200);
  }
  expect((await app.request("/write", { method: "POST" })).status).toBe(200);
  expect((await app.request("/importer")).status).toBe(503);
  expect((await app.request("/page", { method: "HEAD" })).status).toBe(503);
  release();
  await held;
  expect(admission.getStats().active).toBe(0);
  for (const limit of [0, -1, 1.5, Infinity]) {
    expect(() => createResponseAdmission(limit)).toThrow(RangeError);
  }
});
