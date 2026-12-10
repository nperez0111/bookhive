import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { safeParse } from "@atcute/lexicons";
import { CommunityLexiconMediaBookDefs } from "../bsky/lexicon/generated";
import { createTestDb } from "../test/db";
import { xrpcReadApp } from "../test/xrpcReadApp";
import type { HiveId } from "../types";

let database: Awaited<ReturnType<typeof createTestDb>>;
const createdAt = "2026-01-01T00:00:00.000Z";

beforeEach(async () => {
  database = await createTestDb();
  await database.db
    .insertInto("hive_book")
    .values(
      [
        {
          id: "bk_alpha",
          title: "Star Maps",
          rawTitle: "Star Maps: Revised Edition",
          authors: "Ada Marsh\tJules Pike",
          ratingsCount: 20,
          thumbnail: "https://example.com/cover.jpg",
          description: "An illustrated guide to the night sky.",
          language: "English",
          series: JSON.stringify({ title: "Sky Guides", position: "1.5" }),
          meta: JSON.stringify({
            publicationYear: 2001,
            publisher: "North Press",
            numPages: 321,
            format: "Hardcover",
            secondaryAuthors: [
              { name: "Jules Pike", role: "Author" },
              { name: "Mara Vale", role: "Author" },
            ],
          }),
        },
        {
          id: "bk_beta",
          title: "Star Maps",
          rawTitle: "Star Maps",
          authors: "Robin Stone",
          ratingsCount: 20,
          thumbnail: "",
        },
        {
          id: "bk_gamma",
          title: "Marsh Birds",
          rawTitle: "Marsh Birds",
          authors: "Robin Stone",
          ratingsCount: 5,
          thumbnail: "",
        },
      ].map((book) => ({
        ...book,
        id: book.id as HiveId,
        source: "goodreads" as const,
        rating: 4000,
        enrichAttempts: 0,
        createdAt,
        updatedAt: createdAt,
      })),
    )
    .execute();
  await database.db
    .insertInto("book_id_map")
    .values([
      {
        hiveId: "bk_alpha",
        goodreadsId: "123",
        isbn: "0441172717",
        isbn13: null,
        updatedAt: createdAt,
      },
      {
        hiveId: "bk_beta",
        goodreadsId: "124",
        isbn: null,
        isbn13: "9780441172719",
        updatedAt: createdAt,
      },
    ])
    .execute();
});

afterEach(async () => {
  await database.close();
});

function request(method: "resolveEditions" | "searchEditions", body: object) {
  const { app } = xrpcReadApp({ db: database.db });
  return app.request(`/xrpc/community.lexicon.media.book.${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function results(method: "resolveEditions" | "searchEditions", body: object) {
  const response = await request(method, body);
  expect(response.status).toBe(200);
  const parsed = safeParse(
    CommunityLexiconMediaBookDefs.editionResultsSchema,
    await response.json(),
  );
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.value;
}

describe("community book editions XRPC", () => {
  const origin = "http://127.0.0.1:3013";

  it("uses the general search result order before local author matches and keeps pagination stable", async () => {
    await database.db
      .updateTable("hive_book")
      .set({ title: "Wonderland", rawTitle: "Wonderland", authors: "Lewis Carroll" })
      .where("id", "=", "bk_alpha" as HiveId)
      .execute();
    await database.db
      .updateTable("hive_book")
      .set({ authors: "Alice Stone" })
      .where("id", "=", "bk_beta" as HiveId)
      .execute();
    const queries: string[] = [];
    const { app } = xrpcReadApp({ db: database.db }, async ({ query }) => {
      queries.push(query);
      return ["bk_alpha" as HiveId];
    });
    const search = async (offset: number) => {
      const response = await app.request("/xrpc/community.lexicon.media.book.searchEditions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ q: "Alice", limit: 1, offset }),
      });
      expect(response.status).toBe(200);
      const result = await response.json();
      return { title: result.items[0]?.title, hasMore: result.hasMore };
    };
    expect(await search(0)).toEqual({ title: "Wonderland", hasMore: true });
    expect(await search(1)).toEqual({ title: "Star Maps", hasMore: false });
    expect(await search(1000)).toEqual({ title: undefined, hasMore: false });
    expect(queries).toEqual(["Alice", "Alice"]);
  });

  it.each([
    ["searchEditions", { q: "Star Maps" }, {}],
    [
      "resolveEditions",
      { identifiers: [{ issuer: "bookhive.buzz", value: "bk_alpha" }] },
      { identifiers: [] },
    ],
  ] as const)(
    "allows browser preflight, success, and errors for %s",
    async (method, valid, invalid) => {
      const { app } = xrpcReadApp({ db: database.db });
      const path = `/xrpc/community.lexicon.media.book.${method}`;
      const preflight = await app.request(path, {
        method: "OPTIONS",
        headers: {
          origin,
          "access-control-request-method": "POST",
          "access-control-request-headers": "content-type",
        },
      });
      expect(preflight.status).toBe(204);
      expect(await preflight.text()).toBe("");
      expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
      expect(preflight.headers.get("access-control-allow-methods")?.split(",")).toContain("POST");
      expect(
        preflight.headers.get("access-control-allow-headers")?.toLowerCase().split(","),
      ).toContain("content-type");
      expect(preflight.headers.has("access-control-allow-credentials")).toBe(false);

      for (const [body, status] of [
        [valid, 200],
        [invalid, 400],
      ] as const) {
        const response = await app.request(path, {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        expect(response.status).toBe(status);
        expect(response.headers.get("access-control-allow-origin")).toBe("*");
        expect(response.headers.has("access-control-allow-credentials")).toBe(false);
      }
    },
  );

  it("grants CORS to other XRPC queries without changing authentication or non-XRPC routes", async () => {
    const { app } = xrpcReadApp({ db: database.db });
    app.get("/healthcheck", (c) => c.text("OK"));
    const path = "/xrpc/buzz.bookhive.getPersonalLibrary";
    const preflight = await app.request(path, {
      method: "OPTIONS",
      headers: {
        origin,
        "access-control-request-method": "GET",
        "access-control-request-headers": "authorization",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    expect(preflight.headers.get("access-control-allow-methods")?.split(",")).toContain("GET");
    expect(
      preflight.headers.get("access-control-allow-headers")?.toLowerCase().split(","),
    ).toContain("authorization");
    expect(preflight.headers.has("access-control-allow-credentials")).toBe(false);
    const response = await app.request(path, { headers: { origin } });
    expect(response.status).toBe(401);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.has("access-control-allow-credentials")).toBe(false);

    const nonXrpc = await app.request("/healthcheck", { headers: { origin } });
    expect(nonXrpc.status).toBe(200);
    expect(nonXrpc.headers.has("access-control-allow-origin")).toBe(false);
  });

  it("resolves exact pairs across issuers, ignores URL and unknown identifiers, and pages deduplicated results", async () => {
    const identifiers = [
      { issuer: "isbn13", value: "9780441172719", url: "https://example.com/unrelated" },
      { issuer: "goodreads.com", value: "123" },
      { issuer: "bookhive.buzz", value: "bk_alpha" },
      { issuer: "unknown.example", value: "bk_gamma" },
    ];
    const first = await results("resolveEditions", { identifiers, limit: 1 });
    expect(first.hasMore).toBe(true);
    expect(first.items).toHaveLength(1);
    expect(first.items[0]).toMatchObject({
      title: "Star Maps",
      identifiers: [
        {
          issuer: "bookhive.buzz",
          value: "bk_alpha",
          url: expect.stringContaining("/books/bk_alpha"),
        },
        { issuer: "goodreads.com", value: "123", url: "https://www.goodreads.com/book/show/123" },
        { issuer: "isbn13", value: "9780441172719" },
      ],
      contributors: [
        { displayName: "Ada Marsh", role: "A01" },
        { displayName: "Jules Pike", role: "A01" },
        { displayName: "Mara Vale", role: "A01" },
      ],
      coverUrl: expect.stringContaining("/images/books/bk_alpha"),
      createdAt,
      description: "An illustrated guide to the night sky.",
      language: "en",
      format: "physical",
      series: { name: "Sky Guides", position: "1.5" },
      pages: 321,
      publisher: { name: "North Press" },
      publishedDate: "2001",
    });
    const second = await results("resolveEditions", { identifiers, offset: 1, limit: 1 });
    expect(second.items.map(({ identifiers }) => identifiers[0]?.value)).toEqual(["bk_beta"]);
    expect(second.hasMore).toBe(false);
    expect(
      await results("resolveEditions", {
        identifiers: [
          { issuer: "isbn13", value: "978-0441172719" },
          { issuer: "isbn13", value: "0441172717" },
          { issuer: "Goodreads.com", value: "123" },
          { issuer: "bookhive.buzz", value: "bk_alpha " },
        ],
      }),
    ).toEqual({ items: [], hasMore: false });
  });

  it("preserves a series display label and tolerates invalid historical metadata", async () => {
    await database.db
      .updateTable("hive_book")
      .set({
        language: "Unrecognized language",
        series: JSON.stringify({ title: "Sky Guides", position: "Vol. VI" }),
      })
      .where("id", "=", "bk_beta")
      .execute();
    await database.db
      .updateTable("hive_book")
      .set({ series: "{invalid", meta: JSON.stringify({ language: "pt-BR", format: "Audiobook" }) })
      .where("id", "=", "bk_gamma")
      .execute();

    const { items } = await results("searchEditions", { author: "Robin Stone" });
    expect(items[0]?.series).toEqual({ name: "Sky Guides", display: "Vol. VI" });
    expect(items[0]?.language).toBeUndefined();
    expect(items[1]).toMatchObject({ language: "pt-BR", format: "audio" });
    expect(items[1]?.series).toBeUndefined();
  });

  it("searches indexed text and identifier hints together before paginating", async () => {
    const matches = async (body: object) =>
      (await results("searchEditions", body)).items.map(({ identifiers }) => identifiers[0]?.value);
    expect(
      await matches({
        title: "star maps",
        author: "ada",
        identifiers: [
          { issuer: "bookhive.buzz", value: "bk_gamma" },
          { issuer: "goodreads.com", value: "123" },
        ],
      }),
    ).toEqual(["bk_alpha", "bk_gamma"]);
    expect(await matches({ title: "revised edi" })).toEqual(["bk_alpha"]);
    expect(await matches({ author: "robin" })).toEqual(["bk_beta", "bk_gamma"]);
    expect(await matches({ q: "star maps", limit: 1, offset: 1 })).toEqual(["bk_beta"]);
    expect(await matches({ q: "0-441-17271-7" })).toEqual(["bk_alpha", "bk_beta"]);
    expect(await matches({ identifiers: [{ issuer: "goodreads.com", value: "124" }] })).toEqual([
      "bk_beta",
    ]);
  });

  it("round-trips an ISBN-13 stored only in the isbn column", async () => {
    const identifier = { issuer: "isbn13", value: "9791090636071" };
    await database.db
      .insertInto("book_id_map")
      .values({ hiveId: "bk_gamma", isbn: identifier.value, updatedAt: createdAt })
      .execute();

    for (const method of ["resolveEditions", "searchEditions"] as const) {
      const { items } = await results(method, { identifiers: [identifier] });
      expect(items.map(({ title }) => title)).toEqual(["Marsh Birds"]);
      expect(items[0]?.identifiers).toContainEqual(identifier);
      expect(
        await results(method, { identifiers: [{ ...identifier, value: "979-1090636071" }] }),
      ).toEqual({ items: [], hasMore: false });
    }

    const { items } = await results("searchEditions", { q: "979-1090636071" });
    expect(items.map(({ title }) => title)).toEqual(["Marsh Birds"]);
  });

  it("validates request bodies and pagination", async () => {
    for (const body of [{}, { q: " ", author: "\t" }]) {
      const response = await request("searchEditions", body);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "InvalidQuery" });
    }
    expect((await request("resolveEditions", { identifiers: [] })).status).toBe(400);
    expect((await request("searchEditions", { q: "star", limit: 101 })).status).toBe(400);
    expect((await request("searchEditions", { q: "star", offset: -1 })).status).toBe(400);
    expect(
      (
        await request("resolveEditions", {
          identifiers: [{ issuer: "goodreads.com", value: "123" }],
          offset: -1,
        })
      ).status,
    ).toBe(400);
  });
});
