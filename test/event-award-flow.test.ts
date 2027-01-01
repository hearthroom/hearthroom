import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DAY_MS } from "../shared/card-events";
import type { AwardListView } from "../shared/event-awards";
import { XMAS_2026 } from "../shared/xmas-2026";
import { cardRewardTransport } from "../src/card-reward-service";
import { eventAwardPaymentMaintenance, eventAwardTransport } from "../src/event-award-payments";
import { releaseAwards } from "../src/event-awards";
import worker from "../src/index";
import { flushMetrics } from "../src/metrics-buffer";
import { rankMaintenance, rankTransport } from "../src/rank-maintenance";
import { snapshotCache } from "../src/snapshot-cache";
import type { Env } from "../src/types";
import { appAdmins, bearer, eventsGate, identities, makeAgent, makeMember, makeReviewer, resetDb, restoreUpstream } from "./helpers";

// 聖誕發獎：結算只產生名單 → 核對 → 放行 → 付款 → 通知。真 D1、假時間；供應商的熱度與付款用替身。
const PICK = XMAS_2026.pick, E = PICK.eventId;
const START = Date.parse(PICK.publish.start), END = Date.parse(PICK.publish.end), SETTLE = Date.parse(PICK.settle);
const ADMIN = 71001, ADMIN2 = 71002, MOD = 71003, AGENT = 71004, AUTHOR = 11, OTHER = 12;
const on = { ...env, XMAS2026: "on" } as Env;
const real = { heats: rankTransport.heats, pay: eventAwardTransport.pay, token: cardRewardTransport.token };
const heats = new Map<string, number>();
let unavailable = new Set<string>(), generation = 0, now = SETTLE;
const at = (t: number) => { now = t; };

beforeEach(async () => {
  await resetDb();
  heats.clear(); unavailable = new Set(); at(SETTLE);
  vi.spyOn(Date, "now").mockImplementation(() => now);
  snapshotCache.namespace = `event-awards-${++generation}-${performance.now()}`;
  for (const n of [AUTHOR, OTHER]) await makeMember(n);
  for (const n of [ADMIN, ADMIN2, MOD]) await makeReviewer(n);
  await makeAgent(AGENT);
  identities({ admin: ADMIN, admin2: ADMIN2, mod: MOD, agent: AGENT, author: AUTHOR, other: OTHER });
  appAdmins("admin", "admin2", "agent");
  await eventsGate("on");
  rankTransport.heats = async (_env, windows) => Object.assign(
    windows.filter((w) => !unavailable.has(w.roleId)).map((w) => ({ ...w, heat: heats.get(w.roleId) ?? 0, complete: true })),
    { unavailable: windows.filter((w) => unavailable.has(w.roleId)) },
  );
  cardRewardTransport.token = async () => "service-only";
});
afterEach(() => {
  vi.restoreAllMocks();
  rankTransport.heats = real.heats; eventAwardTransport.pay = real.pay; cardRewardTransport.token = real.token;
  restoreUpstream();
});

async function card(id: number, publishedAt: number, heat: number, o: { author?: number; rating?: string; ordinary?: boolean } = {}) {
  const role = `pick-${id}`;
  heats.set(role, heat);
  if (!o.ordinary) await env.DB.prepare("INSERT INTO card_event_entries(event_id,provider,source_role_id,member_id,state,group_no,entered_at,updated_at) VALUES (?,'arkolink',?,?,'entered',1,1,1)").bind(E, role, `member-${o.author ?? AUTHOR}`).run();
  await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,author_name,names,summaries,registered_at,last_synced_at,status,provider,rating,heat,talk_num) VALUES(?,?,?,'作者',?,'{}',?,1,'approved','arkolink',?,?,0)")
    .bind(id, role, o.author ?? AUTHOR, JSON.stringify({ zh: `卡${id}` }), publishedAt, o.rating ?? "G", heat).run();
  await env.DB.prepare("INSERT INTO rank_publications(card_id,published_at,captured_at) VALUES(?,?,?)").bind(id, publishedAt, publishedAt).run();
}
/** 十二張參賽卡（第一名是限制級、作者不同），外加期限前後與沒報名的卡，後三種熱度最高也不算。 */
async function cohort() {
  await card(100001, START, 2000, { author: OTHER, rating: "R" });
  for (let i = 2; i <= 12; i++) await card(100000 + i, START + i * 3_600_000, 1000 - i * 10);
  await card(100020, START - 1, 5000);
  await card(100021, END, 5000);
  await card(100022, START + 1, 10_000, { ordinary: true });
}
const settle = () => rankMaintenance(on, now);

async function call(path: string, o: { method?: string; token?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = o.token ? bearer(o.token) : {};
  if (o.body !== undefined) headers["Content-Type"] = "application/json";
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request("https://e.test" + path, { method: o.method ?? (o.body === undefined ? "GET" : "POST"), headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) }), env, ctx);
  await waitOnExecutionContext(ctx);
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}
const base = `/v1/review/card-events/${E}/awards`;
const op = () => crypto.randomUUID();
const get = async (token = "admin"): Promise<AwardListView> => (await call(base, { token })).json;
const post = (path: string, token: string, body: object = {}) => call(`${base}/${path}`, { token, body: { operationId: op(), ...body } });
const review = async (token = "mod") => post("review", token, { digest: (await get()).digest });
const release = async (token = "admin", digest?: string) => post("release", token, { digest: digest ?? (await get()).digest });
async function mark(cardId: number, action: "exclude" | "restore", by = "mod", confirmBy = "admin", reason = "刷熱度") {
  const proposed = await post("marks", by, { cardId, action, reason });
  expect(proposed.status).toBe(200);
  const id = (proposed.json as AwardListView).cards.find((c) => c.cardId === cardId)!.proposal!.id;
  const confirmed = await post(`marks/${id}/confirm`, confirmBy);
  expect(confirmed.status).toBe(200);
  return id;
}
const count = async (table: string, where = "1") => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).first<number>("n"))!;
const written = async () => (await count("event_award_releases")) + (await count("event_pick_awards")) + (await count("event_payouts")) + (await count("community_awards", "source='xmas_pick'")) + (await count("member_cosmetics", "source='xmas_pick'"));
const notices = async (kind: string) => (await env.DB.prepare("SELECT member_id,path,extra FROM community_notifications WHERE kind=? ORDER BY created_at,id").bind(kind).all<{ member_id: string; path: string; extra: string }>()).results.map((n) => ({ ...n, extra: JSON.parse(n.extra) }));
const outcome = async (operation: string, name: string) => (await flushMetrics(env.DB, { force: true }), env.DB.prepare("SELECT value FROM ops_metrics WHERE metric='rank_settlement' AND operation=? AND outcome=?").bind(operation, name).first("value"));
/** 核對完、放行好的名單。 */
async function readyToPay() { await settle(); expect((await review()).status).toBe(200); expect((await release()).status).toBe(200); }

type Paid = Parameters<typeof eventAwardTransport.pay>[2];
const receipt = (i: Paid, over: object = {}) => ({ status: 200, body: { key: i.key, accountNo: i.accountNo, amount: i.amount, poolKey: "default", usageScope: "agent_only", expiresAt: null, ...over } });
/** 換掉付款；回傳收到的每一筆。 */
function provider(answer: (i: Paid) => { status: number; body: any } | Promise<never> = (i) => receipt(i)) {
  const sent: Paid[] = [];
  eventAwardTransport.pay = async (_env, token, input) => { expect(token).toBe("service-only"); sent.push(input); return answer(input); };
  return sent;
}
const tick = async (times = 1, step = 3_600_000) => { for (let i = 0; i < times; i++) { await eventAwardPaymentMaintenance(on, now); at(now + step); } };
const payouts = async (where = "1") => (await env.DB.prepare(`SELECT id,status,reason,amount FROM event_payouts WHERE ${where} ORDER BY id`).all<{ id: string; status: string; reason: string | null; amount: number }>()).results;

describe("settlement", () => {
  it("settles the pick over several runs when the heat request for all entries times out", async () => {
    await cohort();
    const all = rankTransport.heats;
    rankTransport.heats = async (e, windows) => { if (windows.length > 5) throw new Error("timeout"); return all(e, windows); };
    await settle();
    expect(await count("event_award_lists")).toBe(0);
    expect(await count("community_settings", "key LIKE 'rank_fetch:pick:%'")).toBe(1);
    for (let i = 0; i < 6; i++) { at(now + 180_000); await settle(); }
    expect(await count("event_award_lists")).toBe(1);
    expect((await get()).cards[0]).toMatchObject({ cardId: 100001, rank: 1 });
    expect(await count("community_settings", "key LIKE 'rank_fetch:pick:%'")).toBe(0);
  });

  it("R1 writes one list at the settle time and nothing that pays or shows a rank", async () => {
    await cohort();
    at(SETTLE - 1); await settle();
    expect(await count("event_award_lists")).toBe(0);
    expect((await call(base, { token: "admin" })).json.error).toBe("event_awards_not_ready");
    at(SETTLE); await settle(); await settle();
    expect(await count("event_award_lists")).toBe(1);
    expect(await written()).toBe(0);
    const v = await get();
    expect(v).toMatchObject({ status: "pending_review", revision: 1, canManage: true, reviewed: null, released: null, totals: { cards: 12, credits: 3_980_000, payouts: 23 } });
    expect(v.cards.map((c) => c.cardId)).toEqual(Array.from({ length: 12 }, (_, i) => 100001 + i));
    expect(v.cards[0]).toMatchObject({ rank: 1, credits: 1_515_000, prizes: ["rank", "entry"], name: null, adultHidden: true, state: "listed" });
    expect(v.cards[10]).toMatchObject({ rank: null, credits: 15_000, prizes: ["entry"] });
    expect(await outcome("pick", "list_pending_review")).toBe(1);
    provider(() => { throw new Error("must not pay"); }); await tick();
  });

  it("waits, visibly, while the switch is off or a score is missing", async () => {
    await cohort();
    const all = rankTransport.heats;
    rankTransport.heats = async (_env, windows) => windows.map((w) => ({ ...w, heat: 1, complete: w.roleId !== "pick-100011" }));
    await settle();
    expect(await outcome("pick", "pending")).toBe(1);
    expect(await count("event_award_lists")).toBe(0);
    rankTransport.heats = all;
    await rankMaintenance({ ...env, XMAS2026: "preview" } as Env, now);
    expect(await outcome("pick", "held")).toBe(1);
    await settle();
    expect(await count("event_award_lists")).toBe(1);
  });

  it("keeps the entry reward for a card whose heat cannot be read, without a rank", async () => {
    await card(100001, START, 9); await card(100002, START + 1, 8);
    unavailable.add("pick-100001");
    await settle();
    expect((await get()).cards.map((c) => [c.cardId, c.rank, c.unscored, c.credits])).toEqual([[100002, 1, undefined, 1_515_000], [100001, null, true, 15_000]]);
  });
});

describe("public pages", () => {
  const events = async () => (await call("/v1/card-events")).json;
  it("R2 says the ranks are under review with the expected date, shows none, then shows them right after the release", async () => {
    await cohort();
    at(SETTLE - DAY_MS);
    expect((await events()).items[0].awardsReview).toBeUndefined();
    expect((await events()).nextAt).toBe(SETTLE);
    at(SETTLE); await settle();
    expect((await events()).items[0].awardsReview).toEqual({ expectedAt: Date.parse("2027-01-12T00:00:00+08:00") });
    const cards = async () => (await call(`/v1/card-events/${E}/cards`)).json;
    expect((await cards()).ranked).toBe(false);
    expect(JSON.stringify(await cards())).not.toMatch(/exclu|heat_rank/);
    await review(); await release();
    expect((await events()).items[0].awardsReview).toBeUndefined();
    const after = await cards();
    expect(after.ranked).toBe(true);
    // 訪客看不到限制級的第一名，名次照真正的排名顯示。
    expect(after.items.slice(0, 2).map((i: any) => [i.card.id, i.rank])).toEqual([["100002", 2], ["100003", 3]]);
  });

  it("tells only the author that the card was excluded", async () => {
    await cohort(); await settle(); await mark(100002, "exclude");
    const mine = (await call(`/v1/me/card-events/${E}`, { token: "author" })).json.entries;
    expect(mine.filter((e: any) => e.awardExcluded).map((e: any) => e.roleId)).toEqual(["pick-100002"]);
    expect(mine.find((e: any) => e.roleId === "pick-100002").removed).toBeUndefined();
    expect(JSON.stringify((await call("/v1/card-events")).json)).not.toContain("awardExcluded");
  });

  it("changes the expected date with a reason, admins only", async () => {
    await cohort(); await settle();
    const date = Date.parse("2027-01-15T00:00:00+08:00");
    expect((await post("expected-date", "mod", { expectedAt: date, reason: "申訴未結" })).status).toBe(403);
    expect((await post("expected-date", "admin", { expectedAt: date })).status).toBe(400);
    expect((await post("expected-date", "admin", { expectedAt: date, reason: "申訴未結" })).json.expectedAt).toBe(date);
    expect((await events()).items[0].awardsReview).toEqual({ expectedAt: date });
  });
});

describe("exclusions", () => {
  it("R3 needs a second person: neither the route nor the table accepts the proposer", async () => {
    await cohort(); await settle();
    const r = await post("marks", "admin", { cardId: 100002, action: "exclude", reason: "刷熱度" });
    const id = r.json.cards.find((c: any) => c.cardId === 100002).proposal.id;
    expect(r.json.totals.cards).toBe(12);
    expect(await post(`marks/${id}/confirm`, "admin")).toMatchObject({ status: 403, json: { error: "event_award_self_confirm" } });
    await expect(env.DB.prepare("UPDATE event_award_marks SET confirmed_by=proposed_by,confirmed_at=1 WHERE id=?").bind(id).run()).rejects.toThrow(/CHECK/);
    expect((await post(`marks/${id}/confirm`, "admin2")).json.cards.find((c: any) => c.cardId === 100002)).toMatchObject({ state: "excluded", rank: null, credits: 0, exclusion: { reason: "刷熱度", appeal: "none" } });
    expect((await get()).cards.find((c) => c.cardId === 100003)!.rank).toBe(2);
  });

  it("R13 lets a reviewer propose and nothing more; the list changes only once an admin confirms", async () => {
    await cohort(); await settle();
    const before = await get("mod");
    expect(before.canManage).toBe(false);
    const p = (await post("marks", "mod", { cardId: 100002, action: "exclude", reason: "刷熱度" })).json;
    expect(p.digest).toBe(before.digest);
    const id = p.cards.find((c: any) => c.cardId === 100002).proposal.id;
    for (const [path, body] of [[`marks/${id}/confirm`, {}], [`marks/${id}/appeal`, {}], ["recalculate", { reason: "x" }], ["expected-date", { expectedAt: now + DAY_MS, reason: "x" }], ["release", { digest: before.digest }]] as const)
      expect((await post(path, "mod", body)).json.error, path).toBe("community_admin_required");
    expect((await get()).cards.find((c) => c.cardId === 100002)!.proposal).toMatchObject({ action: "exclude", reason: "刷熱度", mine: false });
    expect((await post(`marks/${id}/confirm`, "admin")).json.digest).not.toBe(before.digest);
    expect((await post("marks", "mod", { cardId: 100002, action: "exclude", reason: "again" })).json.error).toBe("event_award_mark_conflict");
    expect((await post("marks", "mod", { cardId: 100022, action: "exclude", reason: "x" })).status).toBe(404);
    expect((await post("marks", "mod", { cardId: 100003, action: "exclude", reason: " " })).status).toBe(400);
  });

  it("lets the proposer withdraw and an admin decline, and records who did", async () => {
    await cohort(); await settle();
    const propose = async (id: number) => (await post("marks", "mod", { cardId: id, action: "exclude", reason: "x" })).json.cards.find((c: any) => c.cardId === id).proposal.id;
    const own = await propose(100002), other = await propose(100003);
    await makeReviewer(71005); identities({ admin: ADMIN, admin2: ADMIN2, mod: MOD, mod2: 71005 });
    expect((await post(`marks/${own}/cancel`, "mod2")).status).toBe(403);
    expect((await post(`marks/${own}/cancel`, "mod")).status).toBe(200);
    expect((await post(`marks/${other}/cancel`, "admin")).status).toBe(200);
    expect((await get()).blocked.proposals).toEqual([]);
    const log = (await env.DB.prepare("SELECT actor_member_id AS who, json_extract(after_json,'$.own') AS own FROM audit_log WHERE action='award_cancel' ORDER BY rowid").all()).results;
    expect(log).toEqual([{ who: `member-${MOD}`, own: 1 }, { who: `member-${ADMIN}`, own: 0 }]);
    expect((await post(`marks/${own}/confirm`, "admin")).json.error).toBe("event_award_mark_conflict");
  });

  it("R12 keeps the review open while a proposal waits, and names the cards", async () => {
    await cohort(); await settle();
    const p = await post("marks", "mod", { cardId: 100002, action: "exclude", reason: "x" });
    expect(await review()).toMatchObject({ status: 409, json: { error: "event_awards_pending", cards: [{ cardId: 100002, name: "卡100002" }] } });
    await post(`marks/${p.json.cards.find((c: any) => c.cardId === 100002).proposal.id}/cancel`, "mod");
    expect((await review()).json).toMatchObject({ status: "reviewed", reviewed: { at: SETTLE } });
  });

  it("F8 F9 notifies each exclusion and restoration, restarting the appeal window; the reason stays plain text", async () => {
    await cohort(); await settle();
    const reason = "<img src=x onerror=alert(1)>";
    await mark(100002, "exclude", "mod", "admin", reason);
    at(now + DAY_MS); await mark(100002, "restore", "mod", "admin", "申訴成立");
    at(now + DAY_MS); await mark(100002, "exclude");
    const out = await notices("event_award_excluded"), back = await notices("event_award_restored");
    expect(out.map((n) => [n.member_id, n.extra.deadline, !!n.extra.closed])).toEqual([["member-11", SETTLE + 2 * DAY_MS, true], ["member-11", SETTLE + 4 * DAY_MS, false]]);
    expect(out[0]!.extra.reason).toBe(reason);
    expect([...out, ...back].map((n) => n.extra.names)).toEqual(Array(3).fill({ zh: "卡100002" }));
    expect(back).toHaveLength(1);
    expect(back[0]).toMatchObject({ path: "/events?editions=xmas-2026", extra: { expectedAt: Date.parse("2027-01-12T00:00:00+08:00") } });
  });
});

describe("release", () => {
  const refused = async (error: string) => { const r = await release(); expect(r).toMatchObject({ status: 409, json: { error } }); expect(await written()).toBe(0); return r; };

  it("R4 names what still blocks it: no review, a proposal, an open appeal, the appeal window", async () => {
    await cohort(); await settle();
    await refused("event_awards_not_reviewed");
    const p = await post("marks", "mod", { cardId: 100002, action: "exclude", reason: "x" }), id = p.json.cards.find((c: any) => c.cardId === 100002).proposal.id;
    await refused("event_awards_pending");
    await post(`marks/${id}/confirm`, "admin"); await review();
    expect((await refused("event_awards_appeal_until")).json.until).toBe(SETTLE + 2 * DAY_MS);
    await post(`marks/${id}/appeal`, "admin");
    at(SETTLE + 2 * DAY_MS);
    await refused("event_awards_appeal_open");
    expect((await post(`marks/${id}/resolve`, "admin")).json.cards.find((c: any) => c.cardId === 100002).exclusion.appeal).toBe("resolved");
    expect((await notices("event_award_excluded"))[0]!.extra.closed).toBe(true);
    expect((await release()).status).toBe(200);
    expect(await count("event_payouts", "card_id=100002")).toBe(0);
    expect((await get()).cards.find((c) => c.cardId === 100002)!.state).toBe("excluded");
  });

  it.each([
    ["delisted", "UPDATE cards SET status='unshared' WHERE id=100002", "unlisted"],
    ["hidden from boards", "UPDATE cards SET board_hidden=1 WHERE id=100002", "unlisted"],
    ["blocked", "UPDATE cards SET public_blocked=1 WHERE id=100002", "unlisted"],
    ["held back", "UPDATE cards SET event_release_held=1 WHERE id=100002", "unlisted"],
    ["withdrawn", "UPDATE card_event_entries SET state='withdrawn' WHERE source_role_id='pick-100002'", "withdrawn"],
  ])("R5 refuses when a card was %s after the review, listing what changed", async (_name, sql, kind) => {
    await cohort(); await settle(); await review();
    const { digest } = await get();
    await env.DB.prepare(sql).run();
    const r = await release("admin", digest);
    expect(r).toMatchObject({ status: 409, json: { error: "event_awards_changed" } });
    expect(r.json.changes).toContainEqual({ cardId: 100002, name: "卡100002", kind });
    expect(r.json.changes).toContainEqual({ cardId: 100003, name: "卡100003", kind: "rank", from: 3, to: 2 });
    expect(await written()).toBe(0);
    // 重新整理後看得到同一份明細，而且要重新核對。
    expect(await get()).toMatchObject({ status: "pending_review", changes: r.json.changes });
    await refused("event_awards_not_reviewed");
    await review(); expect((await release()).status).toBe(200);
  });

  it("R6 writes nothing when a card goes away between the check and the write", async () => {
    await cohort(); await settle(); await review();
    const { digest } = await get();
    let batches = 0;
    // 第一次整批寫入之前才下架。
    const db = new Proxy(env.DB, { get(t, k) {
      if (k === "batch") return async (s: D1PreparedStatement[]) => { if (++batches === 2) await env.DB.prepare("UPDATE cards SET board_hidden=1 WHERE id=100005").run(); return env.DB.batch(s); };
      const v = (t as any)[k]; return typeof v === "function" ? v.bind(t) : v;
    } });
    const act = { event: E, operationId: op(), now, viewer: { memberId: `member-${ADMIN}`, admin: true, adultAllowed: false, lang: "zh" } };
    await expect(releaseAwards({ ...env, DB: db } as Env, act, digest)).rejects.toMatchObject({ message: "event_awards_changed", extra: { changes: expect.arrayContaining([expect.objectContaining({ cardId: 100005, kind: "unlisted" })]) } });
    expect(batches).toBeGreaterThan(1);
    expect(await written()).toBe(0);
    expect(await count("audit_log", "action='award_release'")).toBe(0);
  });

  it("R7 lets one of two simultaneous releases win, and a repeated operation change nothing", async () => {
    await cohort(); await settle(); await review();
    const { digest } = await get(), operationId = op();
    const [a, b] = await Promise.all([post("release", "admin", { digest, operationId }), post("release", "admin2", { digest })]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await count("event_payouts")).toBe(23);
    expect(await count("event_pick_awards")).toBe(10);
    const winner = a.status === 200 ? "admin" : "admin2";
    if (winner === "admin") expect((await post("release", "admin", { digest, operationId })).status).toBe(200);
    expect((await post("release", winner, { digest })).json.error).toBe("event_awards_released");
    expect(await count("event_payouts")).toBe(23);
    expect(await count("event_award_releases")).toBe(1);
  });

  it("R7 keeps the winner's list intact when the loser carries a completely different one", async () => {
    await card(100001, START, 5); await card(100002, START + 1, 4);
    const show = (id: number, hidden: number) => env.DB.prepare("UPDATE cards SET board_hidden=? WHERE id=?").bind(hidden, id).run();
    await settle(); await show(100002, 1); await review();
    const { digest } = await get();
    let batches = 0;
    // 第一次放行算好名單（只有 100001）之後、寫入之前，另一位管理員放行了只有 100002 的名單。
    const db = new Proxy(env.DB, { get(t, k) {
      if (k === "batch") return async (s: D1PreparedStatement[]) => { if (++batches === 2) { await show(100001, 1); await show(100002, 0); await review(); expect((await release("admin2")).status).toBe(200); } return env.DB.batch(s); };
      const v = (t as any)[k]; return typeof v === "function" ? v.bind(t) : v;
    } });
    const act = { event: E, operationId: op(), now, viewer: { memberId: `member-${ADMIN}`, admin: true, adultAllowed: false, lang: "zh" } };
    await expect(releaseAwards({ ...env, DB: db } as Env, act, digest)).rejects.toMatchObject({ message: "event_awards_released" });
    expect((await env.DB.prepare("SELECT DISTINCT card_id FROM event_payouts").all()).results).toEqual([{ card_id: 100002 }]);
    expect(await count("event_pick_awards")).toBe(1);
  });

  it("R8 refuses reviewers, members and the automatic reviewer", async () => {
    await cohort(); await settle(); await review();
    const { digest } = await get();
    expect((await post("release", "mod", { digest })).status).toBe(403);
    expect((await post("release", "author", { digest })).status).toBe(403);
    expect((await post("release", "agent", { digest })).json.error).toBe("agent_not_allowed");
    expect((await call(base, { token: "agent" })).json.error).toBe("agent_not_allowed");
    expect((await call(base, { token: "author" })).status).toBe(403);
    expect(await written()).toBe(0);
  });

  it("R9 lets an admin with an entry of their own release, on the record; ranks, badge and looks follow", async () => {
    await cohort();
    await env.DB.prepare("UPDATE cards SET author_num_id=? WHERE id=100004").bind(ADMIN).run();
    await readyToPay();
    expect(await env.DB.prepare("SELECT actor_member_id FROM audit_log WHERE action='award_release'").first("actor_member_id")).toBe(`member-${ADMIN}`);
    expect((await env.DB.prepare("SELECT card_id FROM event_pick_awards ORDER BY rank").all<{ card_id: number }>()).results.map((r) => r.card_id)).toEqual(Array.from({ length: 10 }, (_, i) => 100001 + i));
    expect((await env.DB.prepare("SELECT DISTINCT member_id FROM community_awards WHERE badge='event_xmas_2026_pick' ORDER BY member_id").all()).results.map((r) => r.member_id)).toEqual(["member-11", "member-12", `member-${ADMIN}`]);
    expect(await count("member_cosmetics", "source='xmas_pick'")).toBe(6);
    expect(await get()).toMatchObject({ status: "releasing", released: { at: SETTLE }, totals: { cards: 12, credits: 3_980_000, payouts: 23, paid: 0 } });
    for (const [path, body] of [["marks", { cardId: 100002, action: "exclude", reason: "x" }], ["recalculate", { reason: "x" }], ["review", { digest: "x" }]] as const)
      expect((await post(path, "admin", body)).json.error).toBe("event_awards_released");
  });

  it("R10 sends a return during the review to the list instead, and allows it again afterwards", async () => {
    await cohort(); await settle();
    const remove = () => call(`/v1/review/card-events/${E}/entries/pick-100012/state`, { token: "admin", body: { state: "removed", reason: "x", operationId: op() } });
    expect((await remove()).json.error).toBe("event_awards_in_review");
    expect((await get()).totals.cards).toBe(12);
    await review(); await release();
    expect((await remove()).status).toBe(200);
    expect(await count("event_payouts", "card_id=100012")).toBe(1);
  });

  it("R11 adds a revision with fresh heat, keeps the old one and the week board cache, and asks for a new review", async () => {
    await cohort(); await settle(); await review();
    const cached = (await env.DB.prepare("SELECT card_id,heat FROM rank_window_scores ORDER BY card_id").all()).results;
    heats.set("pick-100012", 9999);
    expect((await post("recalculate", "admin", {})).status).toBe(400);
    const v: AwardListView = (await post("recalculate", "admin", { reason: "熱度修正" })).json;
    expect(v).toMatchObject({ revision: 2, status: "pending_review", reviewed: null });
    expect(v.cards[0]).toMatchObject({ cardId: 100012, rank: 1 });
    expect(v.changes).toContainEqual({ cardId: 100012, name: "卡100012", kind: "rank", from: null, to: 1 });
    expect(await count("event_award_lists")).toBe(2);
    await expect(env.DB.prepare("UPDATE event_award_lists SET snapshot='[]' WHERE revision=1").run()).rejects.toThrow(/frozen/);
    expect((await env.DB.prepare("SELECT card_id,heat FROM rank_window_scores ORDER BY card_id").all()).results).toEqual(cached);
    rankTransport.heats = async () => { throw new Error("down"); };
    expect((await post("recalculate", "admin", { reason: "x" })).json.error).toBe("event_awards_heat_unavailable");
    expect(await count("event_award_lists")).toBe(2);
  });
});

describe("what a recalculation and an appeal must not lose", () => {
  const recalculate = () => post("recalculate", "admin", { reason: "重算" });
  const find = async (id: number) => (await get()).cards.find((c) => c.cardId === id);

  it("keeps a waiting proposal on the page after its card went away, so staff can close it", async () => {
    await cohort(); await settle();
    await post("marks", "mod", { cardId: 100002, action: "exclude", reason: "x" });
    await env.DB.prepare("UPDATE cards SET status='unshared' WHERE id=100002").run();
    expect((await recalculate()).status).toBe(200);
    const left = await find(100002);
    expect(left).toMatchObject({ state: "unlisted", rank: null, credits: 0, proposal: { action: "exclude" } });
    expect((await get()).totals.cards).toBe(11);
    expect((await post(`marks/${left!.proposal!.id}/cancel`, "admin")).status).toBe(200);
    expect((await review()).status).toBe(200);
    expect((await release()).status).toBe(200);
    expect(await count("event_payouts", "card_id=100002")).toBe(0);
  });

  it("keeps an open appeal on the page after its card was deleted", async () => {
    await cohort(); await settle();
    const id = await mark(100002, "exclude");
    await post(`marks/${id}/appeal`, "admin");
    await env.DB.prepare("DELETE FROM rank_publications WHERE card_id=100002").run();
    await env.DB.prepare("DELETE FROM cards WHERE id=100002").run();
    expect((await recalculate()).status).toBe(200);
    expect(await find(100002)).toMatchObject({ state: "excluded", exclusion: { id, appeal: "open" } });
    expect((await post(`marks/${id}/resolve`, "admin")).status).toBe(200);
    at(now + 2 * DAY_MS); await review();
    expect((await release()).status).toBe(200);
  });

  it("counts a card again when it comes back after a recalculation", async () => {
    await cohort(); await settle();
    await env.DB.prepare("UPDATE cards SET status='unshared' WHERE id=100012").run();
    await recalculate();
    await env.DB.prepare("UPDATE cards SET status='approved' WHERE id=100012").run();
    expect(await find(100012)).toMatchObject({ state: "listed", credits: 15_000 });
  });

  it("lets an appeal be opened again after it was resolved: it holds the release and gives the author the way back", async () => {
    await cohort(); await settle();
    const id = await mark(100002, "exclude");
    await post(`marks/${id}/appeal`, "admin"); await post(`marks/${id}/resolve`, "admin");
    expect((await notices("event_award_excluded"))[0]!.extra.closed).toBe(true);
    expect((await post(`marks/${id}/appeal`, "admin")).status).toBe(200);
    expect((await find(100002))!.exclusion!.appeal).toBe("open");
    expect((await notices("event_award_excluded"))[0]!.extra.closed).toBe(false);
    expect((await post(`marks/${id}/appeal`, "admin")).json.error).toBe("event_award_mark_conflict");
    await review(); at(now + 2 * DAY_MS);
    expect((await release()).json.error).toBe("event_awards_appeal_open");
  });
});

it("does every step once however often the same operation is sent", async () => {
  await cohort(); await settle();
  const twice = async (path: string, body: object = {}) => {
    const operationId = op(), before = await count("audit_log");
    for (let i = 0; i < 2; i++) expect((await post(path, "admin", { ...body, operationId })).status, path).toBe(200);
    expect(await count("audit_log"), path).toBe(before + 1);
  };
  await twice("marks", { cardId: 100002, action: "exclude", reason: "x" });
  await twice(`marks/${(await get()).cards.find((c) => c.cardId === 100002)!.proposal!.id}/cancel`);
  const p = await post("marks", "mod", { cardId: 100003, action: "exclude", reason: "x" });
  const id = p.json.cards.find((c: any) => c.cardId === 100003).proposal.id;
  for (const step of ["confirm", "appeal", "resolve"]) await twice(`marks/${id}/${step}`);
  expect(await notices("event_award_excluded")).toHaveLength(1);
  await twice("recalculate", { reason: "x" });
  expect(await count("event_award_lists")).toBe(2);
  await twice("expected-date", { expectedAt: Date.parse("2027-01-15T00:00:00+08:00"), reason: "x" });
  await twice("review", { digest: (await get()).digest });
  at(now + 2 * DAY_MS);
  await twice("release", { digest: (await get()).digest });
  provider((i) => (i.key === "entry-xmas-2026-100001" ? { status: 404, body: { error: "account_not_found" } } : receipt(i)));
  await tick(6);
  await twice("payouts/entry-xmas-2026-100001/retry");
});

describe("payment", () => {
  it("F1 F7 pays both rewards permanently for role chat, then sends one notice with the total", async () => {
    await cohort(); await readyToPay();
    const sent = provider();
    await tick(1);
    expect(sent).toHaveLength(5);
    await tick(5);
    expect(sent).toHaveLength(23);
    expect(new Set(sent.map((p) => p.key)).size).toBe(23);
    expect(sent.reduce((n, p) => n + p.amount, 0)).toBe(3_980_000);
    expect(sent.every((p) => p.expectedUsageScope === "agent_only" && !("validityDays" in p))).toBe(true);
    expect(sent.filter((p) => p.contentRef === "100001").map((p) => [p.key, p.accountNo, p.amount]).sort()).toEqual([["entry-xmas-2026-100001", 12, 15_000], ["pick-xmas-2026-100001-1", 12, 750_000], ["pick-xmas-2026-100001-2", 12, 750_000]]);
    expect((await get()).status).toBe("done");
    const won = await notices("event_award");
    expect(won).toHaveLength(12);
    expect(won.filter((n) => n.member_id === "member-12")).toEqual([{ member_id: "member-12", path: "/events?editions=xmas-2026", extra: { event: E, rank: 1, credits: 1_515_000, entry: true, names: { zh: "卡100001" } } }]);
    expect(won.filter((n) => n.extra.rank === null).map((n) => n.extra.credits)).toEqual([15_000, 15_000]);
    await tick(2);
    expect(sent).toHaveLength(23);
    expect(await notices("event_award")).toHaveLength(12);
  });

  it("F2 retries a lost answer with the same key and records it once", async () => {
    await card(100001, START, 0); await readyToPay();
    let lost = true;
    const sent = provider((i) => { if (lost) { lost = false; return Promise.reject(new Error("timeout")); } return receipt(i, { replayed: true }); });
    await tick(1, 30_000);
    expect(await payouts()).toMatchObject([{ status: "pending", reason: "unavailable" }]);
    await tick(1, 30_000); expect(sent).toHaveLength(1);
    await tick(2);
    expect(sent.map((p) => p.key)).toEqual(["entry-xmas-2026-100001", "entry-xmas-2026-100001"]);
    expect(await payouts()).toMatchObject([{ status: "paid", reason: null }]);
    expect(await notices("event_award")).toHaveLength(1);
  });

  it("F2 pays every row once although the run keeps breaking off and the limit goes back down half way", async () => {
    await cohort(); await readyToPay();
    // 照上游的順序：入帳過的編號先回原收據，之後才看上限。
    const ledger = new Map<string, number>();
    let limit = 750_000, lost = 0, unsaved = 0;
    const sent = provider((i) => {
      const replayed = ledger.has(i.key);
      if (!replayed && i.amount > limit) return { status: 409, body: { error: "payout_over_limit" } };
      ledger.set(i.key, i.amount);
      // 每一筆第一次都入帳了：一半收不到回應，一半在寫下結果之前整輪中斷。
      if (!replayed && ledger.size % 2) { lost++; return Promise.reject(new Error("timeout")); }
      return receipt(i, { replayed });
    });
    const batch = env.DB.batch.bind(env.DB), broken = new Set<string>();
    const DB = new Proxy(env.DB, { get: (db, k) => {
      if (k !== "batch") { const v = Reflect.get(db, k, db); return typeof v === "function" ? v.bind(db) : v; }
      return (statements: D1PreparedStatement[]) => {
        const key = sent.at(-1)!.key;
        if (sent.filter((i) => i.key === key).length > 1 || broken.has(key)) return batch(statements);
        broken.add(key); unsaved++;
        return Promise.reject(new Error("worker stopped"));
      };
    } });
    const run = async () => { await eventAwardPaymentMaintenance({ ...on, DB }, now).catch((e: Error) => expect(e.message).toBe("worker stopped")); at(now + 3_600_000); };
    for (let i = 0; i < 4; i++) await run();
    const before = ledger.size;
    expect(await count("event_payouts", "status='pending'")).toBeGreaterThan(0);
    limit = 50_000;
    for (let i = 0; i < 20; i++) await run();
    expect(before).toBeLessThan(23);
    limit = 750_000;
    for (let i = 0; i < 30; i++) await run();
    expect(Math.min(lost, unsaved)).toBeGreaterThan(5);
    expect((await get()).status).toBe("done");
    expect(ledger.size).toBe(23);
    expect([...ledger.values()].reduce((n, v) => n + v, 0)).toBe(3_980_000);
    expect(await payouts("status='paid'")).toHaveLength(23);
    expect(await notices("event_award")).toHaveLength(12);
  });

  it("F3 keeps the half above the limit waiting, pays the rest, and finishes it once the limit is raised", async () => {
    await card(100001, START, 5); await readyToPay();
    let limited = true;
    provider((i) => (limited && i.key.endsWith("-2") ? { status: 409, body: { error: "payout_over_limit" } } : receipt(i)));
    await tick();
    expect((await get()).cards[0]!.payouts!.map((p) => [p.key, p.status, p.reason])).toEqual([["pick-xmas-2026-100001-1", "paid", null], ["pick-xmas-2026-100001-2", "pending", "over_limit"], ["entry-xmas-2026-100001", "paid", null]]);
    expect(await notices("event_award")).toEqual([]);
    limited = false; await tick();
    expect((await get()).status).toBe("done");
    expect((await notices("event_award"))[0]!.extra.credits).toBe(1_515_000);
  });

  it.each([
    [409, "pool_usage_mismatch", "usage_mismatch", "usage_mismatch"], [409, "pool_disabled", "pool_disabled", "pending"], [409, "pool_insufficient", "pool_insufficient", "pending"],
    [401, "unauthorized", "unauthorized", "error"], [403, "forbidden", "unauthorized", "error"],
  ])("F4 F11 stops the round at %i %s, keeps it waiting and carries on when it clears", async (status, error, reason, metric) => {
    await cohort(); await readyToPay();
    let down = true;
    const sent = provider((i) => (down ? { status, body: { error } } : receipt(i)));
    await tick();
    expect(sent).toHaveLength(1);
    expect(await payouts("reason IS NOT NULL")).toMatchObject([{ status: "pending", reason }]);
    expect(await outcome("payout", metric)).toBe(1);
    down = false; await tick(6);
    expect(await count("event_payouts", "status='paid'")).toBe(23);
  });

  it.each([["an expiry", { expiresAt: "2027-02-01T00:00:00Z" }], ["another usage", { usageScope: "all" }]])("F5 stops the whole event when the receipt carries %s", async (_name, over) => {
    await cohort(); await readyToPay();
    const sent = provider((i) => receipt(i, over));
    await tick(4);
    expect(sent).toHaveLength(1);
    expect(await payouts("status='manual'")).toMatchObject([{ reason: "terms_mismatch" }]);
    expect((await get()).status).toBe("partial");
    expect(await outcome("payout", "manual")).toBe(1);
    // 已經入帳了：重送只會拿回同一張收據。
    expect((await post(`payouts/${sent[0]!.key}/retry`, "admin")).json.error).toBe("event_award_payout_conflict");
  });

  it("F6 F11 hands a dead account to staff and pays the others; a rejected request stops the event until staff retries it", async () => {
    await cohort(); await readyToPay();
    let bad: { status: number; body: any } | null = { status: 404, body: { error: "account_not_found" } };
    const sent = provider((i) => (bad && i.key === "entry-xmas-2026-100001" ? bad : receipt(i)));
    await tick(6);
    expect(await payouts("status<>'paid'")).toMatchObject([{ id: "entry-xmas-2026-100001", status: "manual", reason: "account_not_found" }]);
    expect(await notices("event_award")).toHaveLength(11);
    const tries = sent.filter((p) => p.key === "entry-xmas-2026-100001").length;
    expect(tries).toBe(1);
    const retry = (token: string) => post("payouts/entry-xmas-2026-100001/retry", token);
    expect((await retry("mod")).status).toBe(403);
    bad = null;
    expect((await retry("admin")).json.status).toBe("releasing");
    expect((await retry("admin")).json.error).toBe("event_award_payout_conflict");
    await tick();
    expect((await get()).status).toBe("done");
    expect(await notices("event_award")).toHaveLength(12);
  });

  it("F11 stops at a rejected request instead of trying every row", async () => {
    await cohort(); await readyToPay();
    const sent = provider(() => ({ status: 400, body: { error: "invalid_request" } }));
    await tick(4);
    expect(sent).toHaveLength(1);
    expect(await payouts("status='manual'")).toMatchObject([{ reason: "rejected" }]);
  });

  it("counts a payout that has waited over a day", async () => {
    await card(100001, START, 0); await readyToPay();
    provider(() => ({ status: 503, body: null }));
    await tick(); expect(await outcome("payout", "overdue")).toBeNull();
    at(now + DAY_MS); await tick(); expect(await outcome("payout", "overdue")).toBe(1);
  });

  it("still counts the overdue ones after a rejected request stopped the event", async () => {
    await cohort(); await readyToPay();
    provider(() => ({ status: 400, body: { error: "invalid_request" } }));
    await tick(); at(now + DAY_MS); await tick();
    expect(await outcome("payout", "overdue")).toBe(1);
  });

  it.each([[401, "unauthorized", "error"], [503, "unavailable", "pending"]] as const)("says why nothing is paid when the token request answers %i", async (status, reason, name) => {
    await cohort(); await readyToPay();
    cardRewardTransport.token = real.token;
    const sent = provider();
    const configured = { ...on, ARKOLINK_CARD_REWARDS_CLIENT_ID: "id", ARKOLINK_CARD_REWARDS_CLIENT_SECRET: "secret" } as Env;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}", { status }));
    await eventAwardPaymentMaintenance(configured, now);
    expect(sent).toHaveLength(0);
    const waiting = await payouts("reason IS NOT NULL");
    expect(waiting.length).toBeGreaterThan(0);
    expect(new Set(waiting.map((p) => p.reason))).toEqual(new Set([reason]));
    expect(await outcome("payout", name)).toBe(1);
    cardRewardTransport.token = async () => "service-only"; vi.mocked(globalThis.fetch).mockRestore();
    await tick(6);
    expect((await get()).status).toBe("done");
  });

  it("gives the badge and looks to a winner who links a community account later", async () => {
    await cohort();
    await env.DB.prepare("UPDATE cards SET author_num_id=30 WHERE id=100002").run();
    await readyToPay();
    expect(await env.DB.prepare("SELECT member_id FROM event_pick_awards WHERE card_id=100002").first("member_id")).toBeNull();
    await makeMember(30); at(now + 60_000); await settle();
    expect(await count("member_cosmetics", "member_id='member-30'")).toBe(2);
    expect(await count("community_awards", "member_id='member-30' AND badge='event_xmas_2026_pick'")).toBe(1);
  });

  it("asks the default pool with the promised usage and reports the raw answer", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ error: "pool_disabled" }), { status: 409 }));
    const input: Paid = { key: "entry-x-1", accountNo: 11, amount: 1, campaignRef: "event:x", contentRef: "1", expectedUsageScope: "agent_only" };
    expect(await eventAwardTransport.pay(env, "service-only", input)).toEqual({ status: 409, body: { error: "pool_disabled" } });
    expect(String(fetch.mock.calls[0]![0])).toMatch(/\/open\/v1\/campaign-pool\/payouts$/);
    expect(JSON.parse(String(fetch.mock.calls[0]![1]!.body))).toEqual(input);
  });
});
