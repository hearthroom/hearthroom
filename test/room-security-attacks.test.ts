import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  blockMemberByHandle,
  blockRoomMember,
  listBlocks,
  purgeMemberMultiplayerData,
  unblockMemberById,
} from "../src/member-blocks";
import { opsMetrics } from "../src/ops-metrics";
import {
  clearRoomMute,
  closeRoomReportGroup,
  getRoomReportDetail,
  listRoomReportQueue,
  setRoomMute,
} from "../src/room-moderation";
import {
  purgeExpiredRoomReportData,
  recordMemberRoomParticipation,
  submitRoomReport,
  type RoomReportBridge,
} from "../src/room-reports";
import { upstream } from "../src/upstream";
import { bearer, identities, makeMember, makeReviewer, resetDb, restoreUpstream, roomsGate } from "./helpers";

/**
 * Assertion-backed adversarial security & permission regression suite derived from
 * cross-family permission review attacks A–M (2026-12-25-mp-report-block/review-permissions.md).
 */
const op = () => crypto.randomUUID();
const J = { "Content-Type": "application/json" };

const makeBridge = (
  targetId: string,
  messages?: Array<{ seq: number; at: number; speakerRole: "target" | "reporter" | "ai" | `other_${number}`; asLead: boolean; fromAi?: boolean; text: string }>,
  extra: Partial<Parameters<RoomReportBridge["extractEvidence"]>[0]> & { lockId?: string; onRelease?: () => void } = {},
): RoomReportBridge => ({
  async extractEvidence({ roomCode }) {
    return {
      ok: true,
      ...(extra.lockId ? { lockId: extra.lockId } : {}),
      evidence: {
        roomCode,
        targetAccountKey: targetId,
        cardId: null,
        cardVersion: "1",
        restricted: false,
        roomEndedAt: null,
        retentionMs: 86_400_000,
        messages: messages ?? [
          { seq: 1, at: 1, speakerRole: "reporter", asLead: false, text: "hi" },
          { seq: 2, at: 2, speakerRole: "target", asLead: false, text: "中".repeat(1500) },
        ],
      },
    };
  },
  ...(extra.onRelease ? { async releaseEvidenceLock() { extra.onRelease!(); } } : {}),
});

describe("room report/block/moderation security attacks (cross-family permission review A–M)", () => {
  let alice = "";
  let bob = "";
  let rev1 = "";
  let rev2 = "";
  let mgr = "";

  beforeEach(async () => {
    await resetDb();
    identities({ alice: 71001, bob: 71002, rev1: 72001, rev2: 72002, mgr: 72003 });
    upstream.fetchCommunityStatus = async () => ({ admin: false, featuredUsed: 0, featuredQuota: 50 });
    alice = await makeMember(71001);
    bob = await makeMember(71002);
    rev1 = await makeReviewer(72001);
    rev2 = await makeReviewer(72002);
    mgr = await makeReviewer(72003);
    await env.DB.prepare("UPDATE reviewers SET role = 'manager' WHERE member_id = ?").bind(mgr).run();
  });

  afterEach(restoreUpstream);

  it("A: rejects bogus/non-target anchorSeq, deduplicates same content across anchors, caps distinct urgent rows without rejecting, and paginates detail", async () => {
    // Bogus nonexistent anchorSeq -> 400 room_report_invalid_anchor
    await expect(submitRoomReport(env.DB, {
      roomCode: "ROOMAAA1", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 900001,
      reason: "minor", operationId: op(), roomBridge: makeBridge(bob), now: Date.now(),
    })).rejects.toThrow("room_report_invalid_anchor");

    // Reporter's own seq (not target) -> 400 room_report_invalid_anchor
    await expect(submitRoomReport(env.DB, {
      roomCode: "ROOMAAA1", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 1,
      reason: "minor", operationId: op(), roomBridge: makeBridge(bob), now: Date.now(),
    })).rejects.toThrow("room_report_invalid_anchor");

    // Same conversation with two valid target anchors deduplicates by content hash!
    const twoTargetMsgs = [
      { seq: 1, at: 1, speakerRole: "reporter" as const, asLead: false, text: "hi" },
      { seq: 2, at: 2, speakerRole: "target" as const, asLead: false, text: "bad 1" },
      { seq: 3, at: 3, speakerRole: "target" as const, asLead: false, text: "bad 2" },
    ];
    const first = await submitRoomReport(env.DB, {
      roomCode: "ROOMAAA1", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
      reason: "minor", operationId: op(), roomBridge: makeBridge(bob, twoTargetMsgs), now: Date.now(),
    });
    const dupAnchor = await submitRoomReport(env.DB, {
      roomCode: "ROOMAAA1", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 3,
      reason: "minor", operationId: op(), roomBridge: makeBridge(bob, twoTargetMsgs), now: Date.now(),
    });
    expect(dupAnchor.deduplicated).toBe(true);
    expect(dupAnchor.id).toBe(first.id);

    // 32 distinct urgent dialogues:
    // - 1..8 stored full (<= 64 KB)
    // - 9..30 stored compact (<= 4 KB, compactCapped: true)
    // - 31..32 NOT stored -> explicit status="not_stored_case_open", stored=false, extraUrgentCount=2!
    for (let i = 1; i < 32; i++) {
      const res = await submitRoomReport(env.DB, {
        roomCode: "ROOMAAA1", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
        reason: "minor", operationId: op(),
        roomBridge: makeBridge(bob, [{ seq: 2, at: 2 + i, speakerRole: "target", asLead: false, text: `distinct threat #${i}` }]),
        now: Date.now() + i,
      });
      if (i < 8) {
        expect(res.status).toBe("received");
        expect(res.stored).toBe(true);
        expect(res.compactCapped).toBeUndefined();
      } else if (i < 30) {
        expect(res.status).toBe("received");
        expect(res.stored).toBe(true);
        expect(res.compactCapped).toBe(true);
      } else {
        expect(res.id).toBeNull();
        expect(res.status).toBe("not_stored_case_open");
        expect(res.stored).toBe(false);
        expect(res.overflowCounted).toBe(true);
      }
    }
    const evCount = await env.DB.prepare("SELECT COUNT(*) AS n FROM room_report_evidence").first<{ n: number }>();
    const auditCount = await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE subject_kind='room_report'").first<{ n: number }>();
    expect(evCount?.n).toBe(30);
    // 30 stored reports + at most 1 overflow audit row per reporter per group per 10 minutes!
    expect(auditCount?.n).toBe(31);

    // Detail paginates reports and surfaces extraUrgentCount
    const page1 = await getRoomReportDetail(env.DB, { groupId: first.groupId, actorId: rev1, offset: 0, limit: 3, now: Date.now() });
    expect(page1.reports).toHaveLength(3);
    expect(page1.reportsHasNext).toBe(true);
    expect(page1.extraUrgentCount).toBe(2);
  });

  it("B: participant snapshot JOIN uses member_recent_rooms_room covering index with bounded rows_read (NOT 3001 full scan)", async () => {
    const p1 = await env.DB.prepare(
      "EXPLAIN QUERY PLAN INSERT OR IGNORE INTO room_report_group_participants (group_id, member_id) SELECT g.id, mr.member_id FROM room_report_groups g JOIN member_recent_rooms mr ON mr.room_code = g.room_code WHERE g.room_code = 'X' AND g.target_member_id = 'Y' AND g.closed_at IS NULL",
    ).all<{ detail: string }>();
    const planText = p1.results.map((r) => r.detail).join(" | ");
    expect(planText).toContain("member_recent_rooms_room");
    expect(planText).not.toMatch(/\bSCAN\s+mr\b/);

    // Seed 3,000 unrelated rows in member_recent_rooms and verify actual D1 rows_read!
    const inserts = Array.from({ length: 3000 }, (_, i) =>
      env.DB.prepare("INSERT INTO member_recent_rooms(member_id,room_code,joined_at,report_until) VALUES(?,?,1,9e15)")
        .bind(alice, "RM" + (100000 + i)),
    );
    await env.DB.batch(inserts);
    await env.DB.prepare("INSERT INTO room_report_groups(id,room_code,target_member_id,created_at,due_at) VALUES('g1','X','Y',1,1)").run();

    const actual = await env.DB.prepare(
      "SELECT g.id, mr.member_id FROM room_report_groups g JOIN member_recent_rooms mr ON mr.room_code = g.room_code WHERE g.room_code = 'X' AND g.target_member_id = 'Y' AND g.closed_at IS NULL",
    ).all();
    expect(actual.meta.rows_read).toBeLessThanOrEqual(5);
  });

  it("C & D: direct mute/unmute is manager-only + enforces unified recusal; regular reviewer cannot mute another reviewer via case closure either", async () => {
    await recordMemberRoomParticipation(env.DB, { memberId: rev1, roomCode: "ROOMAAA1", now: Date.now() });
    await recordMemberRoomParticipation(env.DB, { memberId: mgr, roomCode: "ROOMAAA1", now: Date.now() });
    const rep = await submitRoomReport(env.DB, {
      roomCode: "ROOMAAA1", reporterId: rev1, targetMemberId: "m_bob", anchorSeq: 2,
      reason: "abuse", operationId: op(), roomBridge: makeBridge(bob), now: Date.now(),
    });
    const bobHandle = (await env.DB.prepare("SELECT handle FROM members WHERE id = ?").bind(bob).first<{ handle: string }>())!.handle;

    // Regular reviewer CANNOT call direct mute at all -> 403 moderation_forbidden
    const rev1Mute = await SELF.fetch(`https://c.test/v1/moderation/members/${bobHandle}/room-mute`, {
      method: "PUT", headers: { ...bearer("rev1"), ...J },
      body: JSON.stringify({ days: null, reason: "bypass", operationId: op() }),
    });
    expect(rev1Mute.status).toBe(403);

    // Even a MANAGER who participated in the open report's room is RECUSED from directly muting bob -> 403 moderation_self_review!
    const mgrRecusedMute = await SELF.fetch(`https://c.test/v1/moderation/members/${bobHandle}/room-mute`, {
      method: "PUT", headers: { ...bearer("mgr"), ...J },
      body: JSON.stringify({ days: 7, reason: "conflict bypass", operationId: op() }),
    });
    expect(mgrRecusedMute.status).toBe(403);
    expect(await mgrRecusedMute.json()).toEqual({ error: "moderation_self_review" });

    // Attack D: regular reviewer CANNOT place a room-mute sanction on another reviewer (rev2) via case closure!
    const staffRep = await submitRoomReport(env.DB, {
      roomCode: "ROOMSTF1", reporterId: alice, targetMemberId: "m_rev2", anchorSeq: 2,
      reason: "abuse", operationId: op(), roomBridge: makeBridge(rev2), now: Date.now(),
    });
    await expect(closeRoomReportGroup(env.DB, {
      groupId: staffRep.groupId, actorId: rev1, result: "upheld", disposition: "room_mute_perm",
      internalNote: "attempted staff mute via close", revision: 1, operationId: op(), now: Date.now(),
    })).rejects.toThrow("moderation_forbidden");
    expect(await env.DB.prepare("SELECT until FROM room_mutes WHERE member_id = ?").bind(rev2).first()).toBeNull();
    // Manager CAN close and sanction rev2 (provided manager is not recused)
    const mgrClose = await closeRoomReportGroup(env.DB, {
      groupId: staffRep.groupId, actorId: mgr, result: "upheld", disposition: "room_mute_7d",
      internalNote: "verified violation by staff member", revision: 1, operationId: op(), now: Date.now(),
    });
    expect(mgrClose.result).toBe("upheld");
    expect(rep.groupId).toBeTruthy();
  });

  it("E & F: zero existence oracles — recused/reported reviewer always gets 404; non-participant/missing/expired room all return 404", async () => {
    const rep = await submitRoomReport(env.DB, {
      roomCode: "ROOMORA1", reporterId: alice, targetMemberId: "m_rev2", anchorSeq: 2,
      reason: "minor", operationId: op(), roomBridge: makeBridge(rev2), now: Date.now(),
    });
    const resSelf = await SELF.fetch(`https://c.test/v1/moderation/room-reports/${rep.groupId}`, { headers: bearer("rev2") });
    const resMissing = await SELF.fetch(`https://c.test/v1/moderation/room-reports/${op()}`, { headers: bearer("rev2") });
    expect(resSelf.status).toBe(404);
    expect(resMissing.status).toBe(404);
    expect(await resSelf.text()).toBe(await resMissing.text());

    // Attack F: ROOM_NOT_FOUND, NOT_PARTICIPANT, TARGET_NOT_FOUND, RETENTION_EXPIRED all return identical 404 room_report_unavailable!
    for (const code of ["ROOM_NOT_FOUND", "NOT_PARTICIPANT", "TARGET_NOT_FOUND", "RETENTION_EXPIRED"] as const) {
      await expect(submitRoomReport(env.DB, {
        roomCode: "ROOMORA2", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
        reason: "abuse", operationId: op(),
        roomBridge: { extractEvidence: async () => ({ ok: false, code }) },
        now: Date.now(),
      })).rejects.toMatchObject({ status: 404, message: "room_report_unavailable" });
    }
  });

  it("G & H: rejects empty evidence, keeps DO lock intact on D1 failure with error metric, and marks truncated long messages", async () => {
    // Empty evidence -> 400 room_report_empty_evidence
    await expect(submitRoomReport(env.DB, {
      roomCode: "ROOMEMP1", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
      reason: "abuse", operationId: op(), roomBridge: makeBridge(bob, []), now: Date.now(),
    })).rejects.toMatchObject({ status: 400, message: "room_report_empty_evidence" });

    // D1 batch failure -> short retry, DO lock NOT released, error metric recorded, 503 thrown!
    let released = 0;
    let batchCalls = 0;
    const failingDb = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === "batch") {
          return async () => {
            batchCalls += 1;
            throw new Error("D1 transient outage");
          };
        }
        const v = Reflect.get(target, prop);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as D1Database;

    await expect(submitRoomReport(failingDb, {
      roomCode: "ROOMD1F1", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
      reason: "abuse", operationId: op(),
      roomBridge: makeBridge(bob, undefined, { lockId: "LOCK-1", onRelease: () => { released += 1; } }),
      now: Date.now(),
    })).rejects.toMatchObject({ status: 503, message: "room_report_storage_failed" });
    expect(batchCalls).toBe(2); // initial attempt + 1 short retry
    expect(released).toBe(0);   // DO lock NOT released!
    const errMetric = await env.DB.prepare("SELECT value FROM ops_metrics WHERE metric='room_reports' AND operation='submit' AND outcome='error'")
      .first<{ value: number }>();
    expect(errMetric?.value).toBeGreaterThanOrEqual(1);

    // Attack H: long message (>2000 chars) sets truncated: true explicitly
    const longRep = await submitRoomReport(env.DB, {
      roomCode: "ROMLONG1", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
      reason: "abuse", operationId: op(),
      roomBridge: makeBridge(bob, [{ seq: 2, at: 2, speakerRole: "target", asLead: false, text: "x".repeat(2000) + "ABUSE" }]),
      now: Date.now(),
    });
    const ev = await env.DB.prepare("SELECT messages_json FROM room_report_evidence WHERE report_id = ?").bind(longRep.id).first<{ messages_json: string }>();
    const parsed = JSON.parse(ev!.messages_json) as { messages: Array<{ truncated?: boolean }> };
    expect(parsed.messages[0].truncated).toBe(true);
  });

  it("I & J: deleted target stays in queue & purges cleanly; late-joining reviewer stays durably recused after recent-rooms expiry", async () => {
    const gone = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO members(id, handle, created_at) VALUES (?, 'zzgone1', 1)").bind(gone).run();
    const repGone = await submitRoomReport(env.DB, {
      roomCode: "ROOMDEL1", reporterId: alice, targetMemberId: "m_gone", anchorSeq: 2,
      reason: "minor", operationId: op(), roomBridge: makeBridge(gone), now: Date.now(),
    });
    const q1 = (await listRoomReportQueue(env.DB, rev1, { tab: "open", now: Date.now() })).items;
    expect(q1.map((x) => x.id)).toContain(repGone.groupId);

    // Delete target account -> case MUST remain in queue and close/purge cleanly!
    await purgeMemberMultiplayerData(env.DB, gone);
    await env.DB.prepare("DELETE FROM members WHERE id = ?").bind(gone).run();
    const q2 = (await listRoomReportQueue(env.DB, rev1, { tab: "open", now: Date.now() })).items;
    expect(q2.map((x) => x.id)).toContain(repGone.groupId);
    const closedGone = await closeRoomReportGroup(env.DB, {
      groupId: repGone.groupId, actorId: rev1, result: "upheld", disposition: "none",
      internalNote: "target account already deleted", revision: 1, operationId: op(), now: Date.now(),
    });
    expect(closedGone.evidencePurged).toBe(true);

    // Attack J: reviewer joins room AFTER report was filed -> recent_rooms expires 25h later -> reviewer STILL gets 404!
    const now = Date.now();
    const repLate = await submitRoomReport(env.DB, {
      roomCode: "ROOMLAT1", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
      reason: "abuse", operationId: op(), roomBridge: makeBridge(bob), now,
    });
    await recordMemberRoomParticipation(env.DB, { memberId: rev1, roomCode: "ROOMLAT1", now, endedAt: now + 1000 });
    expect((await SELF.fetch(`https://c.test/v1/moderation/room-reports/${repLate.groupId}`, { headers: bearer("rev1") })).status).toBe(404);
    await purgeExpiredRoomReportData(env.DB, now + 25 * 3_600_000);
    expect((await SELF.fetch(`https://c.test/v1/moderation/room-reports/${repLate.groupId}`, { headers: bearer("rev1") })).status).toBe(404);
  });

  it("K: compare-and-swap prevents stale unmute from wiping a concurrently upgraded permanent mute", async () => {
    const now = Date.now();
    const mgr2 = await makeReviewer(72009);
    await env.DB.prepare("UPDATE reviewers SET role = 'manager' WHERE member_id = ?").bind(mgr2).run();
    await setRoomMute(env.DB, { memberId: bob, days: 7, reason: "initial 7d", actorId: mgr, operationId: op(), now });

    let raced = false;
    const racingDb = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === "batch") {
          return async (stmts: D1PreparedStatement[]) => {
            if (!raced) {
              raced = true;
              await setRoomMute(env.DB, { memberId: bob, days: null, reason: "upgraded perm", actorId: mgr2, operationId: op(), now: now + 500 });
            }
            return target.batch(stmts);
          };
        }
        const v = Reflect.get(target, prop);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as D1Database;

    await expect(clearRoomMute(racingDb, {
      memberId: bob, reason: "stale unmute", actorId: mgr, operationId: op(), now: now + 600,
    })).rejects.toMatchObject({ status: 409, message: "moderation_conflict" });

    // Permanent mute remains intact!
    const remaining = await env.DB.prepare("SELECT until FROM room_mutes WHERE member_id = ?").bind(bob).first<{ until: number | null }>();
    expect(remaining).toEqual({ until: null });
  });

  it("L: minor-first cannot bypass normal limits, closure clears report notes + writes structured audit reason, and dismissed same evidence does not reopen or re-alert", async () => {
    let normalAccepted = 0;
    const baseNow = Date.now();
    for (let i = 0; i < 6; i++) {
      await submitRoomReport(env.DB, {
        roomCode: `ROOMQQ${10 + i}`, reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
        reason: "minor", operationId: op(), roomBridge: makeBridge(bob), now: baseNow,
      });
      try {
        await submitRoomReport(env.DB, {
          roomCode: `ROOMQQ${10 + i}`, reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
          reason: "abuse", note: "quoted secret chat line", operationId: op(), roomBridge: makeBridge(bob), now: baseNow,
        });
        normalAccepted += 1;
      } catch {
        // Expected 429 after 10-minute short window (3)!
      }
    }
    expect(normalAccepted).toBe(3);

    const g = await env.DB.prepare("SELECT id, room_code, revision FROM room_report_groups WHERE room_code = 'ROOMQQ10'").first<{
      id: string; room_code: string; revision: number;
    }>();
    const alertsBefore = (await env.DB.prepare("SELECT COUNT(*) AS n FROM room_report_alerts").first<{ n: number }>())!.n;

    await closeRoomReportGroup(env.DB, {
      groupId: g!.id, actorId: rev1, result: "dismissed", disposition: "none",
      internalNote: "Reviewed context; no violation.", revision: g!.revision, operationId: op(), now: baseNow + 1000,
    });

    // Note is cleared on closure AND audit_log stores structured code only (no free-text internalNote)
    const noteRow = await env.DB.prepare("SELECT note FROM room_reports WHERE group_id = ? AND reason = 'abuse'")
      .bind(g!.id).first<{ note: string }>();
    expect(noteRow?.note).toBe("");
    const closedAudit = await env.DB.prepare("SELECT reason FROM audit_log WHERE subject_kind='room_report' AND subject_id=? AND action='closed'")
      .bind(g!.id).first<{ reason: string }>();
    expect(closedAudit?.reason).toBe("dismissed:none");

    // Re-submitting exact same dismissed evidence does NOT open a new group or queue a new alert!
    const again = await submitRoomReport(env.DB, {
      roomCode: g!.room_code, reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
      reason: "minor", operationId: op(), roomBridge: makeBridge(bob), now: baseNow + 2000,
    });
    expect(again.deduplicated).toBe(true);
    expect(again.groupId).toBe(g!.id);
    const alertsAfter = (await env.DB.prepare("SELECT COUNT(*) AS n FROM room_report_alerts").first<{ n: number }>())!.n;
    expect(alertsAfter).toBe(alertsBefore);

    // Submitting genuinely NEW evidence DOES open a new group!
    const fresh = await submitRoomReport(env.DB, {
      roomCode: g!.room_code, reporterId: alice, targetMemberId: "m_bob", anchorSeq: 5,
      reason: "minor", operationId: op(),
      roomBridge: makeBridge(bob, [{ seq: 5, at: 5, speakerRole: "target", asLead: false, text: "brand new violation" }]),
      now: baseNow + 3000,
    });
    expect(fresh.deduplicated).toBeUndefined();
    expect(fresh.groupId).not.toBe(g!.id);
  });

  it("M: room block never exposes target handle (unblock via opaque blockId), and multiplayer player endpoints are gated OFF by default while moderation stays open", async () => {
    // 1. Default rooms feature gate is OFF -> player block/report/recent-rooms routes return 404!
    expect((await SELF.fetch("https://c.test/v1/me/blocks", { headers: bearer("alice") })).status).toBe(404);
    expect((await SELF.fetch("https://c.test/v1/me/room-reports", { headers: bearer("alice") })).status).toBe(404);
    expect((await SELF.fetch("https://c.test/v1/me/recent-rooms", { headers: bearer("alice") })).status).toBe(404);
    expect((await SELF.fetch("https://c.test/v1/rooms/ROOMAAA1/reports", {
      method: "POST", headers: { ...bearer("alice"), ...J },
      body: JSON.stringify({ targetMemberId: "m_bob", reason: "minor", operationId: op() }),
    })).status).toBe(404);
    // Staff moderation queue stays open even while player feature gate is OFF!
    expect((await SELF.fetch("https://c.test/v1/moderation/room-reports?tab=open", { headers: bearer("rev1") })).status).toBe(200);

    // 2. Enable rooms gate -> room block NEVER exposes bob's handle; list shows nickname/avatar/cardName only; unblock via blockId works!
    await roomsGate("on");
    const br = { resolveMemberAccount: async () => bob, setMutes: async () => {} };
    const blocked = await blockRoomMember(env.DB, {
      blockerMemberId: alice, roomCode: "ROOMAAA1", targetMemberId: "m_x",
      nickname: "WolfPlayer", avatar: "https://cdn.test/a.png", cardName: "狼人殺",
      now: 1, roomBridge: br,
    });
    expect(blocked.blocked).toBe(true);
    expect(blocked.handle).toBeUndefined();
    expect(blocked.blockId).toBeTruthy();

    const list = await listBlocks(env.DB, alice);
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      id: blocked.blockId,
      source: "room",
      handle: null,
      displayName: "WolfPlayer",
      avatarUrl: "https://cdn.test/a.png",
      cardName: "狼人殺",
    });

    // Unblock via opaque blockId route without ever knowing bob's handle!
    const unblocked = await unblockMemberById(env.DB, { blockerMemberId: alice, blockId: blocked.blockId });
    expect(unblocked.blocked).toBe(false);
    expect(unblocked.handle).toBeUndefined();
    expect((await listBlocks(env.DB, alice)).items).toHaveLength(0);
  });

  it("R2-1: dismissed low-severity report by another reporter NEVER swallows victim's urgent minor report or leaks other's report ID", async () => {
    const carol = await makeMember(71009);
    const msgs = [
      { seq: 2, at: 2, speakerRole: "target" as const, asLead: false, text: "grooming text" },
      { seq: 3, at: 3, speakerRole: "target" as const, asLead: false, text: "more text" },
    ];
    // Friend files benign 'spam' report and it gets dismissed
    const friendRep = await submitRoomReport(env.DB, {
      roomCode: "ROOMSWL1", reporterId: carol, targetMemberId: "m_bob", anchorSeq: null,
      reason: "spam", operationId: op(), roomBridge: makeBridge(bob, msgs), now: Date.now(),
    });
    await closeRoomReportGroup(env.DB, {
      groupId: friendRep.groupId, actorId: rev1, result: "dismissed", disposition: "none",
      internalNote: "not spam", revision: 1, operationId: op(), now: Date.now() + 100,
    });

    // Victim reports EXACT SAME segment as 'minor' -> MUST open a brand-new open case & queue Discord alert!
    const victimRep = await submitRoomReport(env.DB, {
      roomCode: "ROOMSWL1", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
      reason: "minor", note: "urgent", operationId: op(), roomBridge: makeBridge(bob, msgs), now: Date.now() + 200,
    });
    expect(victimRep.deduplicated).toBeUndefined();
    expect(victimRep.stored).toBe(true);
    expect(victimRep.id).not.toBe(friendRep.id);
    expect(victimRep.groupId).not.toBe(friendRep.groupId);
    const openGroups = await env.DB.prepare("SELECT COUNT(*) AS n FROM room_report_groups WHERE closed_at IS NULL").first<{ n: number }>();
    const alerts = await env.DB.prepare("SELECT COUNT(*) AS n FROM room_report_alerts WHERE group_id = ?").bind(victimRep.groupId).first<{ n: number }>();
    expect(openGroups?.n).toBe(1);
    expect(alerts?.n).toBe(1);

    // Same reporter escalating their OWN dismissed 'spam' to 'minor' ALSO opens a new case!
    const selfEsc = await submitRoomReport(env.DB, {
      roomCode: "ROOMSWL2", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
      reason: "spam", operationId: op(), roomBridge: makeBridge(bob, msgs), now: Date.now() + 300,
    });
    await closeRoomReportGroup(env.DB, {
      groupId: selfEsc.groupId, actorId: rev1, result: "dismissed", disposition: "none",
      internalNote: "not spam", revision: 1, operationId: op(), now: Date.now() + 400,
    });
    const escalated = await submitRoomReport(env.DB, {
      roomCode: "ROOMSWL2", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
      reason: "minor", operationId: op(), roomBridge: makeBridge(bob, msgs), now: Date.now() + 500,
    });
    expect(escalated.deduplicated).toBeUndefined();
    expect(escalated.groupId).not.toBe(selfEsc.groupId);
  });

  it("R2-2: 9th..30th urgent snippets store compact <=8KB; 31st returns not_stored_case_open idempotently without bumping revision (cannot block close), caps audit to 1/10m, and opens new group on concurrent close race", async () => {
    let groupId = "";
    for (let i = 0; i < 30; i++) {
      const r = await submitRoomReport(env.DB, {
        roomCode: "ROOMCAP2", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
        reason: "minor", operationId: op(),
        roomBridge: makeBridge(bob, [
          { seq: 1, at: 1, speakerRole: "reporter", asLead: false, text: "a".repeat(1800) },
          { seq: 2, at: 2 + i, speakerRole: "target", asLead: false, text: `SEVERE-${i}-` + "b".repeat(1200) },
          { seq: 3, at: 3, speakerRole: "other_1", asLead: false, text: "c".repeat(1800) },
        ]),
        now: Date.now() + i,
      });
      groupId = r.groupId;
      expect(r.status).toBe("received");
      expect(r.stored).toBe(true);
      if (i >= 8) {
        expect(r.compactCapped).toBe(true);
        const ev = await env.DB.prepare("SELECT messages_json FROM room_report_evidence WHERE report_id = ?").bind(r.id).first<{ messages_json: string }>();
        expect(new TextEncoder().encode(ev!.messages_json).byteLength).toBeLessThanOrEqual(8192);
        expect(ev!.messages_json).toContain(`SEVERE-${i}-`);
      }
    }

    // 31st distinct urgent snapshot: NEVER claims "received", does NOT bump revision (so spam cannot block reviewer close!), idempotent on same operationId!
    const revBefore = (await env.DB.prepare("SELECT revision FROM room_report_groups WHERE id = ?").bind(groupId).first<{ revision: number }>())!.revision;
    const overflowOp = op();
    const o1 = await submitRoomReport(env.DB, {
      roomCode: "ROOMCAP2", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
      reason: "minor", operationId: overflowOp,
      roomBridge: makeBridge(bob, [{ seq: 2, at: 99, speakerRole: "target", asLead: false, text: "OVERFLOW-31" }]),
      now: Date.now() + 50,
    });
    expect(o1).toMatchObject({ id: null, groupId, status: "not_stored_case_open", stored: false, overflowCounted: true });
    const revAfter = (await env.DB.prepare("SELECT revision, extra_urgent_count FROM room_report_groups WHERE id = ?").bind(groupId).first<{ revision: number; extra_urgent_count: number }>())!;
    expect(revAfter.revision).toBe(revBefore);
    expect(revAfter.extra_urgent_count).toBe(1);

    // Same operationId retry MUST replay WITHOUT incrementing extra_urgent_count!
    const o2 = await submitRoomReport(env.DB, {
      roomCode: "ROOMCAP2", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
      reason: "minor", operationId: overflowOp,
      roomBridge: makeBridge(bob, [{ seq: 2, at: 99, speakerRole: "target", asLead: false, text: "OVERFLOW-31" }]),
      now: Date.now() + 51,
    });
    expect(o2).toMatchObject({ id: null, groupId, status: "not_stored_case_open", stored: false, replay: true });
    const revRetry = (await env.DB.prepare("SELECT revision, extra_urgent_count FROM room_report_groups WHERE id = ?").bind(groupId).first<{ revision: number; extra_urgent_count: number }>())!;
    expect(revRetry.extra_urgent_count).toBe(1);
    expect(revRetry.revision).toBe(revBefore);

    // 40 more overflow calls in the same 10-minute window add ZERO extra audit_log rows and STILL keep revision unchanged!
    const auditBefore = (await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log").first<{ n: number }>())!.n;
    for (let k = 0; k < 40; k++) {
      await submitRoomReport(env.DB, {
        roomCode: "ROOMCAP2", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
        reason: "minor", operationId: op(),
        roomBridge: makeBridge(bob, [{ seq: 2, at: 100 + k, speakerRole: "target", asLead: false, text: "OVERFLOW-SPAM-" + k }]),
        now: Date.now() + 52 + k,
      });
    }
    const auditAfter = (await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log").first<{ n: number }>())!.n;
    expect(auditAfter - auditBefore).toBe(0);
    const revAfterSpam = (await env.DB.prepare("SELECT revision FROM room_report_groups WHERE id = ?").bind(groupId).first<{ revision: number }>())!.revision;
    expect(revAfterSpam).toBe(revBefore);

    // Concurrent close right before overflow batch runs -> falls through and opens a BRAND NEW group storing the evidence!
    let racedClose = false;
    const racingDb = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === "batch") {
          return async (stmts: D1PreparedStatement[]) => {
            if (!racedClose) {
              racedClose = true;
              const cur = (await env.DB.prepare("SELECT revision FROM room_report_groups WHERE id = ?").bind(groupId).first<{ revision: number }>())!.revision;
              await closeRoomReportGroup(env.DB, {
                groupId, actorId: rev1, result: "dismissed", disposition: "none",
                internalNote: "concurrent close", revision: cur, operationId: op(), now: Date.now() + 60,
              });
            }
            return target.batch(stmts);
          };
        }
        const v = Reflect.get(target, prop);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as D1Database;

    const afterRace = await submitRoomReport(racingDb, {
      roomCode: "ROOMCAP2", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
      reason: "minor", operationId: op(),
      roomBridge: makeBridge(bob, [{ seq: 2, at: 100, speakerRole: "target", asLead: false, text: "SEVERE-AFTER-RACE" }]),
      now: Date.now() + 61,
    });
    expect(racedClose).toBe(true);
    expect(afterRace.status).toBe("received");
    expect(afterRace.stored).toBe(true);
    expect(afterRace.groupId).not.toBe(groupId);
    const savedRace = await env.DB.prepare("SELECT messages_json FROM room_report_evidence WHERE report_id = ?").bind(afterRace.id).first<{ messages_json: string }>();
    expect(savedRace?.messages_json).toContain("SEVERE-AFTER-RACE");
  });

  it("R2-3 & R2-4: overdue SLA alert fires immediately past due_at, and unreviewable open case (all reviewers recused) emits alert", async () => {
    const now = Date.now();
    const rep = await submitRoomReport(env.DB, {
      roomCode: "ROOMALR1", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
      reason: "minor", operationId: op(), roomBridge: makeBridge(bob), now,
    });
    // All 3 reviewers (rev1, rev2, mgr) participated in ROOMALR1 -> all recused!
    for (const r of [rev1, rev2, mgr]) {
      await recordMemberRoomParticipation(env.DB, { memberId: r, roomCode: "ROOMALR1", now, endedAt: now });
    }

    // 1 day later (>12h minor SLA, well before 28d expiry): BOTH overdueOpenAlerts AND unreviewableOpenAlerts fire!
    const sweep = await purgeExpiredRoomReportData(env.DB, now + 86_400_000);
    expect(sweep.overdueOpenAlerts).toBe(1);
    expect(sweep.unreviewableOpenAlerts).toBe(1);
    expect(sweep.evidencePurged).toBe(0);
    expect((await listRoomReportQueue(env.DB, rev1, { tab: "open", now })).items).toHaveLength(0);
    expect((await listRoomReportQueue(env.DB, rev2, { tab: "open", now })).items).toHaveLength(0);
    expect((await listRoomReportQueue(env.DB, mgr, { tab: "open", now })).items).toHaveLength(0);

    const metrics = await opsMetrics(env.DB);
    expect(metrics).toContain('hearthroom_room_reports_total{operation="overdue_open",outcome="alerted"} 1');
    expect(metrics).toContain('hearthroom_room_reports_total{operation="unreviewable_open",outcome="alerted"} 1');
    expect(rep.groupId).toBeTruthy();
  });

  it("R2-5: manager direct-mute recusal persists after case dismissal & across recent shared rooms; clearRoomMute has zero probing oracle", async () => {
    const carol = await makeMember(71009);
    const now = Date.now();
    await recordMemberRoomParticipation(env.DB, { memberId: mgr, roomCode: "ROOMMGR1", now });
    const rep = await submitRoomReport(env.DB, {
      roomCode: "ROOMMGR1", reporterId: mgr, targetMemberId: "m_bob", anchorSeq: 2,
      reason: "abuse", operationId: op(), roomBridge: makeBridge(bob), now,
    });

    // Probing unmute on reported-but-unmuted bob vs untouched carol MUST return identical `{ muted: false }`!
    const probeReported = await clearRoomMute(env.DB, { memberId: bob, reason: "probe", actorId: mgr, operationId: op(), now: now + 1 });
    const probeUntouched = await clearRoomMute(env.DB, { memberId: carol, reason: "probe", actorId: mgr, operationId: op(), now: now + 2 });
    expect(probeReported).toEqual({ muted: false });
    expect(probeUntouched).toEqual({ muted: false });

    // Dismiss the case -> manager is STILL recused from directly muting bob!
    await closeRoomReportGroup(env.DB, {
      groupId: rep.groupId, actorId: rev1, result: "dismissed", disposition: "none",
      internalNote: "dismissed", revision: 1, operationId: op(), now: now + 3,
    });
    await expect(setRoomMute(env.DB, {
      memberId: bob, days: null, reason: "retaliation", actorId: mgr, operationId: op(), now: now + 4,
    })).rejects.toMatchObject({ status: 403, message: "moderation_self_review" });

    // Shared recent room (even with NO report at all) ALSO recuses manager from directly muting carol!
    await recordMemberRoomParticipation(env.DB, { memberId: mgr, roomCode: "ROOMSHR1", now: now + 5 });
    await recordMemberRoomParticipation(env.DB, { memberId: carol, roomCode: "ROOMSHR1", now: now + 5 });
    await expect(setRoomMute(env.DB, {
      memberId: carol, days: 7, reason: "shared room", actorId: mgr, operationId: op(), now: now + 6,
    })).rejects.toMatchObject({ status: 403, message: "moderation_self_review" });
  });

  it("R2-6: failed D1 writes do NOT consume 10m rate limit, and replaceReportId shares retry + lock retention + error metric", async () => {
    let rel = 0;
    const br = makeBridge(bob, undefined, { lockId: "LOCK-R2", onRelease: () => { rel += 1; } });
    const failingDb = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === "batch") return async () => { throw new Error("D1 down"); };
        const v = Reflect.get(target, prop);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as D1Database;

    const retryOp = op();
    for (let i = 0; i < 3; i++) {
      await expect(submitRoomReport(failingDb, {
        roomCode: "ROOMRL01", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
        reason: "abuse", operationId: retryOp, roomBridge: br, now: Date.now(),
      })).rejects.toMatchObject({ status: 503, message: "room_report_storage_failed" });
    }
    expect(rel).toBe(0);

    // D1 recovers -> 4th attempt MUST succeed (NOT 429 rate-limited!) and release lock!
    const recovered = await submitRoomReport(env.DB, {
      roomCode: "ROOMRL01", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
      reason: "abuse", operationId: retryOp, roomBridge: br, now: Date.now(),
    });
    expect(recovered.status).toBe("received");
    expect(recovered.stored).toBe(true);
    expect(rel).toBe(1);

    // replaceReportId failure shares exact same 1-short-retry, keeps DO lock, logs replace error metric, and doesn't burn replace quota!
    let replaceCalls = 0;
    let replaceRel = 0;
    const replaceFailingDb = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === "batch") return async () => { replaceCalls += 1; throw new Error("D1 down"); };
        const v = Reflect.get(target, prop);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as D1Database;
    await expect(submitRoomReport(replaceFailingDb, {
      roomCode: "ROOMRL01", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
      reason: "abuse", replaceReportId: recovered.id, operationId: op(),
      roomBridge: makeBridge(bob, [{ seq: 2, at: 9, speakerRole: "target", asLead: false, text: "replacement" }], {
        lockId: "LOCK-REP", onRelease: () => { replaceRel += 1; },
      }),
      now: Date.now(),
    })).rejects.toMatchObject({ status: 503, message: "room_report_storage_failed" });
    expect(replaceCalls).toBe(2);
    expect(replaceRel).toBe(0);
    const repErr = await env.DB.prepare("SELECT value FROM ops_metrics WHERE metric='room_reports' AND operation='replace' AND outcome='error'")
      .first<{ value: number }>();
    expect(repErr?.value).toBeGreaterThanOrEqual(1);
  });

  it("R2-small & R3-3: profile and room blocks are stored & unblocked independently without cross-surface handle leak; no-target evidence rejected; post-closure replay returns 200", async () => {
    // Round 3 #3: Profile block + room block store independent rows, both show in listBlocks,
    // each unblocks independently, and neither ever leaks the target's handle across surfaces!
    const bobHandle = (await env.DB.prepare("SELECT handle FROM members WHERE id = ?").bind(bob).first<{ handle: string }>())!.handle;
    const br = { resolveMemberAccount: async () => bob, setMutes: async () => {} };
    const prof1 = await blockMemberByHandle(env.DB, { blockerMemberId: alice, handle: bobHandle, now: 1 });
    expect(prof1.blockId).toBeUndefined();
    const room1 = await blockRoomMember(env.DB, {
      blockerMemberId: alice, roomCode: "ROOMBLK1", targetMemberId: "m_x", nickname: "Masked", now: 2, roomBridge: br,
    });
    expect(room1.alreadyBlocked).toBe(false);
    expect(room1.handle).toBeUndefined();
    const listBoth = await listBlocks(env.DB, alice);
    expect(listBoth.total).toBe(2);
    const roomRow = listBoth.items.find((i) => i.id === room1.blockId);
    expect(roomRow).toMatchObject({ id: room1.blockId, source: "room", handle: null, displayName: "Masked" });

    // Unblocking the room block removes ONLY the room row; profile block remains active until unblocked separately!
    await unblockMemberById(env.DB, { blockerMemberId: alice, blockId: room1.blockId });
    const listAfterRoomUnblock = await listBlocks(env.DB, alice);
    expect(listAfterRoomUnblock.total).toBe(1);
    expect(listAfterRoomUnblock.items[0].source).toBe("profile");

    // Reverse direction: room block first, then profile block -> profile returns NO blockId and alreadyBlocked: false!
    await env.DB.prepare("DELETE FROM member_blocks WHERE blocker_member_id = ?").bind(alice).run();
    const room2 = await blockRoomMember(env.DB, {
      blockerMemberId: alice, roomCode: "ROOMBLK1", targetMemberId: "m_x", nickname: "Masked", now: 3, roomBridge: br,
    });
    const profProbe = await blockMemberByHandle(env.DB, { blockerMemberId: alice, handle: bobHandle, now: 4 });
    expect(profProbe.blockId).toBeUndefined();
    expect(profProbe.alreadyBlocked).toBe(false);
    expect((await listBlocks(env.DB, alice)).total).toBe(2);
    expect(profProbe.blockId).not.toBe(room2.blockId);

    // Small 2: Evidence with ZERO non-AI target messages is rejected (400 room_report_no_target_message)
    await expect(submitRoomReport(env.DB, {
      roomCode: "ROOMNOTG", reporterId: alice, targetMemberId: "m_bob", anchorSeq: null,
      reason: "minor", operationId: op(),
      roomBridge: makeBridge(bob, [
        { seq: 1, at: 1, speakerRole: "reporter", asLead: false, text: "only me" },
        { seq: 2, at: 2, speakerRole: "ai", asLead: false, fromAi: true, text: "only ai" },
      ]),
      now: Date.now(),
    })).rejects.toMatchObject({ status: 400, message: "room_report_no_target_message" });

    // Small 3: Post-closure operationId replay (where note was purged to '') returns original result (NOT 409!)
    const replayOp = op();
    const orig = await submitRoomReport(env.DB, {
      roomCode: "ROOMRPL1", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
      reason: "abuse", note: "pasted quote", operationId: replayOp, roomBridge: makeBridge(bob), now: Date.now(),
    });
    await closeRoomReportGroup(env.DB, {
      groupId: orig.groupId, actorId: rev1, result: "dismissed", disposition: "none",
      internalNote: "cleared", revision: 1, operationId: op(), now: Date.now() + 100,
    });
    const replayed = await submitRoomReport(env.DB, {
      roomCode: "ROOMRPL1", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
      reason: "abuse", note: "pasted quote", operationId: replayOp, roomBridge: makeBridge(bob), now: Date.now() + 200,
    });
    expect(replayed).toMatchObject({ id: orig.id, groupId: orig.groupId, status: "received", stored: true, replay: true });
  });

  it("R3-1, R3-4 & R3-5: compact dedup hashes ONLY actually-stored messages (cropped message not swallowed), compact preserves full 2000-char CJK anchored message, and test-account cases never trigger overdue alerts", async () => {
    const bigMsgs = Array.from({ length: 30 }, (_, i) => ({
      seq: i + 1,
      at: i + 1,
      speakerRole: "target" as const,
      asLead: false,
      text: (i === 1 ? "SEVERE-A" : i === 28 ? "SEVERE-B" : "m" + i) + "中".repeat(200),
    }));
    // Fill 8 full urgent snapshots first
    for (let i = 0; i < 8; i++) {
      await submitRoomReport(env.DB, {
        roomCode: "ROOMR301", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
        reason: "minor", operationId: op(),
        roomBridge: makeBridge(bob, [{ seq: 2, at: 2 + i, speakerRole: "target", asLead: false, text: "mild-" + i }]),
        now: Date.now() + i,
      });
    }
    // 9th compact anchored at seq 2 (stores SEVERE-A, crops SEVERE-B)
    const c1 = await submitRoomReport(env.DB, {
      roomCode: "ROOMR301", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
      reason: "minor", operationId: op(), roomBridge: makeBridge(bob, bigMsgs), now: Date.now() + 10,
    });
    expect(c1.compactCapped).toBe(true);
    // 10th compact on SAME bigMsgs anchored at seq 29 (SEVERE-B) MUST NOT be deduplicated!
    const c2 = await submitRoomReport(env.DB, {
      roomCode: "ROOMR301", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 29,
      reason: "minor", operationId: op(), roomBridge: makeBridge(bob, bigMsgs), now: Date.now() + 11,
    });
    expect(c2.deduplicated).toBeUndefined();
    expect(c2.stored).toBe(true);
    expect(c2.id).not.toBe(c1.id);
    const hasA = (await env.DB.prepare("SELECT COUNT(*) AS n FROM room_report_evidence WHERE messages_json LIKE '%SEVERE-A%'").first<{ n: number }>())!.n;
    const hasB = (await env.DB.prepare("SELECT COUNT(*) AS n FROM room_report_evidence WHERE messages_json LIKE '%SEVERE-B%'").first<{ n: number }>())!.n;
    expect(hasA).toBe(1);
    expect(hasB).toBe(1);

    // Repeating seq 29 AGAIN DOES deduplicate cleanly against c2!
    const c2Dup = await submitRoomReport(env.DB, {
      roomCode: "ROOMR301", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 29,
      reason: "minor", operationId: op(), roomBridge: makeBridge(bob, bigMsgs), now: Date.now() + 12,
    });
    expect(c2Dup.deduplicated).toBe(true);
    expect(c2Dup.id).toBe(c2.id);

    // R3-4: 1,998-char Chinese anchored message (~6.2 KB UTF-8) in compact mode is NOT truncated!
    const longAnchored = await submitRoomReport(env.DB, {
      roomCode: "ROOMR301", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
      reason: "minor", operationId: op(),
      roomBridge: makeBridge(bob, [{ seq: 2, at: 2, speakerRole: "target", asLead: false, text: "字".repeat(1990) + "TAILWORD" }]),
      now: Date.now() + 13,
    });
    expect(longAnchored.stored).toBe(true);
    const longEv = await env.DB.prepare("SELECT messages_json FROM room_report_evidence WHERE report_id = ?").bind(longAnchored.id).first<{ messages_json: string }>();
    expect(longEv?.messages_json).toContain("TAILWORD");
    expect(longEv?.messages_json).not.toContain('"truncated":true');

    // R3-5: Test-account overdue cases NEVER trigger production overdueOpenAlerts or expiringOpenAlerts!
    await env.DB.prepare("UPDATE room_report_groups SET closed_at = 1 WHERE closed_at IS NULL").run();
    const qa1 = "qa-r3-1";
    const qa2 = "qa-r3-2";
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO members(id, handle, created_at, account_class, test_generation) VALUES (?, 'qar3a', 1, 'test', 1)").bind(qa1),
      env.DB.prepare("INSERT INTO members(id, handle, created_at, account_class, test_generation) VALUES (?, 'qar3b', 1, 'test', 1)").bind(qa2),
    ]);
    await submitRoomReport(env.DB, {
      roomCode: "ROOMQA99", reporterId: qa1, targetMemberId: "m_qa2", anchorSeq: 2,
      reason: "minor", operationId: op(), roomBridge: makeBridge(qa2), now,
    });
    const qaSweep = await purgeExpiredRoomReportData(env.DB, now + 29 * 86_400_000);
    expect(qaSweep.overdueOpenAlerts).toBe(0);
    expect(qaSweep.expiringOpenAlerts).toBe(0);
    expect(qaSweep.unreviewableOpenAlerts).toBe(0);
  });

  it("R2-explain: all new & updated Round 2 D1 queries use indexed SEARCH with bounded rows_read", async () => {
    const plans: Array<[string, string, unknown[]]> = [
      [
        "closedHashSameReporter",
        "EXPLAIN QUERY PLAN SELECT id, group_id, reason, created_at FROM room_reports WHERE room_code = ? AND target_member_id = ? AND reporter_member_id = ? AND evidence_hash = ? AND closed_at IS NOT NULL AND (? = 0 OR reason = 'minor') LIMIT 1",
        ["ROOM1", "m_t", "m_r", "deadbeef", 1],
      ],
      [
        "overdueOpenAlerts",
        "EXPLAIN QUERY PLAN SELECT COUNT(*) AS n FROM room_report_groups WHERE closed_at IS NULL AND due_at <= ?",
        [Date.now()],
      ],
      [
        "unreviewableOpenAlerts",
        "EXPLAIN QUERY PLAN SELECT COUNT(*) AS n FROM room_report_groups g WHERE g.closed_at IS NULL AND g.target_account_class = 'normal' AND NOT EXISTS (SELECT 1 FROM reviewers rv JOIN members rm ON rm.id = rv.member_id WHERE rv.revoked_at IS NULL AND rm.account_class = g.target_account_class AND rv.member_id <> g.target_member_id AND NOT EXISTS (SELECT 1 FROM room_report_group_participants gp WHERE gp.group_id = g.id AND gp.member_id = rv.member_id) AND NOT EXISTS (SELECT 1 FROM member_recent_rooms mr WHERE mr.member_id = rv.member_id AND mr.room_code = g.room_code))",
        [],
      ],
      [
        "managerRecusalClosedAndOpen",
        "EXPLAIN QUERY PLAN SELECT 1 FROM room_report_groups g WHERE g.target_member_id = ?1 AND EXISTS (SELECT 1 FROM room_report_group_participants gp WHERE gp.group_id = g.id AND gp.member_id = ?2) LIMIT 1",
        ["m_t", "m_a"],
      ],
      [
        "managerRecusalReverse",
        "EXPLAIN QUERY PLAN SELECT 1 FROM room_report_groups g WHERE g.target_member_id = ?2 AND EXISTS (SELECT 1 FROM room_reports r WHERE r.group_id = g.id AND r.reporter_member_id = ?1) LIMIT 1",
        ["m_t", "m_a"],
      ],
      [
        "managerRecusalSharedRecentRoom",
        "EXPLAIN QUERY PLAN SELECT 1 FROM member_recent_rooms a JOIN member_recent_rooms b ON b.room_code = a.room_code WHERE a.member_id = ?2 AND b.member_id = ?1 LIMIT 1",
        ["m_t", "m_a"],
      ],
    ];

    for (const [name, sql, binds] of plans) {
      const { results } = await env.DB.prepare(sql).bind(...binds).all<{ detail: string }>();
      const plan = results.map((r) => r.detail).join(" | ");
      expect(plan, `${name}: ${plan}`).toContain("INDEX");
      expect(plan, `${name}: ${plan}`).not.toContain("TEMP B-TREE");
      expect(plan, `${name}: ${plan}`).not.toMatch(/\bSCAN\s+(room_reports|member_recent_rooms)\b/);
    }

    // Actual rows_read verification on 500 seeded member_recent_rooms rows for shared-room recusal check:
    await env.DB.batch(
      Array.from({ length: 500 }, (_, i) =>
        env.DB.prepare("INSERT INTO member_recent_rooms(member_id,room_code,joined_at,report_until) VALUES(?,?,1,9e15)")
          .bind(alice, "RSH" + (100000 + i)),
      ),
    );
    const sharedRes = await env.DB.prepare(
      "SELECT 1 FROM member_recent_rooms a JOIN member_recent_rooms b ON b.room_code = a.room_code WHERE a.member_id = ?2 AND b.member_id = ?1 LIMIT 1",
    ).bind(bob, mgr).all();
    expect(sharedRes.meta.rows_read).toBeLessThanOrEqual(5);
  });
});
