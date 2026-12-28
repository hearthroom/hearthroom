import { CANONICAL_ASSET_ORIGIN, LEGACY_ASSET_ORIGIN } from "../src/asset-origin";
import { SELF, env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { legacyPolicyFixture } from "./work-policy-fixture";
import { bearer, identities, role, makeReviewer, makeAgent, ratingBody, resetDb, restoreUpstream, reviewOff, reviewOn, reviewUpstream, rolesOnMainSite, sealedReads } from "./helpers";
import { pendingSubmissionOf, stamp, statusAmong } from "../src/review";
import { workPolicyGateway } from "../src/work-policy";
import { reviewSummary } from "../src/moderation";
import { finishManagedWithdrawal, upsertCard } from "../src/cards";
import { publicHash } from "../src/review-snapshot";
import { upstream } from "../src/upstream";
import { syncBatch } from "../src/index";
import { correctionEligibility, listReviewDecisions } from "../src/review-correction";

// 重新審核（審核員 2026-11-08，卡 100855）：已通過的卡由一位審核員發起，回到待審清單重審。
// 重審期間照常公開；任一審核員可「維持通過」；駁回限管理員，走改判（作者收到駁回說明）；
// 管理員可撤銷；作者只看到「重新審核中」。
const AUTHOR = 10001, REVIEWER_A = 20001, REVIEWER_B = 20002, MANAGER = 20003, AGENT = 20004;

beforeEach(async () => {
  await resetDb(); legacyPolicyFixture();
  identities({ author: AUTHOR, "rev-a": REVIEWER_A, "rev-b": REVIEWER_B, mgr: MANAGER, agent: AGENT });
  rolesOnMainSite({ roleId: "role-1", authorNumId: AUTHOR });
  reviewUpstream(); reviewOn();
  await makeReviewer(REVIEWER_A); await makeReviewer(REVIEWER_B); await makeAgent(AGENT);
  const mgr = await makeReviewer(MANAGER);
  await env.DB.prepare("UPDATE reviewers SET role='manager' WHERE member_id=?").bind(mgr).run();
});
afterEach(() => { restoreUpstream(); reviewOff(); delete (env as { REVIEW_AGENT_CONFIG?: string }).REVIEW_AGENT_CONFIG; });

const json = { "Content-Type": "application/json" };
const generations = new Map<string, string>();
const act = async (id: string, action: string, token: string, body?: unknown) => {
  const res = await SELF.fetch(`https://c.test/v1/review/${id}/${action}`, { method: "POST", headers: { ...json, ...bearer(token) }, body: JSON.stringify({ ...((body ?? {}) as object), ...(action === "claim" ? {} : { generation: generations.get(id + token) }) }) });
  if (action === "claim" && res.ok) generations.set(id + token, ((await res.clone().json()) as any).generation);
  return res;
};
const code = async (res: Response) => ((await res.json()) as any).error;
const submit = async () => {
  const pending = await env.DB.prepare("SELECT v.operation_id FROM hosting_versions v JOIN review_submissions s ON s.id=v.submission_id WHERE v.source_role_id='role-1' AND s.status='pending'").first<{ operation_id: string }>();
  const res = await SELF.fetch("https://c.test/v1/cards", { method: "POST", headers: { ...json, ...bearer("author") }, body: JSON.stringify({ roleId: "role-1", ...ratingBody(false), operationId: pending?.operation_id ?? crypto.randomUUID() }) });
  expect(res.status).toBeLessThan(300);
};
const latestAuthorSubmission = async () => (await env.DB.prepare("SELECT id FROM review_submissions WHERE reopen_of IS NULL ORDER BY rowid DESC LIMIT 1").first<{ id: string }>())!.id;
const approve = async (id: string, token = "rev-a") => {
  expect((await act(id, "claim", token)).status).toBe(200);
  expect((await act(id, "stamp", token, { verdict: "approve" })).status).toBe(200);
};
/** 一張已發布的卡，回傳卡號與通過的那張單 */
const published = async () => {
  await submit();
  const original = await latestAuthorSubmission();
  await approve(original);
  const card = (await env.DB.prepare("SELECT id, reviewed_hash, approved_version_id FROM cards").first<{ id: number; reviewed_hash: string; approved_version_id: string }>())!;
  return { cardId: String(card.id), original, card };
};
const reopen = (cardId: string, token: string, reason = "疑似盜用他人設定") =>
  SELF.fetch(`https://c.test/v1/moderation/cards/${cardId}/reopen`, { method: "POST", headers: { ...json, ...bearer(token) }, body: JSON.stringify({ reason }) });
const queue = async (token: string) => ((await (await SELF.fetch("https://c.test/v1/review/queue", { headers: bearer(token) })).json()) as { items: any[] }).items;
const board = async () => ((await (await SELF.fetch("https://c.test/v1/cards")).json()) as { items: unknown[] }).items;
const cardRow = async () => (await env.DB.prepare("SELECT status, reviewed_hash, approved_version_id FROM cards").first<{ status: string; reviewed_hash: string; approved_version_id: string | null }>())!;
const metric = async (operation: string, outcome: string) =>
  (await env.DB.prepare("SELECT value FROM ops_metrics WHERE metric='review_reopen' AND operation=? AND outcome=?").bind(operation, outcome).first<{ value: number }>())?.value ?? 0;
const opened = async () => {
  const p = await published();
  const res = await reopen(p.cardId, "rev-a");
  expect(res.status).toBe(201);
  const { id } = (await res.json()) as { id: string };
  return { ...p, id };
};
const moderationReceipt = (cardId: string, action: "provider_takedown" | "provider_restore", at: number) =>
  env.DB.prepare(`INSERT INTO card_moderation_receipts
    (event_key, card_id, action, reason, created_at, provider_role_id, notify_author)
    SELECT ?, id, ?, 'other', ?, approved_hosted_role_id, 0 FROM cards WHERE id=?`)
    .bind(crypto.randomUUID(), action, at, cardId).run();

describe("重新審核：發起", () => {
  it("任一審核員發起，要寫理由；卡回到待審清單、照常公開；作者只看到重新審核中", async () => {
    const { cardId, original, card } = await published();
    expect((await reopen(cardId, "rev-a", "  ")).status).toBe(400);
    expect((await reopen(cardId, "author")).status).toBe(403);
    await env.DB.prepare("INSERT INTO reviewers(member_id,granted_at,granted_by) SELECT member_id,?,'test' FROM member_identities WHERE provider='arkolink' AND external_id=?").bind(Date.now(), String(AUTHOR)).run();
    expect(await code(await reopen(cardId, "author"))).toBe("moderation_self_review");
    expect((await reopen(cardId, "agent")).status).toBe(403);
    const res = await reopen(cardId, "rev-a");
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect(await code(await reopen(cardId, "rev-b"))).toBe("review_reopen_exists");

    const item = (await queue("rev-b")).find((i) => i.id === id);
    expect(item).toMatchObject({ kind: "re", reopen: true, claim: "free" });
    expect(await board()).toHaveLength(1);
    expect(await cardRow()).toMatchObject({ status: "approved", reviewed_hash: card.reviewed_hash, approved_version_id: card.approved_version_id });
    const row = await env.DB.prepare("SELECT reopen_of, reopen_reason, content_hash FROM review_submissions WHERE id=?").bind(id).first<any>();
    expect(row).toMatchObject({ reopen_of: original, reopen_reason: "疑似盜用他人設定", content_hash: card.reviewed_hash });

    const author = (await statusAmong(env.DB, ["role-1"])).get("role-1")!;
    expect(author).toMatchObject({ status: "approved", reReview: true });
    expect(author.updateStatus).toBeUndefined();
    expect(JSON.stringify(author)).not.toContain("盜用");
    // 作者重送的冪等判定不能把重審單當成自己的待審單
    expect(await pendingSubmissionOf(env.DB, cardId)).toBeNull();

    const audit = await env.DB.prepare("SELECT action, reason FROM audit_log WHERE subject_kind='review_reopen'").all();
    expect(audit.results).toEqual([{ action: "open", reason: "疑似盜用他人設定" }]);
    expect(await metric("open", "success")).toBe(1);
  });

  it("只有已發布的卡能重新審核", async () => {
    await submit();
    const cardId = String((await env.DB.prepare("SELECT id FROM cards").first<{ id: number }>())!.id);
    expect(await code(await reopen(cardId, "rev-a"))).toBe("review_reopen_not_published");
    expect((await reopen("999999", "rev-a")).status).toBe(404);
  });
});

it("pauses a Provider-taken-down re-review until the matching restore receipt", async () => {
  const { id, cardId } = await opened();
  const updateQueue = () => SELF.fetch("https://c.test/v1/review/queue?tab=updates&refreshCounts=1", {
    headers: bearer("rev-b"),
  }).then(response => response.json() as Promise<{ items: { id: string }[]; counts: { updates: number } }>);
  const detail = () => SELF.fetch(`https://c.test/v1/review/${id}/detail`, { headers: bearer("rev-b") });
  expect(await updateQueue()).toMatchObject({ items: [{ id }], counts: { updates: 1 } });
  expect((await act(id, "claim", "rev-b")).status).toBe(200);
  expect((await detail()).status).toBe(200);
  const at = Date.now();
  await moderationReceipt(cardId, "provider_takedown", at);
  expect(await updateQueue()).toMatchObject({ items: [], counts: { updates: 0 } });
  expect(await reviewSummary(env.DB, { id: `member-${REVIEWER_B}` })).toMatchObject({ reviews: 0 });
  const unavailable = await detail();
  expect(unavailable.status).toBe(409);
  expect(await unavailable.json()).toMatchObject({ error: "review_reopen_provider_blocked",
    detail: { nextAction: "wait_for_provider_restore" } });
  expect(await code(await act(id, "claim", "rev-b"))).toBe("review_reopen_provider_blocked");
  expect(await code(await act(id, "stamp", "rev-b", { verdict: "approve" }))).toBe("review_reopen_provider_blocked");
  expect(await code(await reopen(cardId, "rev-a"))).toBe("review_reopen_provider_blocked");
  expect(await metric("provider_block", "denied")).toBe(3);
  expect(await env.DB.prepare("SELECT status, decided_at FROM review_submissions WHERE id=?").bind(id).first())
    .toEqual({ status: "pending", decided_at: null });
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM review_stamps WHERE submission_id=?").bind(id).first<number>("n")).toBe(0);

  await moderationReceipt(cardId, "provider_restore", at + 1);
  expect(await updateQueue()).toMatchObject({ items: [{ id }], counts: { updates: 1 } });
  expect(await reviewSummary(env.DB, { id: `member-${REVIEWER_B}` })).toMatchObject({ reviews: 1 });
  expect((await detail()).status).toBe(200);
  expect((await act(id, "stamp", "rev-b", { verdict: "approve" })).status).toBe(200);
});

it("does not start a rejection if the Provider takedown arrives before the correction is saved", async () => {
  const { id, cardId } = await opened();
  expect((await act(id, "claim", "mgr")).status).toBe(200);
  const now = Date.now();
  const db = new Proxy(env.DB, { get(target, key) {
    if (key === "prepare") return (sql: string) => {
      const statement = target.prepare(sql);
      if (!sql.includes("INSERT INTO review_corrections(")) return statement;
      return { bind: (...values: unknown[]) => ({ run: async () => {
        await moderationReceipt(cardId, "provider_takedown", now);
        return statement.bind(...values).run();
      } }) };
    };
    const value = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  await expect(stamp(db, { submissionId: id, memberId: `member-${MANAGER}`, verdict: "reject",
    note: "The evidence supports rejection.", now, generation: generations.get(id + "mgr") },
  { ...env, DB: db })).rejects.toThrow("review_reopen_provider_blocked");
  expect(await env.DB.prepare("SELECT state FROM review_corrections WHERE operation_id=?").bind(id).first()).toBeNull();
  expect(await env.DB.prepare("SELECT status FROM review_submissions WHERE id=?").bind(id).first("status")).toBe("pending");
});

describe("舊同步卡重新審核", () => {
  async function legacyCard(rating: "G" | "R", matchingWelcome = true) {
    const publicCard = role({ roleId: "role-1", authorNumId: AUTHOR, name: "公開名稱", welcome: "公開開場" });
    const { id } = await upsertCard(env.DB, publicCard, Date.now(), { status: "approved" });
    const hash = await publicHash(publicCard);
    await env.DB.prepare("UPDATE cards SET rating=?,reviewed_hash=? WHERE id=?").bind(rating, hash, id).run();
    upstream.fetchRole = async () => matchingWelcome ? publicCard : { ...publicCard, welcome: "後來的開場" };
    return { id, hash };
  }

  it.each(["sealed", "public"] as const)("重審標籤與原作只在維持通過後公開（%s）", async (source) => {
    const cardId = source === "sealed" ? (await published()).cardId : (await legacyCard("G")).id;
    const opened = await reopen(cardId, "rev-a");
    expect(opened.status).toBe(201);
    const { id } = await opened.json() as { id: string };
    const roleId = source === "sealed"
      ? (await env.DB.prepare("SELECT approved_hosted_role_id AS id FROM cards WHERE id=?").bind(cardId).first<{ id: string }>())!.id
      : "role-1";
    const readCard = () => SELF.fetch(`https://c.test/v1/cards/${roleId}`).then(r => r.json());
    const search = () => SELF.fetch("https://c.test/v1/cards?zone=all&sort=relevance&q=reviewproofcomet").then(r => r.json());
    const before = await readCard();
    const change = { tags: ["reviewproofcomet"], fandom: "Synthetic constellation" };
    expect((await act(id, "tags", "rev-b", change)).status).toBe(409);
    expect((await act(id, "claim", "rev-b")).status).toBe(200);
    expect((await act(id, "tags", "rev-a", change)).status).toBe(409);

    const staged = await act(id, "tags", "rev-b", change);
    expect(staged.status).toBe(200);
    expect(await staged.json()).toMatchObject(change);
    const detail = await SELF.fetch(`https://c.test/v1/review/${id}/detail`, { headers: bearer("rev-b") }).then(r => r.json());
    expect(detail).toMatchObject({ card: change });
    expect(await readCard()).toEqual(before);
    expect(await search()).toMatchObject({ items: [] });
    const audit = () => env.DB.prepare("SELECT actor,action,after_value FROM moderation_events WHERE action IN ('tags','fandom') ORDER BY action").all();
    expect((await audit()).results).toEqual([]);

    const version = await cardRow();
    expect((await act(id, "stamp", "rev-b", { verdict: "approve" })).status).toBe(200);
    expect(await cardRow()).toEqual(version);
    expect(await readCard()).toMatchObject(change);
    expect(await search()).toMatchObject({ items: [change] });
    if (source === "sealed") {
      upstream.fetchRole = async (_env, id) => role({ roleId: id, tags: ["作者標籤"] });
      expect(await syncBatch(env)).toMatchObject({ ok: 1, failed: 0 });
      expect(await readCard()).toMatchObject(change);
      expect(await search()).toMatchObject({ items: [change] });
    }
    expect((await audit()).results).toEqual([
      { actor: `member-${REVIEWER_B}`, action: "fandom", after_value: change.fandom },
      { actor: `member-${REVIEWER_B}`, action: "tags", after_value: JSON.stringify(change.tags) },
    ]);
    expect((await act(id, "tags", "rev-b", change)).status).toBe(410);
    const exposition = await SELF.fetch("https://c.test/metrics").then(r => r.text());
    expect(exposition).toContain('hearthroom_review_reopens_total{operation="keep_metadata",outcome="success"} 1');
  });

  it("管理員原作覆蓋保留，審核員仍可暫存標籤，撤銷時捨棄修改", async () => {
    const { id: cardId } = await legacyCard("G");
    const override = await SELF.fetch(`https://c.test/v1/moderation/cards/${cardId}/fandom`, {
      method: "POST", headers: { ...json, ...bearer("mgr") },
      body: JSON.stringify({ fandom: "Admin setting", reason: "Fixture override", operationId: crypto.randomUUID() }),
    });
    expect(override.status).toBe(200);
    const opened = await reopen(cardId, "rev-a");
    const { id } = await opened.json() as { id: string };
    expect((await act(id, "claim", "rev-b")).status).toBe(200);
    const detail = await SELF.fetch(`https://c.test/v1/review/${id}/detail`, { headers: bearer("rev-b") }).then(r => r.json());
    expect(detail).toMatchObject({ card: { fandom: "Admin setting", fandomLocked: true, tagsLocked: false } });
    expect(await code(await act(id, "tags", "rev-b", { fandom: "Forbidden edit" }))).toBe("review_reopen_metadata_locked");
    expect((await act(id, "tags", "rev-b", { tags: ["discarded"] })).status).toBe(200);
    expect((await act(id, "withdraw", "mgr", { reason: "Fixture withdrawal" })).status).toBe(200);
    expect(await env.DB.prepare("SELECT reopen_metadata FROM review_submissions WHERE id=?").bind(id).first()).toEqual({ reopen_metadata: null });
    expect(await env.DB.prepare("SELECT tags,fandom FROM cards WHERE id=?").bind(cardId).first()).toEqual({
      tags: JSON.stringify(["懸疑"]), fandom: "Admin setting",
    });
  });

  it("暫存之後管理員覆蓋標籤，維持通過保留站方標籤並套用原作", async () => {
    const { id: cardId } = await legacyCard("G");
    const opened = await reopen(cardId, "rev-a");
    const { id } = await opened.json() as { id: string };
    expect((await act(id, "claim", "rev-b")).status).toBe(200);
    expect((await act(id, "tags", "rev-b", { tags: ["Staged tag"], fandom: "Staged fandom" })).status).toBe(200);
    const override = await SELF.fetch(`https://c.test/v1/moderation/cards/${cardId}/tags`, {
      method: "POST", headers: { ...json, ...bearer("mgr") },
      body: JSON.stringify({ tags: ["Admin tag"], reason: "Fixture override", operationId: crypto.randomUUID() }),
    });
    expect(override.status).toBe(200);
    expect((await act(id, "stamp", "rev-b", { verdict: "approve" })).status).toBe(200);
    expect(await env.DB.prepare("SELECT tags,fandom,reopen_metadata FROM cards JOIN review_submissions s ON s.card_id=cards.id WHERE s.id=?")
      .bind(id).first()).toEqual({ tags: JSON.stringify(["Admin tag"]), fandom: "Staged fandom", reopen_metadata: null });
    expect(await env.DB.prepare("SELECT action FROM moderation_events WHERE reason='review'").all())
      .toMatchObject({ results: [{ action: "fandom" }] });
  });

  it("公開指紋已變的重審單拒絕套用暫存標籤", async () => {
    const { id: cardId } = await legacyCard("G");
    const opened = await reopen(cardId, "rev-a");
    const { id } = await opened.json() as { id: string };
    expect((await act(id, "claim", "rev-b")).status).toBe(200);
    expect((await act(id, "tags", "rev-b", { tags: ["stale-review-tag"] })).status).toBe(200);
    await env.DB.prepare("UPDATE cards SET reviewed_hash='pub1:new-version' WHERE id=?").bind(cardId).run();
    expect(await code(await act(id, "stamp", "rev-b", { verdict: "approve" }))).toBe("review_reopen_stale");
    expect(await env.DB.prepare("SELECT 1 FROM cards WHERE id=? AND tags LIKE '%stale-review-tag%'").bind(cardId).first()).toBeNull();
    expect(await env.DB.prepare("SELECT 1 FROM moderation_events WHERE action='tags'").first()).toBeNull();
  });

  it("一般審核員可重開已發布的同步卡，只凍結已確認的公開資料", async () => {
    const { id, hash } = await legacyCard("G");
    const res = await reopen(id, "rev-a");
    expect(res.status).toBe(201);
    const { id: reviewId } = await res.json() as { id: string };
    expect(await code(await reopen(id, "rev-b"))).toBe("review_reopen_exists");
    expect((await queue("rev-b")).find(i => i.id === reviewId)).toMatchObject({ reopen: true });
    expect(await env.DB.prepare("SELECT content_hash FROM review_submissions WHERE id=?").bind(reviewId).first()).toEqual({ content_hash: hash });
    const audit = await env.DB.prepare("SELECT action, reason, actor_member_id FROM audit_log WHERE subject_id=?").bind(reviewId).first();
    expect(audit).toMatchObject({ action: "open", actor_member_id: `member-${REVIEWER_A}`, reason: "疑似盜用他人設定" });
    await env.DB.prepare("UPDATE cards SET names=? WHERE id=?").bind(JSON.stringify({ zh: "之後才改的名稱" }), id).run();
    expect((await act(reviewId, "claim", "mgr")).status).toBe(200);
    sealedReads.length = 0;
    const detail = await SELF.fetch(`https://c.test/v1/review/${reviewId}/detail`, { headers: bearer("mgr") }).then(r => r.json());
    expect(detail).toMatchObject({
      submission: { reopen: true, reopenSource: "public" },
      detail: { partial: true, document: { roleName: "公開名稱", roleDetailDesc: "" }, greetings: { welcome: "公開開場" }, worldbook: null },
    });
    // 必須走真正的審卡員金鑰入口。一般 AI 審核帳號在認證階段就會被拒。
    const migration = (env as unknown as { TEST_MIGRATIONS: { name: string; queries: string[] }[] }).TEST_MIGRATIONS.find(m => m.name.endsWith("_review_ai.sql"))!;
    for (const sql of migration.queries.filter(sql => /_review_agent_identity_guard|system-review-agent/.test(sql))) await env.DB.prepare(sql).run();
    const key = "a".repeat(64);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
    const keySha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    (env as { REVIEW_AGENT_CONFIG?: string }).REVIEW_AGENT_CONFIG = JSON.stringify({ memberId: "system-review-agent", keySha256 });
    const agentHeaders = { "X-Review-Agent-Key": key };
    expect(await code(await SELF.fetch(`https://c.test/v1/review-ai/submissions/${reviewId}`, { headers: agentHeaders }))).toBe("content_unavailable");
    expect(await SELF.fetch("https://c.test/v1/review-ai/queue?count=1", { headers: agentHeaders }).then(r => r.json())).toEqual({ count: 0 });
    expect(sealedReads).toHaveLength(0);
    expect(await code(await act(reviewId, "stamp", "mgr", { verdict: "reject", note: "需另案處置" }))).toBe("review_reopen_public_only");
    expect((await act(reviewId, "stamp", "mgr", { verdict: "approve" })).status).toBe(200);
    expect(await cardRow()).toMatchObject({ status: "approved", reviewed_hash: hash, approved_version_id: null });
    const exposition = await SELF.fetch("https://c.test/metrics").then(r => r.text());
    expect(exposition).toContain('hearthroom_review_reopens_total{operation="open_public",outcome="success"} 1');
  });

  it("已結案的舊卡重審不會讓未驗齡的人讀到後來改為限制級的公開資料", async () => {
    const { id } = await legacyCard("G");
    const opened = await reopen(id, "rev-a");
    const { id: reviewId } = await opened.json() as { id: string };
    expect((await act(reviewId, "claim", "rev-b")).status).toBe(200);
    expect((await act(reviewId, "stamp", "rev-b", { verdict: "approve" })).status).toBe(200);
    await env.DB.prepare("UPDATE cards SET rating='R' WHERE id=?").bind(id).run();
    expect(await code(await SELF.fetch(`https://c.test/v1/review/${reviewId}/detail`, { headers: bearer("rev-b") })))
      .toBe("age_verification_required");
  });

  it("既有領取人在他人升為限制級後必須驗齡，不能用舊領取定案", async () => {
    const { id } = await legacyCard("G");
    const opened = await reopen(id, "rev-a");
    expect(opened.status).toBe(201);
    const { id: reviewId } = await opened.json() as { id: string };
    expect((await act(reviewId, "claim", "rev-b")).status).toBe(200);
    await env.DB.prepare("UPDATE members SET age_verified_at=? WHERE id=?").bind(Date.now(), `member-${REVIEWER_A}`).run();
    const raised = await SELF.fetch(`https://c.test/v1/moderation/cards/${id}/rating`, {
      method: "POST", headers: { ...json, ...bearer("rev-a") },
      body: JSON.stringify({ rating: "R", reason: "Synthetic rating correction", operationId: crypto.randomUUID() }),
    });
    expect(raised.status).toBe(200);
    expect(await code(await act(reviewId, "stamp", "rev-b", { verdict: "approve" }))).toBe("age_verification_required");
    expect(await env.DB.prepare("SELECT status,claimed_by FROM review_submissions WHERE id=?").bind(reviewId).first())
      .toEqual({ status: "pending", claimed_by: null });
    expect((await act(reviewId, "claim", "rev-a")).status).toBe(200);
    expect((await act(reviewId, "stamp", "rev-a", { verdict: "approve" })).status).toBe(200);
  });

  it("舊卡的開場只有公開指紋相符才收入，R18 重審及讀取均需驗齡", async () => {
    const { id } = await legacyCard("R", false);
    expect(await code(await reopen(id, "rev-a"))).toBe("age_verification_required");
    await env.DB.prepare("UPDATE members SET age_verified_at=? WHERE id=?").bind(Date.now(), `member-${REVIEWER_A}`).run();
    const res = await reopen(id, "rev-a");
    expect(res.status).toBe(201);
    const { id: reviewId } = await res.json() as { id: string };
    expect(await code(await act(reviewId, "claim", "rev-b"))).toBe("age_verification_required");
    expect((await act(reviewId, "claim", "rev-a")).status).toBe(200);
    const detail = await SELF.fetch(`https://c.test/v1/review/${reviewId}/detail`, { headers: bearer("rev-a") }).then(r => r.json());
    expect(detail).toMatchObject({ detail: { greetings: { welcome: "" } } });
    await env.DB.prepare("UPDATE cards SET reviewed_hash='pub1:changed' WHERE id=?").bind(id).run();
    expect(await env.DB.prepare("SELECT status FROM review_submissions WHERE id=?").bind(reviewId).first()).toEqual({ status: "superseded" });
    expect(await env.DB.prepare("SELECT 1 FROM review_snapshots WHERE submission_id=?").bind(reviewId).first()).toBeNull();
    expect((await reopen(id, "rev-a")).status).toBe(201);
  });
});

describe("審核中的分級更正", () => {
  it("只有本人有效領取的待審單可由詳情更正，重新讀回與上架採用新下限", async () => {
    await submit();
    const id = await latestAuthorSubmission();
    const cardId = String((await env.DB.prepare("SELECT card_id FROM review_submissions WHERE id=?").bind(id).first<{ card_id: number }>())!.card_id);
    const rate = (token: string, context: object = {}) => SELF.fetch(`https://c.test/v1/moderation/cards/${cardId}/rating`, {
      method: "POST", headers: { ...json, ...bearer(token) },
      body: JSON.stringify({ rating: "R", reason: "Synthetic rating correction", operationId: crypto.randomUUID(), ...context }),
    });
    expect(await code(await rate("rev-a"))).toBe("review_rating_claim_required");
    await env.DB.prepare("UPDATE members SET age_verified_at=? WHERE id IN (?,?)").bind(Date.now(), `member-${REVIEWER_A}`, `member-${REVIEWER_B}`).run();
    expect((await act(id, "claim", "rev-a")).status).toBe(200);
    const reviewContext = { reviewId: id, claimGeneration: generations.get(id + "rev-a") };
    expect(await code(await rate("rev-a", { ...reviewContext, claimGeneration: "stale" }))).toBe("review_rating_claim_required");
    expect(await code(await rate("rev-b", reviewContext))).toBe("review_rating_claim_required");
    const read = () => SELF.fetch(`https://c.test/v1/review/${id}/detail`, { headers: bearer("rev-a") }).then(r => r.json());
    expect(await read()).toMatchObject({ ratingCorrection: { id: cardId, ratingFloor: null } });
    expect((await rate("rev-a", reviewContext)).status).toBe(200);
    expect(await read()).toMatchObject({ ratingCorrection: { id: cardId, rating: "R", ratingFloor: "R" }, submission: { rating: "R" } });
    expect(await env.DB.prepare("SELECT rating FROM hosting_versions WHERE submission_id=?").bind(id).first()).toEqual({ rating: "R" });
    expect((await act(id, "stamp", "rev-a", { verdict: "approve" })).status).toBe(200);
    expect(await code(await rate("rev-a", reviewContext))).toBe("review_rating_claim_required");
    expect(await env.DB.prepare("SELECT rating FROM cards WHERE id=?").bind(cardId).first()).toEqual({ rating: "R" });
    expect(await env.DB.prepare("SELECT count(*) AS n FROM audit_log WHERE action='rating_correction'").first()).toEqual({ n: 1 });
  });
});

describe("重新審核：審核", () => {
  it("領了看得到完整內容（作者送審時封存的那一版）", async () => {
    const { id } = await opened();
    sealedReads.length = 0;
    await act(id, "claim", "rev-b");
    const res = await SELF.fetch(`https://c.test/v1/review/${id}/detail`, { headers: bearer("rev-b") });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.detail.partial).toBeFalsy();
    expect(body.submission).toMatchObject({ reopen: true, reopenReason: "疑似盜用他人設定" });
    expect(sealedReads).toHaveLength(1);
  });

  it("維持通過：任一審核員；只結束重審單，卡片完全不動，不通知作者", async () => {
    const { id, card } = await opened();
    await act(id, "claim", "rev-b");
    const res = await act(id, "stamp", "rev-b", { verdict: "approve" });
    expect(res.status).toBe(200);
    expect(await env.DB.prepare("SELECT status FROM review_submissions WHERE id=?").bind(id).first()).toEqual({ status: "approved" });
    expect(await cardRow()).toMatchObject({ status: "approved", reviewed_hash: card.reviewed_hash, approved_version_id: card.approved_version_id });
    expect(await env.DB.prepare("SELECT 1 FROM community_notifications WHERE event_key=?").bind("review:" + id).first()).toBeNull();
    expect((await statusAmong(env.DB, ["role-1"])).get("role-1")!.reReview).toBeFalsy();
    expect(await metric("keep", "success")).toBe(1);
  });

  it("駁回限管理員：一般審核員被拒，卡片不動", async () => {
    const { id, card } = await opened();
    await act(id, "claim", "rev-b");
    const res = await act(id, "stamp", "rev-b", { verdict: "reject", note: "盜用" });
    expect(res.status).toBe(403);
    expect(await code(res)).toBe("review_reopen_reject_manager");
    expect(await cardRow()).toMatchObject({ status: "approved", approved_version_id: card.approved_version_id });
    expect(await metric("reject", "denied")).toBe(1);
  });

  it("管理員駁回：走改判，卡下架、作者收到駁回說明，只留一筆改判", async () => {
    const { id, original } = await opened();
    await act(id, "claim", "mgr");
    const res = await act(id, "stamp", "mgr", { verdict: "reject", note: "設定與他人作品雷同" });
    expect(res.status).toBe(200);
    expect(await env.DB.prepare("SELECT status, note FROM review_submissions WHERE id=?").bind(id).first()).toEqual({ status: "rejected", note: "設定與他人作品雷同" });
    expect(await env.DB.prepare("SELECT status, note FROM review_submissions WHERE id=?").bind(original).first()).toEqual({ status: "rejected", note: "設定與他人作品雷同" });
    expect(await cardRow()).toMatchObject({ status: "rejected", approved_version_id: null });
    expect(await board()).toHaveLength(0);
    const notice = await env.DB.prepare("SELECT extra FROM community_notifications WHERE event_key=?").bind("review-correction:" + id).first<{ extra: string }>();
    expect(JSON.parse(notice!.extra)).toMatchObject({ status: "rejected", correction: true, note: "設定與他人作品雷同" });
    expect((await env.DB.prepare("SELECT count(*) AS n FROM review_corrections").first<{ n: number }>())!.n).toBe(1);
    expect(await metric("reject", "success")).toBe(1);
    // 「我處理過的」看得到這次駁回
    expect(await env.DB.prepare("SELECT verdict, note FROM review_stamps WHERE submission_id=?").bind(id).first()).toEqual({ verdict: "reject", note: "設定與他人作品雷同" });
  });

  it("可以接冷凍：冷凍中維持通過與駁回都被擋", async () => {
    const { id } = await opened();
    await act(id, "claim", "rev-a");
    expect((await act(id, "hold", "rev-a")).status).toBe(200);
    await act(id, "claim", "mgr");
    expect(await code(await act(id, "stamp", "mgr", { verdict: "approve" }))).toBe("review_held");
    expect(await code(await act(id, "stamp", "mgr", { verdict: "reject", note: "x" }))).toBe("review_held");
  });
});

describe("重新審核：撤銷與失效", () => {
  const historyReview = async (cardId: string, id: string) => {
    const response = await SELF.fetch(`https://c.test/v1/moderation/cards/${cardId}`, { headers: bearer("rev-a") });
    expect(response.status).toBe(200);
    const { reviews } = (await response.json()) as { reviews: { id: string }[] };
    return reviews.find((entry) => entry.id === id);
  };

  it("管理員可撤銷（要寫理由）；一般審核員不行", async () => {
    const { cardId, id } = await opened();
    const withdraw = (token: string, reason?: string) => SELF.fetch(`https://c.test/v1/review/${id}/withdraw`, { method: "POST", headers: { ...json, ...bearer(token) }, body: JSON.stringify({ reason }) });
    expect((await withdraw("rev-a", "發錯了")).status).toBe(403);
    expect(await code(await withdraw("mgr"))).toBe("review_reopen_reason_required");
    expect((await withdraw("mgr", "已確認是原作者本人")).status).toBe(200);
    expect(await env.DB.prepare("SELECT status FROM review_submissions WHERE id=?").bind(id).first()).toEqual({ status: "superseded" });
    expect((await queue("rev-a")).find((i) => i.id === id)).toBeUndefined();
    const audit = await env.DB.prepare("SELECT action, reason FROM audit_log WHERE subject_kind='review_reopen' ORDER BY created_at, rowid").all();
    expect(audit.results).toEqual([{ action: "open", reason: "疑似盜用他人設定" }, { action: "withdraw", reason: "已確認是原作者本人" }]);
    expect(await historyReview(cardId, id)).toMatchObject({ status: "superseded", reopen: true, reopenWithdrawn: true });
  });

  it("重審期間作者送了新版本、新版本先通過：重審單自動作廢，過審版本不被舊單改回", async () => {
    const { cardId, id } = await opened();
    await SELF.fetch("https://c.test/v1/cards/role-1/edit", { method: "POST", headers: bearer("author") });
    await submit();
    const next = await latestAuthorSubmission();
    expect((await queue("rev-a")).map((i) => i.id).sort()).toEqual([id, next].sort());
    await approve(next, "rev-b");
    const now = await cardRow();
    expect(await env.DB.prepare("SELECT status FROM review_submissions WHERE id=?").bind(id).first()).toEqual({ status: "superseded" });
    expect((await queue("rev-a")).find((i) => i.id === id)).toBeUndefined();
    expect(now.reviewed_hash).toBe(await env.DB.prepare("SELECT content_hash FROM review_submissions WHERE id=?").bind(next).first("content_hash"));
    expect(await historyReview(cardId, id)).toMatchObject({ status: "superseded", reopen: true, reopenWithdrawn: false });
  });

  it("一般改判已經把原單駁回：重審單跟著作廢", async () => {
    const { id, original } = await opened();
    const res = await SELF.fetch(`https://c.test/v1/review/${original}/correction`, { method: "POST", headers: { ...json, ...bearer("mgr") }, body: JSON.stringify({ operationId: crypto.randomUUID(), note: "改判" }) });
    expect(res.status).toBe(200);
    expect(await env.DB.prepare("SELECT status FROM review_submissions WHERE id=?").bind(id).first()).toEqual({ status: "superseded" });
  });
});

describe("重新審核：審查修正（2026-11-08）", () => {
  it("駁回時 Harbor 回覆不明：重審單留著、不能改成維持通過；管理員重按同一個決定接續，重審單記成駁回", async () => {
    const { id } = await opened();
    const change = workPolicyGateway.change;
    workPolicyGateway.change = async (...args) => { await change(...args); throw new Error("reply lost"); };
    await act(id, "claim", "mgr");
    const first = await act(id, "stamp", "mgr", { verdict: "reject", note: "盜用" });
    expect(first.status).toBe(503);
    workPolicyGateway.change = change;
    expect(await env.DB.prepare("SELECT status FROM review_submissions WHERE id=?").bind(id).first()).toEqual({ status: "pending" });
    // 改判進行中：別人不能把它維持通過
    await env.DB.prepare("UPDATE review_submissions SET claimed_at=0 WHERE id=?").bind(id).run();
    await act(id, "claim", "rev-b");
    expect(await code(await act(id, "stamp", "rev-b", { verdict: "approve" }))).toBe("review_reopen_rejecting");
    await env.DB.prepare("UPDATE review_submissions SET claimed_at=0 WHERE id=?").bind(id).run();
    await act(id, "claim", "mgr");
    expect((await act(id, "stamp", "mgr", { verdict: "reject", note: "盜用" })).status).toBe(200);
    expect(await env.DB.prepare("SELECT status, note FROM review_submissions WHERE id=?").bind(id).first()).toEqual({ status: "rejected", note: "盜用" });
    expect(await cardRow()).toMatchObject({ status: "rejected" });
    expect((await env.DB.prepare("SELECT count(*) AS n FROM review_corrections").first<{ n: number }>())!.n).toBe(1);
  });

  it("作者收回卡片：重審單留著（之後再公開同一版，重審還在）", async () => {
    const { id, cardId } = await opened();
    await finishManagedWithdrawal(env.DB, cardId);
    expect(await env.DB.prepare("SELECT status FROM review_submissions WHERE id=?").bind(id).first()).toEqual({ status: "pending" });
  });

  it("維持通過的重審單不提供改判（沒有版本可改）", async () => {
    const { id } = await opened();
    await act(id, "claim", "rev-b");
    expect((await act(id, "stamp", "rev-b", { verdict: "approve" })).status).toBe(200);
    const member = (await env.DB.prepare("SELECT member_id FROM review_stamps WHERE submission_id=?").bind(id).first<{ member_id: string }>())!.member_id;
    expect((await correctionEligibility(env.DB, id, member, Date.now())).canCorrect).toBe(false);
    const decisions = await listReviewDecisions(env.DB, member, Date.now(), "zh-Hant");
    expect(decisions.items.find((d) => d.id === id)?.canCorrect).toBe(false);
  });

  it("舊未封存卡存的是舊素材網域公開指紋，上游換成 assets.arkolink.com 後重審快照仍帶出開場白", async () => {
    const oldBg = `${LEGACY_ASSET_ORIGIN}card-media/11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222`;
    const newBg = `${CANONICAL_ASSET_ORIGIN}card-media/11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222`;
    const legacyRole = { ...role({ roleId: "legacy-pub-1", authorNumId: AUTHOR, welcome: "舊卡的開場白" }), avatarUrl: oldBg, backgroundUrl: oldBg };
    // 模擬切換前寫進 cards.reviewed_hash 的舊網域公開指紋（未正規化）
    const rawDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([legacyRole.names, legacyRole.summaries, oldBg, oldBg, legacyRole.tags, legacyRole.welcome])));
    const legacyPubHash = "pub1:" + [...new Uint8Array(rawDigest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    const { id: cardId } = await upsertCard(env.DB, legacyRole, Date.now(), { status: "approved" });
    await env.DB.prepare("UPDATE cards SET rating='G',reviewed_hash=? WHERE id=?").bind(legacyPubHash, cardId).run();

    // 上游切換 S3_PUBLIC_BASE 後，同一張卡改回傳 assets.arkolink.com
    upstream.fetchRole = async () => ({ ...legacyRole, avatarUrl: newBg, backgroundUrl: newBg });
    const res = await reopen(cardId, "rev-a", "抽查舊未封存卡");
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect((await act(id, "claim", "rev-b")).status).toBe(200);
    const detail = await SELF.fetch(`https://c.test/v1/review/${id}/detail`, { headers: bearer("rev-b") });
    expect(detail.status).toBe(200);
    const body = (await detail.json()) as { detail: { greetings: { welcome: string } } };
    expect(body.detail.greetings.welcome).toBe("舊卡的開場白");
  });
});
