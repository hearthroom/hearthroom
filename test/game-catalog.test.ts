import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import worker from "../src/index";
import { upsertCard } from "../src/cards";
import { bearer, makeAgent, makeMember, makeReviewer, restoreUpstream, whoAmI, role, gamesGate } from "./helpers";

const origin = "https://sukisuki.ai";
const author = 4801;
const reviewer = 4802;
const agent = 4803;
const src = "github:fixture/catalog";
const officialSrc = "github:fixture/official-catalog";
const first = "a".repeat(40);
const second = "b".repeat(40);
const key = "test-only-game-hosting";
const officialKey = "fixture-index-official-key";
const communityKey = "fixture-index-community-key";
type Service = "hosting" | "official" | "community";
const file = new TextEncoder().encode("export { };");
const art = new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,0]);
const writeDataPoint = vi.fn<AnalyticsEngineDataset["writeDataPoint"]>();
let sha: string;

async function api(path: string, input?: unknown, user?: number, service?: Service) {
  whoAmI(user ?? null);
  const headers = new Headers(user ? bearer(String(user)) : {});
  if (input !== undefined) headers.set("Content-Type", "application/json");
  if (service === "hosting") headers.set("X-Hosting-Key", key);
  if (service === "official" || service === "community") headers.set("X-Component-Index-Key", service === "official" ? officialKey : communityKey);
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request(origin + path, {
    method: input === undefined ? "GET" : "POST", headers,
    ...(input !== undefined ? { body: JSON.stringify(input) } : {}),
  }), { ...env, HOSTING_SERVICE_KEY: key, GAME_COMMUNITY_SOURCE: src, GAME_OFFICIAL_SOURCE: officialSrc,
    GAME_OFFICIAL_INDEX_KEY: officialKey, GAME_COMMUNITY_INDEX_KEY: communityKey,
    GAME_RELAY_SECRET: "test-only-readme-media", ANALYTICS_ENABLED: "true", EVENTS: { writeDataPoint } }, ctx);
  const data: any = await response.json().catch(() => null);
  await waitOnExecutionContext(ctx);
  return { status: response.status, data, cacheControl: response.headers.get("Cache-Control") };
}

// 這個檔測遊戲功能本身：遊戲專區開給所有人（分組的閘門在 feature-gates.test.ts）
beforeEach(() => gamesGate("on"));
afterEach(() => { vi.restoreAllMocks(); restoreUpstream(); });

it("indexes approved community versions through the service, rejects legacy review routes, and respects relay moderation", async () => {
  await makeMember(author);
  await makeReviewer(reviewer);
  await makeAgent(agent);
  sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", file))]
    .map(value => value.toString(16).padStart(2, "0")).join("");
  let tag = first;
  let main = first;
  let license = "MIT";
  let rating = "G";
  let release = "1.0.0";
  let failReadme = false;
  let missingJapanese = false;
  let restLimited = false;
  let gitHead = "";
  let gitTag = "";
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
    const url = new URL(String(input));
    if (url.host === "github.com" && ["/fixture/official-catalog.git/info/refs", "/fixture/catalog.git/info/refs"].includes(url.pathname)) {
      const packet = (line: string) => (line.length + 4).toString(16).padStart(4, "0") + line;
      return new Response("001e# service=git-upload-pack\n0000" +
        packet(gitHead + " HEAD\0symref=HEAD:refs/heads/main\n") + packet(gitHead + " refs/heads/main\n") +
        packet(first + " refs/tags/demo@" + release + "\n") + packet(gitTag + " refs/tags/demo@" + release + "^{}\n") + "0000");
    }
    if (url.host === "api.github.com") {
      if (restLimited) return new Response(null, { status: 403, headers: { "X-RateLimit-Remaining": "0" } });
      if (["/repos/fixture/catalog", "/repos/fixture/official-catalog"].includes(url.pathname)) {
        return Response.json({ private: false, default_branch: "main" });
      }
      return Response.json({ sha: url.pathname.includes("heads") ? main : tag });
    }
    if (url.host !== "raw.githubusercontent.com") throw new Error("unexpected fetch");
    const name = url.pathname.startsWith("/fixture/official-catalog/") ? "official" : "community";
    if (url.pathname.endsWith("/hearthroom-source.json")) return Response.json({
      protocol: 1, name, owner: "hearthroom", license,
      title: { "zh-Hant": "組件示例", en: "Demo components" }, contact: "https://github.com/fixture/catalog/issues",
      components: ["components/demo"],
    });
    if (url.pathname.endsWith("/hearthroom-index.json")) return Response.json({ protocol: 1, components: [{
      id: `${name}/demo`, version: release, kind: "core", engine: "dom", rating,
      title: { "zh-Hant": "遊戲示例", en: "Demo game" }, summary: { "zh-Hant": "合成說明", en: "Synthetic description" },
      license, dir: "components/demo",
    }] });
    if (url.pathname.includes("/components/demo/README")) {
      if (missingJapanese && url.pathname.endsWith("/README.ja.md")) return new Response(null, { status: 404 });
      if (failReadme) return new Response(null, { status: 503 });
      if (url.pathname.endsWith("/README.md")) return new Response("Guide for " + release);
      if (url.pathname.endsWith("/README.ja.md")) return new Response("遊び方");
      if (url.pathname.endsWith("/README.ko.md")) return new Response("a".repeat(65_537));
      if (url.pathname.endsWith("/README.zh-Hans.md")) return new Response(new Uint8Array([0xff]));
      return new Response(null, { status: 404 });
    }
    if (url.pathname.endsWith("/README.ja.md") && url.pathname.includes("c".repeat(40))) return new Response("a".repeat(65_537));
    if (url.pathname.endsWith("/README.md")) return new Response(url.pathname.includes("c".repeat(40)) ? "Updated README only" : "Community README");
    if (url.pathname.endsWith("/component.json")) return Response.json({
      id: `${name}/demo`, version: release, kind: "core", engine: "dom", authors: ["Demo"], rating,
      title: { "zh-Hant": "遊戲示例", en: "Demo game" }, summary: { "zh-Hant": "合成說明", en: "Synthetic description" },
      cover: "cover.png", entry: "index.mjs", requires: { protocol: 2, capabilities: [], components: {} },
      files: [{ path: "index.mjs", bytes: file.byteLength, sha256: sha }],
      provides: { commands: [], events: [], contexts: [], tools: [], variables: null },
      saveVersion: 1, agentGuide: "AGENTS.md",
    });
    if (url.pathname.endsWith("/index.mjs")) return new Response(file);
    if (url.pathname.endsWith("/cover.png")) return new Response(art);
    if (url.pathname.endsWith("/AGENTS.md")) return new Response("Guide");
    return new Response(null, { status: 404 });
  });
  const payload = { source: src, component: "demo", version: release, commit: first };
  expect((await api("/v1/components/sources/register", payload, author)).status).toBe(404);
  for (const path of ["/v1/review/component-sources", "/v1/review/component-sources/retired"]) {
    expect(await api(path, undefined, reviewer)).toMatchObject({
      status: 404, cacheControl: "private, no-store", data: { error: "not_found" },
    });
  }
  expect((await api("/internal/components/index-community", payload, author)).status).toBe(401);
  expect(await api("/internal/components/index-community", payload, undefined, "hosting")).toMatchObject({
    status: 401, cacheControl: "private, no-store", data: { error: "unauthorized" },
  });
  expect((await api("/internal/components/index-community", payload, undefined, "official")).status).toBe(401);
  expect((await api("/internal/components/index-official", payload, undefined, "community")).status).toBe(401);
  const oversized = { ...payload, padding: "x".repeat(512 * 1024) };
  expect(await api("/internal/components/index-community", oversized, undefined, "hosting")).toMatchObject({
    status: 401, cacheControl: "private, no-store", data: { error: "unauthorized" },
  });
  expect(await api("/internal/components/index-community", oversized, undefined, "community")).toMatchObject({
    status: 413, cacheControl: "private, no-store", data: { error: "payload_too_large" },
  });
  expect((await api("/internal/components/index-community", { ...payload, source: "github:fixture/other" }, undefined, "community")).status).toBe(403);
  const registration = await api("/internal/components/index-community", payload, undefined, "community");
  expect(registration.status, JSON.stringify(registration.data)).toBe(201);
  expect(registration.data).toMatchObject({
    id: "community/demo", version: release, status: "approved", commit: first, readmeLanguages: ["default", "ja"],
  });
  const storedReadmes = await env.DB.prepare("SELECT lang FROM game_component_readmes WHERE review_id=? ORDER BY lang")
    .bind(registration.data.reviewId).all();
  expect(storedReadmes.results).toEqual([{ lang: "default" }, { lang: "ja" }]);
  const exclusions = writeDataPoint.mock.calls
    .map(([point]) => point?.blobs)
    .filter(blobs => blobs?.[0] === "game_component_readme_excluded");
  expect(exclusions).toHaveLength(2);
  expect(exclusions).toEqual(expect.arrayContaining([
    ["game_component_readme_excluded", "too_large", "community", "ko"],
    ["game_component_readme_excluded", "invalid_utf8", "community", "zh-Hans"],
  ]));
  const pending = await env.DB.prepare("SELECT manifest_sha AS manifestSha256 FROM game_component_versions WHERE review_id=?")
    .bind(registration.data.reviewId).first<{ manifestSha256: string }>();
  expect((await api("/v1/component-sources/community")).data).toMatchObject({ commit: first, readme: "Community README" });
  expect((await api("/v1/components?engine=dom")).data.items).toMatchObject([{ id: "community/demo", version: release, declaredUses: 0 }]);
  for (const [n, source, commit, manifestSha] of [
    [1, src, first, pending!.manifestSha256], [2, "github:fixture/other", first, pending!.manifestSha256],
    [3, src, second, pending!.manifestSha256], [4, src, first, "c".repeat(64)],
  ] as const) {
    const roleId = "catalog-using-" + n;
    await upsertCard(env.DB, role({ roleId, authorNumId: author }), n, { status: "approved" });
    const card = await env.DB.prepare("SELECT id FROM cards WHERE source_role_id=?").bind(roleId).first<number>("id");
    const version = "catalog-release-" + n;
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,card_id,state,created_at)
        VALUES (?,?,?,?,?,'arkolink',?,'approved',?)`).bind(version, "work-"+n,"fixture-author","op-"+n,roleId,card,n),
      env.DB.prepare("UPDATE cards SET approved_version_id=? WHERE id=?").bind(version,card),
      env.DB.prepare("UPDATE cards SET is_game=1,game_engine='dom' WHERE id=?").bind(card),
      env.DB.prepare(`INSERT INTO card_component_declarations(version_id,id,component_version,source,commit_sha,manifest_sha)
        VALUES(?,'community/demo','1.0.0',?,?,?)`).bind(version,source,commit,manifestSha),
    ]);
  }
  expect((await api("/v1/components?source=official")).data.items).toEqual([]);
  expect((await api("/v1/components?engine=dom&source=community")).data.items)
    .toMatchObject([{ id: "community/demo", version: "1.0.0", declaredUses: 1 }]);
  expect((await api("/v1/components/community/demo")).data).toMatchObject({
    id: "community/demo", manifest: { engine: "dom" }, versions: [{ version: "1.0.0" }], declaredUses: 1,
    readme: "Guide for 1.0.0", readmeLang: "default",
    readmeBase: { owner: "fixture", repo: "catalog", commit: first, dir: "components/demo",
      media: expect.stringMatching(new RegExp(`^/v1/readme-media/fixture/catalog/${first}/[A-Za-z0-9_-]{43}/$`)) },
  });
  expect((await api("/v1/components/community/demo?lang=ja")).data)
    .toMatchObject({ readme: "遊び方", readmeLang: "ja", summary: "Synthetic description" });
  for (const lang of ["ko", "zh-Hans"]) {
    expect((await api("/v1/components/community/demo?lang=" + lang)).data)
      .toMatchObject({ readme: "Guide for 1.0.0", readmeLang: "default" });
  }
  expect((await api("/v1/components")).data.items[0]).not.toHaveProperty("readme");
  tag = second;
  expect((await api("/internal/components/index-community", { ...payload, commit: second }, undefined, "community")).status).toBe(409);
  release = "1.1.0";
  failReadme = true;
  expect((await api("/internal/components/index-community", { ...payload, version: release, commit: second }, undefined, "community")).status).toBe(503);
  expect((await api("/v1/components")).data.items).toMatchObject([{ version: "1.0.0" }]);
  failReadme = false;
  expect((await api("/internal/components/index-community", { ...payload, version: release, commit: second }, undefined, "community")).status).toBe(201);
  expect((await api("/v1/components")).data.items).toMatchObject([{ version: "1.1.0" }]);
  expect((await api("/v1/components/community/demo?version=1.0.0")).data)
    .toMatchObject({ readme: "Guide for 1.0.0", readmeBase: { commit: first } });
  expect((await api("/v1/components/community/demo")).data)
    .toMatchObject({ readme: "Guide for 1.1.0", readmeBase: { commit: second } });
  const refresh = "/internal/components/index-source/community";
  main = "c".repeat(40);
  expect((await api(refresh, { source: src, commit: main }, author)).status).toBe(401);
  expect((await api(refresh, { source: src, commit: main }, undefined, "hosting")).status).toBe(401);
  expect((await api(refresh, { source: src, commit: main }, undefined, "official")).status).toBe(401);
  expect((await api("/internal/components/index-source/official", { source: src, commit: main }, undefined, "community")).status).toBe(401);
  expect((await api(refresh, { source: src, commit: first }, undefined, "community")).status).toBe(409);
  expect((await api(refresh, { source: src, commit: main }, undefined, "community")).status).toBe(200);
  expect((await api("/v1/component-sources/community")).data).toMatchObject({ commit: main, readme: "Updated README only" });
  expect((await api("/v1/component-sources/community?lang=ja")).data).toMatchObject({ commit: main, readme: null });
  expect((await api("/v1/components")).data.items).toMatchObject([{ version: "1.1.0" }]);
  license = "GPL-3.0-only";
  release = "1.2.0";
  tag = "d".repeat(40);
  expect((await api("/internal/components/index-community", { ...payload, version: release, commit: tag }, undefined, "community")).status).toBe(422);
  const checks = { sources: [{ source: src, commit: first }] };
  expect((await api("/internal/components/check-blocks", checks)).status).toBe(401);
  expect((await api("/internal/components/check-blocks", checks, undefined, "community")).status).toBe(401);
  expect((await api("/internal/components/check-blocks", checks, undefined, "official")).status).toBe(401);
  expect((await api("/internal/components/check-blocks", checks, undefined, "hosting")).data).toEqual({ blocked: false });
  expect((await api("/v1/review/relay-blocks", { action: "block", source: src, commit: first, generation: "0", reason: "fixture" }, agent)).status).toBe(403);
  expect((await api("/v1/review/relay-blocks", { action: "block", source: src, commit: first, generation: "0", reason: "fixture" }, reviewer)).status).toBe(200);
  expect((await api("/internal/components/check-blocks", checks, undefined, "hosting")).data).toEqual({ blocked: true });
  expect((await api("/v1/components")).data.items).toMatchObject([{ version: "1.1.0" }]);
  expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE subject_kind IN ('game_source','game_relay_block')")
    .first<number>("count")).toBe(1);
  license = "MIT";
  rating = "R";
  release = "1.3.0";
  tag = "e".repeat(40);
  expect((await api("/internal/components/index-community", { ...payload, version: release, commit: tag }, undefined, "community")).status).toBe(201);
  expect((await api(`/v1/components/community/demo?version=${release}`)).status).toBe(404);
  await env.DB.prepare("UPDATE members SET country_region='TW',show_nsfw=1,age_verified_at=1,adult_consent_version=1 WHERE id=?")
    .bind(`member-${author}`).run();
  expect((await api(`/v1/components/community/demo?version=${release}&nsfw=1`, undefined, author)).data).toMatchObject({ rating: "R" });
  rating = "G";
  main = tag;
  expect((await api("/internal/components/index-source/official", { source: officialSrc, commit: main }, undefined, "official")).status).toBe(200);
  const official = { ...payload, source: officialSrc, version: release, commit: tag, expectedReadmes: ["default", "ja"] };
  missingJapanese = true;
  expect((await api("/internal/components/index-official", official, undefined, "official")).status).toBe(503);
  expect((await api("/v1/components/official/demo?lang=ja")).status).toBe(404);
  missingJapanese = false;
  for (const status of [201, 200]) {
    expect(await api("/internal/components/index-official", official, undefined, "official")).toMatchObject({
      status, data: { id: "official/demo", version: release, status: "approved", commit: tag, readmeLanguages: ["default", "ja"] },
    });
  }
  expect((await api("/v1/components/official/demo?lang=ja")).data)
    .toMatchObject({ version: release, commit: tag, readmeLang: "ja", readme: "遊び方" });
  restLimited = true;
  gitHead = gitTag = tag;
  const sourcePayload = { source: officialSrc, commit: main };
  expect((await api("/internal/components/index-source/official", sourcePayload, undefined, "official")).status).toBe(200);
  expect((await api("/internal/components/index-official", official, undefined, "official")).status).toBe(200);
  gitHead = gitTag = second;
  expect((await api("/internal/components/index-source/official", sourcePayload, undefined, "official")).status).toBe(409);
  expect((await api("/internal/components/index-official", official, undefined, "official")).status).toBe(422);
  gitTag = "";
  expect((await api("/internal/components/index-official", official, undefined, "official")).status).toBe(503);

  // Community source shares the same expectedReadmes guard, readback fields, and Git smart-HTTP fallback.
  restLimited = false;
  release = "1.4.0";
  const communityCommit = "f".repeat(40);
  tag = communityCommit;
  main = communityCommit;
  const communityRelease = { ...payload, version: release, commit: communityCommit, expectedReadmes: ["default", "ja"] };
  missingJapanese = true;
  expect((await api("/internal/components/index-community", communityRelease, undefined, "community")).status).toBe(503);
  expect((await api(`/v1/components/community/demo?version=${release}&lang=ja`)).status).toBe(404);
  missingJapanese = false;
  for (const status of [201, 200]) {
    expect(await api("/internal/components/index-community", communityRelease, undefined, "community")).toMatchObject({
      status, data: { id: "community/demo", version: release, status: "approved", commit: communityCommit, readmeLanguages: ["default", "ja"] },
    });
  }
  restLimited = true;
  gitHead = gitTag = communityCommit;
  const communitySourcePayload = { source: src, commit: main };
  expect((await api("/internal/components/index-source/community", communitySourcePayload, undefined, "community")).status).toBe(200);
  expect(await api("/internal/components/index-community", communityRelease, undefined, "community")).toMatchObject({
    status: 200, data: { id: "community/demo", version: release, status: "approved", commit: communityCommit, readmeLanguages: ["default", "ja"] },
  });
  gitHead = gitTag = second;
  expect((await api("/internal/components/index-source/community", communitySourcePayload, undefined, "community")).status).toBe(409);
  expect((await api("/internal/components/index-community", communityRelease, undefined, "community")).status).toBe(422);
  gitTag = "";
  expect((await api("/internal/components/index-community", communityRelease, undefined, "community")).status).toBe(503);
  expect(fetch.mock.calls.filter(([url]) => String(url).startsWith("https://github.com/fixture/catalog.git/")).length).toBeGreaterThan(0);
});
