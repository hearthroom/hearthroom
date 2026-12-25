import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import worker from "../src/index";
import { bearer, gamesGate, makeMember, makeReviewer, restoreUpstream, whoAmI } from "./helpers";

// 封鎖以 GitHub 的倉庫固定編號比對，單一提交以提交編號比對。
const member = 4861, reviewer = 4862, key = "test-only-source-identity";
const commit = "a".repeat(40), copied = "d".repeat(40);
const title = { "zh-Hant": "組件", en: "Tools" };
/** 名字 → 固定編號；`moved` 裡的名字會回「已搬家」。 */
const repositories = new Map<string, number>();
const moved = new Map<string, number>();
let down = false;
let head = commit;

beforeEach(async () => {
  gamesGate("on");
  repositories.clear(); moved.clear(); down = false; head = commit;
  await makeMember(member);
  await makeReviewer(reviewer);
  vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
    const url = new URL(String(input));
    if (down) return new Response(null, { status: 502 });
    const [, owner, repo] = url.host === "api.github.com" ? url.pathname.split("/").slice(1) : ["", ...url.pathname.split("/").slice(1)];
    const name = `${owner}/${repo}`;
    if (url.host === "api.github.com") {
      if (moved.has(name)) return new Response(null, { status: 301, headers: { Location: `https://api.github.com/repositories/${moved.get(name)}` } });
      if (!repositories.has(name)) return new Response(null, { status: 404 });
      return Response.json(url.pathname.split("/").length === 4 ? { id: repositories.get(name), private: false, default_branch: "main" } : { sha: head });
    }
    if (url.pathname.endsWith("/hearthroom-source.json")) return Response.json({ protocol: 1, name: repo, owner, title,
      contact: `https://github.com/${name}/issues`, license: "MIT", components: ["components/doors"] });
    if (url.pathname.endsWith("/hearthroom-index.json")) return Response.json({ protocol: 1, components: [{ id: `${repo}/doors`,
      version: "1.0.0", kind: "template", engine: "none", rating: "G", title, summary: title, license: "MIT", dir: "components/doors" }] });
    return new Response(null, { status: 404 });
  });
});
afterEach(() => { vi.restoreAllMocks(); restoreUpstream(); });

async function api(path: string, input?: unknown, user?: number) {
  whoAmI(user ?? null);
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request("https://sukisuki.ai" + path, { method: input === undefined ? "GET" : "POST",
    headers: { ...(user ? bearer(String(user)) : { "X-Hosting-Key": key }), "Content-Type": "application/json" },
    ...(input === undefined ? {} : { body: JSON.stringify(input) }) }), { ...env, HOSTING_SERVICE_KEY: key }, ctx);
  await waitOnExecutionContext(ctx);
  return { status: response.status, data: await response.json<any>().catch(() => null) };
}
const add = (name: string) => api("/v1/me/component-sources", { repo: `github:${name}` }, member);
const check = async (name: string, sha = commit, repoId?: unknown) =>
  api("/internal/components/check-blocks", { sources: [{ source: `github:${name}`, commit: sha, ...(repoId === undefined ? {} : { repoId }) }] });
const change = (action: "block" | "unblock", name: string, generation = "0", sha?: string, repoId?: unknown) =>
  api("/v1/review/relay-blocks", { action, source: `github:${name}`, generation, reason: "fixture", ...(sha ? { commit: sha } : {}), ...(repoId === undefined ? {} : { repoId }) }, reviewer);

it("keeps a source blocked under the name it takes later", async () => {
  repositories.set("ann/before", 71);
  expect((await change("block", "ann/before")).data).toMatchObject({ blocked: true, identified: true });
  moved.set("ann/before", 71);
  repositories.set("ann/after", 71);
  expect(await add("ann/after")).toMatchObject({ status: 403, data: { error: "source_blocked" } });
  expect((await check("ann/after", commit, 71)).data).toEqual({ blocked: true });
});

it("blocks names already seen for the same repository, and lifts them together", async () => {
  repositories.set("bob/old", 72);
  expect((await add("bob/old")).status).toBe(201);
  repositories.delete("bob/old"); moved.set("bob/old", 72);
  repositories.set("bob/new", 72);
  const { data } = await change("block", "bob/new");
  expect((await check("bob/old")).data).toEqual({ blocked: true });
  expect((await api("/v1/me/component-sources", undefined, member)).data.items).toMatchObject([{ repo: "old", status: "blocked" }]);
  expect((await api("/v1/review/relay-blocks?source=github:bob/old", undefined, reviewer)).data)
    .toMatchObject({ blocked: false, blockedBy: ["bob/new"] });
  expect((await change("unblock", "bob/new", data.generation)).status).toBe(200);
  expect((await check("bob/old")).data).toEqual({ blocked: false });
});

it("reads the repository behind a name that has already moved", async () => {
  moved.set("cat/first", 73);
  repositories.set("cat/second", 73);
  expect((await change("block", "cat/first")).data).toMatchObject({ identified: true });
  expect((await add("cat/second")).status).toBe(403);
});

it("blocks one commit wherever it is hosted, and nothing else", async () => {
  repositories.set("dan/one", 74); repositories.set("eve/copy", 75); repositories.set("hal/shelf", 77);
  expect((await add("hal/shelf")).status).toBe(201);
  await change("block", "dan/one", "0", copied);
  head = copied;
  // CLI 安裝前用這份清單核對提交，所以每個來源都要拿到全部被封的提交。
  const { items } = (await api("/v1/me/component-sources", undefined, member)).data;
  expect(items.find((item: { repo: string }) => item.repo === "shelf")).toMatchObject({ status: "ok", blockedCommits: [copied] });
  expect((await check("eve/copy", copied)).data).toEqual({ blocked: true });
  expect((await api(`/v1/review/relay-blocks?source=github:eve/copy&commit=${copied}`, undefined, reviewer)).data)
    .toMatchObject({ blocked: false, blockedBy: ["dan/one"] });
  expect((await check("dan/one", "b".repeat(40))).data).toEqual({ blocked: false });
  expect((await add("eve/copy")).status).toBe(403);
});

it("does not touch other repositories, and still blocks by name when GitHub is unavailable", async () => {
  repositories.set("fay/kept", 76);
  down = true;
  expect((await change("block", "gil/gone")).data).toMatchObject({ blocked: true, identified: false });
  down = false;
  expect((await check("gil/gone")).data).toEqual({ blocked: true });
  expect((await check("fay/kept", commit, 76)).data).toEqual({ blocked: false });
  expect((await add("fay/kept")).status).toBe(201);
  for (const bad of ["76", 0, -1, 1.5]) expect((await check("fay/kept", commit, bad)).status).toBe(400);
});

it("links names learned while signing, and names given by the reviewer", async () => {
  expect((await check("ivy/old", commit, 78)).data).toEqual({ blocked: false });
  repositories.set("ivy/new", 78);
  await change("block", "ivy/new");
  expect((await check("ivy/old")).data).toEqual({ blocked: true });

  down = true;
  expect((await check("jon/old", commit, 79)).data).toEqual({ blocked: false });
  expect((await change("block", "jon/new", "0", undefined, "79")).status).toBe(400);
  expect((await change("block", "jon/new", "0", undefined, 79)).data).toMatchObject({ identified: true });
  expect((await check("jon/old")).data).toEqual({ blocked: true });
});

it("completes a block made without an identity as soon as the identity is known", async () => {
  down = true;
  expect((await check("kim/old", commit, 80)).data).toEqual({ blocked: false });
  expect((await change("block", "kim/new")).data).toMatchObject({ identified: false });
  expect((await check("kim/old")).data).toEqual({ blocked: false });
  expect((await check("kim/new", commit, 80)).data).toEqual({ blocked: true });
  expect((await check("kim/old")).data).toEqual({ blocked: true });
});
