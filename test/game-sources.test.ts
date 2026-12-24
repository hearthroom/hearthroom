import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import worker from "../src/index";
import { useGitFetchBudget } from "../src/game-source-github";
import { bearer, makeMember, makeReviewer, restoreUpstream, whoAmI, gamesGate } from "./helpers";

// 這個檔測遊戲功能本身：遊戲專區開給所有人（分組的閘門在 feature-gates.test.ts）
beforeEach(() => gamesGate("on"));
afterEach(() => { vi.restoreAllMocks(); restoreUpstream(); });

it("protects source membership and resolves component previews from the same public GitHub snapshot", async () => {
  const alice = 4851, bob = 4852;
  const aliceId = await makeMember(alice);
  const bobId = await makeMember(bob);
  const reviewer = 4853;
  await makeReviewer(reviewer);
  const commit = "a".repeat(40);
  let tagHead = commit;
  const en = { "zh-Hant": "組件", en: "Tools" };
  const entry = { id: "demo-tools/doors", version: "1.0.0", kind: "template", engine: "none", rating: "G",
    title: en, summary: en, license: "MIT", dir: "components/doors" };
  const github = vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
    const url = new URL(String(input));
    if (url.host === "api.github.com") {
      if (url.pathname === "/repos/fixtures/game-tools") return Response.json({ private: false, default_branch: "main" });
      return Response.json({ sha: url.pathname.includes("tags") ? tagHead : commit });
    }
    expect(url.host).toBe("raw.githubusercontent.com");
    expect(url.pathname).toMatch(new RegExp(`^/fixtures/game-tools/${commit}/`));
    if (url.pathname.endsWith("/hearthroom-source.json")) return Response.json({ protocol: 1, name: "demo-tools",
      owner: "fixtures", title: en, contact: "https://github.com/fixtures/game-tools/issues", license: "MIT", components: [entry.dir] });
    if (url.pathname.endsWith("/hearthroom-index.json")) return Response.json({ protocol: 1, components: [entry] });
    if (url.pathname.endsWith("/component.json")) return Response.json({ id: entry.id, version: entry.version, kind: entry.kind,
      engine: entry.engine, rating: entry.rating, title: en, summary: en, cover: "cover.png", authors: ["Fixtures"],
      requires: { protocol: 2, capabilities: [], components: {} }, files: [{ path: "cover.png", bytes: 1, sha256: "b".repeat(64) }],
      provides: { commands: [], events: [], contexts: [], tools: [], variables: null }, agentGuide: "AGENTS.md", saveVersion: 1 });
    if (url.pathname.endsWith("/README.en.md")) return new Response("[Guide](./guide.md)\n![Cover](cover.png)");
    if (url.pathname.endsWith("/README.ko.md")) return new Response("a".repeat(65_537));
    if (url.pathname.endsWith("/README.ja.md")) return new Response(new Uint8Array([0xff]));
    if (url.pathname.endsWith("/README.md")) return new Response("預設說明\n![Cover](cover.png)");
    return new Response(null, { status: 404 });
  });
  const list = "/v1/me/component-sources";
  const source = list + "/fixtures/game-tools";
  const detail = source + "/components/doors?lang=en";
  const install = `${detail}&install=1&version=1.0.0&commit=${commit}`;
  const api = async (path: string, user?: number, method = "GET", value?: unknown) => {
    whoAmI(user ?? null);
    const ctx = createExecutionContext();
    const response = await worker.fetch(new Request("https://sukisuki.ai" + path, { method, headers: {
      ...(user ? bearer(String(user)) : {}), ...(value ? { "Content-Type": "application/json" } : {}),
    }, ...(value ? { body: JSON.stringify(value) } : {}) }), env, ctx);
    await waitOnExecutionContext(ctx);
    return response;
  };

  expect((await api(source)).status).toBe(401);
  expect(github).not.toHaveBeenCalled();
  const preview = await api(detail, alice);
  expect(preview.headers.get("Cache-Control")).toBe("private, no-store");
  const component = await preview.json<Record<string, unknown>>();
  expect(component).toMatchObject({ added: false, commit, sourceName: "Tools",
    readmeLang: "en", readmeBase: { owner: "fixtures", repo: "game-tools", commit, dir: "components/doors" } });
  expect(component.readme).not.toContain("![Cover]");
  for (const lang of ["ko", "ja"]) {
    const fallback = await api(source + "/components/doors?lang=" + lang, alice);
    expect(await fallback.json()).toMatchObject({ readmeLang: "default", readme: "預設說明\n&#33;[Cover](cover.png)" });
  }
  expect((await (await api(list, alice)).json())).toEqual({ items: [], max: 20 });
  expect((await api(install, alice)).status).toBe(403);
  expect((await api(list, alice, "POST", { repo: "https://sukisuki.ai/games/components/sources/gh/fixtures/game-tools" })).status).toBe(201);
  expect((await api(list, alice, "POST", { repo: "https://sukisuki.ai/components/sources/gh/fixtures/game-tools/" })).status).toBe(200);
  expect((await (await api(install, alice)).json())).toMatchObject({ added: true, id: entry.id, commit });
  // The CLI checks GitHub itself and asks the site only what its database knows.
  const beforeCheck = github.mock.calls.length;
  const check = async (user: number | undefined, sha = commit) => (await api(`${source}/install-check?commit=${sha}`, user)).json();
  expect((await api(`${source}/install-check?commit=${commit}`)).status).toBe(401);
  expect((await api(`${source}/install-check?commit=main`, alice)).status).toBe(400);
  expect(await check(alice)).toEqual({ added: true, blocked: false, allowAdult: false });
  expect(await check(bob)).toEqual({ added: false, blocked: false, allowAdult: false });
  await env.DB.prepare(`INSERT INTO game_relay_blocks(owner,repo,commit_sha,reason,created_at)
    VALUES('fixtures','game-tools',?,'fixture',1)`).bind("c".repeat(40)).run();
  expect(await check(alice, "c".repeat(40))).toMatchObject({ blocked: true });
  expect(await check(alice)).toMatchObject({ blocked: false });
  await env.DB.prepare("UPDATE members SET country_region='TW',show_nsfw=1,age_verified_at=1,adult_consent_version=1 WHERE id=?").bind(aliceId).run();
  expect(await check(alice)).toMatchObject({ allowAdult: true });
  expect(github).toHaveBeenCalledTimes(beforeCheck);
  await env.DB.prepare("UPDATE members SET show_nsfw=0 WHERE id=?").bind(aliceId).run();
  expect((await api(install, bob)).status).toBe(403);
  await env.DB.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<20)
    INSERT INTO member_game_component_sources(member_id,owner,repo,name,title,contact,added_at)
    SELECT ?,'fixtures','limit-'||i,'limit-'||i,'{}','',i FROM n`).bind(bobId).run();
  const capped = await api(list, bob, "POST", { repo: "github:fixtures/game-tools" });
  expect(capped.status).toBe(409);
  expect(await capped.json()).toEqual({ error: "source_limit" });
  expect((await api(source, bob, "DELETE")).status).toBe(204);
  expect((await (await api(list, alice)).json())).toMatchObject({ items: [{ name: "demo-tools", status: "ok" }] });
  await env.DB.prepare("UPDATE member_game_component_sources SET name='old-tools' WHERE member_id=?").bind(aliceId).run();
  expect(await (await api(detail, alice)).json()).toEqual({ error: "source_changed" });
  await env.DB.prepare("UPDATE member_game_component_sources SET name='demo-tools' WHERE member_id=?").bind(aliceId).run();
  const report = { component: entry.id, source: "github:fixtures/game-tools", version: entry.version, reason: "copyright" };
  expect((await api("/v1/component-reports", alice, "POST", { ...report, reason: "license" })).status).toBe(400);
  expect((await api("/v1/component-reports", alice, "POST", report)).status).toBe(201);
  expect((await api("/v1/component-reports", alice, "POST", report)).status).toBe(200);
  expect((await api("/v1/review/component-reports", bob)).status).toBe(403);
  expect(await (await api("/v1/review/component-reports", reviewer)).json()).toMatchObject({ items: [report] });
  // One install is one request per component. Ten a minute covers a card with its dependencies.
  for (const operation of ["source_install", "component_report"]) {
    const bucket = Math.floor(Date.now() / (operation === "source_install" ? 60_000 : 3_600_000));
    await env.DB.prepare("UPDATE game_action_limits SET bucket=?,count=10 WHERE operation=? AND subject=?").bind(bucket, operation, aliceId).run();
  }
  const beforeInstall = github.mock.calls.length;
  const tooMany = await api(install, alice);
  expect(tooMany.status).toBe(429);
  expect(tooMany.headers.get("Retry-After")).toBe("60");
  expect(github).toHaveBeenCalledTimes(beforeInstall);
  expect((await api("/v1/component-reports", alice, "POST", report)).status).toBe(429);
  await env.DB.prepare("DELETE FROM game_action_limits WHERE operation='source_install'").run();
  tagHead = "b".repeat(40);
  expect(await (await api(install, alice)).json()).toEqual({ error: "tag_commit_mismatch" });

  const hour = Math.floor(Date.now() / 3_600_000);
  await env.DB.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<30)
    INSERT INTO game_source_previews(member_id,hour,owner,repo) SELECT ?,?,'fixtures','seen-'||i FROM n`).bind(bobId, hour).run();
  const beforeLimit = github.mock.calls.length;
  expect(await (await api(source, bob)).json()).toEqual({ error: "preview_limit" });
  expect(github).toHaveBeenCalledTimes(beforeLimit);
  expect((await api(source, alice)).status).toBe(200);

  await env.DB.prepare(`INSERT INTO game_relay_blocks(owner,repo,commit_sha,reason,created_at)
    VALUES('fixtures','game-tools','','fixture',?)`).bind(Date.now()).run();
  const beforeBlock = github.mock.calls.length;
  expect(await (await api(detail, alice)).json()).toEqual({ error: "source_blocked" });
  expect(github).toHaveBeenCalledTimes(beforeBlock);
  expect(await (await api(list, alice)).json()).toMatchObject({ items: [{ name: "demo-tools", status: "blocked" }] });
  expect(await check(alice)).toMatchObject({ added: true, blocked: true });
  const minute = Math.floor(Date.now() / 60_000);
  await env.DB.prepare(`INSERT INTO game_action_limits(operation,subject,bucket,count) VALUES('git_fetch','site',?,60)
    ON CONFLICT(operation,subject) DO UPDATE SET bucket=excluded.bucket,count=60`).bind(minute).run();
  const limited = await api(list + "/fixtures/new-source", alice);
  expect(limited.status).toBe(503);
  expect(await limited.json()).toEqual({ error: "github_rate_limited" });
  expect(github).toHaveBeenCalledTimes(beforeBlock);
  // The platform's own catalogue updates have a separate allowance.
  await expect(useGitFetchBudget(env)).rejects.toThrow("github_rate_limited");
  await expect(useGitFetchBudget({ ...env, gitFetchBudget: "platform" })).resolves.toBeUndefined();
});
