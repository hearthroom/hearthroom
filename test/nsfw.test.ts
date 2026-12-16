import { resetMaintenanceMemo } from '../src/maintenance';
import {approveFixtureResponse} from './hosted-fixture';
/**
 * 成人內容（owner 2026-09-08）：本站自己的分級，不讀供應商的。
 *
 *   - 作者提交時必須宣告；在榜的卡改了宣告視同內容變了，要重審。
 *   - 預設全站不展示：榜單、標籤、作者榜、單一作者頁、卡片頁、分享預覽都當它不存在。
 *   - 成員驗過年齡並開了開關才看得到；權限每次驗，內部快取按內容分級隔離。
 *   - 審核人要驗過年齡才能領成人內容的單。
 */
import { SELF, createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import { boardCache } from "../src/index";
import { upstream } from "../src/upstream";
import { ADULT_CONSENT_VERSION } from "../shared/adult-consent";
import { vi } from "vitest";
import { ratingBody, bearer, envWithAssets, identities, makeMember, makeReviewer, resetDb, restoreUpstream, reviewOff, reviewOn, reviewUpstream, rolesOnMainSite, testHandle, recordD1 } from "./helpers";

const AUTHOR = 10001;
const VIEWER = 40004;
const REVIEWER = 20001;

beforeEach(async () => {
  await resetDb();
  boardCache.namespace = `board-${Math.random()}`;
  identities({ "author-token": AUTHOR, "viewer-token": VIEWER, "rev-token": REVIEWER });
  rolesOnMainSite(
    { roleId: "role-safe", authorNumId: AUTHOR, name: "白天的卡" },
    { roleId: "role-adult", authorNumId: AUTHOR, name: "深夜的卡" },
  );
});
afterEach(() => { vi.restoreAllMocks(); restoreUpstream(); });

const submit = (roleId: string, body: Record<string, unknown>, token = "author-token") =>
  SELF.fetch("https://c.test/v1/cards", { method: "POST", headers: { "Content-Type": "application/json", ...bearer(token) }, body: JSON.stringify({operationId:crypto.randomUUID(),...({ roleId, ...body })}) });
const settings = (body: Record<string, unknown>, token = "viewer-token") =>
  SELF.fetch("https://c.test/v1/me/settings", { method: "POST", headers: { "Content-Type": "application/json", ...bearer(token) }, body: JSON.stringify(body) });
const json = async (res: Response) => (await res.json()) as any;
const ids = (b: { items: { sourceRoleId: string }[] }) => b.items.map((i) => i.sourceRoleId).sort();

/** 透過正式封存與審核流程建立兩張公開測試卡。 */
async function listTwo() {
  expect((await approveFixtureResponse(await submit("role-safe", { ...ratingBody(false) }))).status).toBe(201);
  expect((await approveFixtureResponse(await submit("role-adult", { ...ratingBody(true) }))).status).toBe(201);
}
const adultBirthdate = () => { const d = new Date(); return `${d.getUTCFullYear() - 20}-01-01`; };
const minorBirthdate = () => { const d = new Date(); return `${d.getUTCFullYear() - 15}-01-01`; };

describe("提交時的宣告", () => {
  it("沒附分級問卷不收", async () => {
    const res = await submit("role-safe", {});
    expect(res.status).toBe(400);
    expect((await json(res)).error).toBe("rating_required");
  });

  it("宣告寫進卡片；沒開開關的人看榜、看標籤、看作者頁、看單卡、看分享預覽都當它不存在", async () => {
    await listTwo();
    expect(ids(await json(await SELF.fetch("https://c.test/v1/cards?zone=all&a=1")))).toEqual(["role-safe"]);
    const adult = await env.DB.prepare("SELECT id, rating FROM cards WHERE source_role_id = 'role-adult'").first<{ id: string; rating: string }>();
    expect(adult?.rating).toBe('R');
    // 沒登入／沒開：403 adult_content，內容一個欄位都不給（前端據此畫登入或驗年齡的門）
    const anon = await SELF.fetch(`https://c.test/v1/cards/${adult!.id}`);
    expect(anon.status).toBe(403);
    const anonBody = await json(anon);
    expect(anonBody.error).toBe("adult_content");
    expect(anonBody.name).toBeUndefined();
    expect((await SELF.fetch(`https://c.test/v1/cards/${adult!.id}?nsfw=1`, { headers: bearer("viewer-token") })).status).toBe(403);
    // 作者頁只算一般內容
    const me = await json(await SELF.fetch("https://c.test/v1/me", { headers: bearer() }));
    expect((await json(await SELF.fetch(`https://c.test/v1/authors/${me.handle}`))).cardCount).toBe(1);
    // 分享預覽：抓取器沒有身分，成人內容回沒有卡片資訊的殼（200，前端畫門），不洩漏標題
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(`https://c.test/cards/${adult!.id}`), envWithAssets(), ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain("深夜的卡");
  });
});

describe("榜單權限與快取", () => {
  it("成人榜單重用結果，但每次仍驗權限，關閉或失效立即只剩一般內容", async () => {
    await listTwo();
    await makeMember(VIEWER);
    await settings({ showNsfw: true, birthdate: adultBirthdate(), consentVersion: ADULT_CONSENT_VERSION });
    const url = "https://c.test/v1/cards?zone=all&nsfw=1";
    const first = await SELF.fetch(url, { headers: bearer("viewer-token") });
    expect(first.headers.get("X-Cache")).toBe("miss");
    expect(ids(await json(first))).toEqual(["role-adult", "role-safe"]);
    const second = await SELF.fetch(url, { headers: bearer("viewer-token") });
    expect(second.headers.get("X-Cache")).toBe("hit");
    expect(second.headers.get("Cache-Control")).toBe("private, no-store");
    expect(second.headers.get("Server-Timing")).toContain("access;dur=");
    expect(second.headers.get("Server-Timing")).toContain("moderation;dur=");
    expect(second.headers.get("Server-Timing")).toContain("cache;dur=");
    expect(second.headers.get("Server-Timing")).not.toContain("query;dur=");
    expect(ids(await json(second))).toEqual(["role-adult", "role-safe"]);
    expect(ids(await json(await SELF.fetch(url)))).toEqual(["role-safe"]);
    expect(ids(await json(await SELF.fetch(url, { headers: bearer("invalid") })))).toEqual(["role-safe"]);
    await settings({ showNsfw: false });
    expect(ids(await json(await SELF.fetch(url, { headers: bearer("viewer-token") })))).toEqual(["role-safe"]);
  });

  it("暖成人榜單重驗候選與政策，不重新排序，也不快取上游身分", async () => {
    await listTwo();
    await makeMember(VIEWER);
    await settings({ showNsfw: true, birthdate: adultBirthdate(), consentVersion: ADULT_CONSENT_VERSION });
    const req = new Request("https://c.test/v1/cards?nsfw=1", { headers: bearer("viewer-token") });
    const warm = createExecutionContext();
    await worker.fetch(req.clone(), env, warm);
    await waitOnExecutionContext(warm);
    const { queries, db } = recordD1(env.DB);
    const measured = { ...env, DB: db };
    const identity = vi.spyOn(upstream, "fetchMe");
    const ctx = createExecutionContext();
    resetMaintenanceMemo(); // 量測的這個請求照舊讀一次維護開關（開關在實例內共用 60 秒）
    const result = await worker.fetch(req.clone(), measured, ctx);
    await waitOnExecutionContext(ctx);
    expect(result.headers.get("X-Cache")).toBe("hit");
    // Keep the same live authorization reads; presentation now adds one bounded
    // query after selection instead of decorating every cached candidate.
    expect(queries).toHaveLength(9);
    expect(queries[0]).toContain("community_settings");
    expect(queries.filter(sql=>sql.trim().startsWith('INSERT'))).toHaveLength(1);
    expect(queries.find(sql=>sql.trim().startsWith('INSERT'))).toContain('ops_metrics');
    expect(queries.some(sql=>sql.includes('c.id IN(SELECT value FROM json_each'))).toBe(true);
    expect(queries.filter(sql=>sql.includes("managed_work_access")&&sql.includes("json_each(?)"))).toHaveLength(1);
    expect(queries.some(sql=>/ORDER BY/i.test(sql))).toBe(false);
    expect(identity).toHaveBeenCalledTimes(1);
  });

  it("觀看榜單不更新會員資料", async () => {
    await listTwo();
    await makeMember(VIEWER);
    await settings({ showNsfw: true, birthdate: adultBirthdate(), consentVersion: ADULT_CONSENT_VERSION });
    await env.DB.prepare("UPDATE members SET display_name=NULL WHERE id=?").bind(`member-${VIEWER}`).run();
    await env.DB.exec("CREATE TRIGGER board_no_member_write BEFORE UPDATE ON members BEGIN SELECT RAISE(ABORT, 'read only'); END;");
    try {
      const result = await SELF.fetch("https://c.test/v1/cards?nsfw=1", { headers: bearer("viewer-token") });
      expect(ids(await json(result))).toEqual(["role-adult", "role-safe"]);
    } finally { await env.DB.exec("DROP TRIGGER board_no_member_write"); }
  });
});

describe("成人內容開關與年齡驗證", () => {
  it("沒生日開不了；未滿 18 回 403 且什麼都不存；滿 18 才開，之後關掉再開不用再填", async () => {
    await makeMember(VIEWER);
    let res = await settings({ showNsfw: true, consentVersion: ADULT_CONSENT_VERSION });
    expect(res.status).toBe(400);
    expect((await json(res)).error).toBe("birthdate_required");

    res = await settings({ showNsfw: true, birthdate: minorBirthdate(), consentVersion: ADULT_CONSENT_VERSION });
    expect(res.status).toBe(403);
    expect((await json(res)).error).toBe("underage");
    const row = await env.DB.prepare("SELECT show_nsfw, age_verified_at, adult_consent_version FROM members WHERE id = ?").bind(`member-${VIEWER}`).first<any>();
    expect(row).toMatchObject({ show_nsfw: 0, age_verified_at: null, adult_consent_version: null });

    expect((await settings({ showNsfw: true, birthdate: "not-a-date", consentVersion: ADULT_CONSENT_VERSION })).status).toBe(400);

    res = await settings({ showNsfw: true, birthdate: adultBirthdate(), consentVersion: ADULT_CONSENT_VERSION });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ showNsfw: true, ageVerified: true, adultConsent: true, hiddenTags: [], followingVisibility: 'count', followersVisibility: 'count', countryRegion: 'TW' });
    // 生日不落庫：成員表只有驗證時間；同意記版本與時間
    const cols = await env.DB.prepare("SELECT * FROM members WHERE id = ?").bind(`member-${VIEWER}`).first<Record<string, unknown>>();
    expect(Object.keys(cols!)).not.toContain("birthdate");
    expect(cols!.age_verified_at).toBeGreaterThan(0);
    expect(cols!.adult_consent_version).toBe(ADULT_CONSENT_VERSION);
    expect(cols!.adult_consented_at).toBeGreaterThan(0);

    // 關掉再開：年齡與同意都留著，不必再帶
    expect(await json(await settings({ showNsfw: false }))).toEqual({ showNsfw: false, ageVerified: true, adultConsent: true, hiddenTags: [], followingVisibility: 'count', followersVisibility: 'count', countryRegion: 'TW' });
    expect(await json(await settings({ showNsfw: true }))).toEqual({ showNsfw: true, ageVerified: true, adultConsent: true, hiddenTags: [], followingVisibility: 'count', followersVisibility: 'count', countryRegion: 'TW' });
    const me = await json(await SELF.fetch("https://c.test/v1/me", { headers: bearer("viewer-token") }));
    expect(me).toMatchObject({ showNsfw: true, ageVerified: true, adultConsent: true, hiddenTags: [] });
  });

  it("沒同意聲明開不了：只帶生日回 400 consent_required，年齡也不記", async () => {
    await makeMember(VIEWER);
    let res = await settings({ showNsfw: true, birthdate: adultBirthdate() });
    expect(res.status).toBe(400);
    expect((await json(res)).error).toBe("consent_required");
    res = await settings({ showNsfw: true, birthdate: adultBirthdate(), consentVersion: ADULT_CONSENT_VERSION - 1 });
    expect((await json(res)).error).toBe("consent_required");
    const row = await env.DB.prepare("SELECT show_nsfw, age_verified_at, adult_consent_version FROM members WHERE id = ?").bind(`member-${VIEWER}`).first<any>();
    expect(row).toMatchObject({ show_nsfw: 0, age_verified_at: null, adult_consent_version: null });
  });

  it("驗過年齡但同意的是舊版聲明：視同沒開，看不到成人卡；重新同意（不必再填生日）才打開", async () => {
    await listTwo();
    await makeMember(VIEWER);
    await env.DB.prepare("UPDATE members SET show_nsfw = 1, age_verified_at = 1, adult_consent_version = NULL WHERE id = ?").bind(`member-${VIEWER}`).run();

    const me = await json(await SELF.fetch("https://c.test/v1/me", { headers: bearer("viewer-token") }));
    expect(me).toMatchObject({ showNsfw: false, ageVerified: true, adultConsent: false });
    const list = await json(await SELF.fetch("https://c.test/v1/cards?zone=all&nsfw=1", { headers: bearer("viewer-token") }));
    expect(ids(list)).toEqual(["role-safe"]);

    let res = await settings({ showNsfw: true });
    expect(res.status).toBe(400);
    expect((await json(res)).error).toBe("consent_required");

    res = await settings({ showNsfw: true, consentVersion: ADULT_CONSENT_VERSION });
    expect(await json(res)).toEqual({ showNsfw: true, ageVerified: true, adultConsent: true, hiddenTags: [], followingVisibility: 'count', followersVisibility: 'count', countryRegion: 'TW' });
    const after = await json(await SELF.fetch("https://c.test/v1/cards?zone=all&nsfw=1&b=2", { headers: bearer("viewer-token") }));
    expect(ids(after)).toEqual(["role-adult", "role-safe"]);
  });

  it("不想看的類型：只收目錄裡的鍵、去重排序；存在成員上、/v1/me 帶回；不動成人開關；兩樣都沒給回 400", async () => {
    await makeMember(VIEWER);
    let res = await settings({ hiddenTags: ["womens-fiction", "r18g", "womens-fiction"] });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ showNsfw: false, ageVerified: false, adultConsent: false, hiddenTags: ["r18g", "womens-fiction"], followingVisibility: 'count', followersVisibility: 'count', countryRegion: 'TW' });
    const me = await json(await SELF.fetch("https://c.test/v1/me", { headers: bearer("viewer-token") }));
    expect(me.hiddenTags).toEqual(["r18g", "womens-fiction"]);

    res = await settings({ hiddenTags: ["no-such-key"] });
    expect(res.status).toBe(400);
    expect((await json(res)).error).toBe("unknown_tag");
    expect((await settings({ hiddenTags: "r18g" })).status).toBe(400);
    expect((await settings({})).status).toBe(400);
    // 沒動成人開關；清空也行
    expect(await json(await settings({ hiddenTags: [] }))).toEqual({ showNsfw: false, ageVerified: false, adultConsent: false, hiddenTags: [], followingVisibility: 'count', followersVisibility: 'count', countryRegion: 'TW' });
    // 開成人開關時隱藏名單留著
    await settings({ hiddenTags: ["r18g"] });
    expect(await json(await settings({ showNsfw: true, birthdate: adultBirthdate(), consentVersion: ADULT_CONSENT_VERSION }))).toEqual({ showNsfw: true, ageVerified: true, adultConsent: true, hiddenTags: ["r18g"], followingVisibility: 'count', followersVisibility: 'count', countryRegion: 'TW' });
  });

  it("開了的人看得到：榜單、單卡、作者頁都帶成人內容，而且回應禁止瀏覽器共用快取", async () => {
    await listTwo();
    await makeMember(VIEWER);
    await settings({ showNsfw: true, birthdate: adultBirthdate(), consentVersion: ADULT_CONSENT_VERSION });
    const list = await SELF.fetch("https://c.test/v1/cards?zone=all&nsfw=1&b=1", { headers: bearer("viewer-token") });
    expect(list.headers.get("Cache-Control")).toBe("private, no-store");
    expect(list.headers.get("X-Cache")).toBe("miss");
    const body = await json(list);
    expect(ids(body)).toEqual(["role-adult", "role-safe"]);
    expect(body.items.find((i: any) => i.sourceRoleId === "role-adult").rating).toBe("R");

    const adult = await env.DB.prepare("SELECT id FROM cards WHERE source_role_id = 'role-adult'").first<{ id: string }>();
    const detail = await SELF.fetch(`https://c.test/v1/cards/${adult!.id}?nsfw=1`, { headers: bearer("viewer-token") });
    expect(detail.status).toBe(200);
    expect(detail.headers.get("Cache-Control")).toBe("private, no-store");

    const me = await json(await SELF.fetch("https://c.test/v1/me", { headers: bearer() }));
    expect((await json(await SELF.fetch(`https://c.test/v1/authors/${me.handle}?nsfw=1`, { headers: bearer("viewer-token") }))).cardCount).toBe(2);
    // 匿名作者榜維持一般內容。
    const authors = await json(await SELF.fetch("https://c.test/v1/authors?zone=all&c=1"));
    expect(authors.items[0].cardCount).toBe(1);
  });

  it("?nsfw=1 但 token 不對：當沒開，回一般內容；之後匿名同一個網址拿到的也是一般內容、不是別人的快取", async () => {
    await listTwo();
    const bad = await SELF.fetch("https://c.test/v1/cards?zone=all&nsfw=1&d=1", { headers: bearer("nobody-token") });
    expect(bad.status).toBe(200);
    expect(ids(await json(bad))).toEqual(["role-safe"]);
    const anon = await SELF.fetch("https://c.test/v1/cards?zone=all&nsfw=1&d=1");
    expect(ids(await json(anon))).toEqual(["role-safe"]);
    // 開了的人打同一個網址：拿到成人內容而不是剛剛進快取的那份
    await makeMember(VIEWER);
    await settings({ showNsfw: true, birthdate: adultBirthdate(), consentVersion: ADULT_CONSENT_VERSION });
    const ok = await SELF.fetch("https://c.test/v1/cards?zone=all&nsfw=1&d=1", { headers: bearer("viewer-token") });
    expect(ids(await json(ok))).toEqual(["role-adult", "role-safe"]);
  });
});

describe("審核", () => {
  beforeEach(() => {
    reviewUpstream();
    reviewOn();
  });
  afterEach(() => { reviewOff(); });

  it("佇列與詳情帶著作者的宣告；沒驗年齡的審核人領不了成人內容的單", async () => {
    await makeReviewer(REVIEWER);
    expect((await submit("role-adult", { ...ratingBody(true) })).status).toBe(201);
    const q = await json(await SELF.fetch("https://c.test/v1/review/queue", { headers: bearer("rev-token") }));
    expect(q.items[0].rating).toBe('R');
    const claim = await SELF.fetch(`https://c.test/v1/review/${q.items[0].id}/claim`, { method: "POST", headers: bearer("rev-token") });
    expect(claim.status).toBe(403);
    expect((await json(claim)).error).toBe("age_verification_required");
    // 驗過年齡（不必開展示開關）就能領
    await settings({ showNsfw: true, birthdate: adultBirthdate(), consentVersion: ADULT_CONSENT_VERSION }, "rev-token");
    await settings({ showNsfw: false }, "rev-token");
    expect((await SELF.fetch(`https://c.test/v1/review/${q.items[0].id}/claim`, { method: "POST", headers: bearer("rev-token") })).status).toBe(200);
    const detail = await json(await SELF.fetch(`https://c.test/v1/review/${q.items[0].id}/detail`, { headers: bearer("rev-token") }));
    expect(detail.submission.rating).toBe('R');
  });

  it("內容分級跟著版本；待審版本不可改寫，已公開分級保留到新版本核准", async () => {
    const first=await submit("role-safe",{...ratingBody(false)}); expect(first.status).toBe(201);
    expect((await submit("role-safe",{...ratingBody(true)})).status).toBe(409);
    await approveFixtureResponse(first);
    const res=await submit("role-safe",{...ratingBody(true)});expect(res.status).toBe(200);
    expect(await env.DB.prepare("SELECT status,rating FROM cards WHERE source_role_id='role-safe'").first()).toEqual({status:'approved',rating:'G'});
    expect(await env.DB.prepare("SELECT kind,rating FROM review_submissions WHERE status='pending'").first()).toEqual({kind:'re',rating:'R'});
    await approveFixtureResponse(res);
    expect(await env.DB.prepare("SELECT status,rating FROM cards WHERE source_role_id='role-safe'").first()).toEqual({status:'approved',rating:'R'});
  });
});

describe("本站登入 cookie 直接放行單卡", () => {
  // 卡片頁第一次讀卡時還沒有 token：同源請求自動帶的登入 cookie 就要夠用，
  // 否則開了成人內容的人重新整理會先看到成人門、等兩趟往返才出卡（玩家回報 2026-09-26）。
  const origin = "https://c.test";
  const cookieEnv = () => ({ ...env, AUTH_ENABLED: "true", AUTH_ALLOWED_ORIGINS: origin,
    AUTH_KEYRING: JSON.stringify({ active: "test", keys: { test: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" } }) });
  async function siteSession(accountNumId: number, raw = `session-${accountNumId}`, at = origin): Promise<string> {
    const memberId = await makeMember(accountNumId);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw)));
    const tokenHash = btoa(String.fromCharCode(...digest)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    await env.DB.prepare("INSERT INTO account_sessions VALUES (?,?,?,?,?,?,?)")
      .bind(tokenHash, memberId, "arkolink", String(accountNumId), at, Date.now(), Date.now() + 86400000).run();
    return `__Host-hr-session=${raw}`;
  }
  async function read(path: string, cookie?: string) {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(`${origin}${path}`, { headers: cookie ? { Cookie: cookie } : {} }), cookieEnv(), ctx);
    await waitOnExecutionContext(ctx);
    return res;
  }
  const adultId = async () => (await env.DB.prepare("SELECT id FROM cards WHERE source_role_id = 'role-adult'").first<{ id: string }>())!.id;

  it("開了成人內容的人：不帶 token 也不帶 ?nsfw=1，第一次讀卡與平台就拿得到，回應不進任何快取", async () => {
    await listTwo();
    const cookie = await siteSession(VIEWER);
    await settings({ showNsfw: true, birthdate: adultBirthdate(), consentVersion: ADULT_CONSENT_VERSION });
    const id = await adultId();
    const card = await read(`/v1/cards/${id}`, cookie);
    expect(card.status).toBe(200);
    expect((await json(card)).name).toBe("深夜的卡");
    expect(card.headers.get("Cache-Control")).toBe("private, no-store");
    expect((await read(`/v1/cards/${id}/platforms`, cookie)).status).toBe(200);
    // 讀取不續期、不改 cookie：讀取複本上不能觸發寫入
    expect(card.headers.get("Set-Cookie")).toBeNull();
  });

  it("bearer 讀成人卡時，地區與成人偏好共用一筆成員查詢", async () => {
    await listTwo();
    await makeMember(VIEWER);
    await settings({ showNsfw: true, birthdate: adultBirthdate(), consentVersion: ADULT_CONSENT_VERSION });
    const id = await adultId();
    const {queries, db} = recordD1(env.DB);
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(`${origin}/v1/cards/${id}`, {headers: bearer("viewer-token")}), {...cookieEnv(), DB: db}, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(200);
    expect(queries.filter(sql => sql.includes("SELECT country_region") && sql.includes("FROM member_connections"))).toHaveLength(1);
  });

  it("撤銷 cookie 後，下個成年卡請求立刻失去權限", async () => {
    await listTwo();
    const cookie = await siteSession(VIEWER);
    await settings({ showNsfw: true, birthdate: adultBirthdate(), consentVersion: ADULT_CONSENT_VERSION });
    const path = `/v1/cards/${await adultId()}`;
    expect((await read(path, cookie)).status).toBe(200);
    const ctx = createExecutionContext();
    const logout = await worker.fetch(new Request(`${origin}/v1/auth/logout`, {
      method: "POST", headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json", "X-Hearthroom-Request": "1" }, body: "{}",
    }), cookieEnv(), ctx);
    await waitOnExecutionContext(ctx);
    expect(logout.status, await logout.text()).toBe(200);
    expect((await read(path, cookie)).status).toBe(403);
  });

  it("沒開、沒驗年齡、cookie 不對或網域不在允許清單：一律照舊是成人門", async () => {
    await listTwo();
    const id = await adultId();
    const cookie = await siteSession(VIEWER);
    const off = await read(`/v1/cards/${id}`, cookie);
    expect(off.status).toBe(403);
    expect((await json(off)).error).toBe("adult_content");
    await settings({ showNsfw: true, birthdate: adultBirthdate(), consentVersion: ADULT_CONSENT_VERSION });
    expect((await read(`/v1/cards/${id}`, "__Host-hr-session=forged")).status).toBe(403);
    const elsewhere = createExecutionContext();
    const res = await worker.fetch(new Request(`${origin}/v1/cards/${id}`, { headers: { Cookie: cookie } }), { ...env, AUTH_ENABLED: "true", AUTH_ALLOWED_ORIGINS: "https://other.test" }, elsewhere);
    await waitOnExecutionContext(elsewhere);
    expect(res.status).toBe(403);
    await settings({ showNsfw: false });
    expect((await read(`/v1/cards/${id}`, cookie)).status).toBe(403);
  });

  it("開了成人內容的人打開成人卡的網頁：HTML 殼先把卡片圖下載起來；這份不進任何快取", async () => {
    await listTwo();
    const cookie = await siteSession(VIEWER);
    await settings({ showNsfw: true, birthdate: adultBirthdate(), consentVersion: ADULT_CONSENT_VERSION });
    const id = await adultId();
    const page = async (cookieHeader?: string) => {
      const ctx = createExecutionContext();
      const res = await worker.fetch(new Request(`${origin}/cards/${id}`, { headers: cookieHeader ? { Cookie: cookieHeader } : {} }), { ...envWithAssets(), AUTH_ENABLED: "true", AUTH_ALLOWED_ORIGINS: origin }, ctx);
      await waitOnExecutionContext(ctx);
      return { res, html: await res.text() };
    };
    const mine = await page(cookie);
    expect(mine.res.status).toBe(200);
    expect(mine.html).toContain('rel="preload" as="image"');
    expect(mine.res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mine.res.headers.get("Vary")).toBe("Cookie");
    // 只多那一行：標題與分享資訊照樣不給
    expect(mine.html).not.toContain("深夜的卡");
    // 沒登入、或開關關著：原本那份沒有任何卡片資訊的殼
    const anon = await page();
    expect(anon.html).not.toContain('rel="preload" as="image"');
    await settings({ showNsfw: false });
    expect((await page(cookie)).html).not.toContain('rel="preload" as="image"');
  });

  it.each(["/v1/me/push/subscription", "/v1/me/header-summary", "/v1/me/community/notifications/summary", "/v1/me/conversations", "/v1/announcements?summary=1"])(
    "同次讀取共用排除與登入查詢，下一次仍重驗 %s", async path => {
      vi.spyOn(upstream, "fetchCommunityStatus").mockResolvedValue({ admin: false, featuredUsed: 0, featuredQuota: 0 });
      const cookie = await siteSession(VIEWER);
      const {queries, db} = recordD1(env.DB);
      const identity = vi.spyOn(upstream, "fetchMe");
      const request = async () => {
        const ctx = createExecutionContext();
        const res = await worker.fetch(new Request(origin + path, {
          headers: { Cookie: cookie, ...bearer("viewer-token") },
        }), {...cookieEnv(), DB: db}, ctx);
        await waitOnExecutionContext(ctx);
        return res.status;
      };
      expect(await request()).toBe(200);
      expect(identity).not.toHaveBeenCalled();
      expect(queries.filter(sql => /account_sessions|qa_session_exclusion/.test(sql))).toHaveLength(1);
      if(path==='/v1/me/header-summary'){
        queries.length=0;
        expect(await request()).toBe(200);
        const reads=queries.filter(sql=>/^\s*(SELECT|WITH)/i.test(sql));
        expect(reads).toHaveLength(2);
        expect(reads[0]).toContain('account_sessions');
        expect(reads[1]).toContain('community_notifications');
      }
      await env.DB.prepare("DELETE FROM account_sessions").run();
      expect(await request()).toBe(200);
      expect(identity).toHaveBeenCalledTimes(1);
    },
  );

  it("skips session SQL only on resources without product events", async () => {
    const cookie = await siteSession(VIEWER);
    const {queries, db} = recordD1(env.DB);
    const settings = {...cookieEnv(), DB: db, ASSETS: {fetch: async () => new Response("ok")} as unknown as Fetcher};
    for (const path of ["/assets/app.js", "/v1/auth/config", "/v1/community/config", "/v1/push/config", "/v1/site-notice"]) {
      const ctx = createExecutionContext();
      await worker.fetch(new Request(origin + path, {headers:{Cookie:cookie}}), settings, ctx);
      await waitOnExecutionContext(ctx);
      expect(queries.filter(sql => /account_sessions|qa_session_exclusion/.test(sql)), path).toEqual([]);
    }
    await env.DB.prepare("INSERT INTO qa_session_exclusion SELECT token_hash,expires_at FROM account_sessions").run();
    const ctx = createExecutionContext();
    const r = await worker.fetch(new Request(origin + "/v1/analytics/session", {method:"POST", headers:{Cookie:cookie}}), settings, ctx);
    await waitOnExecutionContext(ctx);
    expect(await r.json()).toEqual({enabled:false});
  });

  it("不讀登入身分的路由只查 QA 排除", async () => {
    const cookie = await siteSession(VIEWER);
    const {queries, db} = recordD1(env.DB);
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(`${origin}/v1/providers`, {headers: {Cookie: cookie}}), {...cookieEnv(), DB: db}, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(200);
    expect(queries.filter(sql => sql.includes("qa_session_exclusion"))).toHaveLength(1);
    expect(queries.some(sql => sql.includes("member_connections"))).toBe(false);
  });

  it("靠 cookie 認人的暖成人榜單批次重驗候選政策，不問供應商", async () => {
    await listTwo();
    const cookie = await siteSession(VIEWER);
    await settings({ showNsfw: true, birthdate: adultBirthdate(), consentVersion: ADULT_CONSENT_VERSION });
    const req = () => new Request(`${origin}/v1/cards?zone=all&nsfw=1`, { headers: { Cookie: cookie } });
    const warm = createExecutionContext();
    await worker.fetch(req(), cookieEnv(), warm);
    await waitOnExecutionContext(warm);
    const { queries, db } = recordD1(env.DB);
    const measured = { ...cookieEnv(), DB: db };
    await worker.fetch(new Request(`${origin}/v1/providers`), measured, createExecutionContext());
    queries.length = 0;
    const identity = vi.spyOn(upstream, "fetchMe");
    const ctx = createExecutionContext();
    resetMaintenanceMemo();
    const res = await worker.fetch(req(), measured, ctx);
    await waitOnExecutionContext(ctx);
    expect(ids(await json(res))).toEqual(["role-adult", "role-safe"]);
    expect(res.headers.get("X-Cache")).toBe("hit");
    const sessionReads = queries.filter(sql => /account_sessions|qa_session_exclusion/.test(sql));
    expect(sessionReads, queries.join("\n---\n")).toHaveLength(1);
    expect(sessionReads[0]).toContain("qa_session_exclusion");
    expect(sessionReads[0]).toContain("account_sessions");
    expect(queries[0]).toContain("community_settings");
    expect(queries.filter(sql=>sql.trim().startsWith('INSERT'))).toHaveLength(1);
    expect(queries.find(sql=>sql.trim().startsWith('INSERT'))).toContain('ops_metrics');
    expect(queries.some(sql=>/ORDER BY/i.test(sql))).toBe(false);
    expect(identity).not.toHaveBeenCalled();
  });

  it("只靠 cookie 的榜單讀取照帳號開關：開頁第一次讀就是對的版本，並標明含不含成人內容", async () => {
    await listTwo();
    const cookie = await siteSession(VIEWER);
    await settings({ showNsfw: true, birthdate: adultBirthdate(), consentVersion: ADULT_CONSENT_VERSION });
    const on = await read("/v1/cards?zone=all", cookie);
    expect(ids(await json(on))).toEqual(["role-adult", "role-safe"]);
    expect(on.headers.get("X-Adult-Content")).toBe("1");
    expect(on.headers.get("Cache-Control")).toBe("private, no-store");
    // 匿名：一般版本，照走公開快取
    const anon = await read("/v1/cards?zone=all");
    expect(ids(await json(anon))).toEqual(["role-safe"]);
    expect(anon.headers.get("X-Adult-Content")).toBe("0");
    // 帶 token 的呼叫端自己說想不想看：沒帶 ?nsfw=1 仍是一般版本
    const ctx = createExecutionContext();
    const withToken = await worker.fetch(new Request(`${origin}/v1/cards?zone=all&b=1`, { headers: { Cookie: cookie, ...bearer("viewer-token") } }), cookieEnv(), ctx);
    await waitOnExecutionContext(ctx);
    expect(ids(await json(withToken))).toEqual(["role-safe"]);
    // 關掉開關：cookie 讀到的也立刻只剩一般內容
    await settings({ showNsfw: false });
    expect(ids(await json(await read("/v1/cards?zone=all&c=1", cookie)))).toEqual(["role-safe"]);
  });

  it("首頁 HTML 裡的第一屏榜單照看的人的開關：開了的人直接拿到成人版，這份不進任何快取", async () => {
    await listTwo();
    const site = "https://hearthroom.club";
    const cookie = await siteSession(VIEWER, "session-landing", site);
    await settings({ showNsfw: true, birthdate: adultBirthdate(), consentVersion: ADULT_CONSENT_VERSION });
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(`${site}/`, { headers: { Cookie: cookie } }), { ...envWithAssets(), AUTH_ENABLED: "true", AUTH_ALLOWED_ORIGINS: site }, ctx);
    await waitOnExecutionContext(ctx);
    const html = await res.text();
    const data = JSON.parse(/<script id="board-inline" type="application\/json">([\s\S]*?)<\/script>/.exec(html)![1]!);
    expect(data.page.adult).toBe(true);
    expect(data.page.items.map((i: { sourceRoleId: string }) => i.sourceRoleId).sort()).toEqual(["role-adult", "role-safe"]);
    // 類型張數只替沒登入的人放：登入的人的開關與隱藏類型由前端帶著自己讀
    expect(data.counts).toBeUndefined();
    // 帶著登入 cookie：前端在本機沒記過登入時，靠它先把首頁頂端排成登入後的樣子
    expect(data.session).toBe(true);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("沒有 cookie 的匿名榜單讀取不碰身分查詢", async () => {
    await listTwo();
    const { queries, db } = recordD1(env.DB);
    const ctx = createExecutionContext();
    await worker.fetch(new Request(`${origin}/v1/cards?zone=all`), { ...cookieEnv(), DB: db }, ctx);
    await waitOnExecutionContext(ctx);
    expect(queries.some((q) => q.includes("account_sessions"))).toBe(false);
  });
});
