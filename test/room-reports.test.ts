import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import { opsMetrics } from "../src/ops-metrics";
import {
  deliverRoomReportAlerts,
  purgeExpiredRoomReportData,
  recordMemberRoomParticipation,
  ROOM_REPORT_DAILY_LIMIT_SETTING_KEY,
  type ExtractedRoomEvidence,
  type RoomReportBridge,
} from "../src/room-reports";
import { bearer, identities, makeMember, resetDb, restoreUpstream, roomsGate } from "./helpers";

const origin = "https://c.test";

const call = (path: string, init: { method?: string; token?: string; body?: unknown; bridge?: RoomReportBridge } = {}) => {
  const req = new Request(origin + path, {
    method: init.method ?? "GET",
    headers: {
      ...(init.token ? bearer(init.token) : {}),
      ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  if (init.bridge) {
    return worker.fetch(req, { ...env, roomReportBridge: init.bridge } as typeof env, {
      waitUntil() {},
      passThroughOnException() {},
    } as unknown as ExecutionContext);
  }
  return SELF.fetch(req);
};

function makeBridge(
  targetAccountKey: string,
  opts: {
    participants?: Set<string>;
    expired?: boolean;
    aiAnchorSeqs?: Set<number>;
    messages?: ExtractedRoomEvidence["messages"];
    roomEndedAt?: number | null;
    onLock?: (lockId: string) => void;
    onRelease?: (lockId: string) => void;
  } = {},
): RoomReportBridge {
  let seqLock = 0;
  return {
    async extractEvidence({ roomCode, reporterAccountKey, targetMemberId, anchorSeq }) {
      if (opts.expired) return { ok: false, code: "RETENTION_EXPIRED" };
      if (opts.participants && !opts.participants.has(reporterAccountKey)) {
        return { ok: false, code: "NOT_PARTICIPANT" };
      }
      if (targetMemberId !== "m_bob") return { ok: false, code: "TARGET_NOT_FOUND" };
      if (anchorSeq != null && opts.aiAnchorSeqs?.has(anchorSeq)) {
        return { ok: false, code: "AI_MESSAGE_NOT_REPORTABLE" };
      }
      const lockId = `lock-${++seqLock}`;
      opts.onLock?.(lockId);
      return {
        ok: true,
        lockId,
        evidence: {
          roomCode,
          targetAccountKey,
          cardId: 100001,
          cardVersion: "v1.2.0",
          restricted: false,
          roomEndedAt: opts.roomEndedAt ?? null,
          retentionMs: 24 * 3_600_000,
          messages: opts.messages ?? [
            { seq: 10, at: 1000, speakerRole: "reporter", asLead: false, confirmedHumanInput: false, text: "hello" },
            { seq: 11, at: 2000, speakerRole: "target", asLead: false, confirmedHumanInput: false, text: "abusive line" },
            { seq: 12, at: 2500, speakerRole: "target", asLead: true, confirmedHumanInput: false, text: "lead narrator line" },
            { seq: 13, at: 2600, speakerRole: "other_1", asLead: false, fromAi: true, text: "ai narration should be dropped" },
            ...(anchorSeq != null && ![10, 11, 12, 13].includes(anchorSeq)
              ? [{ seq: anchorSeq, at: 3000 + anchorSeq, speakerRole: "target" as const, asLead: false, confirmedHumanInput: false, text: `target message ${anchorSeq}` }]
              : []),
          ],
        },
      };
    },
    async releaseEvidenceLock(_roomCode, lockId) {
      opts.onRelease?.(lockId);
    },
  };
}

beforeEach(async () => {
  await resetDb();
  await roomsGate("on");
  identities({ alice: 61001, bob: 61002, carol: 61003, outsider: 61004 });
});

afterEach(restoreUpstream);

describe("room reports, evidence archival, urgent alerts, and expiry purge (Phase 2)", () => {
  it("submits report (live or post-end), locks before commit, strips AI lines, preserves asLead + cardVersion, replays idempotently, and never leaks evidence in /v1/me/room-reports", async () => {
    const aliceId = await makeMember(61001);
    const bobId = await makeMember(61002);
    const events: string[] = [];
    const bridge = makeBridge(bobId, {
      participants: new Set([aliceId, bobId]),
      roomEndedAt: Date.now() - 60_000,
      onLock: (id) => events.push(`lock:${id}`),
      onRelease: (id) => events.push(`release:${id}`),
    });

    const op = crypto.randomUUID();
    const res = await call("/v1/rooms/ROOMAA1122/reports", {
      method: "POST",
      token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 11, reason: "abuse", note: "harassed in lobby", operationId: op },
      bridge,
    });
    expect(res.status).toBe(201);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const receipt = await res.json() as { id: string; groupId: string; status: string; appended: boolean };
    expect(receipt.status).toBe("received");
    expect(receipt.appended).toBe(false);
    // Lock acquired and released cleanly after D1 commit
    expect(events).toEqual(["lock:lock-1", "release:lock-1"]);

    // Verify stored evidence: AI context line KEPT with speakerRole="ai", fromAi=true (for continuity, never blamed on human); asLead & cardVersion preserved; NO member IDs in JSON
    const evRow = await env.DB.prepare("SELECT messages_json FROM room_report_evidence WHERE report_id = ?")
      .bind(receipt.id).first<{ messages_json: string }>();
    expect(evRow).toBeTruthy();
    expect(evRow!.messages_json).not.toContain(aliceId);
    expect(evRow!.messages_json).not.toContain(bobId);
    const parsedEv = JSON.parse(evRow!.messages_json) as { cardVersion: string; messages: Array<{ seq: number; speakerRole: string; asLead: boolean; fromAi: boolean }> };
    expect(parsedEv.cardVersion).toBe("v1.2.0");
    expect(parsedEv.messages.map((m) => [m.seq, m.speakerRole, m.asLead, m.fromAi])).toEqual([
      [10, "reporter", false, false],
      [11, "target", false, false],
      [12, "target", true, false],
      [13, "ai", false, true],
    ]);

    // Exact replay with same operationId returns 200 without re-calling DO
    const replay = await call("/v1/rooms/ROOMAA1122/reports", {
      method: "POST",
      token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 11, reason: "abuse", note: "harassed in lobby", operationId: op },
      bridge,
    });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ id: receipt.id, groupId: receipt.groupId, replay: true });
    expect(events).toEqual(["lock:lock-1", "release:lock-1"]);

    // Conflicting replay with same operationId -> 409
    const conflict = await call("/v1/rooms/ROOMAA1122/reports", {
      method: "POST",
      token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 11, reason: "spam", note: "changed", operationId: op },
      bridge,
    });
    expect(conflict.status).toBe(409);

    // Non-participant -> 404 (unified anti-oracle); AI anchor -> 400; self-report -> 400; expired retention -> 404
    expect((await call("/v1/rooms/ROOMAA1122/reports", {
      method: "POST", token: "outsider",
      body: { targetMemberId: "m_bob", reason: "abuse", operationId: crypto.randomUUID() },
      bridge,
    })).status).toBe(404);

    const aiBridge = makeBridge(bobId, { participants: new Set([aliceId, bobId]), aiAnchorSeqs: new Set([99]) });
    expect((await call("/v1/rooms/ROOMAA1122/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 99, reason: "abuse", operationId: crypto.randomUUID() },
      bridge: aiBridge,
    })).status).toBe(400);

    expect((await call("/v1/rooms/ROOMAA1122/reports", {
      method: "POST", token: "bob",
      body: { targetMemberId: "m_bob", reason: "abuse", operationId: crypto.randomUUID() },
      bridge,
    })).status).toBe(400);

    const expBridge = makeBridge(bobId, { expired: true });
    expect((await call("/v1/rooms/ROOMAA1122/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", reason: "abuse", operationId: crypto.randomUUID() },
      bridge: expBridge,
    })).status).toBe(404);

    // /v1/me/room-reports returns receipt status ONLY — never evidence text or notes
    const mineRes = await call("/v1/me/room-reports", { token: "alice" });
    expect(mineRes.status).toBe(200);
    const mineText = await mineRes.text();
    expect(mineText).not.toContain("abusive line");
    expect(mineText).not.toContain("harassed in lobby");
    expect(JSON.parse(mineText)).toMatchObject({ items: [{ id: receipt.id, groupId: receipt.groupId, reason: "abuse" }], hasNext: false });

    // Target receives ZERO notifications and ZERO auto-sanctions (no room_mutes row!)
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM community_notifications WHERE member_id = ?").bind(bobId).first<{ n: number }>())?.n).toBe(0);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM room_mutes WHERE member_id = ?").bind(bobId).first<{ n: number }>())?.n).toBe(0);
  });

  it("supports per-target 3-snippet follow-up append & replace without consuming daily quota, urgent minor bypass + seq dedup + low-trust 24h SLA + sanitized coalesced Discord alert", async () => {
    const aliceId = await makeMember(61001);
    const bobId = await makeMember(61002);
    const bridge = makeBridge(bobId, { participants: new Set([aliceId, bobId]) });

    // Set daily limit to 1 so we prove follow-ups do NOT consume daily quota!
    await env.DB.prepare("INSERT INTO community_settings(key, value, updated_by, updated_at) VALUES (?, '1', 'admin', 1)")
      .bind(ROOM_REPORT_DAILY_LIMIT_SETTING_KEY).run();

    // Snippet 1 (new normal report -> consumes daily quota 1/1)
    const r1 = await (await call("/v1/rooms/ROOMBB3344/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 11, reason: "abuse", operationId: crypto.randomUUID() },
      bridge,
    })).json() as { id: string; groupId: string };

    // New room normal report hits daily limit -> 429
    expect((await call("/v1/rooms/ROOMCC5566/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 11, reason: "abuse", operationId: crypto.randomUUID() },
      bridge,
    })).status).toBe(429);

    // Snippets 2 & 3 on SAME room+target append into same group (do NOT hit daily limit!)
    const r2 = await call("/v1/rooms/ROOMBB3344/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 12, reason: "privacy", operationId: crypto.randomUUID() },
      bridge,
    });
    expect(r2.status).toBe(201);
    expect(await r2.json()).toMatchObject({ groupId: r1.groupId, appended: true });

    const r3 = await call("/v1/rooms/ROOMBB3344/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 14, reason: "abuse", operationId: crypto.randomUUID() },
      bridge,
    });
    expect(r3.status).toBe(201);

    // 4th normal snippet hits 3-snippet cap -> 409 with actionable replace/urgent guidance + oldest replaceable normal report
    const r4 = await call("/v1/rooms/ROOMBB3344/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 15, reason: "abuse", operationId: crypto.randomUUID() },
      bridge,
    });
    expect(r4.status).toBe(409);
    const r4Json = await r4.json() as { error: string; maxSnippets: number; canReplace: boolean; urgentAllowed: boolean; oldest?: { id: string; reason: string; createdAt: number } };
    expect(r4Json).toMatchObject({
      error: "room_report_snippet_limit",
      maxSnippets: 3,
      canReplace: true,
      urgentAllowed: true,
      oldest: { id: r1.id, reason: "abuse" },
    });
    expect(typeof r4Json.oldest?.createdAt).toBe("number");

    // Replacing snippet 1 succeeds!
    const rep = await call("/v1/rooms/ROOMBB3344/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 15, reason: "privacy", replaceReportId: r1.id, operationId: crypto.randomUUID() },
      bridge,
    });
    expect(rep.status).toBe(201);
    expect(await rep.json()).toMatchObject({ id: r1.id, replaced: true });

    // Escalating to urgent 'minor' BYPASSES 3-snippet cap & daily limit, upgrades group to priority=2, queues 1 coalesced alert!
    const urg1 = await call("/v1/rooms/ROOMBB3344/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 20, reason: "minor", operationId: crypto.randomUUID() },
      bridge,
    });
    expect(urg1.status).toBe(201);
    const urg1Body = await urg1.json() as { id: string; groupId: string };
    expect(urg1Body.groupId).toBe(r1.groupId);

    // Repeat urgent submission with same anchorSeq=20 deduplicates idempotently (200)
    const urgDup = await call("/v1/rooms/ROOMBB3344/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 20, reason: "minor", operationId: crypto.randomUUID() },
      bridge,
    });
    expect(urgDup.status).toBe(200);
    expect(await urgDup.json()).toMatchObject({ id: urg1Body.id, deduplicated: true });

    // Group upgraded to priority=2 with exactly 1 coalesced alert row
    const grp = await env.DB.prepare("SELECT priority FROM room_report_groups WHERE id = ?").bind(r1.groupId).first<{ priority: number }>();
    expect(grp?.priority).toBe(2);
    const alertCount = await env.DB.prepare("SELECT COUNT(*) AS n FROM room_report_alerts WHERE group_id = ?").bind(r1.groupId).first<{ n: number }>();
    expect(alertCount?.n).toBe(1);

    // Deliver Discord alert: verify strictly sanitized (group ID + minor ONLY — NO room code, NO text, NO nicknames!)
    const sentPayloads: string[] = [];
    const delivered = await deliverRoomReportAlerts(
      env.DB,
      "https://discord.com/api/webhooks/123456/secret-token",
      Date.now() + 1000,
      async (_url, init) => {
        sentPayloads.push(String(init.body));
        return new Response(null, { status: 204 });
      },
      "https://sukisuki.ai",
    );
    expect(delivered).toBe(1);
    expect(sentPayloads).toHaveLength(1);
    expect(sentPayloads[0]).toContain(r1.groupId);
    expect(sentPayloads[0]).toContain("minor");
    expect(sentPayloads[0]).not.toContain("ROOMBB3344");
    expect(sentPayloads[0]).not.toContain("abusive line");

    // Low-trust reporter (3 prior abusive_flag=1 reports) sending urgent 'minor' still accepted with priority=1 & 24h SLA!
    await env.DB.prepare("UPDATE room_reports SET abusive_flag = 1 WHERE reporter_member_id = ?").bind(aliceId).run();
    const lowTrustRes = await call("/v1/rooms/ROOMDD7788/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 30, reason: "minor", operationId: crypto.randomUUID() },
      bridge,
    });
    expect(lowTrustRes.status).toBe(201);
    const ltBody = await lowTrustRes.json() as { groupId: string };
    const ltGroup = await env.DB.prepare("SELECT priority, created_at, due_at FROM room_report_groups WHERE id = ?")
      .bind(ltBody.groupId).first<{ priority: number; created_at: number; due_at: number }>();
    expect(ltGroup?.priority).toBe(1);
    expect(ltGroup!.due_at - ltGroup!.created_at).toBe(24 * 3_600_000);
  });

  it("regression: daily limit counts distinct cases (not follow-ups), minor never gets overwritten by replace or blocks 3rd normal snippet, closed group cannot be resurrected, replaced old opId returns 409, and QA test minor reports never send production Discord alerts", async () => {
    const aliceId = await makeMember(61001);
    const bobId = await makeMember(61002);
    const bridge = makeBridge(bobId, { participants: new Set([aliceId, bobId]) });

    // 1. Daily limit = 2: 3 snippets on Room 1 = 1 daily case; Room 2 = 2nd daily case (allowed); Room 3 -> 429!
    await env.DB.prepare("INSERT INTO community_settings(key, value, updated_by, updated_at) VALUES (?, '2', 'admin', 1)")
      .bind(ROOM_REPORT_DAILY_LIMIT_SETTING_KEY).run();
    const op1 = crypto.randomUUID();
    const first = await (await call("/v1/rooms/ROOMR10001/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 1, reason: "abuse", operationId: op1 },
      bridge,
    })).json() as { id: string; groupId: string };
    expect((await call("/v1/rooms/ROOMR10001/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 2, reason: "abuse", operationId: crypto.randomUUID() },
      bridge,
    })).status).toBe(201);
    // File an urgent minor report on the SAME group -> must NOT consume 3rd normal snippet slot!
    const minorRow = await (await call("/v1/rooms/ROOMR10001/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 3, reason: "minor", operationId: crypto.randomUUID() },
      bridge,
    })).json() as { id: string };
    // 3rd normal snippet STILL succeeds (normal count was 2, minor doesn't count against 3-snippet normal cap)!
    expect((await call("/v1/rooms/ROOMR10001/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 4, reason: "spam", operationId: crypto.randomUUID() },
      bridge,
    })).status).toBe(201);
    // Attempting to overwrite the urgent minor snippet via replaceReportId MUST be rejected (404)
    expect((await call("/v1/rooms/ROOMR10001/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 5, reason: "spam", replaceReportId: minorRow.id, operationId: crypto.randomUUID() },
      bridge,
    })).status).toBe(404);
    // Replacing normal snippet 1 with op2, then replaying old op1 returns clean 409 (not 500!)
    expect((await call("/v1/rooms/ROOMR10001/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 6, reason: "privacy", replaceReportId: first.id, operationId: crypto.randomUUID() },
      bridge,
    })).status).toBe(201);
    expect((await call("/v1/rooms/ROOMR10001/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 1, reason: "abuse", operationId: op1 },
      bridge,
    })).status).toBe(409);

    // 2nd distinct room succeeds (daily distinct count = 1 < 2), 3rd distinct room hits 429!
    expect((await call("/v1/rooms/ROOMR20002/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 1, reason: "abuse", operationId: crypto.randomUUID() },
      bridge,
    })).status).toBe(201);
    expect((await call("/v1/rooms/ROOMR30003/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 1, reason: "abuse", operationId: crypto.randomUUID() },
      bridge,
    })).status).toBe(429);

    // 2. QA test <-> test urgent minor report succeeds in DB but NEVER queues or sends production Discord alerts!
    const qa1 = "qa-rep-1";
    const qa2 = "qa-rep-2";
    await env.DB.batch([
      env.DB.prepare("INSERT INTO members(id, handle, created_at, account_class, test_generation) VALUES (?, 'qarepone', 1, 'test', 1)").bind(qa1),
      env.DB.prepare("INSERT INTO members(id, handle, created_at, account_class, test_generation) VALUES (?, 'qareptwo', 1, 'test', 1)").bind(qa2),
    ]);
    const { submitRoomReport } = await import("../src/room-reports");
    const qaBridge = makeBridge(qa2, { participants: new Set([qa1, qa2]) });
    const qaMinor = await submitRoomReport(env.DB, {
      roomCode: "ROOMQA9999",
      reporterId: qa1,
      targetMemberId: "m_bob",
      anchorSeq: 50,
      reason: "minor",
      operationId: crypto.randomUUID(),
      roomBridge: qaBridge,
      now: Date.now(),
    });
    expect(qaMinor.status).toBe("received");
    const qaAlerts = await env.DB.prepare("SELECT COUNT(*) AS n FROM room_report_alerts WHERE group_id = ?")
      .bind(qaMinor.groupId).first<{ n: number }>();
    expect(qaAlerts?.n).toBe(0);
    // DB trigger blocks cross-class room_reports insert
    await expect(
      env.DB.prepare("INSERT INTO room_reports(id, group_id, room_code, reporter_member_id, reporter_code, target_member_id, target_room_member_id, reason, note, operation_id, created_at, due_at) VALUES ('bad', ?, 'ROOMQA9999', ?, 'c', ?, 'm_b', 'abuse', '', 'op-bad-0000000001', 1, 2)")
        .bind(qaMinor.groupId, aliceId, qa2).run(),
    ).rejects.toThrow(/test_account_operation_not_allowed/);
  });

  it("lists off-room reportable recent rooms and purges expired evidence & recent rooms via scheduled cleanup", async () => {
    const aliceId = await makeMember(61001);
    const bobId = await makeMember(61002);
    const now = Date.now();

    await recordMemberRoomParticipation(env.DB, {
      memberId: aliceId, roomCode: "ROOMLIVE01", cardId: 100001, cardName: "Wolf6", now: now - 1000, reportUntil: null,
    });
    await recordMemberRoomParticipation(env.DB, {
      memberId: aliceId, roomCode: "ROOMDONE02", cardId: 100001, cardName: "Wolf6", now: now - 5000, endedAt: now - 2000, reportUntil: now + 3600_000,
    });
    await recordMemberRoomParticipation(env.DB, {
      memberId: aliceId, roomCode: "ROOMOLD003", cardId: 100001, cardName: "Old", now: now - 90_000_000, endedAt: now - 88_000_000, reportUntil: now - 1000,
    });

    const recentRes = await call("/v1/me/recent-rooms", { token: "alice" });
    expect(recentRes.status).toBe(200);
    const recent = await recentRes.json() as { items: Array<{ roomCode: string }> };
    expect(recent.items.map((x) => x.roomCode)).toEqual(["ROOMLIVE01", "ROOMDONE02"]);

    // Create a report, expire its evidence timestamp, and run scheduled purge
    const bridge = makeBridge(bobId, { participants: new Set([aliceId, bobId]) });
    const rep = await (await call("/v1/rooms/ROOMDONE02/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 11, reason: "abuse", operationId: crypto.randomUUID() },
      bridge,
    })).json() as { id: string; groupId: string };

    await env.DB.prepare("UPDATE room_report_groups SET closed_at = ?, result = 'dismissed' WHERE id = ?").bind(now - 600, rep.groupId).run();
    await env.DB.prepare("UPDATE room_report_evidence SET expires_at = ? WHERE report_id = ?").bind(now - 500, rep.id).run();
    const purged = await purgeExpiredRoomReportData(env.DB, now);
    expect(purged).toEqual({
      evidencePurged: 1,
      expiringOpenAlerts: 0,
      overdueOpenAlerts: 0,
      unreviewableOpenAlerts: 0,
      recentRoomsDeleted: 1,
    });

    const evAfter = await env.DB.prepare("SELECT messages_json, purged_at FROM room_report_evidence WHERE report_id = ?")
      .bind(rep.id).first<{ messages_json: string | null; purged_at: number | null }>();
    expect(evAfter?.messages_json).toBeNull();
    expect(evAfter?.purged_at).toBe(now);

    const auditPurge = await env.DB.prepare("SELECT action FROM audit_log WHERE subject_kind = 'room_report' AND subject_id = ? AND action = 'evidence_purged'")
      .bind(rep.groupId).first<{ action: string }>();
    expect(auditPurge?.action).toBe("evidence_purged");

    const metrics = await opsMetrics(env.DB);
    expect(metrics).toContain('hearthroom_room_reports_total{operation="purge",outcome="success"} 1');
  });

  it("Phase 2 fixes (TDD): unclosed evidence is never silently purged, AI context lines are kept & tagged ai, urgent without anchorSeq deduplicates by hash & caps volume, and recent_rooms always has a fallback deadline", async () => {
    const aliceId = await makeMember(61001);
    const bobId = await makeMember(61002);
    const now = Date.now();
    const bridge = makeBridge(bobId, { participants: new Set([aliceId, bobId]) });

    // Fix 2: AI context lines are preserved with speakerRole="ai", fromAi=true (not stripped!)
    const r1 = await (await call("/v1/rooms/ROOMFX1001/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 11, reason: "abuse", operationId: crypto.randomUUID() },
      bridge,
    })).json() as { id: string; groupId: string };
    const ev1 = await env.DB.prepare("SELECT messages_json FROM room_report_evidence WHERE report_id = ?")
      .bind(r1.id).first<{ messages_json: string }>();
    const parsed1 = JSON.parse(ev1!.messages_json) as { messages: Array<{ seq: number; speakerRole: string; fromAi: boolean; text: string }> };
    const aiLine = parsed1.messages.find((m) => m.seq === 13);
    expect(aiLine).toMatchObject({ seq: 13, speakerRole: "ai", fromAi: true, text: "ai narration should be dropped" });

    // Fix 1: Unclosed case evidence MUST NOT be silently purged even when expires_at <= now; instead alerts expiringOpenAlerts!
    await env.DB.prepare("UPDATE room_report_evidence SET expires_at = ? WHERE report_id = ?").bind(now - 500, r1.id).run();
    const openSweep = await purgeExpiredRoomReportData(env.DB, now);
    expect(openSweep.evidencePurged).toBe(0);
    expect(openSweep.expiringOpenAlerts).toBeGreaterThanOrEqual(1);
    const stillThere = await env.DB.prepare("SELECT messages_json, purged_at FROM room_report_evidence WHERE report_id = ?")
      .bind(r1.id).first<{ messages_json: string | null; purged_at: number | null }>();
    expect(stillThere?.messages_json).not.toBeNull();
    expect(stillThere?.purged_at).toBeNull();

    // Once closed, expired evidence IS purged cleanly
    await env.DB.prepare("UPDATE room_report_groups SET closed_at = ?, result = 'dismissed' WHERE id = ?").bind(now - 1000, r1.groupId).run();
    const closedSweep = await purgeExpiredRoomReportData(env.DB, now);
    expect(closedSweep.evidencePurged).toBe(1);

    // Fix 3: Urgent minor WITHOUT anchorSeq deduplicates by content hash (200 deduplicated: true)
    const urgNoSeq1 = await call("/v1/rooms/ROOMFX2002/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", reason: "minor", operationId: crypto.randomUUID() },
      bridge,
    });
    expect(urgNoSeq1.status).toBe(201);
    const u1 = await urgNoSeq1.json() as { id: string; groupId: string };
    const urgNoSeq2 = await call("/v1/rooms/ROOMFX2002/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", reason: "minor", operationId: crypto.randomUUID() },
      bridge,
    });
    expect(urgNoSeq2.status).toBe(200);
    expect(await urgNoSeq2.json()).toMatchObject({ id: u1.id, deduplicated: true });

    // Fix 4: member_recent_rooms without explicit reportUntil gets automatic fallback deadline (<= 48h) and purges after it
    await recordMemberRoomParticipation(env.DB, {
      memberId: aliceId, roomCode: "ROOMNOEND1", cardId: 100001, cardName: "NoEnd", now: now - 1000, reportUntil: null,
    });
    const rec = await env.DB.prepare("SELECT report_until FROM member_recent_rooms WHERE member_id = ? AND room_code = 'ROOMNOEND1'")
      .bind(aliceId).first<{ report_until: number | null }>();
    expect(rec?.report_until).not.toBeNull();
    expect(rec!.report_until!).toBeLessThanOrEqual(now - 1000 + 48 * 3_600_000);
    const futurePurge = await purgeExpiredRoomReportData(env.DB, rec!.report_until! + 1);
    expect(futurePurge.recentRoomsDeleted).toBeGreaterThanOrEqual(1);

    // Fix 3b (Round 2 #2): 3-tier honest urgent evidence cap:
    // - 1..8: full snapshot (<= 64 KB, status="received", stored=true)
    // - 9..30: compact snapshot centered on target (<= 4 KB, compactCapped=true, status="received", stored=true)
    // - 31+: explicitly returns HTTP 200 status="not_stored_case_open", stored=false, overflowCounted=true!
    let fx3GroupId = "";
    for (let k = 1; k <= 31; k++) {
      const seqBridge = makeBridge(bobId, {
        participants: new Set([aliceId, bobId]),
        messages: [
          { seq: 100 + k, at: 1000 + k, speakerRole: "target", asLead: false, text: `urgent-msg-${k}-` + "x".repeat(1500) },
          { seq: 200 + k, at: 2000 + k, speakerRole: "target", asLead: false, text: `context-${k}-` + "y".repeat(1500) },
          { seq: 300 + k, at: 3000 + k, speakerRole: "target", asLead: false, text: `more-${k}-` + "z".repeat(1500) },
        ],
      });
      const res = await call("/v1/rooms/ROOMFX3003/reports", {
        method: "POST", token: "alice",
        body: { targetMemberId: "m_bob", reason: "minor", operationId: crypto.randomUUID() },
        bridge: seqBridge,
      });
      const body = await res.json() as { id: string | null; groupId: string; status: string; stored: boolean; compactCapped?: boolean; overflowCounted?: boolean };
      fx3GroupId = body.groupId;
      if (k <= 8) {
        expect(res.status).toBe(201);
        expect(body.status).toBe("received");
        expect(body.stored).toBe(true);
        expect(body.compactCapped).toBeUndefined();
      } else if (k <= 30) {
        expect(res.status).toBe(201);
        expect(body.status).toBe("received");
        expect(body.stored).toBe(true);
        expect(body.compactCapped).toBe(true);
        const evRow = await env.DB.prepare("SELECT messages_json FROM room_report_evidence WHERE report_id = ?")
          .bind(body.id).first<{ messages_json: string }>();
        expect(new TextEncoder().encode(evRow!.messages_json).byteLength).toBeLessThanOrEqual(8192);
      } else {
        expect(res.status).toBe(200);
        expect(body.id).toBeNull();
        expect(body.status).toBe("not_stored_case_open");
        expect(body.stored).toBe(false);
        expect(body.overflowCounted).toBe(true);
      }
    }
    const evCnt = await env.DB.prepare("SELECT COUNT(*) AS n FROM room_report_evidence WHERE group_id = ?")
      .bind(fx3GroupId).first<{ n: number }>();
    expect(evCnt?.n).toBe(30);
    const capMetrics = await opsMetrics(env.DB);
    expect(capMetrics).toContain('hearthroom_room_reports_total{operation="urgent_cap",outcome="alerted"} 23');
  });

  it("uses indexed SEARCH (zero full table SCAN) on all hot room_reports & recent_rooms D1 queries", async () => {
    const queries = [
      ["openGroupLookup", "EXPLAIN QUERY PLAN SELECT id, priority, due_at, count FROM room_report_groups WHERE room_code = ? AND target_member_id = ? AND closed_at IS NULL", ["ROOM111111", "m2"]],
      ["myRoomReports", "EXPLAIN QUERY PLAN SELECT r.id, r.group_id, g.card_name, c.names AS card_names, r.reason, r.created_at, g.closed_at, g.result FROM room_reports r JOIN room_report_groups g ON g.id = r.group_id LEFT JOIN cards c ON c.id = g.card_id WHERE r.reporter_member_id = ? ORDER BY r.created_at DESC, r.id ASC LIMIT 31 OFFSET 0", ["m1"]],
      ["dailyCount", "EXPLAIN QUERY PLAN SELECT COUNT(*) FROM room_reports WHERE reporter_member_id = ? AND reason <> 'minor' AND created_at > ?", ["m1", 1000]],
      ["groupReports", "EXPLAIN QUERY PLAN SELECT id, anchor_seq, reason, created_at FROM room_reports WHERE group_id = ? AND reporter_member_id = ? ORDER BY created_at ASC", ["g1", "m1"]],
      ["dueAlerts", "EXPLAIN QUERY PLAN SELECT a.group_id FROM room_report_alerts a JOIN room_report_groups g ON g.id = a.group_id WHERE a.sent_at IS NULL AND a.next_at <= ? AND g.closed_at IS NULL ORDER BY a.next_at ASC LIMIT 5", [1000]],
      ["expiredEvidence", "EXPLAIN QUERY PLAN SELECT report_id, group_id FROM room_report_evidence WHERE purged_at IS NULL AND expires_at <= ? ORDER BY expires_at ASC LIMIT 50", [1000]],
      ["recentRooms", "EXPLAIN QUERY PLAN SELECT room_code, card_id, card_name, joined_at, ended_at, report_until FROM member_recent_rooms WHERE member_id = ? AND (report_until IS NULL OR report_until > ?) ORDER BY joined_at DESC, room_code ASC LIMIT 20", ["m1", 1000]],
      ["recentRoomPeers", "EXPLAIN QUERY PLAN SELECT room_code, report_token, room_nickname, room_avatar, joined_at FROM member_recent_rooms WHERE room_code IN (SELECT value FROM json_each(?1)) AND member_id <> ?2 AND report_until > ?3 AND report_token <> ''", ['["ROOM111111"]', "m1", 1000]],
      ["recentRoomReportToken", "EXPLAIN QUERY PLAN SELECT member_id, room_member_id FROM member_recent_rooms WHERE room_code = ?1 AND report_token = ?2 AND report_until > ?3", ["ROOM111111", "rpt_0123456789abcdef", 1000]],
      ["purgeRecentRooms", "EXPLAIN QUERY PLAN DELETE FROM member_recent_rooms WHERE report_until IS NOT NULL AND report_until <= ?", [1000]],
    ] as const;

    for (const [name, sql, binds] of queries) {
      const { results } = await env.DB.prepare(sql).bind(...binds).all<{ detail: string }>();
      const plan = results.map((r) => r.detail).join(" | ");
      expect(plan, `${name} must use index SEARCH, got: ${plan}`).toContain("SEARCH");
      expect(plan, `${name} must NOT full-table SCAN, got: ${plan}`).not.toMatch(/\bSCAN\s+(room_report_groups|room_reports|room_report_evidence|room_report_alerts|member_recent_rooms)\b/);
      expect(plan, `${name} must NOT use TEMP B-TREE, got: ${plan}`).not.toContain("TEMP B-TREE");
    }
  });

  it("returns per-room opaque peers on /v1/me/recent-rooms (rejects cross-room/expired tokens), cardName on /v1/me/room-reports, and oldest normal report on 409 snippet limit", async () => {
    const aliceId = await makeMember(61001);
    const bobId = await makeMember(61002);
    const carolId = await makeMember(61003);
    const bobHandle = (await env.DB.prepare("SELECT handle FROM members WHERE id = ?").bind(bobId).first<{ handle: string }>())!.handle;
    const now = Date.now();

    // Seed Room A (active) & Room B (active) with the same people -> per-room tokens MUST differ!
    await recordMemberRoomParticipation(env.DB, {
      memberId: aliceId, roomCode: "ROOMPR0001", cardId: 100001, cardName: "狼人殺六人局",
      roomMemberId: "m_alice_a", nickname: "AliceA", avatarUrl: "https://cdn.test/a1.png", now: now - 5000, reportUntil: now + 3600_000,
    });
    const bobTokA = (await recordMemberRoomParticipation(env.DB, {
      memberId: bobId, roomCode: "ROOMPR0001", cardId: 100001, cardName: "狼人殺六人局",
      roomMemberId: "m_bob_a", nickname: "狼人面具", avatarUrl: "https://cdn.test/wolf.png", now: now - 4000, reportUntil: now + 3600_000,
    })).reportTarget;
    const carolTokA = (await recordMemberRoomParticipation(env.DB, {
      memberId: carolId, roomCode: "ROOMPR0001", cardId: 100001, cardName: "狼人殺六人局",
      roomMemberId: "m_carol_a", nickname: "女巫面具", avatarUrl: "https://cdn.test/witch.png", now: now - 3000, reportUntil: now + 3600_000,
    })).reportTarget;

    await recordMemberRoomParticipation(env.DB, {
      memberId: aliceId, roomCode: "ROOMPR0002", cardId: 100002, cardName: "茶會聊天室",
      roomMemberId: "m_alice_b", nickname: "AliceB", avatarUrl: "", now: now - 2000, reportUntil: now + 3600_000,
    });
    const bobTokB = (await recordMemberRoomParticipation(env.DB, {
      memberId: bobId, roomCode: "ROOMPR0002", cardId: 100002, cardName: "茶會聊天室",
      roomMemberId: "m_bob_b", nickname: "茶會阿明", avatarUrl: "https://cdn.test/tea.png", now: now - 1000, reportUntil: now + 3600_000,
    })).reportTarget;

    // Different rooms MUST produce distinct opaque tokens for the same person!
    expect(bobTokA).toMatch(/^rpt_[a-f0-9]{32}$/);
    expect(bobTokB).toMatch(/^rpt_[a-f0-9]{32}$/);
    expect(bobTokA).not.toBe(bobTokB);

    // GET /v1/me/recent-rooms returns deterministic join-ordered peers, excludes self, and leaks ZERO handles/memberIds/roomMemberIds!
    const recentRes = await call("/v1/me/recent-rooms", { token: "alice" });
    expect(recentRes.status).toBe(200);
    const recentText = await recentRes.text();
    expect(recentText).not.toContain(bobId);
    expect(recentText).not.toContain(carolId);
    expect(recentText).not.toContain(aliceId);
    expect(recentText).not.toContain(bobHandle);
    expect(recentText).not.toContain("m_bob_a");
    const recentJson = JSON.parse(recentText) as {
      items: Array<{ roomCode: string; cardName: string; peers: Array<{ reportTarget: string; nickname: string; avatarUrl: string }> }>;
    };
    const roomA = recentJson.items.find((x) => x.roomCode === "ROOMPR0001")!;
    const roomB = recentJson.items.find((x) => x.roomCode === "ROOMPR0002")!;
    expect(roomA.peers).toEqual([
      { reportTarget: bobTokA, nickname: "狼人面具", avatarUrl: "https://cdn.test/wolf.png" },
      { reportTarget: carolTokA, nickname: "女巫面具", avatarUrl: "https://cdn.test/witch.png" },
    ]);
    expect(roomB.peers).toEqual([
      { reportTarget: bobTokB, nickname: "茶會阿明", avatarUrl: "https://cdn.test/tea.png" },
    ]);

    // Cross-room token abuse: submitting Room B's reportTarget against Room A MUST be rejected with 404!
    let receivedBridgeTarget = "";
    const inspectingBridge: RoomReportBridge = {
      async extractEvidence(req) {
        receivedBridgeTarget = req.targetMemberId;
        return makeBridge(bobId, { participants: new Set([aliceId, bobId, carolId]) }).extractEvidence({
          ...req,
          targetMemberId: req.targetMemberId === "m_bob_a" ? "m_bob" : req.targetMemberId,
        });
      },
    };
    const crossRoom = await call("/v1/rooms/ROOMPR0001/reports", {
      method: "POST", token: "alice",
      body: { reportTarget: bobTokB, reason: "abuse", operationId: crypto.randomUUID() },
      bridge: inspectingBridge,
    });
    expect(crossRoom.status).toBe(404);
    expect(receivedBridgeTarget).toBe("");

    // Using Room A's valid reportTarget succeeds and resolves server-side to m_bob_a!
    const validReport = await call("/v1/rooms/ROOMPR0001/reports", {
      method: "POST", token: "alice",
      body: { reportTarget: bobTokA, reason: "abuse", operationId: crypto.randomUUID() },
      bridge: inspectingBridge,
    });
    expect(validReport.status).toBe(201);
    expect(receivedBridgeTarget).toBe("m_bob_a");

    // GET /v1/me/room-reports returns cardName (from room snapshot AND fallback from cards table)!
    await env.DB.prepare(
      "INSERT INTO cards(id, provider, source_role_id, zone, author_num_id, author_name, names, summaries, registered_at, last_synced_at) VALUES (100555, 'arkolink', 'role-555', 'public', 1, 'Author', '{\"zh\":\"星辰物語\",\"en\":\"Star Tale\",\"ja\":\"星\",\"ko\":\"별\"}', '{\"zh\":\"s\",\"en\":\"s\",\"ja\":\"s\",\"ko\":\"s\"}', 1, 1)",
    ).run();
    const cardFallbackBridge: RoomReportBridge = {
      async extractEvidence({ roomCode }) {
        return {
          ok: true,
          evidence: {
            roomCode,
            targetAccountKey: bobId,
            cardId: 100555,
            cardVersion: "1",
            restricted: false,
            roomEndedAt: null,
            retentionMs: 86_400_000,
            messages: [{ seq: 2, at: 2, speakerRole: "target", asLead: false, text: "bad" }],
          },
        };
      },
    };
    const cardFallbackRes = await call("/v1/rooms/ROOMCARD55/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", reason: "spam", operationId: crypto.randomUUID() },
      bridge: cardFallbackBridge,
    });
    expect(cardFallbackRes.status).toBe(201);

    const myReportsRes = await call("/v1/me/room-reports", { token: "alice" });
    expect(myReportsRes.status).toBe(200);
    const myReports = await myReportsRes.json() as { items: Array<{ cardName: string | null; reason: string }> };
    expect(myReports.items.map((x) => x.cardName)).toEqual(["星辰物語", "狼人殺六人局"]);

    // Expired token is rejected (404) AND excluded from /v1/me/recent-rooms peers!
    await env.DB.prepare("UPDATE member_recent_rooms SET report_until = ? WHERE member_id = ? AND room_code = 'ROOMPR0001'")
      .bind(now - 1000, bobId).run();
    const expiredRes = await call("/v1/rooms/ROOMPR0001/reports", {
      method: "POST", token: "alice",
      body: { reportTarget: bobTokA, reason: "abuse", operationId: crypto.randomUUID() },
      bridge: inspectingBridge,
    });
    expect(expiredRes.status).toBe(404);
    const recentAfterExpiry = await (await call("/v1/me/recent-rooms", { token: "alice" })).json() as {
      items: Array<{ roomCode: string; peers: Array<{ reportTarget: string }> }>;
    };
    expect(recentAfterExpiry.items.find((x) => x.roomCode === "ROOMPR0001")!.peers.map((p) => p.reportTarget)).toEqual([carolTokA]);

    // 409 room_report_snippet_limit oldest MUST skip minor reports and return oldest replaceable normal report!
    const minorFirst = await call("/v1/rooms/ROOMOLD001/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 11, reason: "minor", operationId: crypto.randomUUID() },
      bridge: makeBridge(bobId, { participants: new Set([aliceId, bobId]) }),
    });
    expect(minorFirst.status).toBe(201);
    const n1 = await (await call("/v1/rooms/ROOMOLD001/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 11, reason: "privacy", operationId: crypto.randomUUID() },
      bridge: makeBridge(bobId, { participants: new Set([aliceId, bobId]) }),
    })).json() as { id: string };
    await call("/v1/rooms/ROOMOLD001/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 12, reason: "abuse", operationId: crypto.randomUUID() },
      bridge: makeBridge(bobId, { participants: new Set([aliceId, bobId]) }),
    });
    await call("/v1/rooms/ROOMOLD001/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 14, reason: "spam", operationId: crypto.randomUUID() },
      bridge: makeBridge(bobId, { participants: new Set([aliceId, bobId]) }),
    });
    const limitHit = await call("/v1/rooms/ROOMOLD001/reports", {
      method: "POST", token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 15, reason: "abuse", operationId: crypto.randomUUID() },
      bridge: makeBridge(bobId, { participants: new Set([aliceId, bobId]) }),
    });
    expect(limitHit.status).toBe(409);
    expect(await limitHit.json()).toMatchObject({
      error: "room_report_snippet_limit",
      oldest: { id: n1.id, reason: "privacy" },
    });
  });
});
