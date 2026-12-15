import { expect, test } from "bun:test";
import { Hono } from "hono";
import { jsxRenderer } from "hono/jsx-renderer";
import { timing } from "hono/timing";
import type { SessionClient } from "../auth/client";
import type { AppEnv } from "../context";
import type { HiveId } from "../types";
import { createTestDb, testContext } from "../test/db";
import shelves from "../routes/shelves";
import { createXrpcRouter, type XrpcContext } from "../xrpc/router";
import { addBookToList } from "./lists";

const did = "did:plc:shelfcreaterace";
const listUri = `at://${did}/social.popfeed.feed.list/synthetic`;
const hiveId = "bk_syntheticrace" as HiveId;
const now = "2026-12-15T00:00:00.000Z";
const modes = [
  "none",
  "same",
  "newer",
  "wrong-owner",
  "wrong-list",
  "wrong-uri",
  "rejected",
] as const;

for (const transport of ["core", "form", "book-form", "xrpc"] as const) {
  for (const mode of modes) {
    test(`shelf create ${transport}: ${mode}`, async () => {
      const { db, close } = await createTestDb();
      try {
        await db
          .insertInto("book_list")
          .values({
            uri: listUri,
            cid: "list-cid",
            userDid: did,
            name: "Synthetic",
            ordered: 0,
            createdAt: now,
            indexedAt: now,
          })
          .execute();
        await db
          .insertInto("hive_book")
          .values({
            id: hiveId,
            title: "Synthetic book",
            authors: "Synthetic author",
            source: "goodreads",
            rating: 4000,
            enrichAttempts: 0,
            createdAt: now,
            updatedAt: now,
            thumbnail: "",
          })
          .execute();
        let posts = 0;
        let itemUri = "";
        let echoJson: string | undefined;
        const agent = {
          did,
          post: async (
            _method: string,
            args: {
              input: {
                writes: Array<{
                  rkey: string;
                  value: {
                    addedAt: string;
                    identifiers: Record<string, string>;
                  };
                }>;
              };
            },
          ) => {
            posts++;
            const write = args.input.writes[0]!;
            itemUri = `at://${did}/social.popfeed.feed.listItem/${write.rkey}`;
            if (mode === "rejected") return { ok: false };
            if (["same", "newer", "wrong-owner", "wrong-list"].includes(mode)) {
              await db
                .insertInto("book_list_item")
                .values({
                  uri: itemUri,
                  cid: mode === "newer" ? "newer-cid" : "create-cid",
                  userDid: mode === "wrong-owner" ? "did:plc:other" : did,
                  listUri: mode === "wrong-list" ? `${listUri}-other` : listUri,
                  hiveId,
                  addedAt: write.value.addedAt,
                  indexedAt: now,
                  identifiers: JSON.stringify(write.value.identifiers),
                  description: mode === "newer" ? "Newer canonical edit" : null,
                  embeddedTitle: "Canonical embedded title",
                })
                .execute();
              echoJson = JSON.stringify(
                await db
                  .selectFrom("book_list_item")
                  .selectAll()
                  .where("uri", "=", itemUri)
                  .executeTakeFirst(),
              );
            }
            return {
              ok: true,
              data: {
                results: [
                  {
                    $type: "com.atproto.repo.applyWrites#createResult",
                    uri: mode === "wrong-uri" ? `${itemUri}-unexpected` : itemUri,
                    cid: "create-cid",
                  },
                ],
              },
            };
          },
        } as unknown as SessionClient;
        const succeeds = ["none", "same", "newer"].includes(mode);
        if (transport === "core") {
          const result = await addBookToList({ db, agent, listUri, hiveId });
          expect(result.ok).toBe(succeeds);
          if (result.ok) expect(result).toEqual({ ok: true, uri: itemUri, cid: "create-cid" });
          else expect(result.reason).toBe("pds_write_failed");
        } else {
          const app = new Hono<AppEnv>();
          app.use(timing());
          app.use(jsxRenderer());
          const ctx = testContext({ db, getSessionAgent: async () => agent });
          app.use("*", async (c, next) => {
            c.set("ctx", ctx);
            await next();
          });
          if (transport === "xrpc") {
            createXrpcRouter<XrpcContext>(
              app as never,
              {
                searchBooks: async () => [],
                ensureBookIdentifiersCurrent: async () => {},
                getProfile: async () => null,
              } as never,
            );
            const response = await app.request("/xrpc/buzz.bookhive.addToList", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ listUri, hiveId }),
            });
            expect(response.status).toBe(succeeds ? 200 : 502);
            if (succeeds)
              expect(await response.json()).toMatchObject({
                ok: true,
                uri: itemUri,
                cid: "create-cid",
              });
          } else {
            app.route("/shelves", shelves);
            const response = await app.request(
              transport === "form" ? `/shelves/${did}/synthetic/add` : "/shelves/add",
              {
                method: "POST",
                headers: { "Content-Type": "application/x-www-form-urlencoded" },
                body: new URLSearchParams({ hiveId, shelfPath: `${did}/synthetic` }),
              },
            );
            expect(response.status).toBe(succeeds ? 302 : 502);
          }
        }
        expect(posts).toBe(1); // No blind retry after a confirmed or uncertain write.
        const rows = await db.selectFrom("book_list_item").selectAll().execute();
        expect(rows).toHaveLength(["wrong-uri", "rejected"].includes(mode) ? 0 : 1);
        if (echoJson) expect(JSON.stringify(rows[0])).toBe(echoJson); // Preserve every mirrored field.
        if (mode === "none")
          expect(rows[0]).toMatchObject({
            uri: itemUri,
            cid: "create-cid",
            userDid: did,
            listUri,
            hiveId,
          });
      } finally {
        await close();
      }
    });
  }
}
