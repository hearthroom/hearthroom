import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { isComponentManifest, projectComponentIndex, type SourceManifest } from "../src/game-contract";
import { bearer, makeMember, restoreUpstream, whoAmI, gamesGate } from "./helpers";

const text = { "zh-Hant": "觸控與鍵鼠輸入", en: "Touch and keyboard controls" };
const summary = { "zh-Hant": "一套動作表驅動虛擬搖桿與改鍵。", en: "Action map for touch joysticks and key bindings." };
const file = new TextEncoder().encode("export const x = 1;\n");
const art = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const commit = "e".repeat(40);
const hash = "a".repeat(64);
const origin = "https://sukisuki.ai";
const official = "github:hearthroom/components";
const indexKey = "fixture-keywords-official-key";

const source = (dirs: string[]): SourceManifest => ({
  protocol: 1, name: "official", title: text, owner: "hearthroom",
  contact: "https://github.com/hearthroom/components/issues", license: "MIT", components: dirs,
});

const baseManifest = {
  id: "official/virtual-input", version: "1.0.0", kind: "ui", engine: "none", rating: "G",
  authors: ["hearthroom"], title: text, summary, cover: "cover.png", entry: "index.mjs",
  requires: { protocol: 2, capabilities: [], components: {} },
  files: [{ path: "index.mjs", bytes: file.byteLength, sha256: hash }],
  provides: { commands: [], events: [], contexts: [], tools: [], variables: null },
  saveVersion: 1, agentGuide: "AGENTS.md",
};

const baseIndexEntry = {
  id: "official/virtual-input", version: "1.0.0", kind: "ui", engine: "none", rating: "G",
  title: text, summary, license: "MIT", dir: "components/virtual-input",
};

describe("component keywords contract", () => {
  it("accepts optional bounded keywords on manifests and source indexes", () => {
    expect(isComponentManifest({ ...baseManifest, keywords: ["手機搖桿", "搖桿", "joystick"] })).toBe(true);
    expect(isComponentManifest({ ...baseManifest, keywords: [] })).toBe(true);
    expect(isComponentManifest({ ...baseManifest, keywords: [""] })).toBe(false);
    expect(isComponentManifest({ ...baseManifest, keywords: ["a".repeat(41)] })).toBe(false);
    expect(isComponentManifest({ ...baseManifest, keywords: ["bad\nline"] })).toBe(false);
    expect(isComponentManifest({ ...baseManifest, keywords: ["dup", "dup"] })).toBe(false);
    expect(isComponentManifest({ ...baseManifest, keywords: Array.from({ length: 21 }, (_, i) => `k${i}`) })).toBe(false);

    const projected = projectComponentIndex(
      { protocol: 1, components: [{ ...baseIndexEntry, keywords: ["手機搖桿", "joystick"] }] },
      source(["components/virtual-input"]),
    );
    expect(projected).toHaveLength(1);
    expect(projected?.[0]?.keywords).toEqual(["手機搖桿", "joystick"]);

    expect(projectComponentIndex(
      { protocol: 1, components: [{ ...baseIndexEntry, keywords: ["dup", "dup"] }] },
      source(["components/virtual-input"]),
    )).toBeNull();
  });
});

async function api(path: string, input?: unknown, user?: number, indexing = false) {
  whoAmI(user ?? null);
  const headers = new Headers(user ? bearer(String(user)) : {});
  if (input !== undefined) headers.set("Content-Type", "application/json");
  if (indexing) headers.set("X-Component-Index-Key", indexKey);
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request(origin + path, {
    method: input === undefined ? "GET" : "POST", headers, ...(input !== undefined ? { body: JSON.stringify(input) } : {}),
  }), { ...env, GAME_OFFICIAL_SOURCE: official, GAME_OFFICIAL_INDEX_KEY: indexKey, ANALYTICS_ENABLED: "false" }, ctx);
  const data: any = await response.json().catch(() => null);
  await waitOnExecutionContext(ctx);
  return { status: response.status, data };
}

beforeEach(() => { gamesGate("on"); });
afterEach(() => { vi.restoreAllMocks(); restoreUpstream(); });

it("indexes component keywords, returns them in catalog responses, and matches natural-language queries", async () => {
  const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", file))]
    .map(value => value.toString(16).padStart(2, "0")).join("");
  const keywords = ["手機搖桿", "搖桿", "觸控", "joystick", "swipe"];
  vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
    const url = new URL(String(input));
    if (url.host === "api.github.com") return Response.json({ sha: commit });
    if (url.host !== "raw.githubusercontent.com") throw new Error("unexpected fetch");
    if (url.pathname.endsWith("/hearthroom-source.json")) {
      return Response.json(source(["components/virtual-input"]));
    }
    if (url.pathname.endsWith("/hearthroom-index.json")) {
      return Response.json({ protocol: 1, components: [{ ...baseIndexEntry, keywords }] });
    }
    if (url.pathname.endsWith("/component.json")) {
      return Response.json({
        ...baseManifest, keywords,
        files: [{ path: "index.mjs", bytes: file.byteLength, sha256: sha }],
      });
    }
    if (url.pathname.endsWith("/index.mjs")) return new Response(file);
    if (url.pathname.endsWith("/cover.png")) return new Response(art);
    if (url.pathname.endsWith("/AGENTS.md")) return new Response("# Touch controls\n");
    return new Response(null, { status: 404 });
  });

  const reg = await api("/internal/components/index-official", {
    source: official, component: "virtual-input", version: "1.0.0", commit,
  }, undefined, true);
  expect(reg.status, JSON.stringify(reg.data)).toBe(201);

  const byPhrase = await api("/v1/components?q=" + encodeURIComponent("我想幫遊戲加手機搖桿"));
  expect(byPhrase.status).toBe(200);
  expect(byPhrase.data.items.map((item: { id: string }) => item.id)).toEqual(["official/virtual-input"]);
  expect(byPhrase.data.items[0].keywords).toEqual(keywords);

  const byMultiWord = await api("/v1/components?q=" + encodeURIComponent("mobile joystick"));
  expect(byMultiWord.status).toBe(200);
  expect(byMultiWord.data.items.map((item: { id: string }) => item.id)).toEqual(["official/virtual-input"]);

  const member = 4899;
  await makeMember(member);
  const detail = await api("/v1/components/official/virtual-input", undefined, member);
  expect(detail.status).toBe(200);
  expect(detail.data.keywords).toEqual(keywords);
});
