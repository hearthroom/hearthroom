import { scoreGateway } from '../src/score-eligibility';
/**
 * 綺夢社伺服器上報給 Harbor 的獎勵事件（share_open 帶推薦碼 refCode）。
 *   - 分享連結被打開：同一個訪客同一天只算一次；機器人不算；不存 IP 原值，訪客只留匿名雜湊（每週換鑰匙、7 天後清）
 *   - 留言、作者回覆、刪留言、評分、產生分享連結：Harbor 卡片才報，用 Harbor 的公開數字帳號
 *   - 先寫進待送清單，背景送出；沒設應用憑證（B4 前）就留在清單裡，超過 Harbor 收的 48 小時就丟掉並計數
 */
import { createExecutionContext, env, SELF, waitOnExecutionContext } from "cloudflare:test";
import { hashSession } from "../src/session-read";
import worker from "../src/index";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bearer, identities, makeMember, makeReviewer, resetDb, restoreUpstream } from "./helpers";
import { flushRewardEvents, upstreamAccountNo, rewardTransport, scriptOf, visitorHash } from "../src/reward-events";
import { opsMetrics } from "../src/ops-metrics";
import { businessDay } from "../src/rewards";

const json = async (r: Response) => (await r.json()) as any;
const outbox = async () => (await env.DB.prepare("SELECT event_id, type, body, sent_at FROM reward_event_outbox ORDER BY created_at, event_id").all<{ event_id: string; type: string; body: string; sent_at: number | null }>()).results.map((r) => ({ ...r, body: JSON.parse(r.body) }));
const open = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  SELF.fetch("https://c.test/v1/share/open", { method: "POST", headers: { "Content-Type": "application/json", "cf-connecting-ip": "203.0.113.9", "User-Agent": "Mozilla/5.0 (iPhone)", ...headers }, body: JSON.stringify({ card: "200009", ...body }) });
const realTransport = { ...rewardTransport };

async function harborCard(id: string, roleId: string, authorNumId: number) {
  await env.DB.prepare("INSERT INTO cards (id, source_role_id, author_num_id, registered_at, last_synced_at, provider) VALUES (?, ?, ?, 0, 0, 'arkolink')").bind(id, roleId, authorNumId).run();
}

beforeEach(async () => {
  await resetDb();
  vi.spyOn(scoreGateway, 'read').mockResolvedValue({ eligible: true, turns: 6, credits: '0', requiredTurns: 6, paidTurns: 3, requiredCredits: '500' });
  identities({ fan: 20001, author: 20002, mod: 30001 });
  // 被分享的卡：帶了卡號就報 workRoleId（選填，首頁的邀請連結沒有卡）
  await env.DB.prepare("INSERT INTO cards (id, source_role_id, author_num_id, registered_at, last_synced_at, provider) VALUES ('200009', 'role-share', 1, 0, 0, 'arkolink')").run();
});
afterEach(() => { vi.restoreAllMocks(); restoreUpstream(); Object.assign(rewardTransport, realTransport); });

describe("逛新卡榜", () => {
  const report = (token?: string, body?: object) => SELF.fetch("https://c.test/v1/rewards/new-chart-view", {
    method: "POST", headers: { ...(token ? bearer(token) : {}), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  const board = (token?: string, query = "sort=new", init?: RequestInit) =>
    SELF.fetch("https://c.test/v1/cards?" + query, { headers: token ? bearer(token) : {}, ...init });
  const readProof = async (token: string) => {
    const res = await board(token);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    const proof = res.headers.get("X-New-Chart-Proof");
    expect(proof).toMatch(/^\d{4}-\d\d-\d\d\.\d{13}\.[a-f0-9]{64}$/);
    return proof!;
  };
  const visit = async (token: string, body?: object) => report(token, { ...body, proof: await readProof(token) });

  it("沒讀榜直接回報、偽造或借用他人的讀榜證明都不算", async () => {
    await makeMember(20001);
    await makeMember(20002);
    expect((await report("fan")).status).toBe(403);
    expect((await report("fan", { accountNo: 20001, proof: "fake" })).status).toBe(403);
    const proof = await readProof("fan");
    expect((await report("author", { proof })).status).toBe(403);
    const forged = proof.slice(0, -1) + (proof.endsWith("0") ? "1" : "0");
    expect(await json(await report("fan", { proof: forged }))).toMatchObject({ error: "invalid_chart_proof" });
    expect(await outbox()).toHaveLength(0);
    expect((await report("fan", { proof })).status).toBe(200);
    expect((await report("fan", { proof })).status).toBe(200);
    expect(await outbox()).toHaveLength(1);
  });

  it("匿名、其他榜、搜尋、預載和 HEAD 都不簽發讀榜證明", async () => {
    await makeMember(20001);
    for (const query of ["sort=hot", "sort=new&q=test", "sort=new&author=foo", "sort=new&game=1", "sort=new&fandom=test", "sort=new&period=week"]) {
      expect((await board("fan", query)).headers.has("X-New-Chart-Proof")).toBe(false);
    }
    expect((await board("fan", undefined, { method: "HEAD" })).headers.has("X-New-Chart-Proof")).toBe(false);
    expect((await board("fan", undefined, { headers: { ...bearer("fan"), "Sec-Purpose": "prefetch" } })).headers.has("X-New-Chart-Proof")).toBe(false);
    await readProof("fan");
    expect((await board()).headers.has("X-New-Chart-Proof")).toBe(false);
    expect(await outbox()).toHaveLength(0);
  });

  it("共用榜單快取不共用憑證，Cookie 讀榜也能用本人的登入回報", async () => {
    const origin = "https://c.test";
    const session = "reader-token";
    const id = await makeMember(20001);
    await makeMember(20002);
    await env.DB.prepare("INSERT INTO account_sessions VALUES(?,?,?,?,?,?,?)")
      .bind(await hashSession(session), id, "arkolink", "20001", origin, Date.now(), Date.now() + 86400000).run();
    const cachedBoard = async (headers: Record<string, string>) => {
      const ctx = createExecutionContext();
      const res = await worker.fetch(new Request(origin + "/v1/cards?sort=new&zone=zh", { headers }), {
        ...env, AUTH_ENABLED: "true", AUTH_ALLOWED_ORIGINS: origin, PUBLIC_LIST_RESPONSE_CACHE_TTL_SECONDS: "60",
      }, ctx);
      await waitOnExecutionContext(ctx);
      expect(res.status).toBe(200);
      return res;
    };
    const first = await cachedBoard({ Cookie: "__Host-hr-session=" + session });
    const second = await cachedBoard(bearer("author"));
    const proof = first.headers.get("X-New-Chart-Proof");
    expect(proof).toBeTruthy();
    expect(second.headers.get("X-Cache")).toBe("hit");
    expect(second.headers.get("X-New-Chart-Proof")).toBeTruthy();
    expect(second.headers.get("X-New-Chart-Proof")).not.toBe(proof);
    expect(await first.text()).toBe(await second.text());
    expect((await cachedBoard({})).headers.has("X-New-Chart-Proof")).toBe(false);
    expect((await report("author", { proof })).status).toBe(403);
    expect((await report("fan", { proof })).status).toBe(200);
  });

  it("證明五分鐘後過期，凌晨四點換日後必須重新讀榜", async () => {
    await makeMember(20001);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const start = Date.parse("2026-12-21T03:53:00+08:00");
      vi.setSystemTime(start);
      const old = await readProof("fan");
      vi.setSystemTime(start + 360_000);
      expect((await report("fan", { proof: old })).status).toBe(403);
      const proof = await readProof("fan");
      vi.setSystemTime(start + 420_000);
      expect((await report("fan", { proof })).status).toBe(403);
      expect(await outbox()).toHaveLength(0);
      expect((await visit("fan")).status).toBe(200);
    } finally { vi.useRealTimers(); }
  });

  it.each(["ip", "member"])("回報按 %s 限速，超額不入列", async (source) => {
    await makeMember(20001);
    const proof = await readProof("fan");
    const limit = vi.fn(async ({ key }: { key: string }) => ({ success: !key.startsWith("new-chart-view:" + source + ":") }));
    const res = await worker.fetch(new Request("https://c.test/v1/rewards/new-chart-view", {
      method: "POST", headers: { ...bearer("fan"), "Content-Type": "application/json", "cf-connecting-ip": "203.0.113.9" },
      body: JSON.stringify({ proof }),
    }), { ...env, VISIT_LIMIT: { limit } }, createExecutionContext());
    expect(res.status).toBe(429);
    expect(await outbox()).toHaveLength(0);
  });

  it("只有登入的一般玩家可記錄，拒絕後不留事件", async () => {
    expect((await report()).status).toBe(401);
    const id = await makeMember(20001);
    const proof = await readProof("fan");
    await env.DB.prepare("UPDATE members SET account_class='test' WHERE id=?").bind(id).run();
    expect((await report("fan", { proof })).status).toBe(403);
    expect(await outbox()).toHaveLength(0);
  });

  it("沒設簽章密鑰仍能看榜但不簽發憑證，缺少限速器時也不記功", async () => {
    await makeMember(20001);
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request("https://c.test/v1/cards?sort=new", { headers: bearer("fan") }),
      { ...env, SHARE_VISITOR_SECRET: undefined }, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(200);
    expect(res.headers.has("X-New-Chart-Proof")).toBe(false);
    const rejected = await worker.fetch(new Request("https://c.test/v1/rewards/new-chart-view", {
      method: "POST", headers: { ...bearer("fan"), "Content-Type": "application/json" },
      body: JSON.stringify({ proof: await readProof("fan") }),
    }), { ...env, VISIT_LIMIT: undefined }, createExecutionContext());
    expect(rejected.status).toBe(503);
    expect(await outbox()).toHaveLength(0);
  });

  it("回報路徑只送本人的逛榜事件，當日再訪不補送其他人的待送事件", async () => {
    await makeMember(20001);
    await makeMember(20002);
    await visit("author");
    const send = vi.spyOn(rewardTransport, "send").mockImplementation(async (_env, _token, events) => ({
      ok: true, status: 200, results: events.map(({ eventId }) => ({ eventId, status: "accepted" })),
    }));
    vi.spyOn(rewardTransport, "token").mockResolvedValue("fake");
    const proof = await readProof("fan");
    for (let i = 0; i < 2; i++) {
      const ctx = createExecutionContext();
      const res = await worker.fetch(new Request("https://c.test/v1/rewards/new-chart-view", {
        method: "POST", headers: { ...bearer("fan"), "Content-Type": "application/json" },
        body: JSON.stringify({ proof }),
      }), { ...env, ARKOLINK_REWARDS_CLIENT_ID: "cid", ARKOLINK_REWARDS_CLIENT_SECRET: "sec" }, ctx);
      await waitOnExecutionContext(ctx);
      expect(await json(res)).toEqual({ ok: true });
    }
    expect(send.mock.calls.map(call => call[2].map(event => event.accountNo))).toEqual([[20001]]);
    expect((await outbox()).find(event => event.body.accountNo === 20002)?.sent_at).toBeNull();
  });

  it("由伺服器決定帳號與業務日，不需要開卡，同日重整不重複", async () => {
    await makeMember(20001);
    await makeMember(20002);
    const res = await visit("fan", { accountNo: 20002, day: "2000-01-01", workRoleId: "role-share", refCode: "FAKE0000" });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ ok: true, queued: true });
    expect((await visit("fan")).status).toBe(200);
    expect((await visit("author")).status).toBe(200);
    const events = await outbox();
    expect(events).toHaveLength(2);
    for (const accountNo of [20001, 20002]) {
      expect(events.find(row => row.body.accountNo === accountNo)?.body).toEqual({
        type: "new_chart_view", accountNo, attrs: {}, occurredAt: expect.any(String),
        eventId: `new_chart_view:${accountNo}:${businessDay(Date.now())}`,
      });
    }
    expect(await opsMetrics(env.DB)).toContain('hearthroom_reward_events_total{type="new_chart_view",outcome="queued"} 2');
  });

  it.each(["rejected_stale", "rejected_invalid"])("換日時差或混版拒收 %s，僅補送尚未被收下的逛榜事件", async (status) => {
    await makeMember(20001);
    await visit("fan");
    await open({ ref: "ABCD1234" });
    const now = Date.now();
    const creds = { ...env, ARKOLINK_REWARDS_CLIENT_ID: "cid", ARKOLINK_REWARDS_CLIENT_SECRET: "sec" };
    rewardTransport.token = async () => "fake";
    rewardTransport.send = async (_env, _token, events) => ({
      ok: true, status: 200,
      results: events.map(e => ({ eventId: e.eventId, status: e.type === "new_chart_view" ? status : "accepted" })),
    });
    const original = (await outbox()).find(e => e.type === "new_chart_view")!.body;
    expect(await flushRewardEvents(creds, now)).toMatchObject({ sent: 1, retry: 1, rejected: 0 });
    expect(await json(await visit("fan"))).toEqual({ ok: true, queued: true });
    expect((await flushRewardEvents(creds, now + 59_000)).sent).toBe(0);
    const send = vi.fn<typeof rewardTransport.send>(async (_env, _token, events) => ({
      ok: true, status: 200, results: events.map(({ eventId }) => ({ eventId, status: "accepted" })),
    }));
    rewardTransport.send = send;
    expect(await flushRewardEvents(creds, now + 60_000)).toMatchObject({ sent: 1, retry: 0 });
    expect(send).toHaveBeenCalledWith(expect.anything(), "fake", [original]);
    expect(await json(await visit("fan"))).toEqual({ ok: true });
  });

  it("連續拒收會停止自動補送，同日再訪仍可重試", async () => {
    await makeMember(20001);
    await visit("fan");
    const now = Date.now();
    const creds = { ...env, ARKOLINK_REWARDS_CLIENT_ID: "cid", ARKOLINK_REWARDS_CLIENT_SECRET: "sec" };
    rewardTransport.token = async () => "fake";
    rewardTransport.send = async (_env, _token, events) => ({
      ok: true, status: 200,
      results: events.map(e => ({ eventId: e.eventId, status: "rejected_invalid" })),
    });
    for (const min of [0, 1, 3]) {
      expect((await flushRewardEvents(creds, now + min * 60_000)).retry).toBe(1);
    }
    expect(await flushRewardEvents(creds, now + 7 * 60_000)).toMatchObject({ rejected: 1, retry: 0 });
    expect(await outbox()).toHaveLength(0);
    expect(await json(await visit("fan"))).toEqual({ ok: true, queued: true });
    expect(await outbox()).toHaveLength(1);
  });

  it("補送沿用首次瀏覽時間，已送出的同日事件不重報", async () => {
    await makeMember(20001);
    await visit("fan");
    const [first] = await outbox();
    rewardTransport.token = async () => "fake";
    const send = vi.fn<typeof rewardTransport.send>(async (_env, _token, events) => ({
      ok: true, status: 200, results: events.map(({ eventId }) => ({ eventId, status: "accepted" })),
    }));
    rewardTransport.send = send;
    const creds = { ...env, ARKOLINK_REWARDS_CLIENT_ID: "cid", ARKOLINK_REWARDS_CLIENT_SECRET: "sec" };
    expect(await flushRewardEvents(creds, Date.now())).toMatchObject({ sent: 1 });
    expect(send).toHaveBeenCalledWith(expect.anything(), "fake", [first.body]);
    expect(await json(await visit("fan"))).toEqual({ ok: true });
    expect(await outbox()).toHaveLength(1);
  });
});

describe("分享連結被打開", () => {
  it("同一個訪客同一天只算一次；只留雜湊，不留 IP", async () => {
    expect((await open({ ref: "ABCD1234" })).status).toBe(204);
    expect((await open({ ref: "ABCD1234" })).status).toBe(204);
    const rows = await outbox();
    expect(rows).toHaveLength(1);
    expect(rows[0].type).toBe("share_open");
    expect(rows[0].body).toMatchObject({ type: "share_open", refCode: "ABCD1234", workRoleId: "role-share", attrs: { visitorHash: expect.stringMatching(/^[0-9a-f]{32}$/) } });
    expect(rows[0].body.accountNo).toBeUndefined();
    expect(JSON.stringify(rows)).not.toContain("203.0.113.9");
    const stored = await env.DB.prepare("SELECT * FROM share_opens").all();
    expect(JSON.stringify(stored.results)).not.toContain("203.0.113.9");
  });

  it("不同的人各算一次；機器人、格式不對的碼不算", async () => {
    await open({ ref: "ABCD1234" });
    await open({ ref: "ABCD1234" }, { "cf-connecting-ip": "198.51.100.7" });
    await open({ ref: "ABCD1234" }, { "User-Agent": "Discordbot/2.0", "cf-connecting-ip": "192.0.2.1" });
    await open({ ref: "x" });
    expect((await outbox()).length).toBe(2);
    expect(await opsMetrics(env.DB)).toContain('hearthroom_reward_events_total{type="share_open",outcome="dropped"} 2');
  });

  it("沒有卡（首頁的邀請連結）或卡不在 Harbor：照樣報，只是不帶 workRoleId", async () => {
    await SELF.fetch("https://c.test/v1/share/open", { method: "POST", headers: { "Content-Type": "application/json", "cf-connecting-ip": "203.0.113.9", "User-Agent": "Mozilla/5.0" }, body: JSON.stringify({ ref: "ABCD1234" }) });
    await open({ ref: "WXYZ9876", card: "999999" });
    const rows = await outbox();
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r.body.workRoleId).toBeUndefined();
  });

  it("登入的訪客帶上自己的帳號，讓 Harbor 擋掉分享者本人", async () => {
    await SELF.fetch("https://c.test/v1/share/open", { method: "POST", headers: { ...bearer("fan"), "Content-Type": "application/json", "cf-connecting-ip": "203.0.113.9", "User-Agent": "Mozilla/5.0" }, body: JSON.stringify({ ref: "ABCD1234", card: "200009" }) });
    expect((await outbox())[0].body.attrs.viewerAccountNo).toBe(20001);
  });

  it("訪客雜湊每週換鑰匙：同一個人下週是不同的雜湊", async () => {
    const monday = Date.parse("2026-10-19T04:00:00+08:00");
    const a = await visitorHash(env, "203.0.113.9", "UA", monday - 1);
    const b = await visitorHash(env, "203.0.113.9", "UA", monday + 1);
    const c = await visitorHash(env, "203.0.113.9", "UA", monday + 3 * 86_400_000);
    expect(a).not.toBe(b);
    expect(b).toBe(c);
  });
});

describe("評分馬上送出", () => {
  it("評分之後跟留言一樣當場送，不等每小時的排程（QA ⚠️20）", async () => {
    await makeMember(20001);
    await harborCard("200001", "role-1", 20002);
    const creds = env as unknown as { ARKOLINK_REWARDS_CLIENT_ID: string; ARKOLINK_REWARDS_CLIENT_SECRET: string };
    creds.ARKOLINK_REWARDS_CLIENT_ID = "cid"; creds.ARKOLINK_REWARDS_CLIENT_SECRET = "sec";
    const sent: string[] = [];
    rewardTransport.token = async () => "app-token";
    rewardTransport.send = async (_env, _t, events) => { sent.push(...events.map((e) => e.type)); return { ok: true, status: 200, results: events.map((e) => ({ eventId: e.eventId, status: "accepted" as const })) }; };
    try {
      await SELF.fetch("https://c.test/v1/cards/200001/score", { method: "PUT", headers: { ...bearer("fan"), "Content-Type": "application/json" }, body: JSON.stringify({ score: 4 }) });
      await vi.waitFor(() => expect(sent).toContain("rating_set"));
    } finally { creds.ARKOLINK_REWARDS_CLIENT_ID = ""; creds.ARKOLINK_REWARDS_CLIENT_SECRET = ""; }
  });
});

describe("產生分享連結：託管後的卡", () => {
  it("網頁送託管後的 roleId 也認得，報原卡的 roleId（跟留言、評分一樣）", async () => {
    // 接本機 Harbor 實測（QA ⚠️19）：分享選單送的是 approved_hosted_role_id，以前只比 source_role_id，查不到就默默 204
    await makeMember(20001);
    await harborCard("200077", "role-src", 20002);
    await env.DB.prepare("UPDATE cards SET approved_hosted_role_id = 'role-hosted' WHERE id = 200077").run();
    await SELF.fetch("https://c.test/v1/me/share/created", { method: "POST", headers: { ...bearer("fan"), "Content-Type": "application/json" }, body: JSON.stringify({ roleId: "role-hosted" }) });
    const sent = (await outbox()).filter((e) => e.type === "share_link_created");
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ type: "share_link_created", accountNo: 20001, workRoleId: "role-src" });
  });
});

describe("分享連結被打開：公開端點出錯也不透露", () => {
  it("資料庫寫不進去時照樣回 204，不回 500", async () => {
    await env.DB.prepare("ALTER TABLE share_opens RENAME TO share_opens_gone").run();
    try {
      const r = await open({ ref: "ABCD1234" });
      expect(r.status).toBe(204);
    } finally {
      await env.DB.prepare("ALTER TABLE share_opens_gone RENAME TO share_opens").run();
    }
  });
});

describe("留言、評分與分享連結", () => {
  it("新手留言分開判斷字數、模板和本人近期重複，公開留言照常存取", async () => {
    await makeMember(20001);
    await makeMember(20002);
    await harborCard("200001", "role-1", 20003);
    await harborCard("200002", "role-2", 20003);
    const post = async (card: string, token: string, content: string) => {
      const response = await SELF.fetch(`https://c.test/v1/cards/${card}/comments`, {
        method: "POST", headers: { ...bearer(token), "Content-Type": "application/json" },
        body: JSON.stringify({ content }),
      });
      expect(response.status).toBe(201);
      return (await json(response)).commentId;
    };
    const short = await post("200001", "fan", "十一個字都沒到！✨🧑‍🚀");
    const keycaps = await post("200001", "fan", "1️⃣2️⃣3️⃣4️⃣5️⃣6️⃣7️⃣8️⃣9️⃣0️⃣1️⃣2️⃣");
    const template = await post("200001", "fan", "哈哈哈哈哈哈哈哈哈哈哈哈");
    const eligible = await post("200001", "fan", "我喜歡這張卡的劇情和角色");
    const duplicate = await post("200002", "fan", "我喜歡這張卡的劇情、和角色！🌷");
    const other = await post("200002", "author", "我喜歡這張卡的劇情和角色");
    const events = (await outbox()).filter(row => row.type === "comment_posted");
    const outcomes = Object.fromEntries(events.map(row => [row.body.attrs.commentId, row.body.attrs.newcomerEligibility]));
    expect(outcomes).toEqual({
      [short]: "short", [keycaps]: "short", [template]: "template", [eligible]: "eligible",
      [duplicate]: "duplicate", [other]: "eligible",
    });
    expect(JSON.stringify(events)).not.toContain("我喜歡這張卡");
    const read = await SELF.fetch("https://c.test/v1/cards/200002/comments", { headers: bearer("fan") });
    expect(await read.text()).toContain("我喜歡這張卡的劇情、和角色！🌷");
    const metrics = await opsMetrics(env.DB);
    expect(metrics).toContain('hearthroom_newcomer_comment_total{operation="classify",outcome="duplicate"} 1');
    expect(metrics).toContain('hearthroom_newcomer_comment_total{operation="classify",outcome="eligible"} 2');
  });

  it("七天內留言超過一頁時，仍可區分新內容與較早的本人重複", async () => {
    const member = await makeMember(20001);
    await harborCard("200001", "role-1", 20003);
    const older = "這個作者真的很擅長寫有趣的故事";
    await env.DB.prepare(`WITH RECURSIVE history(i) AS (
      VALUES (1) UNION ALL SELECT i+1 FROM history WHERE i<513
    ) INSERT INTO comments(id,card_id,member_id,content,created_at)
      SELECT 'history-'||i,200001,?,CASE WHEN i=1 THEN ? ELSE '先前的其他留言' END,?
      FROM history`).bind(member, older, Date.now() - 7_200_000).run();
    for (const [content, expected] of [
      ["主角的選擇讓整段對話很有張力", "eligible"],
      [older + "！", "duplicate"],
    ]) {
      const response = await SELF.fetch("https://c.test/v1/cards/200001/comments", {
        method: "POST", headers: { ...bearer("fan"), "Content-Type": "application/json" },
        body: JSON.stringify({ content }),
      });
      expect(response.status).toBe(201);
      const { commentId } = await json(response);
      const event = (await outbox()).find(row => row.event_id === `comment_posted:${commentId}`);
      expect(event?.body.attrs.newcomerEligibility).toBe(expected);
    }
  });

  it("連結帳號的目前成員留言：使用 Harbor 連結身分建立獎勵事件", async () => {
    const original = await makeMember(20001);
    const owner = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO members(id,handle,created_at) VALUES(?,'linkedaa',0)").bind(owner).run();
    await env.DB.prepare("INSERT INTO member_connections(provider,external_id,owner_member_id,linked_at) VALUES('arkolink','20001',?,0)").bind(owner).run();
    await harborCard("200001", "role-1", 20002);
    const response = await SELF.fetch("https://c.test/v1/cards/200001/comments", {
      method: "POST", headers: { ...bearer("fan"), "Content-Type": "application/json" },
      body: JSON.stringify({ content: "這張卡的故事和人物互動都很有趣，我很喜歡" }),
    });
    expect(response.status).toBe(201);
    const posted = await json(response);
    const comment = await env.DB.prepare("SELECT member_id FROM comments WHERE id=?").bind(posted.commentId).first<{ member_id: string }>();
    expect(comment?.member_id).toBe(owner);
    expect(owner).not.toBe(original);
    expect((await outbox()).filter(e => e.type === "comment_posted")).toEqual([
      expect.objectContaining({ body: expect.objectContaining({ accountNo: 20001, workRoleId: "role-1", attrs: expect.objectContaining({ commentId: posted.commentId, script: "cjk" }) }) }),
    ]);
    expect(await opsMetrics(env.DB)).toContain('hearthroom_reward_events_total{type="comment_posted",outcome="queued"} 1');
    expect((await SELF.fetch("https://c.test/v1/cards/200001/score", {
      method: "PUT", headers: { ...bearer("fan"), "Content-Type": "application/json" }, body: JSON.stringify({ score: 4 }),
    })).status).toBe(204);
    expect((await SELF.fetch("https://c.test/v1/me/share/created", {
      method: "POST", headers: { ...bearer("fan"), "Content-Type": "application/json" }, body: JSON.stringify({ roleId: "role-1" }),
    })).status).toBe(204);
    expect((await SELF.fetch(`https://c.test/v1/comments/${posted.commentId}`, { method: "DELETE", headers: bearer("fan") })).status).toBe(204);
    const events = await outbox();
    expect(events.map(e => e.type)).toEqual(expect.arrayContaining(["comment_posted", "comment_removed", "rating_set", "share_link_created"]));
    expect(events.every(e => e.body.accountNo === 20001)).toBe(true);
  });

  it("已連到另一個成員的舊身分不再歸原成員；解除後才恢復", async () => {
    const original = await makeMember(20001);
    const owner = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO members(id,handle,created_at) VALUES(?,'linkedab',0)").bind(owner).run();
    await env.DB.prepare("INSERT INTO member_connections(provider,external_id,owner_member_id,linked_at) VALUES('arkolink','20001',?,0)").bind(owner).run();
    expect(await upstreamAccountNo(env.DB, original)).toBeNull();
    expect(await upstreamAccountNo(env.DB, owner)).toBe(20001);
    await env.DB.prepare("DELETE FROM member_connections WHERE provider='arkolink' AND external_id='20001'").run();
    expect(await upstreamAccountNo(env.DB, original)).toBe(20001);
    expect(await upstreamAccountNo(env.DB, owner)).toBeNull();
  });

  it("目前連結優先於成員保留的舊 Harbor 身分，測試成員仍不參與", async () => {
    const owner = await makeMember(20001);
    await env.DB.prepare("INSERT INTO member_connections(provider,external_id,owner_member_id,linked_at) VALUES('arkolink','20099',?,0)").bind(owner).run();
    expect(await upstreamAccountNo(env.DB, owner)).toBe(20099);
    await env.DB.prepare("UPDATE members SET account_class='test',test_generation=1 WHERE id=?").bind(owner).run();
    expect(await upstreamAccountNo(env.DB, owner)).toBeNull();
  });

  it("在 Harbor 卡片留言：報留言與字數；作者回覆再多報一筆", async () => {
    await makeMember(20001); await makeMember(20002);
    await harborCard("200001", "role-1", 20002);
    const top = await json(await SELF.fetch("https://c.test/v1/cards/200001/comments", { method: "POST", headers: { ...bearer("fan"), "Content-Type": "application/json" }, body: JSON.stringify({ content: "很好玩的卡 nice" }) }));
    await SELF.fetch("https://c.test/v1/cards/200001/comments", { method: "POST", headers: { ...bearer("author"), "Content-Type": "application/json" }, body: JSON.stringify({ content: "謝謝", rootId: top.commentId }) });
    const types = (await outbox()).map((r) => [r.type, r.body.accountNo]);
    expect(types).toEqual(expect.arrayContaining([["comment_posted", 20001], ["comment_posted", 20002], ["author_reply", 20002]]));
    const first = (await outbox()).find((r) => r.type === "comment_posted" && r.body.accountNo === 20001)!;
    expect(first.body).toMatchObject({ workRoleId: "role-1", attrs: { commentId: top.commentId, textUnits: 9, script: "cjk" } });
  });

  it("刪留言報 comment_removed；評分報 rating_set", async () => {
    await makeMember(20001); await makeMember(20002);
    await harborCard("200001", "role-1", 20002);
    const top = await json(await SELF.fetch("https://c.test/v1/cards/200001/comments", { method: "POST", headers: { ...bearer("fan"), "Content-Type": "application/json" }, body: JSON.stringify({ content: "留言" }) }));
    await SELF.fetch(`https://c.test/v1/comments/${top.commentId}`, { method: "DELETE", headers: bearer("fan") });
    await SELF.fetch("https://c.test/v1/cards/200001/score", { method: "PUT", headers: { ...bearer("fan"), "Content-Type": "application/json" }, body: JSON.stringify({ score: 5 }) });
    const rows = await outbox();
    expect(rows.find((r) => r.type === "comment_removed")?.body).toMatchObject({ accountNo: 20001, attrs: { commentId: top.commentId } });
    expect(rows.find((r) => r.type === "rating_set")?.body).toMatchObject({ accountNo: 20001, workRoleId: "role-1", attrs: {} });
  });

  it("產生分享連結：要登入，只認 Harbor 上登記過的卡", async () => {
    await makeMember(20001);
    await harborCard("200001", "role-1", 20002);
    expect((await SELF.fetch("https://c.test/v1/me/share/created", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ roleId: "role-1" }) })).status).toBe(401);
    expect((await SELF.fetch("https://c.test/v1/me/share/created", { method: "POST", headers: { ...bearer("fan"), "Content-Type": "application/json" }, body: JSON.stringify({ roleId: "nope" }) })).status).toBe(204);
    await SELF.fetch("https://c.test/v1/me/share/created", { method: "POST", headers: { ...bearer("fan"), "Content-Type": "application/json" }, body: JSON.stringify({ roleId: "role-1" }) });
    await SELF.fetch("https://c.test/v1/me/share/created", { method: "POST", headers: { ...bearer("fan"), "Content-Type": "application/json" }, body: JSON.stringify({ roleId: "role-1" }) });
    const rows = (await outbox()).filter((r) => r.type === "share_link_created");
    expect(rows).toHaveLength(1);
    expect(rows[0].body).toMatchObject({ accountNo: 20001, workRoleId: "role-1", attrs: {} });
  });
});

describe("被標記待審的留言", () => {
  it("發表時就報（先發布、後審核）；放行不再報第二次；移除另報一筆", async () => {
    await makeMember(20001); await makeMember(20002); await makeReviewer(30001);
    await harborCard("200001", "role-1", 20002);
    await env.DB.prepare("INSERT INTO comment_keywords (id, pattern, created_by, created_at) VALUES ('k1','違禁','test',1)").run();
    const created = await json(await SELF.fetch("https://c.test/v1/cards/200001/comments", { method: "POST", headers: { ...bearer("fan"), "Content-Type": "application/json" }, body: JSON.stringify({ content: "違禁的留言" }) }));
    expect(created.status).toBe("visible");
    const posted = (await outbox()).filter((r) => r.type === "comment_posted");
    expect(posted).toHaveLength(1);
    expect(posted[0].body).toMatchObject({ accountNo: 20001, workRoleId: "role-1", attrs: { commentId: created.commentId, textUnits: 5 } });
    const decide = (action: string) => SELF.fetch(`https://c.test/v1/moderation/comments/${created.commentId}/decision`, { method: "POST", headers: { ...bearer("mod"), "Content-Type": "application/json" }, body: JSON.stringify({ action, reason: "ok", operationId: crypto.randomUUID() }) });
    expect((await decide("release")).status).toBe(200);
    expect((await outbox()).filter((r) => r.type === "comment_posted")).toHaveLength(1);
    expect((await decide("remove")).status).toBe(200);
    expect((await outbox()).filter((r) => r.type === "comment_removed")).toHaveLength(1);
  });
});

describe("訪客雜湊的鑰匙", () => {
  it("沒設鑰匙就不算（跨 isolate 的雜湊對不上，會把人數灌大）", async () => {
    const secret = (env as { SHARE_VISITOR_SECRET?: string }).SHARE_VISITOR_SECRET;
    (env as { SHARE_VISITOR_SECRET?: string }).SHARE_VISITOR_SECRET = undefined;
    try {
      await open({ ref: "ABCD1234" });
      expect(await outbox()).toHaveLength(0);
      expect(await opsMetrics(env.DB)).toContain('hearthroom_reward_events_total{type="share_open",outcome="dropped"} 1');
    } finally { (env as { SHARE_VISITOR_SECRET?: string }).SHARE_VISITOR_SECRET = secret; }
  });
});

describe("送出", () => {
  it("應用沒開獎勵或權限不對（403／404）：留著重試，不丟；格式不對（400）才不重送", async () => {
    await open({ ref: "ABCD1234" });
    const creds = { ...env, ARKOLINK_REWARDS_CLIENT_ID: "cid", ARKOLINK_REWARDS_CLIENT_SECRET: "sec" };
    let tokens = 0;
    rewardTransport.token = async () => { tokens++; return "app-token"; };
    rewardTransport.send = async () => ({ ok: false, status: 404 });
    expect(await flushRewardEvents(creds, Date.now())).toMatchObject({ retry: 1, rejected: 0 });
    rewardTransport.send = async () => ({ ok: false, status: 400 });
    expect(await flushRewardEvents(creds, Date.now() + 3_600_000)).toMatchObject({ rejected: 1 });
    expect(tokens).toBe(2);
  });

  it("沒設應用憑證：留在清單裡，不送", async () => {
    await open({ ref: "ABCD1234" });
    let called = 0;
    rewardTransport.send = async () => { called++; return { ok: true, status: 200 }; };
    expect(await flushRewardEvents({ ...env, ARKOLINK_REWARDS_CLIENT_ID: undefined, ARKOLINK_REWARDS_CLIENT_SECRET: undefined }, Date.now())).toMatchObject({ sent: 0 });
    expect(called).toBe(0);
    expect((await outbox())[0].sent_at).toBeNull();
  });

  it("Harbor 逐筆回結果：收下與重複算送出，不收的算 rejected，都不再送", async () => {
    await open({ ref: "ABCD1234" });
    await open({ ref: "ABCD1234" }, { "cf-connecting-ip": "198.51.100.7" });
    const creds = { ...env, ARKOLINK_REWARDS_CLIENT_ID: "cid", ARKOLINK_REWARDS_CLIENT_SECRET: "sec" };
    rewardTransport.token = async () => "app-token";
    rewardTransport.send = async (_e, _t, events) => ({ ok: true, status: 200, results: [{ eventId: events[0].eventId, status: "accepted" }, { eventId: events[1].eventId, status: "rejected_invalid" }] });
    expect(await flushRewardEvents(creds, Date.now())).toMatchObject({ sent: 1, rejected: 1 });
    expect((await outbox()).every((r) => r.sent_at)).toBe(true);
  });

  it("有憑證：一批送出、記下送出時間；Harbor 暫時不通就留著重試", async () => {
    await open({ ref: "ABCD1234" });
    await open({ ref: "ABCD1234" }, { "cf-connecting-ip": "198.51.100.7" });
    const creds = { ...env, ARKOLINK_REWARDS_CLIENT_ID: "cid", ARKOLINK_REWARDS_CLIENT_SECRET: "sec" };
    rewardTransport.token = async () => "app-token";
    rewardTransport.send = async () => ({ ok: false, status: 503 });
    expect(await flushRewardEvents(creds, Date.now())).toMatchObject({ sent: 0, retry: 2 });
    let batch: unknown[] = [];
    rewardTransport.send = async (_env, token, events) => { expect(token).toBe("app-token"); batch = events; return { ok: true, status: 200 }; };
    expect(await flushRewardEvents(creds, Date.now() + 10 * 60_000)).toMatchObject({ sent: 2 });
    expect(batch).toHaveLength(2);
    expect((batch[0] as { eventId: string }).eventId).toMatch(/^share_open:/);
    expect((await outbox()).every((r) => r.sent_at)).toBe(true);
    expect(await opsMetrics(env.DB)).toContain('hearthroom_reward_events_total{type="share_open",outcome="sent"} 2');
  });

  it("超過 Harbor 收的時間窗就丟掉並計數，不無限重試", async () => {
    await open({ ref: "ABCD1234" });
    rewardTransport.send = async () => ({ ok: true, status: 200 });
    const later = Date.now() + 48 * 3_600_000;
    expect(await flushRewardEvents({ ...env, ARKOLINK_REWARDS_CLIENT_ID: "cid", ARKOLINK_REWARDS_CLIENT_SECRET: "sec" }, later)).toMatchObject({ expired: 1, sent: 0 });
    expect(await opsMetrics(env.DB)).toContain('hearthroom_reward_events_total{type="share_open",outcome="expired"} 1');
  });
});

describe("留言的文字種類", () => {
  it("中日韓字多就是 cjk，其餘 latin", () => {
    expect(scriptOf("很好玩的卡 nice")).toBe("cjk");
    expect(scriptOf("這張卡")).toBe("cjk");
    expect(scriptOf("this card is great 好")).toBe("latin");
    expect(scriptOf("재밌어요")).toBe("cjk");
  });
});
