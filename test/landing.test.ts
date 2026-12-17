import { SELF, createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import worker from "../src/index";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureCardNumber } from "../src/cards";
import { buildSearchBody, buildSearchName, buildSearchText } from "../src/upstream";
import { dropLandingEdge, eligibleLandingIds, landingDay } from "../src/landing";
import { BEACON_DETAILS, BEACON_EVENTS, surfaceOf } from "../src/analytics";
import { rootHtml } from "../src/index";
import { landingMeta } from "../src/head";
import { forgetLandingHead, heroHtml } from "../src/landing-ssr";
import landingVue from "../web/src/pages/LandingPage.vue?raw";
import { sitemapXml } from "../src/sitemap";
import { LANDING_AT_ROOT } from "../shared/landing-switch";
import { bearer, envWithAssets, makeReviewer, resetDb, restoreUpstream, role, rolesOnMainSite, whoAmI } from "./helpers";
import { LANDING_CTA, LANDING_SIGNALS } from "../shared/landing-events";

const DAY = 86_400_000;
const labels = new Map<string, string>();
const numbers = new Map<string, number>();

/** 合成卡：直接寫庫，才控制得了分級、上榜時間與熱度 */
async function seed(label: string, f: { rating?: string | null; heat: number; daysAgo?: number; tags?: string[]; zone?: "zh" | "en" } = { heat: 0 }) {
  const r = role({ roleId: `role-${label}`, name: `合成卡 ${label}`, tags: f.tags ?? ["SFW"], zone: f.zone ?? "zh" });
  const num = await ensureCardNumber(env.DB, "arkolink", r.roleId);
  labels.set(String(num), label);
  numbers.set(label, num);
  await env.DB.prepare(
    `INSERT INTO cards (id, source_role_id, zone, author_num_id, author_name, author_avatar, names, summaries,
       background_url, slug, tags, talk_num, follow_num, talk_num_prev, search_name, search_text, search_body,
       registered_at, last_synced_at, provider)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'arkolink')`,
  ).bind(
    num, r.roleId, r.zone, r.authorNumId, r.authorName, r.authorAvatar, JSON.stringify(r.names), JSON.stringify(r.summaries),
    `https://img.test/${label}.png`, r.slug, JSON.stringify(r.tags), r.talkNum, r.followNum, r.talkNum,
    buildSearchName(r), buildSearchText(r), buildSearchBody(r), Date.now() - (f.daysAgo ?? 1) * DAY, 0,
  ).run();
  await env.DB.prepare("UPDATE cards SET approved_hosted_role_id=?, heat=?, rating=? WHERE id=?")
    .bind(r.roleId, f.heat, f.rating === undefined ? "G" : f.rating, num).run();
  return num;
}

async function wall(lang = "zh", zone = "zh") {
  const res = await SELF.fetch(`https://c.test/v1/landing/cards?zone=${zone}&lang=${lang}`);
  expect(res.status).toBe(200);
  const body = (await res.json()) as { items: { id: string; name: string; cover: string }[] };
  return body.items;
}
const names = (items: { id: string }[]) => items.map((i) => labels.get(i.id));

/** 十二張符合資格的月榜卡（熱度 100…89），月榜自己就夠，不會去補總榜 */
async function twelveGood() {
  for (let i = 0; i < 12; i++) await seed(`good${i}`, { heat: 100 - i });
}

beforeEach(async () => {
  await resetDb();
  labels.clear();
  numbers.clear();
  rolesOnMainSite();
  const listed = await env.CACHE.list({ prefix: "landing:" });
  await Promise.all(listed.keys.map((k) => env.CACHE.delete(k.name)));
  await dropLandingEdge(Date.now());
});
afterEach(restoreUpstream);

it("shows only all-ages board cards without rating descriptors, adult tags, flagged covers, open reports, open cases or exclusions", async () => {
  await twelveGood();
  await seed("pg12", { heat: 500, rating: "PG12" });
  await seed("unrated", { heat: 500, rating: null });
  await seed("adult", { heat: 500, rating: "R" });
  await seed("r18g-tag", { heat: 500, tags: ["SFW", "R18G"] });
  await seed("hardcore-tag", { heat: 500, tags: ["重口味"] });
  const described = await seed("g-with-descriptors", { heat: 500 });
  await env.DB.prepare(`UPDATE cards SET rating_descriptors='["violence"]' WHERE id=?`).bind(described).run();
  const cover = await seed("flagged-cover", { heat: 500 });
  await env.DB.prepare("UPDATE card_numbers SET cover_review_sensitive=1 WHERE num=?").bind(cover).run();
  const reported = await seed("reported", { heat: 500 });
  await env.DB.prepare(`INSERT INTO card_report_groups(id,card_id,provider,source_role_id,author_num_id,names,created_at,due_at)
    VALUES('g1',?,'arkolink','role-reported',1,'{}',?,?)`).bind(reported, Date.now(), Date.now() + DAY).run();
  await seed("old-closed-report", { heat: 400 });
  await env.DB.prepare(`INSERT INTO card_report_groups(id,card_id,provider,source_role_id,author_num_id,names,created_at,due_at,closed_at,result)
    VALUES('g2',?,'arkolink','role-old-closed-report',1,'{}',?,?,?,'dismissed')`).bind(numbers.get("old-closed-report"), Date.now(), Date.now() + DAY, Date.now()).run();
  const cased = await seed("open-case", { heat: 500 });
  await env.DB.prepare(`INSERT INTO moderation_cases
    (id,provider,source_role_id,version_id,title,author_member_id,action,reason,created_by,operation_id,created_at,card_number,rating,public_evidence)
    VALUES('k1','arkolink','role-open-case','v','Synthetic','member-x','delist','r','member-y','op-landing-case-0001',?,?,'G','{}')`).bind(Date.now(), cased).run();
  const excluded = await seed("excluded", { heat: 500 });
  await env.DB.prepare("INSERT INTO landing_exclusions(card_id,excluded_by,excluded_at) VALUES(?,'m',?)").bind(excluded, Date.now()).run();
  await seed("last-quarter", { heat: 900, daysAgo: 60 });

  const items = await wall();
  // 月榜與總榜交錯：上季的熱門卡不在月榜但在總榜，排第二
  expect(names(items)).toEqual(["old-closed-report", "last-quarter", ...Array.from({ length: 12 }, (_, i) => `good${i}`)]);
  // 只給畫卡牆要的三個欄位
  expect(Object.keys(items[0]).sort()).toEqual(["cover", "id", "name"]);
  expect(items[0]).toMatchObject({ name: "合成卡 old-closed-report", cover: "https://img.test/old-closed-report.png" });
});

it("keeps cards whose title carries explicit sexual wording off the wall, in any language", async () => {
  await twelveGood();
  const rename = async (label: string, n: Record<string, string>) => {
    const id = await seed(label, { heat: 500 });
    await env.DB.prepare("UPDATE cards SET names=? WHERE id=?").bind(JSON.stringify({ zh: "合成卡", en: "Synthetic", ja: "合成", ko: "합성", ...n }), id).run();
  };
  await rename("crude-zh", { zh: "开局天赋：仙子通通变成母猪" });
  await rename("crude-hant", { zh: "合成卡", ja: "肉便器の合成" });
  await rename("crude-en", { en: "A Lewd Synthetic Adventure" });
  // 剛好含有敏感字片段的正常標題要留著
  const innocent = { "innocent-en": { en: "Cucumber Sussex Tavern" }, "innocent-water": { zh: "水乳交融的江湖" }, "innocent-road": { zh: "路口交通事故调查" },
    "innocent-emerge": { zh: "从中出现的神秘门" }, "innocent-range": { zh: "室內射擊場的少女" }, "innocent-ko": { ko: "용사가 해야한다" } };
  for (const [label, n] of Object.entries(innocent)) await rename(label, n);

  const shown = names(await wall());
  for (const label of Object.keys(innocent)) expect(shown).toContain(label);
  expect(shown).not.toContain("crude-zh");
  expect(shown).not.toContain("crude-hant");
  expect(shown).not.toContain("crude-en");
});

it("interleaves the monthly and all-time boards half and half without repeats, up to thirty", async () => {
  for (let i = 0; i < 3; i++) await seed(`month${i}`, { heat: 50 - i });
  for (let i = 0; i < 40; i++) await seed(`classic${i}`, { heat: 1000 - i, daysAgo: 90 });
  const items = await wall();
  expect(items).toHaveLength(30);
  expect(names(items).slice(0, 7)).toEqual(["month0", "classic0", "month1", "classic1", "month2", "classic2", "classic3"]);
  expect(new Set(items.map((i) => i.id)).size).toBe(30);
});

it("keeps one list per day but drops a card that stops qualifying", async () => {
  await twelveGood();
  expect(names(await wall("zh"))[0]).toBe("good0");
  // 當天新冒出來的熱門卡要等明天的名單
  await seed("newcomer", { heat: 999 });
  // 下架的卡讀取時就不再出現（換一個介面語言，繞過這一份的邊緣快取）
  await env.DB.prepare("UPDATE cards SET board_hidden=1 WHERE id=?").bind(numbers.get("good0")).run();
  // 分級改了、封面被標敏感，也是讀取時就拿掉
  await env.DB.prepare("UPDATE cards SET rating='PG12' WHERE id=?").bind(numbers.get("good1")).run();
  await env.DB.prepare("UPDATE card_numbers SET cover_author_sensitive=1 WHERE num=?").bind(numbers.get("good2")).run();
  const later = names(await wall("en"));
  expect(later).not.toContain("newcomer");
  expect(later).toEqual(Array.from({ length: 9 }, (_, i) => `good${i + 3}`));
});

it("keeps zones apart", async () => {
  await twelveGood();
  for (let i = 0; i < 4; i++) await seed(`en${i}`, { heat: 10 - i, zone: "en" });
  expect(names(await wall("en", "en"))).toEqual(["en0", "en1", "en2", "en3"]);
});

it("lets a reviewer exclude a card from the landing page and put it back", async () => {
  await twelveGood();
  await makeReviewer(20001);
  const card = numbers.get("good3")!;
  const toggle = (excluded: unknown, who = 20001) => {
    whoAmI(who);
    return SELF.fetch(`https://c.test/v1/moderation/cards/${card}/landing`, {
      method: "POST", headers: { ...bearer(`reviewer-${who}`), "Content-Type": "application/json" }, body: JSON.stringify({ excluded }),
    });
  };
  expect(names(await wall())).toContain("good3");

  expect((await toggle(true, 30001)).status).toBe(403);
  expect((await toggle("yes")).status).toBe(400);
  const res = await toggle(true);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ id: String(card), landingExcluded: true });
  expect(names(await wall())).not.toContain("good3");

  whoAmI(20001);
  const detail = (await SELF.fetch(`https://c.test/v1/moderation/cards/${card}`, { headers: bearer("reviewer-20001") }).then((r) => r.json())) as any;
  expect(detail.card.landingExcluded).toBe(true);
  expect(detail.card.landingEligible).toBe(true);
  expect(detail.events[0]).toMatchObject({ action: "landing", beforeValue: "shown", afterValue: "hidden" });
  // 榜單本身不受影響
  const board = (await SELF.fetch("https://c.test/v1/cards?zone=zh&sort=month").then((r) => r.json())) as any;
  expect(board.items.map((i: any) => labels.get(i.id))).toContain("good3");

  // 自動條件不符時照實說（人工排除另計）
  await env.DB.prepare("UPDATE cards SET rating='PG12' WHERE id=?").bind(card).run();
  whoAmI(20001);
  const pg = (await SELF.fetch(`https://c.test/v1/moderation/cards/${card}`, { headers: bearer("reviewer-20001") }).then((r) => r.json())) as any;
  expect(pg.card.landingEligible).toBe(false);
  await env.DB.prepare("UPDATE cards SET rating='G' WHERE id=?").bind(card).run();

  expect((await toggle(false)).status).toBe(200);
  expect(names(await wall())).toContain("good3");
});

it("sends visitors and crawlers from /about to / and keeps it, pointed at /, for signed-in people", async () => {
  const get = async (path: string, cookie?: string) => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(`https://sukisuki.ai${path}`, cookie ? { headers: { Cookie: cookie } } : {}), envWithAssets(), ctx);
    await waitOnExecutionContext(ctx);
    return res;
  };
  for (const [path, to] of [["/about", "/"], ["/en/about/", "/en"], ["/ja/about?ref=x", "/ja?ref=x"]] as const) {
    const res = await get(path);
    expect(res.status, path).toBe(301);
    expect(res.headers.get("Location"), path).toBe(to);
  }
  const member = await get("/en/about", "__Host-hr-session=s");
  expect(member.status).toBe(200);
  expect(member.headers.get("X-Robots-Tag")).toBeNull();
  const html = await member.text();
  expect(html).toContain('<link rel="canonical" href="https://sukisuki.ai/en">');
  expect(html).not.toContain("noindex");
  const ctx = createExecutionContext();
  const sitemap = await worker.fetch(new Request("https://sukisuki.ai/sitemap-pages.xml"), envWithAssets(), ctx).then((r) => r.text());
  await waitOnExecutionContext(ctx);
  expect(sitemap).not.toContain("/about");
});

describe("root split on the server", () => {
  const guest = { discover: false, invite: false, filtered: false, signedIn: false };
  it("is on: visitors and crawlers get the landing page at /, everyone else the board", async () => {
    expect(LANDING_AT_ROOT).toBe(true);
    expect(rootHtml(false, guest)).toBe("board");
    const get = async (path: string, cookie?: string) => {
      const ctx = createExecutionContext();
      const res = await worker.fetch(new Request(`https://sukisuki.ai${path}`, cookie ? { headers: { Cookie: cookie } } : {}), envWithAssets(), ctx);
      await waitOnExecutionContext(ctx);
      return { res, html: await res.text() };
    };
    const visitor = await get("/");
    expect(visitor.html).toContain('<div id="ssr-landing">');
    expect(visitor.html).toContain('"@type":"FAQPage"');
    expect(visitor.res.headers.get("Vary")).toContain("Cookie");
    // 邀請連結也是介紹頁（PM 12/11），分享預覽仍是邀請版
    const invited = await get("/?ref=ABCD1234");
    expect(invited.html).toContain('id="ssr-landing"');
    expect(invited.html).toMatch(/<html[^>]*data-landing="root"/);
    expect(invited.res.headers.get("Vary")).toContain("Accept-Language");
    for (const [path, cookie] of [["/", "__Host-hr-session=s"], ["/?sort=week", undefined], ["/discover", undefined]] as const) {
      expect((await get(path, cookie)).html, path).not.toContain('id="ssr-landing"');
    }
    expect((await get("/en/discover")).html).toContain('<link rel="canonical" href="https://sukisuki.ai/en/discover">');
    // 帶登入 cookie 的榜單 HTML 在 <html> 上留記號：讀榜超時回純殼時，前端也不會先閃介紹頁
    expect((await get("/", "__Host-hr-session=s")).html).toMatch(/<html[^>]*data-session="1"/);
    expect(visitor.html).not.toMatch(/data-session=/);
    expect(await sitemapXml(env.DB, Date.now())).toContain("<loc>https://sukisuki.ai/discover</loc>");
  });

  it("serves the landing preview to guests at / once on, and the board everywhere else", async () => {
    expect(rootHtml(true, guest)).toBe("landing");
    for (const k of ["discover", "filtered", "signedIn"] as const) expect(rootHtml(true, { ...guest, [k]: true }), k).toBe("board");
    expect(rootHtml(true, { ...guest, invite: true })).toBe("landing");
    const sitemap = await sitemapXml(env.DB, Date.now(), true);
    expect(sitemap).toContain("<loc>https://sukisuki.ai/discover</loc>");
    expect(sitemap).toContain("<loc>https://sukisuki.ai/en/discover</loc>");
  });

  it("describes the site to newcomers without adult wording", () => {
    for (const lang of ["zh-Hant", "zh-Hans", "en", "ja", "ko"]) {
      const meta = landingMeta(lang, "https://sukisuki.ai/");
      expect(meta.jsonLd, lang).toMatchObject({ "@type": "FAQPage" });
      expect(`${meta.title} ${meta.description}`, lang).not.toMatch(/成人|成年|18|NSFW|R18|아동|성인|アダルト|adult/i);
    }
  });
});

describe("first screen in the server HTML", () => {
  const HEAD = { scope: "abcdef12", css: ["/assets/LandingPage-x.css"], preloadCss: ["/assets/App-y.css"], modules: ["/assets/App-y.js", "/assets/LandingPage-x.js"] };
  const get = async (path: string, files?: Record<string, string>) => {
    forgetLandingHead();
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(`https://sukisuki.ai${path}`), envWithAssets(files), ctx);
    await waitOnExecutionContext(ctx);
    forgetLandingHead();
    return res.text();
  };

  it("paints the real hero first: same markup and styles as the page, its stylesheet blocking, the rest preloaded", async () => {
    const html = await get("/", { "/landing-head.json": JSON.stringify(HEAD) });
    const head = html.slice(0, html.indexOf("</head>"));
    // 跟 Vite 自己載樣式一樣帶 crossorigin，否則預載的那份對不上、會再抓一次
    expect(head).toContain('<link rel="stylesheet" crossorigin href="/assets/LandingPage-x.css">');
    expect(head).toContain('<link rel="preload" as="style" crossorigin href="/assets/App-y.css">');
    expect(head).toContain('<link rel="modulepreload" crossorigin href="/assets/LandingPage-x.js">');
    expect(head).toMatch(/<link rel="preload" as="image" href="\/landing\/hero-play-864\.webp" media="\(min-width: 761px\)"/);
    const body = html.slice(html.indexOf("<body"));
    expect(body).toContain('<section class="hero" data-v-abcdef12>');
    expect(body).toContain('class="btn btn--lg lp-primary hero__start" data-v-abcdef12 data-landing-start');
    expect(body).toContain('href="/discover"');
    expect(body.match(/<h1/g)).toHaveLength(1);
    // 爬蟲讀得到的其餘正文照舊在
    expect(body).toContain('class="ssr-text"');
    expect(body).toContain("<h3>");
    // 邀請連結：邀請小標；按鈕在程式載完前就點得到，碼帶在連結上，到了榜單路由守衛照樣記下
    const invited = await get("/?ref=ABCD1234", { "/landing-head.json": JSON.stringify(HEAD) });
    expect(invited).toContain("lp-pill lp-pill--warm");
    // 沒帶語言的邀請連結照分享頁規則落在簡體
    expect(invited).toContain('href="/zh-Hans/discover?ref=ABCD1234" class="btn btn--lg lp-primary hero__start"');
  });

  it("falls back to the text-only page when the build list is missing or malformed", async () => {
    for (const files of [undefined, { "/landing-head.json": JSON.stringify({ ...HEAD, scope: "x" }) }]) {
      const html = await get("/", files);
      expect(html).toContain('<main class="ssr-text"><h1>');
      expect(html).not.toContain("data-v-");
      expect(html).not.toContain('rel="modulepreload" crossorigin href="/assets/LandingPage');
    }
  });

  it("keeps the hero markup in step with LandingPage.vue", () => {
    const vue = landingVue;
    const section = vue.slice(vue.indexOf('<section class="hero">'), vue.indexOf("</section>", vue.indexOf('<section class="hero">')));
    // 模板裡的邀請小標與一般小標二選一（v-if／v-else）；伺服器只寫其中一個
    const fromVue = [...section.matchAll(/ class="([^"]+)"/g)].map((m) => m[1]).filter((c) => c !== "lp-pill lp-pill--warm");
    const html = heroHtml("zh-Hant", "abcdef12", null, "sukisuki.ai");
    const fromServer = [...html.slice(html.indexOf("<section")).matchAll(/ class="([^"]+)"/g)].map((m) => m[1]);
    expect(fromServer).toEqual(fromVue);
  });
});

it("keeps the 300 s copy at the edge only, so browsers never add their own delay", async () => {
  await twelveGood();
  for (let i = 0; i < 2; i++) {
    const res = await SELF.fetch("https://c.test/v1/landing/cards?zone=zh&lang=zh");
    expect(res.headers.get("Cache-Control"), `request ${i}`).toBe("no-store");
    await res.body?.cancel();
  }
});

it("matches adult tag names regardless of case or spacing", async () => {
  const a = await seed("lower", { heat: 5, tags: ["r18g"] });
  const b = await seed("mixed", { heat: 4, tags: ["HardCore "] });
  const c = await seed("clean", { heat: 3, tags: ["SFW"] });
  expect(await eligibleLandingIds(env.DB, [a, b, c].map(String))).toEqual([String(c)]);
});

it("does not replay the wall after a moderation revision invalidates a cached card",async()=>{
  const id=String(await seed("new-private",{heat:500}));
  const read=async()=>{
    const ctx=createExecutionContext();
    const bindings={...env,MODERATION_V2_ENABLED:'true'};
    const response=await worker.fetch(new Request('https://c.test/v1/landing/cards?zone=zh&lang=zh'),bindings,ctx);
    await waitOnExecutionContext(ctx);
    expect(response.status).toBe(200);
    return (await response.json<{items:{id:string}[]}>()).items.map(row=>row.id);
  };
  expect(await read()).toContain(id);
  await env.DB.batch([
    env.DB.prepare("UPDATE cards SET status='unshared' WHERE id=?").bind(id),
    env.DB.prepare("UPDATE moderation_clock SET revision=revision+1 WHERE id=1"),
  ]);
  expect(await read()).not.toContain(id);
});
