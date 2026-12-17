import { env, createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { upsertCard } from "../src/cards";
import { opsMetrics } from "../src/ops-metrics";
import { CARD_SITEMAP_KEY, CARDS_PER_SITEMAP, refreshCardSitemap } from "../src/sitemap";
import { PRIMARY_HOST } from "../shared/site-hosts";
import type { Env } from "../src/types";
import { appAdmins, bearer, envWithAssets, identities, makeMember, recordD1, resetDb, role } from "./helpers";

const O = `https://${PRIMARY_HOST}`;
// /sitemap.xml 是索引；/sitemap-pages.xml 只收公開的頁面；文章用自己的語言前綴（跟 canonical 一致），欄目與分組頁五種語言各一個。
const EDITOR = 62001;
const KEYRING = JSON.stringify({ active: "test", keys: { test: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" } });
const fixture = () => ({ ...env, AUTH_KEYRING: KEYRING }) as unknown as Env;
async function call(path: string, init: { method?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { ...bearer("editor") };
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request("https://c.test" + path, { method: init.method ?? "GET", headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) }), fixture(), ctx);
  await waitOnExecutionContext(ctx);
  return res;
}
const json = async (r: Response) => (await r.json()) as any;
const op = () => crypto.randomUUID();
const column = async (slug: string, parentId: string | null, enabled = true) =>
  (await json(await call("/v1/blog/admin/columns", { method: "POST", body: { slug, name: { "zh-Hant": slug }, description: {}, sort: 0, enabled, parentId, operationId: op() } }))).id as string;
async function post(columnId: string, slug: string, locale: string, publish: boolean) {
  const id = (await json(await call("/v1/blog/admin/posts", { method: "POST", body: { columnId, slug, locale, title: slug, excerpt: "", bodyMd: "內容", operationId: op() } }))).id;
  if (publish) expect((await call(`/v1/blog/admin/posts/${id}/state`, { method: "POST", body: { change: { status: "published" }, operationId: op() } })).status).toBe(200);
}
const campaign = (slug: string, status: string) =>
  env.DB.prepare("INSERT INTO campaigns (id, slug, title, status, created_by, created_at, updated_at) VALUES (?, ?, '{\"zh-Hant\":\"活動\"}', ?, 'x', 1, 1792113249379)").bind(crypto.randomUUID(), slug, status).run();

beforeEach(async () => {
  await resetDb();
  identities({ editor: EDITOR });
  appAdmins("editor");
  await makeMember(EDITOR);
  const group = await column("official", null);
  const news = await column("news", group);
  const hidden = await column("hidden", group);
  await post(news, "hello", "zh-Hant", true);
  await post(news, "hello-en", "en", true);
  await post(news, "draft-post", "zh-Hant", false);
  await post(hidden, "secret", "zh-Hant", true);
  await call(`/v1/blog/admin/columns/${hidden}`, { method: "PUT", body: { slug: "hidden", name: { "zh-Hant": "hidden" }, description: {}, sort: 1, enabled: false, parentId: group, operationId: op() } });
  await campaign("share-season", "active");
  await campaign("later", "draft");
});

it("lists public pages only, with each post under its own locale prefix", async () => {
  const res = await call("/sitemap-pages.xml");
  expect(res.status).toBe(200);
  expect(res.headers.get("Content-Type")).toContain("application/xml");
  expect(res.headers.get("Cache-Control")).toBe("public, max-age=3600");
  const xml = await res.text();
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  expect(locs).toContain(`${O}/`);
  expect(locs).toContain(`${O}/ko/updates`);
  // 各語言首頁跟 canonical 一樣沒有結尾斜線
  expect(locs).toContain(`${O}/en`);
  expect(locs).not.toContain(`${O}/en/`);
  expect(locs).toContain(`${O}/blog/news/hello`);
  expect(locs).toContain(`${O}/en/blog/news/hello-en`);
  expect(locs).not.toContain(`${O}/blog/news/hello-en`);
  expect(locs).toContain(`${O}/blog/g/official`);
  expect(locs).toContain(`${O}/ja/blog/news`);
  expect(locs).toContain(`${O}/campaign/share-season`);
  expect(locs.filter((u) => /draft-post|secret|\/blog\/hidden|\/campaign\/later/.test(u))).toEqual([]);
  expect(new Set(locs).size).toBe(locs.length);
  expect(xml).toContain(`<url><loc>${O}/blog/news/hello</loc><lastmod>`);
});

const locsOf = (xml: string) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]!);

describe("card pages", () => {
  const KEY = { HOSTING_SERVICE_KEY: "fixture-issuer" };
  const cardEnv = (vars: Partial<Env> = {}) => ({ ...env, ...KEY, ...vars }) as Env;
  let author = 63000;
  async function card(name: string, columns: Record<string, string | number> = {}, status = "approved") {
    author++;
    const source = crypto.randomUUID();
    const row = await upsertCard(env.DB, role({ roleId: source, authorNumId: author, name }), 1_792_000_000_000, { status });
    const sets = { rating: "G", ...columns };
    await env.DB.prepare(`UPDATE cards SET ${Object.keys(sets).map((k) => `${k}=?`).join(",")} WHERE id=?`).bind(...Object.values(sets), row.id).run();
    return { id: String(row.id), source, author };
  }
  async function managed(name: string, policy: { access?: string; restriction?: string; sync?: string } = {}, columns: Record<string, string | number> = {}) {
    const c = await card(name, columns);
    const member = await makeMember(c.author);
    const work = crypto.randomUUID(), target = crypto.randomUUID();
    await env.DB.prepare("UPDATE cards SET approved_hosted_role_id=? WHERE id=?").bind(target, c.id).run();
    await env.DB.prepare("INSERT INTO works VALUES(?,?,?,?,?)").bind(work, member, "arkolink", c.source, 1).run();
    await env.DB.prepare("INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction,approved_role_id,sync_state) VALUES(?,'arkolink',?,?,1,?,?,?)")
      .bind(work, c.source, policy.access ?? "public", policy.restriction ?? "none", target, policy.sync ?? "complete").run();
    return c;
  }
  /** Provider 的即時可見性；deny 列出本地還是公開、Provider 已經收回的來源 */
  function provider(deny: { source: string; as: "private" | "suspended" }[] = []) {
    return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (!String(input).endsWith("/hosting/work-access/batch")) throw new Error("Unexpected network in sitemap fixture");
      const { items } = JSON.parse(String(init?.body)) as { items: { sourceRoleId: string; workId: string; targetRoleId: string }[] };
      return Response.json({ items: items.map((item) => {
        const no = deny.find((d) => d.source === item.sourceRoleId)?.as;
        return { ...item, managed: true, epoch: 2, access: no === "private" ? "private" : "public", restriction: no === "suspended" ? "suspended" : "none",
          approvedRoleId: item.targetRoleId, shareRoleId: no ? "" : item.targetRoleId, targetReadable: !no, listed: !no };
      }) });
    });
  }
  async function get(path: string, vars: Partial<Env> = {}) {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(O + path), { ...envWithAssets(), ...KEY, ...vars } as Env, ctx);
    const text = await res.text();
    await waitOnExecutionContext(ctx);
    return { status: res.status, headers: res.headers, text };
  }
  const listedCards = async () => {
    const page = await get("/sitemap-cards-1.xml");
    return page.status === 404 ? [] : [...new Set(locsOf(page.text).map((u) => u.split("/").pop()!))];
  };

  beforeEach(() => env.CACHE.delete(CARD_SITEMAP_KEY));
  afterEach(() => { vi.restoreAllMocks(); });

  it("lists exactly the cards whose own page is indexable", async () => {
    const legacy = await card("Legacy general");
    const unrated = await card("Unrated general", { rating: null as unknown as string });
    const open = await managed("Managed public");
    const teen = await managed("Managed teen", {}, { rating: "PG15" });
    const revoked = await managed("Provider private");
    const suspended = await managed("Provider suspended");
    const hidden = [
      await card("Adult", { rating: "R" }),
      await managed("Managed adult", {}, { rating: "R" }),
      await card("Draft", {}, "pending"),
      await card("Rejected", {}, "rejected"),
      await card("Withdrawn", {}, "unshared"),
      await card("Blocked", { public_blocked: 1 }),
      await card("Provider blocked", { provider_public_blocked: 1 }),
      await managed("Off the board", {}, { board_hidden: 1 }),
      await managed("Private work", { access: "private" }),
      await managed("Unlisted work", { access: "unlisted" }),
      await managed("Delisted work", { restriction: "delisted" }),
      await managed("Suspended work", { restriction: "suspended" }),
      await managed("Changing work", { sync: "changing" }),
      revoked, suspended,
    ];
    const retired = await card("Retired author");
    await env.DB.prepare("UPDATE members SET account_class='test' WHERE id=?").bind(await makeMember(retired.author)).run();
    hidden.push(retired);
    // 沒納管的舊卡下榜後，卡片頁目前仍可索引；sitemap 照 currentCardAccess 的 indexable 不列
    const legacyOffBoard = await card("Legacy off the board", { board_hidden: 1 });
    provider([{ source: revoked.source, as: "private" }, { source: suspended.source, as: "suspended" }]);

    await refreshCardSitemap(cardEnv());
    const shown = [legacy, unrated, open, teen];
    expect(await listedCards()).not.toContain(legacyOffBoard.id);
    expect(await listedCards()).toEqual(shown.map((c) => c.id).sort((a, b) => Number(a) - Number(b)));

    // 跟卡片頁本身對一次：收錄的頁可索引、canonical 就是 sitemap 那個網址；沒收錄的頁一律不可索引
    for (const c of shown) for (const prefix of ["", "/en"]) {
      const page = await get(`${prefix}/cards/${c.id}`);
      expect(page.status, c.id).toBe(200);
      expect(page.headers.get("X-Robots-Tag"), c.id).toBeNull();
      expect(page.text).toContain(`<link rel="canonical" href="${O}${prefix}/cards/${c.id}">`);
    }
    for (const c of hidden) {
      const page = await get(`/cards/${c.id}`);
      if (page.status === 200) expect(page.headers.get("X-Robots-Tag") ?? "", c.id).toContain("noindex");
      else expect(page.status, c.id).toBeGreaterThanOrEqual(400);
    }
    expect(await opsMetrics(env.DB)).toContain('hearthroom_card_sitemap_total{operation="build",outcome="success"} 1');
  });

  it("lists every language version at its canonical primary-domain URL", async () => {
    const c = await card("Localized");
    await refreshCardSitemap(cardEnv());
    const page = await get("/sitemap-cards-1.xml");
    expect(page.headers.get("Content-Type")).toContain("application/xml");
    expect(page.headers.get("Cache-Control")).toBe("public, max-age=3600");
    expect(locsOf(page.text)).toEqual(["", "/zh-Hans", "/en", "/ja", "/ko"].map((l) => `${O}${l}/cards/${c.id}`));
    expect(page.text).toContain(`<lastmod>${new Date(1_792_000_000_000).toISOString()}</lastmod>`);
  });

  it("keeps /sitemap.xml as the entry and splits cards at the page limit", async () => {
    const index = async () => locsOf((await get("/sitemap.xml")).text);
    const save = (n: number) => env.CACHE.put(CARD_SITEMAP_KEY, JSON.stringify(Array.from({ length: n }, (_, i) => [100001 + i, 1_792_000_000_000 + i])));
    expect(await index()).toEqual([`${O}/sitemap-pages.xml`]);
    expect((await get("/sitemap-cards-1.xml")).status).toBe(404);

    await save(CARDS_PER_SITEMAP);
    expect(await index()).toEqual([`${O}/sitemap-pages.xml`, `${O}/sitemap-cards-1.xml`]);
    expect((await get("/sitemap-cards-2.xml")).status).toBe(404);

    await save(CARDS_PER_SITEMAP + 1);
    expect(await index()).toEqual([`${O}/sitemap-pages.xml`, `${O}/sitemap-cards-1.xml`, `${O}/sitemap-cards-2.xml`]);
    const [one, two] = await Promise.all([get("/sitemap-cards-1.xml"), get("/sitemap-cards-2.xml")]);
    // 協定上限：一份五萬個網址
    expect(locsOf(one.text)).toHaveLength(CARDS_PER_SITEMAP * 5);
    expect(locsOf(one.text).length).toBeLessThanOrEqual(50_000);
    expect(locsOf(two.text)[0]).toBe(`${O}/cards/${100001 + CARDS_PER_SITEMAP}`);
    expect(locsOf(two.text)).toHaveLength(5);
    for (const bad of ["0", "01", "3", "x", "99999999999999999999"]) expect((await get(`/sitemap-cards-${bad}.xml`)).status, bad).toBe(404);
  });

  it("never reads cards on a request", async () => {
    await card("Cached");
    await refreshCardSitemap(cardEnv());
    const { queries, db } = recordD1(env.DB);
    for (const path of ["/sitemap.xml", "/sitemap-cards-1.xml"]) expect((await get(path, { DB: db })).status).toBe(200);
    expect(queries.filter((sql) => /\bcards\b/.test(sql))).toEqual([]);
  });

  it("keeps the last list when the visibility check is unavailable", async () => {
    const c = await managed("Still public");
    const network = provider();
    await refreshCardSitemap(cardEnv());
    network.mockImplementation(async () => new Response("down", { status: 400 }));
    await expect(refreshCardSitemap(cardEnv())).rejects.toThrow();
    expect(await listedCards()).toEqual([c.id]);
    expect(await opsMetrics(env.DB)).toContain('hearthroom_card_sitemap_total{operation="build",outcome="error"} 1');
  });

  it("is rebuilt once an hour", async () => {
    const c = await card("Hourly");
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}", { status: 503 }));
    const tick = async (minute: number) => {
      const ctx = createExecutionContext();
      await worker.scheduled(createScheduledController({ cron: "*/5 * * * *", scheduledTime: Date.UTC(2026, 11, 17, 9, minute) }), cardEnv(), ctx);
      await waitOnExecutionContext(ctx);
    };
    await tick(30);
    expect(await listedCards()).toEqual([]);
    await tick(35);
    expect(await listedCards()).toEqual([c.id]);
  });
});
