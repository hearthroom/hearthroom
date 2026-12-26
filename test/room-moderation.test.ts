import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { opsMetrics } from "../src/ops-metrics";
import {
  readActiveRoomMute,
  roomMutedUntil,
} from "../src/room-moderation";
import {
  backfillRoomReportShortCodes,
  purgeExpiredRoomReportData,
  recordMemberRoomParticipation,
  submitRoomReport,
  type RoomReportBridge,
} from "../src/room-reports";
import { upstream } from "../src/upstream";
import { bearer, identities, makeAgent, makeMember, makeReviewer, resetDb, restoreUpstream } from "./helpers";

const origin = "https://c.test";

const call = (path: string, init: { method?: string; token?: string; body?: unknown } = {}) =>
  SELF.fetch(origin + path, {
    method: init.method ?? "GET",
    headers: {
      ...(init.token ? bearer(init.token) : {}),
      ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });

async function handleOf(memberId: string): Promise<string> {
  const row = await env.DB.prepare("SELECT handle FROM members WHERE id = ?").bind(memberId).first<{ handle: string }>();
  if (!row) throw new Error(`missing member ${memberId}`);
  return row.handle;
}

function makeBridge(targetAccountKey: string, restricted = false): RoomReportBridge {
  return {
    async extractEvidence({ roomCode }) {
      return {
        ok: true,
        evidence: {
          roomCode,
          targetAccountKey,
          cardId: 100001,
          cardVersion: "v2.0.0",
          restricted,
          roomEndedAt: Date.now() - 10_000,
          retentionMs: 24 * 3_600_000,
          messages: [
            { seq: 1, at: 1000, speakerRole: "reporter", asLead: false, text: "hi" },
            { seq: 2, at: 2000, speakerRole: "target", asLead: false, text: "targeted harassment" },
            { seq: 3, at: 2500, speakerRole: "ai", asLead: false, fromAi: true, text: "narrator cue" },
          ],
        },
      };
    },
  };
}

beforeEach(async () => {
  await resetDb();
  identities({
    alice: 71001,
    bob: 71002,
    rev1: 72001,
    rev2: 72002,
    revCn: 72003,
    revYoung: 72004,
    manager: 72005,
    agent: 72006,
    qa1: 71050,
    qa2: 71051,
  });
  upstream.fetchCommunityStatus = async () => ({ admin: false, featuredUsed: 0, featuredQuota: 50 });
});

afterEach(restoreUpstream);

describe("room moderation API, RBAC, audit trail, closure policy, and room-mute (Phase 3)", () => {
  it("rooms-preview grants QA cases to listed humans only, including claim, close, mute history and removal", async () => {
    const now = Date.now();
    const mgr = await makeReviewer(72005), reviewer = await makeReviewer(72001);
    const qaReviewer = await makeReviewer(72002);
    const fetchMe = upstream.fetchMe;
    upstream.fetchMe = async (e, token, provider) => token === "rev2"
      ? {accountNumId: 72002, accountClass: "test", testState: "active", testGeneration: 1}
      : fetchMe(e, token, provider);
    const reporter = await makeMember(71050), target = await makeMember(71051);
    const normal = await makeMember(71002);
    await env.DB.batch([
      env.DB.prepare("UPDATE reviewers SET role='manager' WHERE member_id IN (?, ?)").bind(mgr, qaReviewer),
      env.DB.prepare("UPDATE members SET account_class='test', test_generation=1 WHERE id IN (?, ?, ?)").bind(reporter, target, qaReviewer),
    ]);
    const report = (roomCode: string, reporterId: string, id: string) => submitRoomReport(env.DB, {
      roomCode, reporterId, targetMemberId: "m_target", anchorSeq: 2, reason: "abuse",
      operationId: crypto.randomUUID(), roomBridge: makeBridge(id), now,
    });
    const qa = await report("PREVIEW001", reporter, target);
    const prod = await report("PREVIEW002", await makeMember(71001), normal);
    const base = "/v1/moderation/room-reports";
    const detail = base + "/" + qa.groupId;
    const list = async (token: string, query = "tab=open") =>
      (await call(base + "?" + query, { token })).json() as Promise<{total: number; items: {id: string}[]}>;
    const preview = (id: string) => env.DB.prepare("INSERT INTO test_group_members VALUES ('rooms-preview', ?, 0)").bind(id).run();
    const remove = () => env.DB.prepare("DELETE FROM test_group_members WHERE group_id='rooms-preview' AND member_id=?").bind(mgr).run();
    const operationId = crypto.randomUUID();
    const claim = () => call(detail + "/claim", {method: "POST", token: "manager", body: {revision: 1, operationId}});
    const close = () => call(detail + "/close", {method: "POST", token: "manager", body: {
      revision: 2, result: "upheld", disposition: "room_mute_1h", internalNote: "confirmed", operationId: crypto.randomUUID(),
    }});
    const mute = async (method: string, token = "manager", id = target, op = crypto.randomUUID()) =>
      call("/v1/moderation/members/" + await handleOf(id) + "/room-mute", {
        method, token, body: {duration: "1h", reason: "review", operationId: op},
      });
    // A pending count must not cross the test boundary or reveal a case by code.
    await env.DB.prepare("UPDATE room_report_groups SET restricted=1").run();
    await env.DB.prepare("UPDATE members SET age_verified_at=NULL WHERE id IN (?,?,?)").bind(mgr,qaReviewer,reviewer).run();
    expect(await list("manager")).toEqual({items: [], total: 0, hasNext: false, blockedCount: 1, blockedReason: "age"});
    expect(await list("manager", "tab=all&q=" + qa.shortCode)).toEqual({items: [], total: 0, hasNext: false});
    await env.DB.prepare("UPDATE room_report_groups SET restricted=0").run();
    expect((await list("manager")).total).toBe(1);
    expect((await claim()).status).toBe(404);
    expect((await mute("PUT")).status).toBe(404);
    for (const id of [mgr, reviewer, qaReviewer]) await preview(id);
    expect((await list("manager")).total).toBe(2);
    expect((await list("rev2")).items.map(x => x.id)).toEqual([qa.groupId]);
    expect((await call(base + "/" + prod.groupId, {token:"rev2"})).status).toBe(404);
    expect((await mute("PUT", "rev2", normal)).status).toBe(404);
    expect((await mute("PUT", "rev1")).status).toBe(403);
    await recordMemberRoomParticipation(env.DB, { memberId: reviewer, roomCode: "PREVIEW001", cardName: "Room", now });
    await env.DB.prepare("UPDATE room_report_groups SET restricted=1").run();
    expect(await list("manager", "tab=open&limit=1")).toEqual({items: [], total: 0, hasNext: false, blockedCount: 2, blockedReason: "age"});
    expect(await list("rev2")).toMatchObject({total: 0, blockedCount: 1});
    expect(await list("rev1")).toMatchObject({total: 0, blockedCount: 1});
    expect((await call(detail, {token:"rev1"})).status).toBe(404);
    expect(await list("manager", "tab=all&q=" + qa.shortCode)).toEqual({items: [], total: 0, hasNext: false});
    expect(await list("manager", "tab=closed")).toEqual({items: [], total: 0, hasNext: false});
    await env.DB.prepare("UPDATE room_report_groups SET restricted=0").run();
    expect((await call(detail, {token:"rev1"})).status).toBe(404);
    expect((await list("rev1", "tab=all&q=" + qa.shortCode)).total).toBe(0);
    expect((await call(base + "/" + qa.shortCode, {token:"manager"})).status).toBe(200);
    expect((await claim()).status).toBe(200);
    await remove();
    expect((await claim()).status).toBe(404);
    expect((await close()).status).toBe(404);
    await preview(mgr);
    expect((await close()).status).toBe(200);
    expect(await (await call(detail, {token:"manager"})).json()).toMatchObject({targetMuteHistory:{count:1}});
    expect((await list("manager", "tab=closed")).total).toBe(1);
    expect(await roomMutedUntil(env.DB, normal, now)).toBe(false);
    await remove();
    expect((await list("manager", "tab=closed")).total).toBe(0);
    expect((await call(detail, {token:"manager"})).status).toBe(404);
    expect((await mute("DELETE")).status).toBe(404);
    expect(await roomMutedUntil(env.DB, target, now)).toBeTruthy();
    await preview(mgr);
    const op = crypto.randomUUID();
    expect((await mute("DELETE", "manager", target, op)).status).toBe(200);
    expect(await roomMutedUntil(env.DB, target, now)).toBe(false);
    expect((await mute("PUT")).status).toBe(200);
    await remove();
    expect((await mute("DELETE", "manager", target, op)).status).toBe(404);
  });

  it("rooms-preview allows another reviewer to close a shorter sanction after the first reviewer loses access", async () => {
    const now = Date.now();
    const first = await makeReviewer(72001), second = await makeReviewer(72002);
    const reporter = await makeMember(71050), target = await makeMember(71051);
    await env.DB.prepare("UPDATE members SET account_class='test' WHERE id IN (?, ?)").bind(reporter, target).run();
    for (const id of [first, second]) {
      await env.DB.prepare("INSERT INTO test_group_members(group_id, member_id, added_at) VALUES ('rooms-preview', ?, 0)").bind(id).run();
    }
    const close = async (roomCode: string, token: string, disposition: string) => {
      const report = await submitRoomReport(env.DB, {
        roomCode, reporterId: reporter, targetMemberId: "m_target", anchorSeq: 2,
        reason: "abuse", operationId: crypto.randomUUID(), roomBridge: makeBridge(target), now,
      });
      const response = await call("/v1/moderation/room-reports/" + report.groupId + "/close", {
        method: "POST", token, body: {revision: 1, result: "upheld", disposition, internalNote: "review", operationId: crypto.randomUUID()},
      });
      expect(response.status).toBe(200);
    };
    await close("PREVIEW004", "rev1", "room_mute_7d");
    await env.DB.prepare("DELETE FROM test_group_members WHERE member_id=?").bind(first).run();
    await close("PREVIEW005", "rev2", "room_mute_1h");
    expect(await readActiveRoomMute(env.DB, target, now)).toMatchObject({duration: "7d"});
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM room_mute_history WHERE member_id=?").bind(target).first("n")).toBe(2);
  });

  it("rooms-preview never permits self review or sanctions from test to normal, including in D1", async () => {
    const now = Date.now();
    const actor = await makeReviewer(72001), reporter = await makeMember(71050);
    const qa = await makeMember(71051), normal = await makeMember(71002);
    const agent = await makeAgent(72006);
    await env.DB.prepare("UPDATE members SET account_class='test' WHERE id IN (?, ?)").bind(reporter, qa).run();
    for (const id of [actor, qa, agent, normal]) {
      await env.DB.prepare("INSERT INTO test_group_members (group_id, member_id, added_at) VALUES ('rooms-preview', ?, 0)").bind(id).run();
    }
    const own = await submitRoomReport(env.DB, {
      roomCode: "PREVIEW003", reporterId: await makeMember(71001), targetMemberId: "m_target",
      anchorSeq: 2, reason: "abuse", operationId: crypto.randomUUID(), roomBridge: makeBridge(actor), now,
    });
    const base = "/v1/moderation/room-reports";
    expect((await call(base + "/" + own.groupId, {token: "rev1"})).status).toBe(404);
    expect(await (await call(base, {token: "rev1"})).json()).toMatchObject({total: 0});
    const write = (by: string, target: string) => env.DB.prepare(
      "INSERT INTO room_mutes(member_id, duration, until, reason, by_member_id, created_at) VALUES (?, '1h', ?, 'review', ?, ?)",
    ).bind(target, now + 3600000, by, now).run();
    for (const [by, target] of [[qa, normal], [normal, qa], [agent, qa]]) {
      await expect(write(by, target)).rejects.toThrow(/test_account_operation_not_allowed/);
    }
    await write(actor, qa);
    await env.DB.prepare("DELETE FROM test_group_members WHERE member_id=?").bind(actor).run();
    await expect(env.DB.prepare("UPDATE room_mutes SET duration='6h' WHERE member_id=?").bind(qa).run())
      .rejects.toThrow(/test_account_operation_not_allowed/);
    await expect(env.DB.prepare("INSERT INTO room_mute_history(id, member_id, duration, until, reason, by_member_id, created_at) VALUES (?, ?, '1h', ?, 'review', ?, ?)")
      .bind(crypto.randomUUID(), qa, now + 3600000, actor, now).run()).rejects.toThrow(/test_account_operation_not_allowed/);
  });

  it("enforces human-only staff RBAC, self-review/participant recusal, adult+region gate on restricted rooms, and logs evidence_viewed without verbatim text", async () => {
    const aliceId = await makeMember(71001);
    const bobId = await makeMember(71002);
    const rev1Id = await makeReviewer(72001);
    const rev2Id = await makeReviewer(72002);
    const revCnId = await makeReviewer(72003);
    const revYoungId = await makeReviewer(72004);
    await makeAgent(72006);

    // rev1: verified adult non-CN; rev2: verified adult non-CN (will participate in room -> recused!);
    // revCn: verified adult CN; revYoung: unverified non-CN
    await env.DB.batch([
      env.DB.prepare("UPDATE members SET age_verified_at = 1, country_region = 'TW' WHERE id IN (?, ?)").bind(rev1Id, rev2Id),
      env.DB.prepare("UPDATE members SET age_verified_at = 1, country_region = 'CN' WHERE id = ?").bind(revCnId),
      env.DB.prepare("UPDATE members SET age_verified_at = NULL, country_region = 'US' WHERE id = ?").bind(revYoungId),
    ]);

    // Submit 1 normal room report + 1 restricted R-rated room report
    const repNormal = await submitRoomReport(env.DB, {
      roomCode: "ROOMMOD001",
      reporterId: aliceId,
      targetMemberId: "m_bob",
      anchorSeq: 2,
      reason: "abuse",
      note: "insulted me",
      operationId: crypto.randomUUID(),
      roomBridge: makeBridge(bobId, false),
      now: Date.now(),
    });
    const repRestricted = await submitRoomReport(env.DB, {
      roomCode: "ROOMMOD002",
      reporterId: aliceId,
      targetMemberId: "m_bob",
      anchorSeq: 2,
      reason: "spam",
      operationId: crypto.randomUUID(),
      roomBridge: makeBridge(bobId, true),
      now: Date.now() + 1000,
    });
    // Record rev2 as a participant in ROOMMOD001 -> must be recused!
    await recordMemberRoomParticipation(env.DB, { memberId: rev2Id, roomCode: "ROOMMOD001", now: Date.now() });

    // 1. Non-staff (alice, bob) and AI review agent -> 403!
    expect((await call("/v1/moderation/room-reports", { token: "alice" })).status).toBe(403);
    expect((await call(`/v1/moderation/room-reports/${repNormal.groupId}`, { token: "bob" })).status).toBe(403);
    expect((await call("/v1/moderation/room-reports", { token: "agent" })).status).toBe(403);
    expect((await call(`/v1/moderation/room-reports/${repNormal.groupId}`, { token: "agent" })).status).toBe(403);

    // 2. rev2 participated in ROOMMOD001 -> hidden from queue AND 404 room_report_not_found on detail (anti-oracle)!
    const rev2Queue = await (await call("/v1/moderation/room-reports?tab=open", { token: "rev2" })).json() as { items: Array<{ id: string }> };
    expect(rev2Queue.items.map((x) => x.id)).toEqual([repRestricted.groupId]);
    const rev2Recused = await call(`/v1/moderation/room-reports/${repNormal.groupId}`, { token: "rev2" });
    expect(rev2Recused.status).toBe(404);
    expect(await rev2Recused.text()).toContain("room_report_not_found");

    // 3. Restricted room gate: revCn (CN) and revYoung (not age-verified) cannot see or open ROOMMOD002 (403)!
    for (const token of ["revCn", "revYoung"]) {
      const q = await (await call("/v1/moderation/room-reports?tab=open", { token })).json() as { items: Array<{ id: string }> };
      expect(q.items.map((x) => x.id)).toEqual([repNormal.groupId]);
      expect(q).toMatchObject({total: 1, blockedCount: 1, blockedReason: token === "revCn" ? "region" : "age"});
      expect(JSON.stringify(q)).not.toContain(repRestricted.groupId);
      const byCode = await call(`/v1/moderation/room-reports/${repRestricted.shortCode}`, { token });
      expect(byCode.status).toBe(403);
      expect(await byCode.json()).toMatchObject({error: "age_verification_required", reason: token === "revCn" ? "region" : "age"});
      const denied = await call(`/v1/moderation/room-reports/${repRestricted.groupId}`, { token });
      expect(denied.status).toBe(403);
      expect(await denied.text()).toContain("age_verification_required");
    }

    // 4. rev1 sees both ordered by due_at ASC with total=2 & cardNames, opens detail (with targetMuteHistory & canTakeOver), and logs evidence_viewed audit with NO verbatim chat text!
    await env.DB.prepare(
      "INSERT INTO cards (id, provider, source_role_id, names, summaries, tags, status, rating, author_num_id, registered_at, last_synced_at) VALUES (100001, 'harbor', 'r100001', '{\"zh\":\"六人狼人殺\",\"en\":\"Wolf 6\"}', '{}', '[]', 'approved', 'G', 1, 1, 1)",
    ).run();
    const q1 = await (await call("/v1/moderation/room-reports?tab=open", { token: "rev1" })).json() as {
      total: number;
      items: Array<{ id: string; cardNames: Record<string, string> | null }>;
    };
    expect(q1.total).toBe(2);
    expect(q1.items.map((x) => x.id)).toEqual([
      repNormal.groupId,
      repRestricted.groupId,
    ]);
    expect(q1.items[0].cardNames).toEqual({ zh: "六人狼人殺", en: "Wolf 6" });

    const detailRes = await call(`/v1/moderation/room-reports/${repNormal.groupId}`, { token: "rev1" });
    expect(detailRes.status).toBe(200);
    expect(detailRes.headers.get("Cache-Control")).toBe("private, no-store");
    const detail = await detailRes.json() as {
      id: string;
      cardNames: Record<string, string> | null;
      canTakeOver: boolean;
      targetHandle: string;
      targetMuteHistory: { count: number; lastDuration: string | null; lastAt: number | null; lastUntil: number | null };
      reports: Array<{ reporterCode: string; evidence: { messages: Array<{ speakerRole: string; text: string }> } }>;
    };
    expect(detail.cardNames).toEqual({ zh: "六人狼人殺", en: "Wolf 6" });
    expect(detail.canTakeOver).toBe(false);
    expect(detail.targetHandle).toBe(await handleOf(bobId));
    expect(detail.targetMuteHistory).toEqual({ count: 0, lastDuration: null, lastAt: null, lastUntil: null });
    expect(detail.reports[0].evidence.messages).toHaveLength(3);
    expect(detail.reports[0].evidence.messages[2].speakerRole).toBe("ai");

    // Audit log MUST have evidence_viewed entry and MUST NOT contain verbatim chat text!
    const auditRow = await env.DB.prepare(
      "SELECT actor_member_id, action, reason, after_json FROM audit_log WHERE subject_kind = 'room_report' AND subject_id = ? AND action = 'evidence_viewed'",
    ).bind(repNormal.groupId).first<{ actor_member_id: string; action: string; reason: string; after_json: string }>();
    expect(auditRow).toBeTruthy();
    expect(auditRow!.actor_member_id).toBe(rev1Id);
    expect(auditRow!.after_json).not.toContain("targeted harassment");
    expect(auditRow!.reason).not.toContain("targeted harassment");
  });

  it("handles claim, overdue takeover, close with mandatory structured rationale, Option 1 immediate atomic purge on close + rollback/retry + self-healing purge sweep, and room_mute sanctions", async () => {
    const aliceId = await makeMember(71001);
    const bobId = await makeMember(71002);
    const bobHandle = await handleOf(bobId);
    await makeReviewer(72001);
    await makeReviewer(72002);
    const managerId = await makeReviewer(72005);
    await env.DB.prepare("UPDATE reviewers SET role = 'manager' WHERE member_id = ?").bind(managerId).run();

    // Case A: Option 1 (default appealHoldDays=0) -> upheld with room_mute_7d purges evidence immediately!
    const repA = await submitRoomReport(env.DB, {
      roomCode: "ROOMCLS001",
      reporterId: aliceId,
      targetMemberId: "m_bob",
      anchorSeq: 2,
      reason: "abuse",
      operationId: crypto.randomUUID(),
      roomBridge: makeBridge(bobId, false),
      now: Date.now(),
    });

    // Claim by rev1 (revision=1 after 1 report)
    const claim1 = await call(`/v1/moderation/room-reports/${repA.groupId}/claim`, {
      method: "POST", token: "rev1",
      body: { revision: 1, operationId: crypto.randomUUID() },
    });
    expect(claim1.status).toBe(200);
    // rev2 cannot take over before due_at -> 409
    expect((await call(`/v1/moderation/room-reports/${repA.groupId}/claim`, {
      method: "POST", token: "rev2",
      body: { revision: 2, operationId: crypto.randomUUID() },
    })).status).toBe(409);
    // Once overdue, rev2 sees canTakeOver=true on detail AND CAN take over!
    await env.DB.prepare("UPDATE room_report_groups SET due_at = 1 WHERE id = ?").bind(repA.groupId).run();
    const overdueDetail = await (await call(`/v1/moderation/room-reports/${repA.groupId}`, { token: "rev2" })).json() as { canTakeOver: boolean; cardNames: Record<string, string> | null };
    expect(overdueDetail.canTakeOver).toBe(true);
    expect(overdueDetail.cardNames).toBeNull(); // card 100001 not inserted in this test -> null
    const takeover = await call(`/v1/moderation/room-reports/${repA.groupId}/claim`, {
      method: "POST", token: "rev2",
      body: { revision: 2, operationId: crypto.randomUUID() },
    });
    expect(takeover.status).toBe(200);

    // Close without structured internalNote -> 400
    expect((await call(`/v1/moderation/room-reports/${repA.groupId}/close`, {
      method: "POST", token: "rev2",
      body: { result: "upheld", disposition: "room_mute_7d", internalNote: "   ", revision: 3, operationId: crypto.randomUUID() },
    })).status).toBe(400);

    // Removed dispositions (`room_mute_30d`, `room_mute_perm`) MUST be rejected with 400!
    for (const removedDisp of ["room_mute_30d", "room_mute_perm"]) {
      expect((await call(`/v1/moderation/room-reports/${repA.groupId}/close`, {
        method: "POST", token: "rev2",
        body: { result: "upheld", disposition: removedDisp, internalNote: "invalid tier", revision: 3, operationId: crypto.randomUUID() },
      })).status).toBe(400);
    }

    // Close upheld + room_mute_1h (lightest of 5 tiers) -> purges evidence immediately, applies 1h mute, records history!
    const closedA = await call(`/v1/moderation/room-reports/${repA.groupId}/close`, {
      method: "POST", token: "rev2",
      body: {
        result: "upheld",
        disposition: "room_mute_1h",
        internalNote: "First-time heated insult; 1-hour multiplayer room mute applied.",
        revision: 3,
        operationId: crypto.randomUUID(),
      },
    });
    expect(closedA.status).toBe(200);
    expect(await closedA.json()).toMatchObject({ result: "upheld", disposition: "room_mute_1h", evidencePurged: true });

    // Evidence is purged immediately and unreadable
    const evA = await env.DB.prepare("SELECT messages_json, purged_at FROM room_report_evidence WHERE group_id = ?")
      .bind(repA.groupId).first<{ messages_json: string | null; purged_at: number | null }>();
    expect(evA?.messages_json).toBeNull();
    expect(evA?.purged_at).not.toBeNull();

    // readActiveRoomMute & roomMutedUntil expose exact expiry `until` so muted player sees when mute ends!
    const activeMute = await readActiveRoomMute(env.DB, bobId, Date.now());
    expect(activeMute.muted).toBe(true);
    if (activeMute.muted) {
      expect(activeMute.duration).toBe("1h");
      expect(activeMute.until).toBeGreaterThan(Date.now());
      expect(activeMute.until).toBeLessThanOrEqual(Date.now() + 3_600_000 + 5_000);
    }
    expect(typeof (await roomMutedUntil(env.DB, bobId, Date.now()))).toBe("number");
    const unmuteRes = await call(`/v1/moderation/members/${bobHandle}/room-mute`, {
      method: "DELETE", token: "manager",
      body: { reason: "Appeal accepted after review", operationId: crypto.randomUUID() },
    });
    expect(unmuteRes.status).toBe(200);
    expect(await roomMutedUntil(env.DB, bobId, Date.now())).toBe(false);

    // Case B (Option 1 locked by owner 2026-12-25):
    // 1. Even if a stale roomReportAppealHoldDays setting exists, upheld closure STILL purges evidence IMMEDIATELY on the spot!
    // 2. If clearing evidence fails mid-transaction, the entire closure rolls back atomically so retrying with the SAME operationId succeeds cleanly!
    await env.DB.prepare("INSERT INTO community_settings(key, value, updated_by, updated_at) VALUES ('roomReportAppealHoldDays', '7', 'owner', 1)").run();
    const repB = await submitRoomReport(env.DB, {
      roomCode: "ROOMCLS002",
      reporterId: aliceId,
      targetMemberId: "m_bob",
      anchorSeq: 2,
      reason: "abuse",
      operationId: crypto.randomUUID(),
      roomBridge: makeBridge(bobId, false),
      now: Date.now(),
    });
    // Reviewer opening Case B sees targetMuteHistory.count === 0 because Case A's 1h mute was cleared on appeal!
    const detailB = await (await call(`/v1/moderation/room-reports/${repB.groupId}`, { token: "rev1" })).json() as {
      targetMuteHistory: { count: number; lastDuration: string | null; lastAt: number | null; lastUntil: number | null };
    };
    expect(detailB.targetMuteHistory).toEqual({ count: 0, lastDuration: null, lastAt: null, lastUntil: null });
    const clearedRow = await env.DB.prepare("SELECT cleared_at FROM room_mute_history WHERE member_id = ?")
      .bind(bobId).first<{ cleared_at: number | null }>();
    expect(clearedRow?.cleared_at).not.toBeNull();

    // Simulate a transient DB failure during evidence purge in the close batch -> entire close rolls back!
    await env.DB.prepare(`
      CREATE TRIGGER test_fail_evidence_purge BEFORE UPDATE ON room_report_evidence
      WHEN NEW.purged_at IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'simulated_purge_failure'); END
    `).run();
    const closeBOp = crypto.randomUUID();
    try {
      const failedClose = await call(`/v1/moderation/room-reports/${repB.groupId}/close`, {
        method: "POST", token: "rev1",
        body: {
          result: "upheld",
          disposition: "room_mute_3d",
          internalNote: "Repeated harassment; 3-day room mute.",
          revision: 1,
          operationId: closeBOp,
        },
      });
      expect(failedClose.status).toBe(500);
      // Verify atomic rollback: group is STILL open, evidence NOT partially cleared, no stray closed audit!
      const rolledBackGroup = await env.DB.prepare("SELECT closed_at, evidence_purged_at, revision FROM room_report_groups WHERE id = ?")
        .bind(repB.groupId).first<{ closed_at: number | null; evidence_purged_at: number | null; revision: number }>();
      expect(rolledBackGroup).toEqual({ closed_at: null, evidence_purged_at: null, revision: 1 });
      const rolledBackEv = await env.DB.prepare("SELECT messages_json, purged_at FROM room_report_evidence WHERE report_id = ?")
        .bind(repB.id).first<{ messages_json: string | null; purged_at: number | null }>();
      expect(rolledBackEv?.messages_json).not.toBeNull();
      expect(rolledBackEv?.purged_at).toBeNull();
    } finally {
      await env.DB.prepare("DROP TRIGGER IF EXISTS test_fail_evidence_purge").run();
    }

    // Retry the EXACT SAME close request (same operationId & revision) -> succeeds 200 and purges evidence IMMEDIATELY!
    const closedB = await call(`/v1/moderation/room-reports/${repB.groupId}/close`, {
      method: "POST", token: "rev1",
      body: {
        result: "upheld",
        disposition: "room_mute_3d",
        internalNote: "Repeated harassment; 3-day room mute.",
        revision: 1,
        operationId: closeBOp,
      },
    });
    expect(closedB.status).toBe(200);
    expect(await closedB.json()).toMatchObject({ result: "upheld", disposition: "room_mute_3d", evidencePurged: true });

    // Confirm verbatim evidence is GONE immediately on close and targetMuteHistory now shows count=1, lastDuration='3d' (prior cleared 1h mute is excluded)!
    const evBAfter = await env.DB.prepare("SELECT messages_json, purged_at FROM room_report_evidence WHERE report_id = ?")
      .bind(repB.id).first<{ messages_json: string | null; purged_at: number | null }>();
    expect(evBAfter?.messages_json).toBeNull();
    expect(evBAfter?.purged_at).not.toBeNull();
    const mgrDetail = await (await call(`/v1/moderation/room-reports/${repB.groupId}`, { token: "manager" })).json() as {
      evidencePurged: boolean;
      internalNote: string;
      targetMuteHistory: { count: number; lastDuration: string | null };
      reports: Array<{ evidencePurged: boolean; evidence: unknown }>;
    };
    expect(mgrDetail.evidencePurged).toBe(true);
    expect(mgrDetail.internalNote).toBe("Repeated harassment; 3-day room mute.");
    expect(mgrDetail.targetMuteHistory).toMatchObject({ count: 1, lastDuration: "3d" });
    expect(mgrDetail.reports[0].evidencePurged).toBe(true);
    expect(mgrDetail.reports[0].evidence).toBeNull();

    // Self-healing retry sweep: if any closed group ever had lingering unpurged evidence with expires_at 30 days away,
    // purgeExpiredRoomReportData wipes it IMMEDIATELY without waiting for expires_at!
    const repHeal = await submitRoomReport(env.DB, {
      roomCode: "ROOMHEAL01",
      reporterId: aliceId,
      targetMemberId: "m_bob",
      anchorSeq: 2,
      reason: "abuse",
      operationId: crypto.randomUUID(),
      roomBridge: makeBridge(bobId, false),
      now: Date.now(),
    });
    await env.DB.prepare("UPDATE room_report_groups SET closed_at = ?, result = 'upheld', evidence_purged_at = NULL WHERE id = ?")
      .bind(Date.now(), repHeal.groupId).run();
    const healed = await purgeExpiredRoomReportData(env.DB, Date.now());
    expect(healed.evidencePurged).toBe(1);
    const healedGroup = await env.DB.prepare("SELECT evidence_purged_at FROM room_report_groups WHERE id = ?")
      .bind(repHeal.groupId).first<{ evidence_purged_at: number | null }>();
    expect(healedGroup?.evidence_purged_at).not.toBeNull();
    const healedEv = await env.DB.prepare("SELECT messages_json, purged_at FROM room_report_evidence WHERE report_id = ?")
      .bind(repHeal.id).first<{ messages_json: string | null; purged_at: number | null }>();
    expect(healedEv?.messages_json).toBeNull();
    expect(healedEv?.purged_at).not.toBeNull();

    // Case C: Dismissed case also purges immediately, validates abusiveReportIds, and records them in audit_log!
    const repC = await submitRoomReport(env.DB, {
      roomCode: "ROOMCLS003",
      reporterId: aliceId,
      targetMemberId: "m_bob",
      anchorSeq: 2,
      reason: "spam",
      operationId: crypto.randomUUID(),
      roomBridge: makeBridge(bobId, false),
      now: Date.now() + 11 * 60_000,
    });
    // Rejects foreign or empty abusiveReportIds
    const badAbusive = await call(`/v1/moderation/room-reports/${repC.groupId}/close`, {
      method: "POST", token: "rev1",
      body: {
        result: "dismissed",
        disposition: "none",
        internalNote: "Foreign ID check",
        abusiveReportIds: ["nonexistent-report-id"],
        revision: 1,
        operationId: crypto.randomUUID(),
      },
    });
    expect(badAbusive.status).toBe(400);

    const closeCOp = crypto.randomUUID();
    const closedC = await call(`/v1/moderation/room-reports/${repC.groupId}/close`, {
      method: "POST", token: "rev1",
      body: {
        result: "dismissed",
        disposition: "none",
        internalNote: "No violation found; retaliatory false report.",
        abusiveReportIds: [repC.id, repC.id],
        revision: 1,
        operationId: closeCOp,
      },
    });
    expect(closedC.status).toBe(200);
    expect(await closedC.json()).toMatchObject({ result: "dismissed", evidencePurged: true });
    // Exact operation_id replay returns 200 replay: true; mismatched payload returns 409!
    const closeCReplay = await call(`/v1/moderation/room-reports/${repC.groupId}/close`, {
      method: "POST", token: "rev1",
      body: {
        result: "dismissed",
        disposition: "none",
        internalNote: "No violation found; retaliatory false report.",
        abusiveReportIds: [repC.id],
        revision: 1,
        operationId: closeCOp,
      },
    });
    expect(closeCReplay.status).toBe(200);
    expect(await closeCReplay.json()).toMatchObject({ replay: true });
    const closeCMismatch = await call(`/v1/moderation/room-reports/${repC.groupId}/close`, {
      method: "POST", token: "rev1",
      body: {
        result: "dismissed",
        disposition: "none",
        internalNote: "Different rationale with reused op id",
        revision: 1,
        operationId: closeCOp,
      },
    });
    expect(closeCMismatch.status).toBe(409);

    const flagRow = await env.DB.prepare("SELECT abusive_flag FROM room_reports WHERE id = ?").bind(repC.id).first<{ abusive_flag: number }>();
    expect(flagRow?.abusive_flag).toBe(1);
    const closedAudit = await env.DB.prepare(
      "SELECT after_json FROM audit_log WHERE subject_kind='room_report' AND subject_id=? AND action='closed'",
    ).bind(repC.groupId).first<{ after_json: string }>();
    expect(JSON.parse(closedAudit?.after_json ?? "{}")).toMatchObject({ abusiveReportIds: [repC.id] });

    // Metrics emitted with bounded labels only, AND global card moderation_metrics is NOT polluted!
    const metrics = await opsMetrics(env.DB);
    expect(metrics).toContain('hearthroom_room_moderation_total{operation="close",outcome="success"} 4');
    expect(metrics).toContain('hearthroom_room_moderation_total{operation="unmute",outcome="success"} 1');
    const modMetricsCount = await env.DB.prepare("SELECT COALESCE(SUM(value), 0) AS n FROM moderation_metrics").first<{ n: number }>();
    expect(modMetricsCount?.n).toBe(0);
  });

  it("enforces claim ownership on close, durable participant recusal after recent-rooms expiry, QA test isolation, <30d hard max, and room-mute RBAC", async () => {
    const aliceId = await makeMember(71001);
    const bobId = await makeMember(71002);
    const rev1Id = await makeReviewer(72001);
    const rev2Id = await makeReviewer(72002);
    const revCnId = await makeReviewer(72003);
    const mgrId = await makeReviewer(72005);
    await env.DB.batch([
      env.DB.prepare("UPDATE members SET age_verified_at = 1, country_region = 'TW' WHERE id IN (?, ?, ?)").bind(rev1Id, rev2Id, mgrId),
      env.DB.prepare("UPDATE members SET age_verified_at = 1, country_region = 'CN' WHERE id = ?").bind(revCnId),
      env.DB.prepare("UPDATE reviewers SET role = 'manager' WHERE member_id = ?").bind(mgrId),
    ]);

    // 1. Durable bystander recusal: rev2 was in room (recorded in member_recent_rooms + participantAccountKeys),
    // then 48h pass and member_recent_rooms is purged -> rev2 MUST STILL get 403 moderation_self_review!
    const now = Date.now();
    await recordMemberRoomParticipation(env.DB, { memberId: rev2Id, roomCode: "ROOMDUR001", cardName: "Wolf", now });
    const rep = await submitRoomReport(env.DB, {
      roomCode: "ROOMDUR001",
      reporterId: aliceId,
      targetMemberId: "m_bob",
      anchorSeq: 2,
      reason: "abuse",
      operationId: crypto.randomUUID(),
      roomBridge: {
        async extractEvidence() {
          return {
            ok: true,
            evidence: {
              roomCode: "ROOMDUR001",
              targetAccountKey: bobId,
              cardId: 100500,
              cardVersion: "v1",
              restricted: false,
              roomEndedAt: null,
              retentionMs: 86_400_000,
              participantAccountKeys: [aliceId, bobId, rev2Id],
              messages: [{ seq: 2, at: now, speakerRole: "target", asLead: false, text: "bad line" }],
            },
          };
        },
      },
      now,
    });
    // Expire member_recent_rooms (>48h later) -> rev2 STILL gets 404 room_report_not_found!
    const purgeRecent = await purgeExpiredRoomReportData(env.DB, now + 49 * 3_600_000);
    expect(purgeRecent.recentRoomsDeleted).toBe(1);
    expect((await call(`/v1/moderation/room-reports/${rep.groupId}`, { token: "rev2" })).status).toBe(404);
    const rev2Queue = await (await call("/v1/moderation/room-reports?tab=open", { token: "rev2" })).json() as { items: Array<{ id: string }> };
    expect(rev2Queue.items.map((x) => x.id)).not.toContain(rep.groupId);

    // 2. Non-assignee cannot close another reviewer's claimed non-overdue group (409), and assigned_to stays intact!
    const claimOp = crypto.randomUUID();
    const claim1 = await call(`/v1/moderation/room-reports/${rep.groupId}/claim`, {
      method: "POST", token: "rev1",
      body: { revision: 1, operationId: claimOp },
    });
    expect(claim1.status).toBe(200);
    // Replay claim returns 200 replay: true
    expect(await (await call(`/v1/moderation/room-reports/${rep.groupId}/claim`, {
      method: "POST", token: "rev1",
      body: { revision: 1, operationId: claimOp },
    })).json()).toMatchObject({ replay: true });
    // Manager (different reviewer) cannot steal-close rev1's non-overdue claimed group
    const hijackClose = await call(`/v1/moderation/room-reports/${rep.groupId}/close`, {
      method: "POST", token: "manager",
      body: { result: "upheld", disposition: "none", internalNote: "hijack attempt", revision: 2, operationId: crypto.randomUUID() },
    });
    expect(hijackClose.status).toBe(409);

    // 3. Live cards.rating = 'R' blocks CN reviewer even though group snapshot had restricted = 0!
    await env.DB.prepare(
      "INSERT INTO cards (id, provider, source_role_id, names, summaries, tags, status, rating, author_num_id, registered_at, last_synced_at) VALUES (100500, 'harbor', 'r100500', '{}', '{}', '[]', 'approved', 'R', 1, ?, ?)",
    ).bind(now, now).run();
    expect((await call(`/v1/moderation/room-reports/${rep.groupId}`, { token: "revCn" })).status).toBe(403);
    const cnQueue = await (await call("/v1/moderation/room-reports?tab=open", { token: "revCn" })).json() as { items: Array<{ id: string }> };
    expect(cnQueue.items.map((x) => x.id)).not.toContain(rep.groupId);

    // 4. QA test account report groups NEVER leak into production normal reviewer queue/detail!
    const qa1 = await makeMember(71050);
    const qa2 = await makeMember(71051);
    await env.DB.prepare("UPDATE members SET account_class = 'test' WHERE id IN (?, ?)").bind(qa1, qa2).run();
    const qaRep = await submitRoomReport(env.DB, {
      roomCode: "ROOMQA0001",
      reporterId: qa1,
      targetMemberId: "m_qa2",
      anchorSeq: 2,
      reason: "abuse",
      operationId: crypto.randomUUID(),
      roomBridge: makeBridge(qa2, false),
      now,
    });
    const prodQueue = await (await call("/v1/moderation/room-reports?tab=open", { token: "rev1" })).json() as { items: Array<{ id: string }> };
    expect(prodQueue.items.map((x) => x.id)).not.toContain(qaRep.groupId);
    expect((await call(`/v1/moderation/room-reports/${qaRep.groupId}`, { token: "rev1" })).status).toBe(404);

    // 5. roomReportEvidenceMaxDays < 30 (e.g. 7 days) takes effect immediately on day 8!
    await env.DB.prepare("INSERT OR REPLACE INTO community_settings (key, value, updated_at) VALUES ('roomReportEvidenceMaxDays', '7', ?)")
      .bind(now).run();
    const hardPurge = await purgeExpiredRoomReportData(env.DB, now + 8 * 86_400_000);
    expect(hardPurge.evidencePurged).toBeGreaterThanOrEqual(2);

    // 6. room-mute RBAC & 5 fixed durations (1h, 6h, 1d, 3d, 7d): rejects 30d/perm/null, regular reviewer cannot direct-mute or clear; manager CAN!
    const rev1Handle = (await env.DB.prepare("SELECT handle FROM members WHERE id = ?").bind(rev1Id).first<{ handle: string }>())!.handle;
    const bobHandle = (await env.DB.prepare("SELECT handle FROM members WHERE id = ?").bind(bobId).first<{ handle: string }>())!.handle;
    for (const invalidDuration of ["30d", "perm", null, "2h", 7]) {
      expect((await call(`/v1/moderation/members/${bobHandle}/room-mute`, {
        method: "PUT", token: "manager",
        body: { duration: invalidDuration, reason: "invalid duration", operationId: crypto.randomUUID() },
      })).status).toBe(400);
    }
    expect((await call(`/v1/moderation/members/${rev1Handle}/room-mute`, {
      method: "PUT", token: "rev2",
      body: { duration: "7d", reason: "trying to mute peer reviewer", operationId: crypto.randomUUID() },
    })).status).toBe(403);
    // Manager places 6h then 7d room-mute on bob
    const m6h = await call(`/v1/moderation/members/${bobHandle}/room-mute`, {
      method: "PUT", token: "manager",
      body: { duration: "6h", reason: "Repeat abuse", operationId: crypto.randomUUID() },
    });
    expect(m6h.status).toBe(200);
    expect(await m6h.json()).toMatchObject({ muted: true, duration: "6h" });
    const m7d = await call(`/v1/moderation/members/${bobHandle}/room-mute`, {
      method: "PUT", token: "manager",
      body: { duration: "7d", reason: "Escalated repeat abuse", operationId: crypto.randomUUID() },
    });
    expect(m7d.status).toBe(200);
    expect(await m7d.json()).toMatchObject({ muted: true, duration: "7d" });
    // Regular reviewer CANNOT downgrade or clear mute
    expect((await call(`/v1/moderation/members/${bobHandle}/room-mute`, {
      method: "PUT", token: "rev1",
      body: { duration: "1h", reason: "attempt downgrade", operationId: crypto.randomUUID() },
    })).status).toBe(403);
    expect((await call(`/v1/moderation/members/${bobHandle}/room-mute`, {
      method: "DELETE", token: "rev1",
      body: { reason: "attempt clear mute", operationId: crypto.randomUUID() },
    })).status).toBe(403);
    // Manager CAN clear mute (and idempotent replay returns 200)
    const unmuteOp = crypto.randomUUID();
    expect((await call(`/v1/moderation/members/${bobHandle}/room-mute`, {
      method: "DELETE", token: "manager",
      body: { reason: "Appeal approved by manager", operationId: unmuteOp },
    })).status).toBe(200);
    expect(await (await call(`/v1/moderation/members/${bobHandle}/room-mute`, {
      method: "DELETE", token: "manager",
      body: { reason: "Appeal approved by manager", operationId: unmuteOp },
    })).json()).toMatchObject({ muted: false, replay: true });

    // Regression: clearing a newer active mute MUST preserve older already-expired mutes in targetMuteHistory!
    const oldStart = now - 7 * 86_400_000;
    const oldUntil = oldStart + 3_600_000; // already expired 7 days ago
    await env.DB.prepare(
      "INSERT INTO room_mute_history (id, member_id, duration, until, reason, by_member_id, created_at) VALUES (?, ?, '1h', ?, 'Old completed mute', ?, ?)",
    ).bind(crypto.randomUUID(), bobId, oldUntil, mgrId, oldStart).run();
    const newActive = await call(`/v1/moderation/members/${bobHandle}/room-mute`, {
      method: "PUT", token: "manager",
      body: { duration: "3d", reason: "Mistaken mute", operationId: crypto.randomUUID() },
    });
    expect(newActive.status).toBe(200);
    // Before unmuting the active 3d mute, history has both the expired 1h and active 3d (count=2, lastDuration='3d')
    const beforeClear = await (await call(`/v1/moderation/room-reports/${rep.groupId}`, { token: "rev1" })).json() as {
      targetMuteHistory: { count: number; lastDuration: string | null; lastUntil: number | null };
    };
    expect(beforeClear.targetMuteHistory).toMatchObject({ count: 2, lastDuration: "3d" });
    // Clear the active 3d mute -> expired 1h mute MUST remain intact (count=1, lastDuration='1h')!
    expect((await call(`/v1/moderation/members/${bobHandle}/room-mute`, {
      method: "DELETE", token: "manager",
      body: { reason: "Clear mistaken 3d mute only", operationId: crypto.randomUUID() },
    })).status).toBe(200);
    const afterClear = await (await call(`/v1/moderation/room-reports/${rep.groupId}`, { token: "rev1" })).json() as {
      targetMuteHistory: { count: number; lastDuration: string | null; lastUntil: number | null };
    };
    expect(afterClear.targetMuteHistory).toEqual({
      count: 1,
      lastDuration: "1h",
      lastAt: oldStart,
      lastUntil: oldUntil,
    });
  });

  it("uses indexed access (zero full-table SCAN and zero TEMP B-TREE) on exact moderation queue, detail, mute history, and purge D1 queries", async () => {
    const queries = [
      [
        "openQueue",
        `EXPLAIN QUERY PLAN
         SELECT g.id, tm.handle, am.handle
         FROM room_report_groups g
         LEFT JOIN members tm ON tm.id = g.target_member_id
         LEFT JOIN members am ON am.id = g.assigned_to
         WHERE g.closed_at IS NULL
           AND g.target_member_id <> ?1
           AND (g.target_account_class = ?2 OR ?2 = 'both')
           AND NOT EXISTS (SELECT 1 FROM room_report_group_participants gp WHERE gp.group_id = g.id AND gp.member_id = ?1)
           AND NOT EXISTS (SELECT 1 FROM room_reports r WHERE r.room_code = g.room_code AND r.reporter_member_id = ?1)
           AND NOT EXISTS (SELECT 1 FROM room_reports r WHERE r.room_code = g.room_code AND r.target_member_id = ?1)
           AND NOT EXISTS (SELECT 1 FROM member_recent_rooms mr WHERE mr.member_id = ?1 AND mr.room_code = g.room_code)
         ORDER BY g.due_at ASC, g.created_at ASC
         LIMIT 31 OFFSET 0`,
        ["rev1", "both"],
      ],
      [
        "closedQueue",
        `EXPLAIN QUERY PLAN
         SELECT g.id, tm.handle
         FROM room_report_groups g
         LEFT JOIN members tm ON tm.id = g.target_member_id
         WHERE g.closed_at IS NOT NULL
           AND g.target_member_id <> ?1
           AND (g.target_account_class = ?2 OR ?2 = 'both')
           AND NOT EXISTS (SELECT 1 FROM room_report_group_participants gp WHERE gp.group_id = g.id AND gp.member_id = ?1)
           AND NOT EXISTS (SELECT 1 FROM room_reports r WHERE r.room_code = g.room_code AND r.reporter_member_id = ?1)
           AND NOT EXISTS (SELECT 1 FROM room_reports r WHERE r.room_code = g.room_code AND r.target_member_id = ?1)
           AND NOT EXISTS (SELECT 1 FROM member_recent_rooms mr WHERE mr.member_id = ?1 AND mr.room_code = g.room_code)
         ORDER BY g.closed_at DESC, g.id ASC
         LIMIT 31 OFFSET 0`,
        ["rev1", "both"],
      ],
      [
        "detailReports",
        "EXPLAIN QUERY PLAN SELECT id, reporter_code, reason FROM room_reports WHERE group_id = ? ORDER BY created_at ASC, id ASC",
        ["g1"],
      ],
      [
        "detailEvidence",
        "EXPLAIN QUERY PLAN SELECT report_id, messages_json FROM room_report_evidence WHERE group_id = ? ORDER BY created_at ASC, report_id ASC",
        ["g1"],
      ],
      [
        "purgeClosedUnpurged",
        "EXPLAIN QUERY PLAN SELECT e.report_id, e.group_id FROM room_report_groups g CROSS JOIN room_report_evidence e ON e.group_id = g.id WHERE g.closed_at IS NOT NULL AND g.evidence_purged_at IS NULL AND e.purged_at IS NULL ORDER BY g.closed_at ASC LIMIT 50",
        [],
      ],
      [
        "purgeHardMax",
        "EXPLAIN QUERY PLAN SELECT e.report_id, e.group_id FROM room_report_evidence e WHERE e.purged_at IS NULL AND e.created_at <= ? ORDER BY e.created_at ASC LIMIT 50",
        [1000],
      ],
      [
        "roomMutedUntil",
        "EXPLAIN QUERY PLAN SELECT duration, until FROM room_mutes WHERE member_id = ?",
        ["m1"],
      ],
      [
        "targetMuteHistoryCount",
        "EXPLAIN QUERY PLAN SELECT COUNT(*) AS n FROM room_mute_history WHERE member_id = ? AND cleared_at IS NULL",
        ["m1"],
      ],
      [
        "targetMuteHistoryLatest",
        "EXPLAIN QUERY PLAN SELECT duration, created_at, until FROM room_mute_history WHERE member_id = ? AND cleared_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1",
        ["m1"],
      ],
      [
        "shortCodeExactLookup",
        "EXPLAIN QUERY PLAN SELECT * FROM room_report_groups g WHERE g.short_code = ?",
        ["RR-ABCD-EFGH"],
      ],
      [
        "shortCodeQueueOpen",
        `EXPLAIN QUERY PLAN
         SELECT g.id, tm.handle, am.handle
         FROM room_report_groups g
         LEFT JOIN members tm ON tm.id = g.target_member_id
         LEFT JOIN members am ON am.id = g.assigned_to
         WHERE g.closed_at IS NULL
           AND g.target_member_id <> ?1
           AND (g.target_account_class = ?2 OR ?2 = 'both')
           AND NOT EXISTS (SELECT 1 FROM room_report_group_participants gp WHERE gp.group_id = g.id AND gp.member_id = ?1)
           AND NOT EXISTS (SELECT 1 FROM room_reports r WHERE r.room_code = g.room_code AND r.reporter_member_id = ?1)
           AND NOT EXISTS (SELECT 1 FROM room_reports r WHERE r.room_code = g.room_code AND r.target_member_id = ?1)
           AND NOT EXISTS (SELECT 1 FROM member_recent_rooms mr WHERE mr.member_id = ?1 AND mr.room_code = g.room_code)
           AND g.short_code = ?3
         ORDER BY g.id ASC
         LIMIT 31 OFFSET 0`,
        ["rev1", "both", "RR-ABCD-EFGH"],
      ],
      [
        "shortCodeQueueAllCount",
        `EXPLAIN QUERY PLAN
         SELECT COUNT(*) AS n
         FROM room_report_groups g
         WHERE g.target_member_id <> ?1
           AND (g.target_account_class = ?2 OR ?2 = 'both')
           AND NOT EXISTS (SELECT 1 FROM room_report_group_participants gp WHERE gp.group_id = g.id AND gp.member_id = ?1)
           AND NOT EXISTS (SELECT 1 FROM room_reports r WHERE r.room_code = g.room_code AND r.reporter_member_id = ?1)
           AND NOT EXISTS (SELECT 1 FROM room_reports r WHERE r.room_code = g.room_code AND r.target_member_id = ?1)
           AND NOT EXISTS (SELECT 1 FROM member_recent_rooms mr WHERE mr.member_id = ?1 AND mr.room_code = g.room_code)
           AND g.short_code = ?3`,
        ["rev1", "both", "RR-ABCD-EFGH"],
      ],
      [
        "backfillMissingShortCode",
        "EXPLAIN QUERY PLAN SELECT id FROM room_report_groups WHERE short_code IS NULL ORDER BY id ASC LIMIT 50",
        [],
      ],
    ] as const;

    for (const [name, sql, binds] of queries) {
      const { results } = await env.DB.prepare(sql).bind(...binds).all<{ detail: string }>();
      const plan = results.map((r) => r.detail).join(" | ");
      expect(plan, `${name} must use an index, got: ${plan}`).toMatch(/\bUSING\s+(?:COVERING\s+)?INDEX\b|\bSEARCH\b/);
      // Reject bare full-table scans (`SCAN <alias>` NOT followed by `USING INDEX`); partial-index ordered scan (`SCAN g USING INDEX ...`) is optimal.
      expect(plan, `${name} must NOT full-table SCAN, got: ${plan}`).not.toMatch(/\bSCAN\s+\w+(?!\s+USING\s+(?:COVERING\s+)?INDEX)\b/);
      expect(plan, `${name} must NOT use TEMP B-TREE, got: ${plan}`).not.toContain("TEMP B-TREE");
    }
  });

  it("keeps normal-account pending room reports visible and closable when rooms gate is OFF (preserving QA test isolation), and supports deterministic non-PII shortCode lookup", async () => {
    const aliceId = await makeMember(71001);
    const bobId = await makeMember(71002);
    const rev1Id = await makeReviewer(72001);
    const rev2Id = await makeReviewer(72002);
    const revCnId = await makeReviewer(72003);
    const revYoungId = await makeReviewer(72004);
    await makeAgent(72006);
    const qa1Id = await makeMember(71050);
    const qa2Id = await makeMember(71051);

    await env.DB.batch([
      env.DB.prepare("UPDATE members SET age_verified_at = 1, country_region = 'TW' WHERE id IN (?, ?)").bind(rev1Id, rev2Id),
      env.DB.prepare("UPDATE members SET age_verified_at = 1, country_region = 'CN' WHERE id = ?").bind(revCnId),
      env.DB.prepare("UPDATE members SET age_verified_at = NULL, country_region = 'US' WHERE id = ?").bind(revYoungId),
      env.DB.prepare("UPDATE members SET account_class = 'test' WHERE id IN (?, ?)").bind(qa1Id, qa2Id),
      // Explicitly keep master rooms gate OFF (e.g. emergency close): normal-account pending cases must still be visible & closable!
      env.DB.prepare("UPDATE feature_gates SET mode = 'off', group_id = NULL WHERE feature = 'rooms'"),
    ]);

    const repNormal = await submitRoomReport(env.DB, {
      roomCode: "ROOMCODE01",
      reporterId: aliceId,
      targetMemberId: "m_bob",
      anchorSeq: 2,
      reason: "abuse",
      note: "verbal harassment",
      operationId: crypto.randomUUID(),
      roomBridge: makeBridge(bobId, false),
      now: Date.now(),
    });
    const repRestricted = await submitRoomReport(env.DB, {
      roomCode: "ROOMCODE02",
      reporterId: aliceId,
      targetMemberId: "m_bob",
      anchorSeq: 2,
      reason: "spam",
      operationId: crypto.randomUUID(),
      roomBridge: makeBridge(bobId, true),
      now: Date.now() + 1000,
    });
    const repQa = await submitRoomReport(env.DB, {
      roomCode: "ROOMCODEQA",
      reporterId: qa1Id,
      targetMemberId: "m_qa2",
      anchorSeq: 2,
      reason: "abuse",
      operationId: crypto.randomUUID(),
      roomBridge: makeBridge(qa2Id, false),
      now: Date.now() + 2000,
    });
    await recordMemberRoomParticipation(env.DB, { memberId: rev2Id, roomCode: "ROOMCODE01", now: Date.now() });

    // 1. Even with rooms gate OFF (/v1/me/features omits rooms), the exact tab-count probe used by
    // CommunityManagementLayout (`?tab=open&offset=0&limit=1`) returns exact scoped `total` for authorized human reviewers,
    // while keeping unauth 401, non-reviewer 403, AI agent 403 agent_not_allowed, and QA test cases strictly isolated!
    const feats = await (await call("/v1/me/features", { token: "rev1" })).json() as { rooms?: boolean };
    expect(feats.rooms).toBeUndefined();
    expect((await call("/v1/moderation/room-reports?tab=open&offset=0&limit=1")).status).toBe(401);
    expect((await call("/v1/moderation/room-reports?tab=open&offset=0&limit=1", { token: "alice" })).status).toBe(403);
    const agentQueueRes = await call("/v1/moderation/room-reports?tab=open&offset=0&limit=1", { token: "agent" });
    expect(agentQueueRes.status).toBe(403);
    expect(await agentQueueRes.text()).toContain("agent_not_allowed");

    const tabCountRev1 = await call("/v1/moderation/room-reports?tab=open&offset=0&limit=1", { token: "rev1" });
    expect(tabCountRev1.status).toBe(200);
    expect(tabCountRev1.headers.get("Cache-Control")).toBe("private, no-store");
    expect((await tabCountRev1.json() as { total: number }).total).toBe(2);
    expect((await (await call("/v1/moderation/room-reports?tab=open&offset=0&limit=1", { token: "rev2" })).json() as { total: number }).total).toBe(1);
    expect((await (await call("/v1/moderation/room-reports?tab=open&offset=0&limit=1", { token: "revCn" })).json() as { total: number }).total).toBe(1);
    expect((await (await call("/v1/moderation/room-reports?tab=open&offset=0&limit=1", { token: "revYoung" })).json() as { total: number }).total).toBe(1);

    // 2. Short code format: readable unambiguous RR-XXXX-XXXX, deterministic, unique, leaks ZERO player identity!
    const SHORT_CODE_RE = /^RR-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;
    const q1 = await (await call("/v1/moderation/room-reports?tab=open", { token: "rev1" })).json() as {
      total: number;
      items: Array<{ id: string; shortCode: string }>;
    };
    expect(q1.total).toBe(2);
    const rowNormal = q1.items.find((x) => x.id === repNormal.groupId)!;
    const rowRestricted = q1.items.find((x) => x.id === repRestricted.groupId)!;
    expect(rowNormal.shortCode).toMatch(SHORT_CODE_RE);
    expect(rowRestricted.shortCode).toMatch(SHORT_CODE_RE);
    expect(rowNormal.shortCode).not.toBe(rowRestricted.shortCode);
    expect(repNormal.shortCode).toBe(rowNormal.shortCode);
    // Reporter's own receipt list also returns the exact same shortCode (zero target identity leaked).
    const myReps = await (await call("/v1/me/room-reports", { token: "alice" })).json() as {
      items: Array<{ groupId: string; shortCode: string }>;
    };
    expect(myReps.items.find((x) => x.groupId === repNormal.groupId)?.shortCode).toBe(rowNormal.shortCode);
    // Must not contain player handles, member IDs, or room code.
    const bobHandle = await handleOf(bobId);
    const aliceHandle = await handleOf(aliceId);
    for (const forbidden of [bobId, aliceId, bobHandle, aliceHandle, "ROOMCODE01"]) {
      expect(rowNormal.shortCode.toLowerCase()).not.toContain(forbidden.toLowerCase());
    }

    // 3. Lookup by shortCode (canonical, lowercase, dashless, #prefix) AND full UUID works on detail AND queue search (`?q=` & `tab=all&q=`)!
    for (const variant of [rowNormal.shortCode, rowNormal.shortCode.toLowerCase(), rowNormal.shortCode.replace(/-/g, ""), `#${rowNormal.shortCode}`]) {
      const res = await call(`/v1/moderation/room-reports/${encodeURIComponent(variant)}`, { token: "rev1" });
      expect(res.status).toBe(200);
      const detail = await res.json() as { id: string; shortCode: string };
      expect(detail.id).toBe(repNormal.groupId);
      expect(detail.shortCode).toBe(rowNormal.shortCode);
    }
    const searchByUuid = await (await call(`/v1/moderation/room-reports?tab=all&q=${repNormal.groupId}`, { token: "rev1" })).json() as {
      total: number;
      items: Array<{ id: string; shortCode: string }>;
    };
    expect(searchByUuid.total).toBe(1);
    expect(searchByUuid.items[0]).toMatchObject({ id: repNormal.groupId, shortCode: rowNormal.shortCode });
    const searchOpen = await (await call(`/v1/moderation/room-reports?tab=open&q=${encodeURIComponent(rowNormal.shortCode.toLowerCase())}`, { token: "rev1" })).json() as {
      total: number;
      items: Array<{ id: string; shortCode: string }>;
    };
    expect(searchOpen.total).toBe(1);
    expect(searchOpen.items.map((x) => x.id)).toEqual([repNormal.groupId]);

    const searchAll = await (await call(`/v1/moderation/room-reports?tab=all&q=${encodeURIComponent(rowRestricted.shortCode.replace(/-/g, ""))}`, { token: "rev1" })).json() as {
      total: number;
      items: Array<{ id: string; shortCode: string }>;
    };
    expect(searchAll.total).toBe(1);
    expect(searchAll.items.map((x) => x.id)).toEqual([repRestricted.groupId]);
    // tab=all without q is rejected with 400 (prevents unbounded mixed scan).
    expect((await call("/v1/moderation/room-reports?tab=all", { token: "rev1" })).status).toBe(400);

    // 4. Security guards on shortCode lookup: recused -> 404 & empty search; R18 -> 403 & empty search; QA test class -> 404 & empty search!
    expect((await call(`/v1/moderation/room-reports/${rowNormal.shortCode}`, { token: "rev2" })).status).toBe(404);
    expect(await (await call(`/v1/moderation/room-reports?tab=all&q=${rowNormal.shortCode}`, { token: "rev2" })).json()).toEqual({ items: [], total: 0, hasNext: false });

    expect((await call(`/v1/moderation/room-reports/${rowRestricted.shortCode}`, { token: "revCn" })).status).toBe(403);
    expect(await (await call(`/v1/moderation/room-reports?tab=all&q=${rowRestricted.shortCode}`, { token: "revCn" })).json()).toEqual({ items: [], total: 0, hasNext: false });

    expect(repQa.shortCode).toMatch(SHORT_CODE_RE);
    expect((await call(`/v1/moderation/room-reports/${repQa.shortCode}`, { token: "rev1" })).status).toBe(404);
    expect(await (await call(`/v1/moderation/room-reports?tab=all&q=${repQa.shortCode}`, { token: "rev1" })).json()).toEqual({ items: [], total: 0, hasNext: false });

    // 5. Mutations (claim & close) MUST require canonical full UUID (reject shortCode with 404),
    // and accept uppercase full UUID consistently with queue search (P3); closing while rooms gate is OFF
    // decrements open queue `total` from 2 -> 1 and closed case remains findable via tab=all&q=shortCode!
    expect((await call(`/v1/moderation/room-reports/${rowNormal.shortCode}/claim`, {
      method: "POST", token: "rev1", body: { revision: 1, operationId: crypto.randomUUID() },
    })).status).toBe(404);
    expect((await call(`/v1/moderation/room-reports/${rowNormal.shortCode}/close`, {
      method: "POST", token: "rev1",
      body: { result: "dismissed", disposition: "none", internalNote: "Attempt close by shortCode", revision: 1, operationId: crypto.randomUUID() },
    })).status).toBe(404);

    // Uppercase full UUID works on detail, claim, and close.
    const upperId = repNormal.groupId.toUpperCase();
    expect((await call(`/v1/moderation/room-reports/${upperId}`, { token: "rev1" })).status).toBe(200);
    const claimRes = await call(`/v1/moderation/room-reports/${upperId}/claim`, {
      method: "POST", token: "rev1", body: { revision: 1, operationId: crypto.randomUUID() },
    });
    expect(claimRes.status).toBe(200);
    expect(await claimRes.json()).toMatchObject({ id: repNormal.groupId, shortCode: rowNormal.shortCode, revision: 2, claimed: true });
    const closeRes = await call(`/v1/moderation/room-reports/${upperId}/close`, {
      method: "POST", token: "rev1",
      body: { result: "dismissed", disposition: "none", internalNote: "No violation", revision: 2, operationId: crypto.randomUUID() },
    });
    expect(closeRes.status).toBe(200);
    expect(await closeRes.json()).toMatchObject({ id: repNormal.groupId, shortCode: rowNormal.shortCode, revision: 3, result: "dismissed", disposition: "none" });
    const auditActions = (await env.DB.prepare(
      "SELECT action FROM audit_log WHERE subject_kind='room_report' AND subject_id=? ORDER BY created_at ASC",
    ).bind(repNormal.groupId).all<{ action: string }>()).results.map((r) => r.action);
    expect(auditActions).toContain("claimed");
    expect(auditActions).toContain("closed");

    expect((await (await call("/v1/moderation/room-reports?tab=open&offset=0&limit=1", { token: "rev1" })).json() as { total: number }).total).toBe(1);
    const searchClosed = await (await call(`/v1/moderation/room-reports?tab=all&q=${rowNormal.shortCode}`, { token: "rev1" })).json() as {
      total: number;
      items: Array<{ id: string; shortCode: string; closedAt: number | null }>;
    };
    expect(searchClosed.total).toBe(1);
    expect(searchClosed.items[0].id).toBe(repNormal.groupId);
    expect(searchClosed.items[0].shortCode).toBe(rowNormal.shortCode);
    expect(searchClosed.items[0].closedAt).toBeTypeOf("number");
    // Unrecognized search query returns empty without error; oversized query returns 400.
    expect(await (await call("/v1/moderation/room-reports?tab=all&q=not-a-valid-code", { token: "rev1" })).json()).toEqual({ items: [], total: 0, hasNext: false });
    expect((await call(`/v1/moderation/room-reports?tab=open&q=${"x".repeat(101)}`, { token: "rev1" })).status).toBe(400);

    // 6. Stored short_code DB uniqueness, creation-time collision regeneration, idempotent backfill, and close-race safety!
    const storedRow = await env.DB.prepare("SELECT short_code FROM room_report_groups WHERE id = ?")
      .bind(repNormal.groupId).first<{ short_code: string | null }>();
    expect(storedRow?.short_code).toBe(rowNormal.shortCode);

    // Direct duplicate short_code violates UNIQUE index.
    await expect(
      env.DB.prepare(`
        INSERT INTO room_report_groups (
          id, short_code, room_code, target_member_id, target_account_class, card_id, card_name, card_version, restricted, room_ended_at,
          created_at, due_at, count, revision
        ) VALUES (?, ?, 'ROOMDUP001', ?, 'normal', NULL, 'Wolf', 'v1', 0, NULL, ?, ?, 1, 1)
      `).bind(crypto.randomUUID(), rowNormal.shortCode, bobId, Date.now(), Date.now() + 86_400_000).run(),
    ).rejects.toThrow(/UNIQUE/);

    // Creation-time collision retry (both pre-check AND race-time batch collision after pre-check!):
    const carolId = await makeMember(71003);
    const collidingCodes = [rowNormal.shortCode, "RR-ZZZZ-9999"];
    let genIdx = 0;
    const repAfterCollision = await submitRoomReport(env.DB, {
      roomCode: "ROOMCOLL99",
      reporterId: carolId,
      targetMemberId: "m_bob",
      anchorSeq: 2,
      reason: "abuse",
      operationId: crypto.randomUUID(),
      roomBridge: makeBridge(bobId, false),
      codeGenerator: () => collidingCodes[genIdx++] ?? "RR-YYYY-8888",
      now: Date.now() + 3000,
    });
    expect(repAfterCollision.shortCode).toBe("RR-ZZZZ-9999");

    // Race-time collision: another writer steals "RR-RACE-7777" AFTER pre-check and BEFORE db.batch() ->
    // batch catches NOT NULL constraint on group_id, regenerates to "RR-RACE-8888", and succeeds!
    let stoleCodeDuringRace = false;
    const codeRaceCodes = ["RR-RACE-7777", "RR-RACE-8888"];
    let codeRaceIdx = 0;
    const codeRacingDb = new Proxy(env.DB, {
      get(target, prop, receiver) {
        if (prop === "batch") {
          return async (stmts: D1PreparedStatement[]) => {
            if (!stoleCodeDuringRace) {
              stoleCodeDuringRace = true;
              await env.DB.prepare(`
                INSERT INTO room_report_groups (
                  id, short_code, room_code, target_member_id, target_account_class, card_id, card_name, card_version, restricted, room_ended_at,
                  created_at, due_at, count, revision
                ) VALUES (?, 'RR-RACE-7777', 'ROOMSTOLEN', ?, 'normal', NULL, 'Wolf', 'v1', 0, NULL, ?, ?, 1, 1)
              `).bind(crypto.randomUUID(), bobId, Date.now(), Date.now() + 86_400_000).run();
            }
            return target.batch(stmts);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const repAfterRaceCollision = await submitRoomReport(codeRacingDb, {
      roomCode: "ROOMCOLL98",
      reporterId: carolId,
      targetMemberId: "m_bob",
      anchorSeq: 2,
      reason: "spam",
      operationId: crypto.randomUUID(),
      roomBridge: makeBridge(bobId, false),
      codeGenerator: () => codeRaceCodes[codeRaceIdx++] ?? "RR-RACE-9999",
      now: Date.now() + 3500,
    });
    expect(stoleCodeDuringRace).toBe(true);
    expect(repAfterRaceCollision.shortCode).toBe("RR-RACE-8888");

    // Idempotent backfill for legacy rows with short_code = NULL (handles collision and is safe to re-run).
    const legacyId1 = crypto.randomUUID();
    const legacyId2 = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO room_report_groups (
          id, short_code, room_code, target_member_id, target_account_class, card_id, card_name, card_version, restricted, room_ended_at,
          created_at, due_at, count, revision
        ) VALUES (?, NULL, 'ROOMLEG001', ?, 'normal', NULL, 'Wolf', 'v1', 0, NULL, ?, ?, 1, 1)
      `).bind(legacyId1, bobId, Date.now(), Date.now() + 86_400_000),
      env.DB.prepare(`
        INSERT INTO room_report_groups (
          id, short_code, room_code, target_member_id, target_account_class, card_id, card_name, card_version, restricted, room_ended_at,
          created_at, due_at, count, revision
        ) VALUES (?, NULL, 'ROOMLEG002', ?, 'normal', NULL, 'Wolf', 'v1', 0, NULL, ?, ?, 1, 1)
      `).bind(legacyId2, bobId, Date.now(), Date.now() + 86_400_000),
    ]);
    const bfCodes = [rowNormal.shortCode, "RR-LEGA-2222", "RR-LEGB-3333"];
    let bfIdx = 0;
    const bf1 = await backfillRoomReportShortCodes(env.DB, {
      batchSize: 10,
      codeGenerator: () => bfCodes[bfIdx++] ?? "RR-LEGC-4444",
    });
    expect(bf1).toEqual({ updated: 2, hasMore: false });
    const leg1After = await env.DB.prepare("SELECT short_code FROM room_report_groups WHERE id = ?").bind(legacyId1).first<{ short_code: string }>();
    const leg2After = await env.DB.prepare("SELECT short_code FROM room_report_groups WHERE id = ?").bind(legacyId2).first<{ short_code: string }>();
    expect(new Set([leg1After?.short_code, leg2After?.short_code])).toEqual(new Set(["RR-LEGA-2222", "RR-LEGB-3333"]));
    // Re-running backfill is a pure no-op and never overwrites existing short codes.
    const bf2 = await backfillRoomReportShortCodes(env.DB, { batchSize: 10 });
    expect(bf2).toEqual({ updated: 0, hasMore: false });
    expect((await env.DB.prepare("SELECT short_code FROM room_report_groups WHERE id = ?").bind(legacyId1).first<{ short_code: string }>())?.short_code).toBe(leg1After?.short_code);

    // Multi-batch backfill read-row bound: 250 legacy NULL rows processed in batches of 100 MUST NOT
    // scan all remaining rows via COUNT(*); each batch reads <= 201 rows (101 select + 100 updates),
    // regardless of total backlog size.
    const bulkNow = Date.now();
    for (let start = 0; start < 250; start += 50) {
      const stmts: D1PreparedStatement[] = [];
      for (let i = start; i < start + 50; i++) {
        stmts.push(
          env.DB.prepare(`
            INSERT INTO room_report_groups (
              id, short_code, room_code, target_member_id, target_account_class, card_id, card_name, card_version, restricted, room_ended_at,
              created_at, due_at, count, revision
            ) VALUES (?, NULL, ?, ?, 'normal', NULL, 'Wolf', 'v1', 0, NULL, ?, ?, 1, 1)
          `).bind(crypto.randomUUID(), `RMBULK${String(i).padStart(4, "0")}`, bobId, bulkNow, bulkNow + 86_400_000),
        );
      }
      await env.DB.batch(stmts);
    }
    let measuredRowsRead = 0;
    const countingDb = new Proxy(env.DB, {
      get(target, prop, receiver) {
        if (prop === "prepare") {
          return (sql: string) => {
            const stmt = target.prepare(sql);
            const wrapStmt = (s: D1PreparedStatement): D1PreparedStatement => new Proxy(s, {
              get(st, p, r) {
                if (p === "bind") return (...args: unknown[]) => wrapStmt(st.bind(...args));
                if (p === "all" || p === "run") {
                  return async (...args: unknown[]) => {
                    const res = await (st[p] as (...a: unknown[]) => Promise<D1Result>)(...args);
                    measuredRowsRead += Number((res.meta as { rows_read?: number } | undefined)?.rows_read ?? 0);
                    return res;
                  };
                }
                const v = Reflect.get(st, p, r);
                return typeof v === "function" ? v.bind(st) : v;
              },
            });
            return wrapStmt(stmt);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    measuredRowsRead = 0;
    const bulk1 = await backfillRoomReportShortCodes(countingDb, { batchSize: 100 });
    expect(bulk1).toEqual({ updated: 100, hasMore: true });
    expect(measuredRowsRead).toBe(201);

    measuredRowsRead = 0;
    const bulk2 = await backfillRoomReportShortCodes(countingDb, { batchSize: 100 });
    expect(bulk2).toEqual({ updated: 100, hasMore: true });
    expect(measuredRowsRead).toBe(201);

    measuredRowsRead = 0;
    const bulk3 = await backfillRoomReportShortCodes(countingDb, { batchSize: 100 });
    expect(bulk3).toEqual({ updated: 50, hasMore: false });
    expect(measuredRowsRead).toBe(100);

    measuredRowsRead = 0;
    const bulk4 = await backfillRoomReportShortCodes(countingDb, { batchSize: 100 });
    expect(bulk4).toEqual({ updated: 0, hasMore: false });
    expect(measuredRowsRead).toBeLessThanOrEqual(1);

    // P1 close-race: second reporter reads openGroup G1, reviewer closes G1 via real close route BEFORE reporter's batch runs ->
    // new report MUST succeed into a fresh open group G2 (distinct UUID + distinct shortCode), never 503!
    const raceFirst = await submitRoomReport(env.DB, {
      roomCode: "ROOMRACE01",
      reporterId: aliceId,
      targetMemberId: "m_bob",
      anchorSeq: 2,
      reason: "abuse",
      operationId: crypto.randomUUID(),
      roomBridge: makeBridge(bobId, false),
      now: Date.now() + 4000,
    });
    let closedDuringRace = false;
    const racingDb = new Proxy(env.DB, {
      get(target, prop, receiver) {
        if (prop === "batch") {
          return async (stmts: D1PreparedStatement[]) => {
            if (!closedDuringRace) {
              closedDuringRace = true;
              const raceClose = await call(`/v1/moderation/room-reports/${raceFirst.groupId}/close`, {
                method: "POST",
                token: "rev1",
                body: { result: "dismissed", disposition: "none", internalNote: "Closed mid-flight", revision: 1, operationId: crypto.randomUUID() },
              });
              expect(raceClose.status).toBe(200);
            }
            return target.batch(stmts);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const raceSecond = await submitRoomReport(racingDb, {
      roomCode: "ROOMRACE01",
      reporterId: carolId,
      targetMemberId: "m_bob",
      anchorSeq: 2,
      reason: "spam",
      operationId: crypto.randomUUID(),
      roomBridge: makeBridge(bobId, false),
      now: Date.now() + 5000,
    });
    expect(closedDuringRace).toBe(true);
    expect(raceSecond.stored).toBe(true);
    expect(raceSecond.groupId).not.toBe(raceFirst.groupId);
    expect(raceSecond.shortCode).toMatch(SHORT_CODE_RE);
    expect(raceSecond.shortCode).not.toBe(raceFirst.shortCode);
    const oldRaceGroup = await env.DB.prepare("SELECT closed_at, short_code FROM room_report_groups WHERE id = ?")
      .bind(raceFirst.groupId).first<{ closed_at: number | null; short_code: string | null }>();
    const newRaceGroup = await env.DB.prepare("SELECT closed_at, short_code, count FROM room_report_groups WHERE id = ?")
      .bind(raceSecond.groupId).first<{ closed_at: number | null; short_code: string | null; count: number }>();
    expect(oldRaceGroup?.closed_at).toBeTypeOf("number");
    expect(newRaceGroup?.closed_at).toBeNull();
    expect(newRaceGroup?.count).toBe(1);
    expect(newRaceGroup?.short_code).toBe(raceSecond.shortCode);

    // Same-reporter follow-up close-race: reporter submits different follow-up evidence while reviewer closes G1
    // between read and batch -> MUST re-evaluate as a brand-new case (`appended: false`, `audit_log.action = 'received'`,
    // and increment `game_action_limits` short-window count!).
    const daveId = await makeMember(71004);
    const makeTextBridge = (targetAccountKey: string, text: string): RoomReportBridge => ({
      async extractEvidence({ roomCode }) {
        return {
          ok: true,
          evidence: {
            roomCode,
            targetAccountKey,
            cardId: null,
            cardVersion: "v1",
            restricted: false,
            roomEndedAt: null,
            retentionMs: 86_400_000,
            messages: [
              { seq: 1, at: 1000, speakerRole: "reporter", asLead: false, text: "hello" },
              { seq: 2, at: 2000, speakerRole: "target", asLead: false, text },
            ],
          },
        };
      },
    });
    const sameNow = Date.now() + 10_000;
    const sameFirst = await submitRoomReport(env.DB, {
      roomCode: "ROOMSAME01",
      reporterId: daveId,
      targetMemberId: "m_bob",
      anchorSeq: 2,
      reason: "abuse",
      operationId: crypto.randomUUID(),
      roomBridge: makeTextBridge(bobId, "first bad message"),
      now: sameNow,
    });
    const limitBefore = await env.DB.prepare(
      "SELECT count FROM game_action_limits WHERE operation = 'room_report_10m' AND subject = ?",
    ).bind(daveId).first<{ count: number }>();
    expect(limitBefore?.count).toBe(1);

    let sameClosedDuringRace = false;
    const sameRacingDb = new Proxy(env.DB, {
      get(target, prop, receiver) {
        if (prop === "batch") {
          return async (stmts: D1PreparedStatement[]) => {
            if (!sameClosedDuringRace) {
              sameClosedDuringRace = true;
              const res = await call(`/v1/moderation/room-reports/${sameFirst.groupId}/close`, {
                method: "POST",
                token: "rev1",
                body: { result: "dismissed", disposition: "none", internalNote: "Closed during append race", revision: 1, operationId: crypto.randomUUID() },
              });
              expect(res.status).toBe(200);
            }
            return target.batch(stmts);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const sameSecond = await submitRoomReport(sameRacingDb, {
      roomCode: "ROOMSAME01",
      reporterId: daveId,
      targetMemberId: "m_bob",
      anchorSeq: 2,
      reason: "abuse",
      operationId: crypto.randomUUID(),
      roomBridge: makeTextBridge(bobId, "second different bad message"),
      now: sameNow + 1000,
    });
    expect(sameClosedDuringRace).toBe(true);
    expect(sameSecond.stored).toBe(true);
    expect(sameSecond.appended).toBe(false);
    expect(sameSecond.groupId).not.toBe(sameFirst.groupId);
    expect(sameSecond.shortCode).toMatch(SHORT_CODE_RE);
    expect(sameSecond.shortCode).not.toBe(sameFirst.shortCode);
    const sameSecondAudit = await env.DB.prepare(
      "SELECT action FROM audit_log WHERE subject_kind = 'room_report' AND subject_id = ? AND actor_member_id = ?",
    ).bind(sameSecond.groupId, daveId).first<{ action: string }>();
    expect(sameSecondAudit?.action).toBe("received");
    const limitAfter = await env.DB.prepare(
      "SELECT count FROM game_action_limits WHERE operation = 'room_report_10m' AND subject = ?",
    ).bind(daveId).first<{ count: number }>();
    expect(limitAfter?.count).toBe(2);

    // Same-reporter follow-up with IDENTICAL evidence racing with close -> re-evaluates and deduplicates cleanly!
    let dedupClosedDuringRace = false;
    const dedupRacingDb = new Proxy(env.DB, {
      get(target, prop, receiver) {
        if (prop === "batch") {
          return async (stmts: D1PreparedStatement[]) => {
            if (!dedupClosedDuringRace) {
              dedupClosedDuringRace = true;
              const res = await call(`/v1/moderation/room-reports/${sameSecond.groupId}/close`, {
                method: "POST",
                token: "rev1",
                body: { result: "dismissed", disposition: "none", internalNote: "Closed during dedup race", revision: 1, operationId: crypto.randomUUID() },
              });
              expect(res.status).toBe(200);
            }
            return target.batch(stmts);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const sameDedup = await submitRoomReport(dedupRacingDb, {
      roomCode: "ROOMSAME01",
      reporterId: daveId,
      targetMemberId: "m_bob",
      anchorSeq: 2,
      reason: "abuse",
      operationId: crypto.randomUUID(),
      roomBridge: makeTextBridge(bobId, "second different bad message"),
      now: sameNow + 2000,
    });
    expect(dedupClosedDuringRace).toBe(true);
    expect(sameDedup.deduplicated).toBe(true);
    expect(sameDedup.appended).toBe(false);
    expect(sameDedup.groupId).toBe(sameSecond.groupId);
    const limitAfterDedup = await env.DB.prepare(
      "SELECT count FROM game_action_limits WHERE operation = 'room_report_10m' AND subject = ?",
    ).bind(daveId).first<{ count: number }>();
    expect(limitAfterDedup?.count).toBe(2);
  });
});
