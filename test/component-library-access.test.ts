/**
 * 組件庫開給所有人（任務 2026-12-24-component-library-entry）：目錄、內容、官方與社群源不登入也能讀，
 * 遊戲專區仍只給測試名單——名單外的人讀組件時拿不到「使用此組件的遊戲」與使用張數。
 * 名單外的讀取共用短時間快取；名單內與開了成人內容的人不進共用快取。
 */
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { upsertCard } from "../src/cards";
import worker from "../src/index";
import type { Env } from "../src/types";
import mainHant from "../web/src/locales/zh-Hant.json";
import compHant from "../web/src/locales/components/zh-Hant.json";
import mainHans from "../web/src/locales/zh-Hans.json";
import compHans from "../web/src/locales/components/zh-Hans.json";
import mainEn from "../web/src/locales/en.json";
import compEn from "../web/src/locales/components/en.json";
import mainJa from "../web/src/locales/ja.json";
import compJa from "../web/src/locales/components/ja.json";
import mainKo from "../web/src/locales/ko.json";
import compKo from "../web/src/locales/components/ko.json";
import { bearer, gamesGate, makeMember, resetDb, restoreUpstream, role, whoAmI } from "./helpers";

const LIBRARY_WORDS: Record<string, { title: string; lede: string }> = Object.fromEntries(([["zh-Hant", mainHant, compHant], ["zh-Hans", mainHans, compHans],
  ["en", mainEn, compEn], ["ja", mainJa, compJa], ["ko", mainKo, compKo]] as const).map(([lang, main, comp]) => [lang, { title: main["componentLibrary.title"], lede: comp["games.comp.lede"] }]));
const MEMBER = 5201;
const OUTSIDER = 5202;
const ADULT = 5203;
const COMMIT = "a".repeat(40);
const SHA = "b".repeat(64);
const G_REVIEW = "00000000-0000-4000-8000-00000000000a";
const R_REVIEW = "00000000-0000-4000-8000-00000000000b";
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

async function call(path: string, user?: number, extra: Partial<Env> = {}, init: RequestInit = {}) {
  whoAmI(user ?? null);
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request(`https://sukisuki.ai${path}`, { ...init,
    headers: { "CF-Connecting-IP": "203.0.113.9", ...(user ? bearer(String(user)) : {}), ...(init.body ? { "Content-Type": "application/json" } : {}) } }), { ...env, ...extra }, ctx);
  const text = await response.text();
  await waitOnExecutionContext(ctx);
  return { status: response.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })(), cache: response.headers.get("Cache-Control"), retryAfter: response.headers.get("Retry-After") };
}

const component = (name: string, rating: string, reviewId: string, title = "Pixel") => env.DB.prepare(`INSERT INTO game_component_versions
  (review_id,source_name,component_id,version,version_order,commit_sha,manifest_sha,directory,kind,engine,rating,manifest,media,status,generation,created_at)
  VALUES (?,'official',?,'1.0.0','0001',?,?,?,'ui','none',?,?,?,'approved','g',1)`)
  .bind(reviewId, `official/${name}`, COMMIT, SHA, `components/${name}`, rating,
    JSON.stringify({ id: `official/${name}`, kind: "ui", engine: "none", rating, title: { en: title }, summary: { en: "s" }, authors: ["a"], license: "MIT" }),
    JSON.stringify([{ key: `component-test/${name}.png`, type: "image/png" }]));

beforeEach(async () => {
  await resetDb();
  await makeMember(OUTSIDER);
  await makeMember(ADULT);
  await gamesGate("group", MEMBER);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM card_component_declarations"), env.DB.prepare("DELETE FROM game_component_versions"),
    env.DB.prepare("DELETE FROM game_platform_source_metadata"), env.DB.prepare("DELETE FROM game_component_sources"),
    env.DB.prepare("UPDATE members SET country_region='TW',show_nsfw=1,age_verified_at=1,adult_consent_version=1 WHERE id=?").bind(`member-${ADULT}`),
    env.DB.prepare("INSERT INTO game_component_sources(name,owner,repo,generation) VALUES ('official','fixture','kit','g')"),
    env.DB.prepare(`INSERT INTO game_platform_source_metadata(name,owner,repo,commit_sha,title,contact,readmes)
      VALUES ('official','fixture','kit',?,'{"en":"Official"}','https://example.test','{"default":"hi"}')`).bind(COMMIT),
    component("pixel", "G", G_REVIEW), component("adult", "R", R_REVIEW),
  ]);
  await env.ASSET_ARCHIVE.put("component-test/pixel.png", png);
  await env.ASSET_ARCHIVE.put("component-test/adult.png", png);
  await upsertCard(env.DB, role({ roleId: "uses-pixel", name: "Uses pixel" }), 9301, { status: "approved" });
  const id = await env.DB.prepare("SELECT id FROM cards WHERE source_role_id='uses-pixel'").first<number>("id");
  await env.DB.batch([
    env.DB.prepare(`INSERT OR REPLACE INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,card_id,state,created_at)
      VALUES ('uses-v1','uses-w1','fixture-author','uses-o1','uses-pixel','arkolink',?,'approved',1)`).bind(id),
    env.DB.prepare("UPDATE cards SET approved_version_id='uses-v1' WHERE id=?").bind(id),
    // approved_version_id 換版時觸發器會重算 is_game，所以分開寫
    env.DB.prepare("UPDATE cards SET is_game=1,game_engine='none' WHERE id=?").bind(id),
    env.DB.prepare(`INSERT INTO card_component_declarations(version_id,id,component_version,source,commit_sha,manifest_sha)
      VALUES ('uses-v1','official/pixel','1.0.0','github:fixture/kit',?,?)`).bind(COMMIT, SHA),
  ]);
});
afterEach(() => { vi.restoreAllMocks(); restoreUpstream(); });

describe("catalogue order", () => {
  it("puts parts any card can use first and engines last, the same way across pages", async () => {
    const add = (n: number, name: string, kind: string, engine: string) => component(name, "G", `00000000-0000-4000-8000-0000000001${n}0`).run()
      .then(() => env.DB.prepare("UPDATE game_component_versions SET kind=?,engine=? WHERE component_id=?").bind(kind, engine, `official/${name}`).run());
    await add(1, "a-engine", "engine-adapter", "phaser");
    await add(2, "b-core", "core", "none");
    await add(3, "c-sound", "asset-pack", "none");
    await add(4, "d-starter", "template", "phaser");
    await add(5, "e-save", "library", "dom");
    const ids = async (query: string) => (await call(`/v1/components${query}`)).json.items.map((i: { id: string }) => i.id.slice(9));
    const all = ["pixel", "e-save", "c-sound", "b-core", "d-starter", "a-engine"];
    expect(await ids("")).toEqual(all);
    expect([...await ids("?limit=4"), ...await ids("?limit=4&offset=4")]).toEqual(all);
  });
});

describe("link previews", () => {
  const head = async (path: string) => {
    const got = await call(path);
    const meta = (key: string) => got.text.match(new RegExp(`property="og:${key}" content="([^"]*)"`))?.[1];
    return { status: got.status, title: meta("title"), description: meta("description"), url: meta("url"), noindex: /name="robots" content="noindex/.test(got.text) };
  };
  it.each(["zh-Hant", "zh-Hans", "en", "ja", "ko"])("names the library in the reader's language with the page's own words: %s", async (lang) => {
    const words = LIBRARY_WORDS[lang]!;
    const prefix = lang === "zh-Hant" ? "" : `/${lang}`;
    for (const path of ["/components", "/components/sources/community"]) {
      const got = await head(`${prefix}${path}?utm=x`);
      expect(got).toMatchObject({ status: 200, description: words.lede, url: `https://sukisuki.ai${prefix}${path}`, noindex: false });
      expect(got.title).toMatch(new RegExp(`^${words.title.replaceAll("\u200b", "")} · `));
    }
  });
  it("sends the page without waiting when the catalogue is slow", async () => {
    const DB: D1Database = new Proxy(env.DB, { get: (db, key) => key === "withSession" ? () => DB : key === "prepare"
      ? (sql: string) => sql.includes("WITH selected") ? { bind: () => ({ all: () => new Promise(() => {}) }) } : db.prepare(sql)
      : Reflect.get(db, key).bind(db) });
    const started = Date.now();
    const got = await call("/en/components/official/pixel", undefined, { DB });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(got).toMatchObject({ status: 200, cache: "no-store" });
    expect(got.text).toContain(LIBRARY_WORDS.en!.lede);
    expect(got.text).toContain('href="https://sukisuki.ai/en/components/official/pixel"');
  });
  it("uses a component's own title and summary, and shows the library instead of an adult or unknown one", async () => {
    const pixel = await head("/en/components/official/pixel");
    expect(pixel).toMatchObject({ status: 200, description: "s", url: "https://sukisuki.ai/en/components/official/pixel", noindex: false });
    expect(pixel.title).toMatch(/^Pixel · /);
    for (const name of ["adult", "nothing-here"]) {
      const got = await head(`/en/components/official/${name}`);
      expect(got).toMatchObject({ status: 200, description: LIBRARY_WORDS.en!.lede, url: "https://sukisuki.ai/en/components" });
      expect(got.title).toMatch(/^Component library · /);
    }
  });
});

describe("the same component in the official and community sources", () => {
  // 名單內的人不進共用快取：同一個組件改了資料馬上讀得到
  const detail = async (id: string) => (await call(`/v1/components/${id}`, MEMBER)).json;
  const community = async (name: string, version: string, order: string, rating = "G") => {
    await env.DB.prepare("INSERT OR IGNORE INTO game_component_sources(name,owner,repo,generation) VALUES ('community','fixture','commons','g')").run();
    await env.DB.prepare(`INSERT OR IGNORE INTO game_platform_source_metadata(name,owner,repo,commit_sha,title,contact,readmes)
      VALUES ('community','fixture','commons',?,'{"en":"Community"}','https://example.test','{}')`).bind(COMMIT).run();
    await env.DB.prepare(`INSERT INTO game_component_versions(review_id,source_name,component_id,version,version_order,commit_sha,manifest_sha,directory,kind,engine,rating,manifest,media,status,generation,created_at)
      SELECT ?,'community',?,?,?,commit_sha,manifest_sha,directory,kind,engine,?,manifest,'[]','approved','g',1 FROM game_component_versions WHERE component_id=?`)
      .bind(crypto.randomUUID(), `community/${name}`, version, order, rating, `official/${name}`).run();
  };
  it("links the two both ways and calls only the higher release newer", async () => {
    expect(await detail("official/pixel")).toMatchObject({ issues: "https://github.com/fixture/kit/issues" });
    expect(await detail("official/pixel")).not.toHaveProperty("counterpart");
    // 字串比會把 1.0.9 當成比 1.0.10 新；要照版本順序
    await community("pixel", "1.0.9", "0009");
    await community("pixel", "1.0.10", "0010");
    expect(await detail("official/pixel")).toMatchObject({
      counterpart: { id: "community/pixel", source: { kind: "community" }, version: "1.0.10", newer: true }, issues: "https://github.com/fixture/commons/issues" });
    expect(await detail("community/pixel")).toMatchObject({
      counterpart: { id: "official/pixel", source: { kind: "official" }, version: "1.0.0", newer: false }, issues: "https://github.com/fixture/commons/issues" });
  });
  it("does not call an equal release newer, and hides one that is blocked or adult", async () => {
    await community("pixel", "1.0.0", "0001");
    expect((await detail("official/pixel")).counterpart).toMatchObject({ version: "1.0.0", newer: false });
    await env.DB.prepare("UPDATE game_component_versions SET rating='R' WHERE component_id='community/pixel'").run();
    expect(await detail("official/pixel")).not.toHaveProperty("counterpart");
    await env.DB.prepare("UPDATE game_component_versions SET rating='G' WHERE component_id='community/pixel'").run();
    expect(await detail("official/pixel")).toHaveProperty("counterpart");
    await env.DB.prepare("UPDATE game_component_sources SET delisted_at=1 WHERE name='community'").run();
    expect(await detail("official/pixel")).not.toHaveProperty("counterpart");
  });
});

describe("people outside the games list", () => {
  it.each([["signed out", undefined], ["signed in", OUTSIDER]])("%s can read the catalogue, a component and a platform source", async (_, user) => {
    const list = await call("/v1/components", user);
    expect(list).toMatchObject({ status: 200, cache: "private, no-store" });
    expect(list.json.items.map((i: { id: string }) => i.id)).toEqual(["official/pixel"]);
    expect(await call("/v1/components/official/pixel?version=1.0.0", user)).toMatchObject({ status: 200, json: { id: "official/pixel", versions: [{ version: "1.0.0" }] } });
    expect(await call("/v1/component-sources/official", user)).toMatchObject({ status: 200, json: { name: "official", readme: "hi" } });
  });

  it("never learn which game cards, or how many cards, use a component", async () => {
    const member = await call("/v1/components/official/pixel?lang=en", MEMBER);
    expect(member.json).toMatchObject({ declaredUses: 1, usingCards: [{ name: "Uses pixel" }] });
    for (const user of [undefined, OUTSIDER]) {
      const got = await call("/v1/components/official/pixel?lang=en", user);
      expect(got.json).toMatchObject({ usingCards: [], declaredUses: null });
      expect(got.text).not.toContain("Uses pixel");
      expect((await call("/v1/components", user)).json.items[0].declaredUses).toBeNull();
    }
    // 名單外的讀取先進了共用快取，成員照樣拿到自己的版本
    expect((await call("/v1/components/official/pixel?lang=en", MEMBER)).json.usingCards).toHaveLength(1);
  });

  it("need to sign in for their own sources and for reports", async () => {
    expect((await call("/v1/me/component-sources")).status).toBe(401);
    expect((await call("/v1/component-reports", undefined, {}, { method: "POST", body: "{}" })).status).toBe(401);
    expect(await call("/v1/me/component-sources", OUTSIDER)).toMatchObject({ status: 200, json: { items: [] } });
  });
});

describe("the components a card uses", () => {
  const cardId = () => env.DB.prepare("SELECT CAST(id AS TEXT) AS id FROM cards WHERE source_role_id='uses-pixel'").first<string>("id");

  it.each([["a game", 1], ["an ordinary", 0]])("are on the page of %s card for everyone, without the game fields", async (_, isGame) => {
    await env.DB.prepare("UPDATE cards SET is_game=?").bind(isGame).run();
    for (const user of [undefined, OUTSIDER]) {
      const got = await call(`/v1/cards/${await cardId()}?lang=en`, user);
      expect(got, got.text).toMatchObject({ status: 200, json: { isGame: false,
        usedComponents: [{ id: "official/pixel", version: "1.0.0", title: "Pixel", cover: `/v1/components/media/${G_REVIEW}/0` }] } });
      for (const field of ["gameTagVotes", "gameVote", "promoImages"]) expect(got.json).not.toHaveProperty(field);
    }
  });

  it("leave out an adult component unless the reader opted in, and never share that answer", async () => {
    await env.DB.prepare(`INSERT INTO card_component_declarations(version_id,id,component_version,source,commit_sha,manifest_sha)
      VALUES ('uses-v1','official/adult','1.0.0','github:fixture/kit',?,?)`).bind(COMMIT, SHA).run();
    const ids = async (user?: number) => {
      const got = await call(`/v1/cards/${await cardId()}`, user);
      expect(got.cache).toBe("private, no-store");
      return got.json.usedComponents.map((item: { id: string }) => item.id);
    };
    expect(await ids()).toEqual(["official/pixel"]);
    expect(await ids(OUTSIDER)).toEqual(["official/pixel"]);
    expect(await ids(ADULT)).toEqual(["official/adult", "official/pixel"]);
  });
});

describe("shared cache", () => {
  const rename = () => env.DB.prepare("UPDATE game_component_versions SET manifest=replace(manifest,'Pixel','Renamed')").run();
  const title = async (path: string, user?: number) => { const { json } = await call(path, user); return (json.items?.[0] ?? json).title; };

  it("serves people outside the list from one copy, and never the members", async () => {
    for (const path of ["/v1/components?lang=en", "/v1/components/official/pixel?lang=en"]) expect(await title(path)).toBe("Pixel");
    await rename();
    for (const path of ["/v1/components?lang=en", "/v1/components/official/pixel?lang=en"]) {
      expect(await title(path)).toBe("Pixel");
      expect(await title(path, OUTSIDER)).toBe("Pixel");
      expect(await title(path, MEMBER)).toBe("Renamed");
    }
    // 條件不同就是另一份；搜尋字不進快取
    expect(await title("/v1/components?lang=en&kind=ui")).toBe("Renamed");
    expect(await title("/v1/components?lang=en&q=renamed")).toBe("Renamed");
  });

  it("keeps adult components out of the shared copy", async () => {
    const adult = await call("/v1/components?nsfw=1", ADULT);
    expect(adult.json.items.map((i: { id: string }) => i.id)).toEqual(["official/adult", "official/pixel"]);
    expect((await call("/v1/components?nsfw=1")).json.items.map((i: { id: string }) => i.id)).toEqual(["official/pixel"]);
    expect((await call("/v1/components/official/adult?nsfw=1", ADULT)).status).toBe(200);
    expect((await call("/v1/components/official/adult?nsfw=1")).status).toBe(404);
  });

  it("caches ordinary images for a few minutes and adult images never", async () => {
    expect(await call(`/v1/components/media/${G_REVIEW}/0`)).toMatchObject({ status: 200, cache: "public, max-age=300" });
    await env.ASSET_ARCHIVE.delete("component-test/pixel.png");
    expect((await call(`/v1/components/media/${G_REVIEW}/0`)).status).toBe(200);
    expect(await call(`/v1/components/media/${R_REVIEW}/0?nsfw=1`, ADULT)).toMatchObject({ status: 200, cache: "private, no-store" });
    expect((await call(`/v1/components/media/${R_REVIEW}/0?nsfw=1`)).status).toBe(404);
  });
});

describe("rate limit", () => {
  it("stops uncached reads per address, but not cached ones, and stays open when the limiter fails", async () => {
    const limit = vi.fn(async () => ({ success: false }));
    const COMPONENT_READ_LIMIT = { limit } as unknown as RateLimit;
    expect((await call("/v1/components")).status).toBe(200);
    expect((await call("/v1/components", undefined, { COMPONENT_READ_LIMIT })).status).toBe(200);
    expect(limit).not.toHaveBeenCalled();
    for (const path of ["/v1/components?q=pixel", "/v1/components/official/pixel", "/v1/component-sources/official"]) {
      expect(await call(path, undefined, { COMPONENT_READ_LIMIT }), path).toMatchObject({ status: 429, retryAfter: "60", json: { error: "rate_limited" } });
    }
    expect(limit).toHaveBeenCalledWith({ key: "203.0.113.9" });
    const broken = { limit: async () => { throw new Error("down"); } } as unknown as RateLimit;
    expect((await call("/v1/components?q=pixel", undefined, { COMPONENT_READ_LIMIT: broken })).status).toBe(200);
  });
});
