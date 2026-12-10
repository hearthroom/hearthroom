import { approveFixtureResponse } from "./hosted-fixture";
import { SELF, env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bearer, identities, makeMember, myRolesOnUpstream, ratingBody, resetDb, restoreUpstream, rolesOnMainSite } from "./helpers";
import { quotaFor, weekWindow, weeklyLimitAt } from "../src/quota";

// 創作季第一期：台北 10-17 00:00 到 11-01 00:00。
const START = Date.UTC(2026, 9, 16, 16);
const END = Date.UTC(2026, 9, 31, 16);
const DAY = 86_400_000;
const ALICE = 10001;

async function campaign(over: { startsAt?: number; endsAt?: number; weeklyLimit?: number; status?: string } = {}) {
  const id = crypto.randomUUID();
  const startsAt = over.startsAt ?? START, endsAt = over.endsAt ?? END;
  await env.DB.prepare(
    `INSERT INTO card_reward_campaigns (id, slug, starts_at, ends_at, payout_deadline, weekly_limit, reward, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 10000, ?, 0, 0)`,
  ).bind(id, `t${id.slice(0, 8)}`, startsAt, endsAt, endsAt + 14 * DAY, over.weeklyLimit ?? 6, over.status ?? "active").run();
}

/** 直接落表：觸發器用 registered_at 判斷，這樣才量得到邊界前後一刻。 */
const insertAt = (roleId: string, at: number) =>
  env.DB.prepare("INSERT INTO card_registrations (provider, author_num_id, source_role_id, registered_at) VALUES ('arkolink', ?, ?, ?)").bind(ALICE, roleId, at).run();
const accepted = async (roleId: string, at: number) => {
  try {
    await insertAt(roleId, at);
    return true;
  } catch (e) {
    if (String(e).includes("weekly_quota_exceeded")) return false;
    throw e;
  }
};

beforeEach(async () => {
  await resetDb();
  await makeMember(ALICE);
});
afterEach(restoreUpstream);

describe("遷移 0071：中文活動名去掉「社」", () => {
  it("只改還是原名的第一期，外語名與其他欄位不動", async () => {
    await env.DB.prepare(
      `INSERT INTO card_reward_campaigns (id, slug, title, starts_at, ends_at, payout_deadline, weekly_limit, reward, status, created_at, updated_at)
       VALUES ('creator-season-1', 'creator-season', '{"zh-Hant":"綺夢社創作季","zh-Hans":"绮梦社创作季","en":"SukiSuki Creator Season"}', 1, 2, NULL, 6, 10000, 'active', 0, 0)`,
    ).run();
    const m = (env.TEST_MIGRATIONS as { name: string; queries: string[] }[]).find((x) => x.name.startsWith("0071_"))!;
    for (const q of m.queries) await env.DB.prepare(q).run();
    const row = (await env.DB.prepare("SELECT title, reward FROM card_reward_campaigns WHERE id = 'creator-season-1'").first<{ title: string; reward: number }>())!;
    expect(JSON.parse(row.title)).toEqual({ "zh-Hant": "綺夢創作季", "zh-Hans": "绮梦创作季", en: "SukiSuki Creator Season" });
    expect(row.reward).toBe(10000);
  });
});

// 延長後的結束：台北 12-01 00:00。
const EXTENDED_END = Date.UTC(2026, 10, 30, 16);

describe("遷移 0097：第一期延長一個月", () => {
  const run0097 = async () => {
    const m = (env.TEST_MIGRATIONS as { name: string; queries: string[] }[]).find((x) => x.name.startsWith("0097_"))!;
    for (const q of m.queries) await env.DB.prepare(q).run();
  };
  const seed = (endsAt: number) => env.DB.prepare(
    `INSERT INTO card_reward_campaigns (id, slug, starts_at, ends_at, payout_deadline, weekly_limit, reward, public_days, status, created_at, updated_at)
     VALUES ('creator-season-1', 'creator-season', ?, ?, NULL, 6, 20000, 30, 'active', 0, 0)`,
  ).bind(START, endsAt).run();
  const audits = async () => (await env.DB.prepare("SELECT before_json, after_json FROM audit_log WHERE subject_kind = 'card_reward' AND subject_id = 'creator-season-1' AND action = 'configure'").all<{ before_json: string; after_json: string }>()).results;

  it("結束改到 12-01，其他設定不動，留一筆稽核；重跑不重複", async () => {
    await seed(END);
    await run0097();
    await run0097();
    const row = (await env.DB.prepare("SELECT starts_at, ends_at, payout_deadline, weekly_limit, reward, public_days FROM card_reward_campaigns WHERE id = 'creator-season-1'").first())!;
    expect(row).toEqual({ starts_at: START, ends_at: EXTENDED_END, payout_deadline: null, weekly_limit: 6, reward: 20000, public_days: 30 });
    const log = await audits();
    expect(log).toHaveLength(1);
    expect(JSON.parse(log[0].before_json)).toEqual({ endsAt: END });
    expect(JSON.parse(log[0].after_json)).toEqual({ endsAt: EXTENDED_END });
  });

  it("延長後 11 月仍是每週 6 張，12-01 起恢復 3 張", async () => {
    await seed(END);
    await run0097();
    expect(await weeklyLimitAt(env.DB, Date.UTC(2026, 10, 15))).toBe(6);
    expect(await weeklyLimitAt(env.DB, EXTENDED_END - 1)).toBe(6);
    expect(await weeklyLimitAt(env.DB, EXTENDED_END)).toBe(3);
  });

  it("結束時間已經不是原值就不動", async () => {
    await seed(END + DAY);
    await run0097();
    expect((await env.DB.prepare("SELECT ends_at FROM card_reward_campaigns WHERE id = 'creator-season-1'").first<{ ends_at: number }>())!.ends_at).toBe(END + DAY);
    expect(await audits()).toHaveLength(0);
  });
});

describe("遷移 0165：十二月創作季", () => {
  it("只設定正式活動列，保留上期資料；兩條 detail 路徑反映同一份設定", async () => {
    const original = env.DB.prepare(`INSERT INTO card_reward_campaigns
      (id, slug, starts_at, ends_at, weekly_limit, reward, status, created_at, updated_at)
      VALUES ('creator-season-1', 'creator-season', ?, ?, 6, 20000, 'active', 0, 0)`).bind(START, EXTENDED_END);
    await original.run();
    await campaign({endsAt:EXTENDED_END});
    const migration = (env.TEST_MIGRATIONS as { name: string; queries: string[] }[]).find((x) => x.name.startsWith("0165_"))!;
    const config = migration.queries.filter(q => q.includes("creator-season-1"));
    expect(config).toHaveLength(2);
    for (let i = 0; i < 2; i++) await env.DB.batch(config.map(q => env.DB.prepare(q)));
    const end = Date.UTC(2026, 11, 31, 16);
    const row = await env.DB.prepare("SELECT ends_at, weekly_limit, tier_starts_at, tier_weekly_limit, payout_deadline, public_days FROM card_reward_campaigns WHERE id='creator-season-1'").first();
    expect(row).toEqual({ends_at:end,weekly_limit:6,tier_starts_at:EXTENDED_END,tier_weekly_limit:3,payout_deadline:null,public_days:30});
    expect(await env.DB.prepare("SELECT ends_at, tier_starts_at FROM card_reward_campaigns WHERE id<>'creator-season-1'").first()).toEqual({ends_at:EXTENDED_END,tier_starts_at:null});
    expect(await env.DB.prepare("SELECT count(*) AS n FROM audit_log WHERE operation_id='creator-december-20261130'").first()).toEqual({n:1});
    for (const route of ["campaigns","card-rewards"]) {
      const res = await SELF.fetch(`https://c.test/v1/${route}/creator-season`);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        endsAt:end,reward:20000,timezone:"Asia/Taipei",
        tier:{startsAt:EXTENDED_END,weeklyLimit:3,withoutWorldbook:15000,withoutDisplayRules:17000,withoutBoth:12000},
      });
    }
  });
});

it("公開詳情與活動列表的快取不跨過新規生效與結束", async () => {
  const end = Date.UTC(2026, 11, 31, 16);
  await campaign({endsAt:end});
  await env.DB.prepare("UPDATE card_reward_campaigns SET slug='creator-season', tier_starts_at=?, tier_weekly_limit=3, no_worldbook_discount=5000, no_regex_discount=3000")
    .bind(EXTENDED_END).run();
  const details = ["campaigns/creator-season","card-rewards/creator-season"];
  const headersAt = async (route: string) => {
    const response = await SELF.fetch(`https://c.test/v1/${route}`);
    expect(response.status).toBe(200);
    return response.headers.get("Cache-Control");
  };
  try {
    for (const [timestamp, limit, seconds] of [
      [EXTENDED_END - 2500, 6, 2],
      [EXTENDED_END, 3, 60],
      [end - 1, 3, 0],
    ]) {
      vi.setSystemTime(timestamp);
      for (const route of details) {
        expect(await headersAt(route)).toBe(`public, max-age=${seconds}`);
        const response = await SELF.fetch(`https://c.test/v1/${route}`);
        expect(await response.json()).toMatchObject({weeklyLimit:limit,phase:"open"});
      }
      expect(await headersAt("campaigns")).toBe(`public, max-age=${seconds}`);
    }
    vi.setSystemTime(end);
    const response = await SELF.fetch("https://c.test/v1/campaigns");
    expect(await response.json()).toMatchObject({items:[{slug:"creator-season",phase:"ended"}]});
  } finally {
    vi.useRealTimers();
  }
});

describe("台北時間換算", () => {
  it("第一期的起訖在台北是 10-17 00:00 與 11-01 00:00，延長後到 12-01 00:00", () => {
    const fmt = (t: number) => new Date(t).toLocaleString("sv-SE", { timeZone: "Asia/Taipei" });
    expect(fmt(START)).toBe("2026-10-17 00:00:00");
    expect(fmt(END)).toBe("2026-11-01 00:00:00");
    expect(fmt(EXTENDED_END)).toBe("2026-12-01 00:00:00");
  });
});

describe("活動期間的每週額度", () => {
  it("沒有活動就是 3；期間內是活動設定的值；開始那一刻算期間內，結束那一刻不算", async () => {
    expect(await weeklyLimitAt(env.DB, START)).toBe(3);
    await campaign();
    expect(await weeklyLimitAt(env.DB, START - 1)).toBe(3);
    expect(await weeklyLimitAt(env.DB, START)).toBe(6);
    expect(await weeklyLimitAt(env.DB, END - 1)).toBe(6);
    expect(await weeklyLimitAt(env.DB, END)).toBe(3);
  });

  it("十二月生效時同一週由 6 改為 3，沿用本週用量，活動結束邊界不含", async () => {
    const boundary = Date.UTC(2026, 10, 30, 16);
    const end = Date.UTC(2026, 11, 31, 16);
    await campaign({endsAt:end});
    await env.DB.prepare("UPDATE card_reward_campaigns SET tier_starts_at=?, tier_weekly_limit=3, no_worldbook_discount=5000, no_regex_discount=3000").bind(boundary).run();
    for (const r of ["early1","early2","early3","early4"]) expect(await accepted(r, boundary - 1)).toBe(true);
    expect(await weeklyLimitAt(env.DB, boundary - 1)).toBe(6);
    expect(await weeklyLimitAt(env.DB, boundary)).toBe(3);
    expect(await accepted("blocked", boundary)).toBe(false);
    expect(await weeklyLimitAt(env.DB, end - 1)).toBe(3);
    expect(await weeklyLimitAt(env.DB, end)).toBe(3);
    const next = weekWindow(boundary).end;
    for (const r of ["next1","next2","next3"]) expect(await accepted(r, next)).toBe(true);
    expect(await accepted("fourth", next)).toBe(false);
  });

  it("草稿活動不算", async () => {
    await campaign({ status: "draft" });
    expect(await weeklyLimitAt(env.DB, START)).toBe(3);
  });

  it("開始前一刻第 4 張被資料庫擋下；開始那一刻能登到第 6 張，第 7 張擋下", async () => {
    await campaign();
    for (const r of ["a1", "a2", "a3"]) expect(await accepted(r, START - 3)).toBe(true);
    expect(await accepted("a4", START - 1)).toBe(false);
    for (const r of ["a4", "a5", "a6"]) expect(await accepted(r, START)).toBe(true);
    expect(await accepted("a7", START)).toBe(false);
  });

  it("結束前一刻還能登第 6 張；結束那一刻同一週回到 3 張", async () => {
    await campaign();
    for (const r of ["b1", "b2", "b3", "b4", "b5"]) expect(await accepted(r, END - 10)).toBe(true);
    expect(await accepted("b6", END - 1)).toBe(true);
    expect(await accepted("b7", END - 1)).toBe(false);
    // 同一週（UTC 週一 10-26 到 11-02），結束後已經超過 3 張，一張都不能再登
    expect(weekWindow(END)).toEqual(weekWindow(END - 1));
    expect(await accepted("b8", END)).toBe(false);
  });

  it("結束後的下一週，已登 3 張就擋第 4 張", async () => {
    await campaign();
    const next = weekWindow(END).end;
    for (const r of ["c1", "c2", "c3"]) expect(await accepted(r, next)).toBe(true);
    expect(await accepted("c4", next)).toBe(false);
  });

  it("作者看到的額度上限跟著登記那一刻的活動設定", async () => {
    await campaign();
    expect((await quotaFor(env.DB, {accountNumId: ALICE}, START - 1)).limit).toBe(3);
    expect((await quotaFor(env.DB, {accountNumId: ALICE}, START)).limit).toBe(6);
    expect((await quotaFor(env.DB, {accountNumId: ALICE}, END)).limit).toBe(3);
  });
});

describe("登記路由跟著活動額度", () => {
  const register = async (roleId: string) =>
    approveFixtureResponse(await SELF.fetch("https://c.test/v1/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...bearer("alice-token") },
      body: JSON.stringify({ operationId: crypto.randomUUID(), roleId, ...ratingBody(false) }),
    }));

  beforeEach(() => {
    identities({ "alice-token": ALICE });
    rolesOnMainSite(...["r1", "r2", "r3", "r4", "r5", "r6", "r7"].map((roleId) => ({ roleId, authorNumId: ALICE })));
    myRolesOnUpstream({ "alice-token": [] });
  });

  it("活動進行中一週能登 6 張，第 7 張 403 weekly_quota_exceeded；我的卡片顯示上限 6", async () => {
    await campaign({ startsAt: Date.now() - DAY, endsAt: Date.now() + DAY });
    for (const r of ["r1", "r2", "r3", "r4", "r5", "r6"]) expect((await register(r)).status).toBe(201);
    const res = await register("r7");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "weekly_quota_exceeded" });
    const mine = (await (await SELF.fetch("https://c.test/v1/me/cards", { headers: bearer("alice-token") })).json()) as any;
    expect(mine.quota).toMatchObject({ limit: 6, used: 6 });
  });
});
