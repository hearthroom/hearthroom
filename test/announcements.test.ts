import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, expect, it } from "vitest";
import app from "../src/index";
import { bearer, makeMember, resetDb, restoreUpstream, testHandle, whoAmI } from "./helpers";

beforeEach(resetDb);
afterEach(restoreUpstream);
async function request(path: string, user?: number, body?: unknown) {
  if (user) whoAmI(user);
  const ctx = createExecutionContext();
  const response = await app.fetch(
    new Request("https://hearthroom.club" + path, {
      headers: { ...(user ? bearer() : {}), "Content-Type": "application/json" },
      method: body ? "POST" : "GET",
      body: body ? JSON.stringify(body) : undefined,
    }),
    env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return response;
}
const now = Date.now(),
  day = 86400000;
async function publish(
  id: string,
  audience = "everyone",
  starts = now - 1000,
  ends: number | null = null,
  popup = false,
  category = "news",
) {
  await env.DB.prepare(
    `INSERT INTO announcements(id,category,audience,starts_at,ends_at,popup,content,targets)
    VALUES(?,?,?,?,?,?,?,?)`,
  )
    .bind(
      id,
      category,
      audience,
      starts,
      ends,
      +popup,
      JSON.stringify({ en: { title: id }, ja: { title: "お知らせ" } }),
      audience === "list" ? JSON.stringify([testHandle(1)]) : null,
    )
    .run();
}
const list = "/v1/announcements?lang=en";
const read = "/v1/me/announcements/read";
type Item = { id: string; unread: boolean; popup: boolean; title: string };
const items = async (user?: number, path = list) => {
  const r = await request(path, user);
  expect(r.status).toBe(200);
  expect(r.headers.get("Cache-Control")).toContain("no-store");
  return (await r.json<{ items: Item[] }>()).items;
};
it("limits reads and writes to the current audience, period and language", async () => {
  await makeMember(1);
  await makeMember(2);
  await publish("public");
  await publish("member", "members");
  await publish("private", "list");
  await publish("old", "everyone", now - 15 * day);
  await publish("future", "everyone", now + day);
  await publish("expired", "everyone", now - day, now - 500);
  expect((await items()).map((i) => i.id)).toEqual(["public", "old"]);
  expect((await items(2)).map((i) => i.id)).toEqual(["public", "member", "old"]);
  const mine = await items(1);
  expect(mine.find((i) => i.id === "private")).toMatchObject({ unread: true });
  expect(JSON.stringify(mine)).not.toContain(testHandle(1));
  expect(JSON.stringify(mine)).not.toMatch(/targeted|audience|targets/);
  expect(JSON.stringify(mine)).not.toContain("お知らせ");
  expect(mine.at(-1)?.unread).toBe(false);
  expect((await request(read, undefined, { id: "public" })).status).toBe(401);
  expect((await request(read, 2, { id: "private" })).status).toBe(404);
  expect((await request(read, 2, { id: "absent" })).status).toBe(404);
  expect((await request(read, 1, { id: "private" })).status).toBe(200);
  expect((await items(1)).find((i) => i.id === "private")?.unread).toBe(false);
  expect(await (await request("/metrics")).text()).toMatch(
    /hearthroom_announcement_requests_total\{operation="read",outcome="success"\} [1-9]/,
  );
});
it("marks only one tab, demotes prior popups atomically and keeps summaries small", async () => {
  await makeMember(1);
  await makeMember(2);
  await publish("first", "everyone", now - day, null, true);
  await publish("second", "members", now - 500, null, true, "models");
  await publish("scheduled", "everyone", now + day, null, true);
  expect((await items(1)).filter((i) => i.popup).map((i) => i.id)).toEqual(["second"]);
  expect((await items()).some((i) => i.popup)).toBe(false);
  expect((await request(read, 1, { category: "models" })).status).toBe(200);
  const summary = await items(1, "/v1/announcements?summary=1");
  expect(JSON.stringify(summary)).not.toContain("title");
  expect(summary.filter((i) => i.unread).map((i) => i.id)).toEqual(["first"]);
  expect((await items(2)).filter((i) => i.unread)).toHaveLength(2);
});
it("rejects unknown recipients without disrupting the active popup and makes repeat reads safe", async () => {
  await publish("first", "everyone", now - day, null, true);
  await expect(publish("unknown", "list", now - 1000, null, true)).rejects.toThrow();
  expect((await items()).map((i) => [i.id, i.popup])).toEqual([["first", true]]);
  await makeMember(1);
  for (let i = 0; i < 2; i++) expect((await request(read, 1, { id: "first" })).status).toBe(200);
  expect((await request(read, 1, { category: "all" })).status).toBe(400);
  expect((await request(read, 1, { id: "first", category: "news" })).status).toBe(400);
});
