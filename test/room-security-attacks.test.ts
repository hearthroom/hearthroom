import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  blockRoomMember,
  listBlocks,
  purgeMemberMultiplayerData,
  unblockMemberById,
} from "../src/member-blocks";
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

    // 20 distinct urgent dialogues: caps stored DB rows at 8 (default roomReportEvidenceLimit),
    // accepts remaining 12 as overflowCounted without creating extra evidence/audit rows!
    for (let i = 1; i < 20; i++) {
      const res = await submitRoomReport(env.DB, {
        roomCode: "ROOMAAA1", reporterId: alice, targetMemberId: "m_bob", anchorSeq: 2,
        reason: "minor", operationId: op(),
        roomBridge: makeBridge(bob, [{ seq: 2, at: 2 + i, speakerRole: "target", asLead: false, text: `distinct threat #${i}` }]),
        now: Date.now() + i,
      });
      if (i >= 8) expect(res.overflowCounted).toBe(true);
    }
    const evCount = await env.DB.prepare("SELECT COUNT(*) AS n FROM room_report_evidence").first<{ n: number }>();
    const auditCount = await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE subject_kind='room_report'").first<{ n: number }>();
    expect(evCount?.n).toBe(8);
    expect(auditCount?.n).toBe(8);

    // Detail paginates reports and surfaces extraUrgentCount
    const page1 = await getRoomReportDetail(env.DB, { groupId: first.groupId, actorId: rev1, offset: 0, limit: 3, now: Date.now() });
    expect(page1.reports).toHaveLength(3);
    expect(page1.reportsHasNext).toBe(true);
    expect(page1.extraUrgentCount).toBe(12);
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
});
