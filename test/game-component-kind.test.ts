import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { isComponentManifest, projectComponentIndex, type SourceManifest } from "../src/game-contract";
import { bearer, makeMember, restoreUpstream, whoAmI, gamesGate } from "./helpers";

// 索引檔裡不認得的 kind 只略過那一筆（spec 2026-12-14-game-mode-design §1.2，PM 12/17）。
const text = { "zh-Hant": "組件", en: "Component" };
const entry = (name: string, kind: unknown, dir = `components/${name}`) =>
  ({ id: `demo/${name}`, version: "1.0.0", kind, engine: "dom", rating: "G", title: text, summary: text, license: "MIT", dir });
const source = (dirs: string[]): SourceManifest => ({ protocol: 1, name: "demo", title: text, owner: "demo",
  contact: "https://github.com/demo/demo/issues", license: "MIT", components: dirs });

describe("projectComponentIndex", () => {
  it("skips only the entry whose kind this version does not know, and reports it after the whole file passes", () => {
    const seen: string[] = [];
    const index = { protocol: 1, components: [entry("aa", "core"), entry("bb", "widget"), entry("cc", "ui")] };
    expect(projectComponentIndex(index, source(["components/aa", "components/bb", "components/cc"]), kind => seen.push(kind))
      ?.map(item => item.id)).toEqual(["demo/aa", "demo/cc"]);
    expect(seen).toEqual(["widget"]);
  });

  it("knows library: listed from the index, and its manifest needs an entry like core and ui", () => {
    const seen: string[] = [];
    expect(projectComponentIndex({ protocol: 1, components: [entry("aa", "library")] }, source(["components/aa"]),
      kind => seen.push(kind))?.map(item => item.kind)).toEqual(["library"]);
    expect(seen).toEqual([]);
    const manifest = { id: "demo/aa", version: "1.0.0", kind: "library", engine: "none", rating: "G", authors: ["Demo"],
      title: text, summary: text, cover: "cover.png", entry: "dist/index.mjs", requires: { protocol: 2, capabilities: [], components: {} },
      files: [{ path: "dist/index.mjs", bytes: 1, sha256: "a".repeat(64) }],
      provides: { commands: [], events: [], contexts: [], tools: [], variables: null }, saveVersion: 1, agentGuide: "AGENTS.md" };
    expect(isComponentManifest(manifest)).toBe(true);
    expect(isComponentManifest({ ...manifest, entry: undefined })).toBe(false);
    const needs = (...capabilities: string[]) => ({ ...manifest, requires: { ...manifest.requires, capabilities } });
    expect(isComponentManifest(needs("rooms"))).toBe(true);
    expect(isComponentManifest(needs("rooms", "saves"))).toBe(true);
    expect(isComponentManifest(needs("network"))).toBe(false);
  });

  it("still rejects the whole file for every other problem, including one on the skipped entry", () => {
    const dirs = ["components/aa", "components/bb"];
    const seen: string[] = [];
    const reject = (components: unknown[], list = dirs) =>
      expect(projectComponentIndex({ protocol: 1, components }, source(list), kind => seen.push(kind))).toBeNull();
    reject([entry("aa", "core"), { ...entry("bb", "widget"), engine: "unity" }]);
    reject([entry("aa", "core"), { ...entry("bb", "widget"), id: "demo/aa" }]);
    reject([entry("aa", "widget"), entry("bb", "core", "components/aa")]);
    reject([entry("aa", "core"), entry("bb", "widget", "components/elsewhere")]);
    reject([entry("aa", "core"), entry("bb", "widget")], ["components/aa"]);
    expect(projectComponentIndex({ protocol: 1, components: [entry("aa", "core"), entry("bb", "widget")] }, source(dirs))).toHaveLength(1);
    for (const kind of [undefined, 3, "", "Widget", "two words", "x".repeat(33)]) reject([entry("aa", "core"), entry("bb", kind)]);
    const { kind: _, ...missing } = entry("bb", "core");
    reject([entry("aa", "core"), missing]);
    expect(seen).toEqual([]);
  });
});

const origin = "https://sukisuki.ai";
const community = "github:fixture/kind-catalog";
const indexKey = "fixture-kind-community-key";
const writeDataPoint = vi.fn<AnalyticsEngineDataset["writeDataPoint"]>();
const file = new TextEncoder().encode("export { };");
const art = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const commit = "d".repeat(40);

async function api(path: string, input?: unknown, user?: number, indexing = false) {
  whoAmI(user ?? null);
  const headers = new Headers(user ? bearer(String(user)) : {});
  if (input !== undefined) headers.set("Content-Type", "application/json");
  if (indexing) headers.set("X-Component-Index-Key", indexKey);
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request(origin + path, {
    method: input === undefined ? "GET" : "POST", headers, ...(input !== undefined ? { body: JSON.stringify(input) } : {}),
  }), { ...env, GAME_COMMUNITY_SOURCE: community, GAME_COMMUNITY_INDEX_KEY: indexKey,
    ANALYTICS_ENABLED: "true", EVENTS: { writeDataPoint } }, ctx);
  const data: any = await response.json().catch(() => null);
  await waitOnExecutionContext(ctx);
  return { status: response.status, data };
}

const skipped = () => writeDataPoint.mock.calls.map(([point]) => point?.blobs)
  .filter(blobs => blobs?.[0] === "game_component_kind_skipped");

beforeEach(() => { gamesGate("on"); writeDataPoint.mockClear(); });
afterEach(() => { vi.restoreAllMocks(); restoreUpstream(); });

it("keeps registering and listing the rest of a source whose index has one kind the site does not know yet", async () => {
  const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", file))]
    .map(value => value.toString(16).padStart(2, "0")).join("");
  vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
    const url = new URL(String(input));
    if (url.host === "api.github.com") {
      if (["/repos/fixture/kind-catalog", "/repos/fixture/kind-other"].includes(url.pathname)) {
        return Response.json({ private: false, default_branch: "main" });
      }
      return Response.json({ sha: commit });
    }
    if (url.host !== "raw.githubusercontent.com") throw new Error("unexpected fetch");
    const name = url.pathname.startsWith("/fixture/kind-catalog/") ? "community" : "kind-other";
    if (url.pathname.endsWith("/hearthroom-source.json")) return Response.json({ protocol: 1, name, owner: "hearthroom",
      license: "MIT", title: text, contact: "https://github.com/fixture/kind-catalog/issues",
      components: ["components/known", "components/future"] });
    if (url.pathname.endsWith("/hearthroom-index.json")) return Response.json({ protocol: 1, components: [
      { ...entry("known", "core"), id: `${name}/known` }, { ...entry("future", "widget"), id: `${name}/future` }] });
    if (url.pathname.endsWith("/component.json")) {
      const future = url.pathname.includes("/components/future/");
      return Response.json({ id: `${name}/${future ? "future" : "known"}`, version: "1.0.0", kind: future ? "widget" : "core",
        engine: "dom", authors: ["Demo"], rating: "G", title: text, summary: text, cover: "cover.png", entry: "index.mjs",
        requires: { protocol: 2, capabilities: [], components: {} }, files: [{ path: "index.mjs", bytes: file.byteLength, sha256: sha }],
        provides: { commands: [], events: [], contexts: [], tools: [], variables: null }, saveVersion: 1, agentGuide: "AGENTS.md" });
    }
    if (url.pathname.endsWith("/index.mjs")) return new Response(file);
    if (url.pathname.endsWith("/cover.png")) return new Response(art);
    if (url.pathname.endsWith("/AGENTS.md")) return new Response("Guide");
    return new Response(null, { status: 404 });
  });

  const payload = { source: community, component: "known", version: "1.0.0", commit };
  const registration = await api("/internal/components/index-community", payload, undefined, true);
  expect(registration.status, JSON.stringify(registration.data)).toBe(201);
  expect(skipped()).toEqual([["game_component_kind_skipped", "community", "widget"]]);
  expect((await api("/internal/components/index-community", { ...payload, component: "future" }, undefined, true)).status).toBe(422);
  expect((await api("/internal/components/index-source/community", { source: community, commit }, undefined, true)).status).toBe(200);
  expect((await api("/v1/components?source=community")).data.items.map((item: { id: string }) => item.id)).toEqual(["community/known"]);
  expect((await api("/v1/components/community/future")).status).toBe(404);

  // 其他源：被略過的那筆不列出、詳情與安裝都拿不到。
  const member = 4871;
  await makeMember(member);
  const other = "/v1/me/component-sources/fixture/kind-other";
  writeDataPoint.mockClear();
  const preview = await api(other, undefined, member);
  expect(preview.status, JSON.stringify(preview.data)).toBe(200);
  expect(preview.data.components.map((item: { id: string }) => item.id)).toEqual(["kind-other/known"]);
  expect(skipped()).toEqual([["game_component_kind_skipped", "other", "widget"]]);
  expect((await api(other + "/components/future", undefined, member)).status).toBe(404);
  expect((await api("/v1/me/component-sources", { repo: "github:fixture/kind-other" }, member)).status).toBe(201);
  const listed = await api(other + "/components", undefined, member);
  expect(listed.status, JSON.stringify(listed.data)).toBe(200);
  expect(listed.data.items.map((item: { id: string }) => item.id))
    .toEqual(["kind-other/known"]);
  expect((await api(other + "/components?kind=widget", undefined, member)).status).toBe(400);
  expect((await api(other + "/components/future", undefined, member)).status).toBe(404);
});
