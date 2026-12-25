import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import worker, { RoomTelemetryEntrypoint } from "../src/index";
import { bumpOp, opsMetrics } from "../src/ops-metrics";
import {
  DEFAULT_ROOM_ALERT_THRESHOLDS,
  evaluateRoomAnomalyAlerts,
  recordRoomRuntimeSignals,
  validateRoomTelemetryBatch,
  type RoomAlertSignal,
} from "../src/room-alerts";
import { deliverRoomReportDeadlineAlerts } from "../src/room-report-alerts";
import { submitRoomReport, type RoomReportBridge } from "../src/room-reports";
import { upstream } from "../src/upstream";
import {
  bearer,
  identities,
  makeAgent,
  makeMember,
  makeReviewer,
  resetDb,
  restoreUpstream,
  roomsGate,
} from "./helpers";

const WEBHOOK = "https://discord.com/api/webhooks/123456/test-room-alerts-token";
const BASE_NOW = 1_760_000_000_000;

async function req(path: string, init: RequestInit = {}, extraEnv: Record<string, unknown> = {}) {
  return worker.fetch(
    new Request(`https://c.test${path}`, init),
    { ...env, ...extraEnv } as never,
    { waitUntil() {}, passThroughOnException() {} } as never,
  );
}

async function readMetricsFiring(): Promise<Record<RoomAlertSignal, number>> {
  const text = await opsMetrics(env.DB);
  const out = {} as Record<RoomAlertSignal, number>;
  for (const sig of ["entry_error_rate", "room_unhealthy", "room_message_failed", "resume_refused_rate", "lead_paused", "room_review_error"] as const) {
    const m = text.match(new RegExp(`hearthroom_room_alert_firing\\{signal="${sig}"\\}\\s+(\\d+)`));
    expect(m, `missing gauge for ${sig}`).not.toBeNull();
    out[sig] = Number(m![1]);
  }
  return out;
}

describe("Room anomaly alerts (Option B telemetry + deliberate-break proofs)", () => {
  beforeEach(async () => {
    await resetDb();
    await roomsGate("on");
    identities({ admin: 71001, reviewer: 71002, playerA: 71003, playerB: 71004, qaA: 71005, qaB: 71006, agent: 71007 });
    upstream.fetchCommunityStatus = async (_env, token) => ({
      admin: token === "admin",
      featuredUsed: 0,
      featuredQuota: 50,
    });
  });
  afterEach(restoreUpstream);

  it("RoomTelemetryEntrypoint enforces strict allowlist, rejects extra PII fields, and is not exposed via HTTP", async () => {
    expect(typeof RoomTelemetryEntrypoint).toBe("function");
    expect(typeof RoomTelemetryEntrypoint.prototype.recordRoomSignals).toBe("function");

    // 確認沒有任何公開 HTTP 路由對應此內部入口
    const httpRes = await req("/internal/room-telemetry", { method: "POST", body: "[]" });
    expect(httpRes.status).toBe(404);

    // 夾帶 roomCode / memberId / text 或未知事件／超界 count 一律拒收
    const mixed = validateRoomTelemetryBatch([
      { event: "message", outcome: "room_unhealthy", count: 2 },
      { event: "message", outcome: "room_unhealthy", count: 1, roomCode: "ABCDEFGHJK" },
      { event: "message", outcome: "room_message_failed", count: 1, memberId: "m_1" },
      { event: "enter", outcome: "created", count: 1 },
      { event: "text", outcome: "words", count: 1 },
      { event: "resume", outcome: "refused", count: 0 },
      { event: "resume", outcome: "refused", count: 99_999 },
      { event: "toString", outcome: "ok", count: 1 },
      { event: "constructor", outcome: "ok", count: 1 },
      { event: "resume", outcome: "ok", count: 3 },
      { event: "resume", outcome: "ok", count: 2 },
    ]);
    expect(mixed.rejected).toBe(8);
    expect(mixed.valid).toEqual([
      { event: "message", outcome: "room_unhealthy", count: 2 },
      { event: "resume", outcome: "ok", count: 5 },
    ]);

    // 寫入 ops_metrics 並出現在 /metrics（無高基數標籤）
    const res = await recordRoomRuntimeSignals(env.DB, [
      { event: "message", outcome: "room_unhealthy", count: 1 },
      { event: "resume", outcome: "ok", count: 4 },
    ]);
    expect(res).toEqual({ accepted: 5, rejected: 0 });
    const metricsText = await opsMetrics(env.DB);
    expect(metricsText).toContain('hearthroom_room_runtime_total{event="message",outcome="room_unhealthy"} 1');
    expect(metricsText).toContain('hearthroom_room_runtime_total{event="resume",outcome="ok"} 4');
    expect(metricsText).toContain('hearthroom_room_alerts_total{operation="telemetry_ingest",outcome="success"} 1');
  });

  it("stays silent when healthy AND stays silent on tiny-traffic single failures (no false-positive paging)", async () => {
    // 完全健康
    await bumpOp(env.DB, "room_entry", "open", "success", 50);
    await bumpOp(env.DB, "room_entry", "enter", "denied", 40); // 正常 4xx denied 不計入失敗率
    await recordRoomRuntimeSignals(env.DB, [{ event: "resume", outcome: "ok", count: 30 }]);

    const healthy = await evaluateRoomAnomalyAlerts(env.DB, BASE_NOW);
    expect(healthy.firing).toEqual({
      entry_error_rate: 0,
      room_unhealthy: 0,
      room_message_failed: 0,
      resume_refused_rate: 0,
      lead_paused: 0,
      room_review_error: 0,
    });
    expect(await readMetricsFiring()).toEqual(healthy.firing);

    // 極低流量下單次失敗：全部都必須保持靜默
    await resetDb();
    await bumpOp(env.DB, "room_entry", "open", "error", 2); // 100% 失敗但樣本 2 < 20 且錯誤 2 < 3
    await bumpOp(env.DB, "room_review", "cards", "error", 2); // < 3
    await recordRoomRuntimeSignals(env.DB, [
      { event: "message", outcome: "room_unhealthy", count: 1 }, // < 2
      { event: "message", outcome: "room_message_failed", count: 2 }, // < 10
      { event: "resume", outcome: "refused", count: 3 }, // 100% 但樣本 3 < 20 且被拒 3 < 5
      { event: "lead", outcome: "paused", count: 2 }, // < 10
    ]);
    const tiny = await evaluateRoomAnomalyAlerts(env.DB, BASE_NOW + 60_000);
    expect(tiny.firing).toEqual({
      entry_error_rate: 0,
      room_unhealthy: 0,
      room_message_failed: 0,
      resume_refused_rate: 0,
      lead_paused: 0,
      room_review_error: 0,
    });
  });

  it("deliberate-break proof for ALL 5 room anomaly alerts: fires when broken, recovers to 0 after window passes", async () => {
    let t = BASE_NOW;

    // 1) entry_error_rate: 17 success + 3 error = 20 samples, 15% >= 5% -> FIRES
    await bumpOp(env.DB, "room_entry", "open", "success", 17);
    await bumpOp(env.DB, "room_entry", "enter", "error", 3);
    let ev = await evaluateRoomAnomalyAlerts(env.DB, t);
    expect(ev.firing.entry_error_rate).toBe(1);
    expect(ev.firing.room_unhealthy).toBe(0);
    expect((await readMetricsFiring()).entry_error_rate).toBe(1);

    // 16 分鐘後沒有新錯誤 -> 自動恢復為 0
    t += 16 * 60_000;
    ev = await evaluateRoomAnomalyAlerts(env.DB, t);
    expect(ev.firing.entry_error_rate).toBe(0);
    expect((await readMetricsFiring()).entry_error_rate).toBe(0);

    // 2) room_unhealthy: 2 次 -> FIRES；11 分鐘後恢復
    await recordRoomRuntimeSignals(env.DB, [{ event: "message", outcome: "room_unhealthy", count: 2 }]);
    ev = await evaluateRoomAnomalyAlerts(env.DB, t);
    expect(ev.firing.room_unhealthy).toBe(1);
    expect((await readMetricsFiring()).room_unhealthy).toBe(1);
    t += 11 * 60_000;
    expect((await evaluateRoomAnomalyAlerts(env.DB, t)).firing.room_unhealthy).toBe(0);

    // 3) room_message_failed: 10 次 -> FIRES；11 分鐘後恢復
    await recordRoomRuntimeSignals(env.DB, [{ event: "message", outcome: "room_message_failed", count: 10 }]);
    ev = await evaluateRoomAnomalyAlerts(env.DB, t);
    expect(ev.firing.room_message_failed).toBe(1);
    expect((await readMetricsFiring()).room_message_failed).toBe(1);
    t += 11 * 60_000;
    expect((await evaluateRoomAnomalyAlerts(env.DB, t)).firing.room_message_failed).toBe(0);

    // 4) resume_refused_rate: 15 ok + 5 refused = 20 samples, 25% >= 20% -> FIRES；16 分鐘後恢復
    await recordRoomRuntimeSignals(env.DB, [
      { event: "resume", outcome: "ok", count: 15 },
      { event: "resume", outcome: "refused", count: 5 },
    ]);
    ev = await evaluateRoomAnomalyAlerts(env.DB, t);
    expect(ev.firing.resume_refused_rate).toBe(1);
    expect((await readMetricsFiring()).resume_refused_rate).toBe(1);
    t += 16 * 60_000;
    expect((await evaluateRoomAnomalyAlerts(env.DB, t)).firing.resume_refused_rate).toBe(0);

    // 5) lead_paused: 10 次 -> FIRES；16 分鐘後恢復
    await recordRoomRuntimeSignals(env.DB, [{ event: "lead", outcome: "paused", count: 10 }]);
    ev = await evaluateRoomAnomalyAlerts(env.DB, t);
    expect(ev.firing.lead_paused).toBe(1);
    expect((await readMetricsFiring()).lead_paused).toBe(1);
    t += 16 * 60_000;
    expect((await evaluateRoomAnomalyAlerts(env.DB, t)).firing.lead_paused).toBe(0);

    // 6) room_review_error: 3 次（cards/accounts/text 合計）-> FIRES；16 分鐘後恢復
    await bumpOp(env.DB, "room_review", "cards", "error", 2);
    await bumpOp(env.DB, "room_review", "accounts", "error", 1);
    ev = await evaluateRoomAnomalyAlerts(env.DB, t);
    expect(ev.firing.room_review_error).toBe(1);
    expect((await readMetricsFiring()).room_review_error).toBe(1);
    t += 16 * 60_000;
    expect((await evaluateRoomAnomalyAlerts(env.DB, t)).firing.room_review_error).toBe(0);
  });

  it("tunable thresholds via /v1/moderation/room-alerts enforce RBAC, audit, and immediately govern firing", async () => {
    const adminId = await makeReviewer(71001);
    await env.DB.prepare("UPDATE reviewers SET role = 'manager' WHERE member_id = ?").bind(adminId).run();
    await makeReviewer(71002);
    await makeMember(71003);
    await makeAgent(71007);

    // 一般玩家與 AI 審核員皆被拒
    expect((await req("/v1/moderation/room-alerts", { headers: bearer("playerA") })).status).toBe(403);
    expect((await req("/v1/moderation/room-alerts", { headers: bearer("agent") })).status).toBe(403);

    // 一般審核員可讀不可改
    const revGet = await req("/v1/moderation/room-alerts", { headers: bearer("reviewer") });
    expect(revGet.status).toBe(200);
    const revBody = (await revGet.json()) as { thresholds: typeof DEFAULT_ROOM_ALERT_THRESHOLDS; canEdit: boolean };
    expect(revBody.thresholds).toEqual(DEFAULT_ROOM_ALERT_THRESHOLDS);
    expect(revBody.canEdit).toBe(false);

    const revPut = await req("/v1/moderation/room-alerts", {
      method: "PUT",
      headers: { ...bearer("reviewer"), "Content-Type": "application/json" },
      body: JSON.stringify({ thresholds: { leadPausedThreshold: 3 }, operationId: crypto.randomUUID() }),
    });
    expect(revPut.status).toBe(403);

    // 主管（communityAdmin）可更新，帶稽核與重放擋牆；且不污染 moderation_metrics
    const adminOpId = crypto.randomUUID();
    const adminPut = await req("/v1/moderation/room-alerts", {
      method: "PUT",
      headers: { ...bearer("admin"), "Content-Type": "application/json" },
      body: JSON.stringify({ thresholds: { leadPausedThreshold: 3 }, operationId: adminOpId }),
    });
    expect(adminPut.status).toBe(200);
    expect(((await adminPut.json()) as { thresholds: { leadPausedThreshold: number } }).thresholds.leadPausedThreshold).toBe(3);

    // 越界值被拒
    const badPut = await req("/v1/moderation/room-alerts", {
      method: "PUT",
      headers: { ...bearer("admin"), "Content-Type": "application/json" },
      body: JSON.stringify({ thresholds: { entryErrorRate: 0 }, operationId: crypto.randomUUID() }),
    });
    expect(badPut.status).toBe(400);

    // 新門檻立刻生效：3 次 lead_paused 就觸發
    await recordRoomRuntimeSignals(env.DB, [{ event: "lead", outcome: "paused", count: 3 }]);
    const ev = await evaluateRoomAnomalyAlerts(env.DB, BASE_NOW);
    expect(ev.firing.lead_paused).toBe(1);

    const audit = await env.DB.prepare("SELECT action, subject_kind, subject_id FROM audit_log WHERE operation_id = ?").bind(adminOpId).first();
    expect(audit).toEqual({ action: "update", subject_kind: "community_settings", subject_id: "room_alert_thresholds" });
    const modMetricCount = await env.DB.prepare("SELECT COUNT(*) AS n FROM moderation_metrics").first<{ n: number }>();
    expect(modMetricCount?.n).toBe(0);
    // 4xx 拒絕計為 denied，不混入 error
    const metricsAfter = await opsMetrics(env.DB);
    expect(metricsAfter).toContain('hearthroom_room_alerts_total{operation="settings",outcome="denied"} 2');
    expect(metricsAfter).not.toContain('hearthroom_room_alerts_total{operation="settings",outcome="error"}');
  });

  it("aborts cleanly on transient D1 read error without wiping alert state or firing lifetime totals, and handles counter reset", async () => {
    // 先累積一筆歷史 room_unhealthy 並過了 15 分鐘視窗恢復為 0
    await recordRoomRuntimeSignals(env.DB, [{ event: "message", outcome: "room_unhealthy", count: 5 }]);
    await evaluateRoomAnomalyAlerts(env.DB, BASE_NOW);
    const recovered = await evaluateRoomAnomalyAlerts(env.DB, BASE_NOW + 16 * 60_000);
    expect(recovered.firing.room_unhealthy).toBe(0);

    // 模擬 community_settings 暫時讀取失敗 -> 必須拋錯中止，絕不把 prev 歸零並重送歷史 5 筆誤響
    const brokenDb = {
      prepare(sql: string) {
        if (sql.includes("FROM community_settings")) {
          return {
            bind() {
              return { first: async () => { throw new Error("D1 transient error"); } };
            },
          };
        }
        return env.DB.prepare(sql);
      },
    } as unknown as D1Database;
    await expect(evaluateRoomAnomalyAlerts(brokenDb, BASE_NOW + 17 * 60_000)).rejects.toThrow("D1 transient error");
    expect((await readMetricsFiring()).room_unhealthy).toBe(0);

    // 模擬 ops_metrics 重置（cur < prev）後新進 2 筆 -> 正確計算 delta=2 並觸發
    await env.DB.prepare("UPDATE ops_metrics SET value = 2 WHERE metric = 'room_runtime' AND operation = 'message' AND outcome = 'room_unhealthy'").run();
    const afterReset = await evaluateRoomAnomalyAlerts(env.DB, BASE_NOW + 18 * 60_000);
    expect(afterReset.firing.room_unhealthy).toBe(1);
  });

  it("overdue / expiring / unreviewable room report alerts: silent when healthy or QA-only, sanitized Discord alert when broken, respects cooldown", async () => {
    const reporterId = await makeMember(71003);
    const targetId = await makeMember(71004);
    const reviewerId = await makeReviewer(71002);
    await env.DB.prepare("UPDATE members SET handle = ? WHERE id = ?").bind("secret_bad_nick", targetId).run();

    const bridgeFor = (targetAccountKey: string, text: string): RoomReportBridge => ({
      async extractEvidence({ roomCode }) {
        return {
          ok: true,
          evidence: {
            roomCode,
            targetAccountKey,
            cardId: 100001,
            cardVersion: "v2.0.0",
            restricted: false,
            roomEndedAt: BASE_NOW - 10_000,
            retentionMs: 24 * 3_600_000,
            messages: [{ seq: 1, at: BASE_NOW, speakerRole: "target", asLead: false, text }],
          },
        };
      },
    });

    const sentPayloads: Array<{ url: string; content: string }> = [];
    const mockSend = async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { content: string; allowed_mentions: { parse: string[] } };
      expect(body.allowed_mentions).toEqual({ parse: [] });
      expect(init.redirect).toBe("error");
      sentPayloads.push({ url, content: body.content });
      return new Response(null, { status: 204 });
    };

    // 1. 正常無逾時案件 -> 完全靜默
    const r0 = await deliverRoomReportDeadlineAlerts(env.DB, WEBHOOK, BASE_NOW, mockSend);
    expect(r0.sent).toEqual([]);
    expect(sentPayloads).toHaveLength(0);

    // 2. QA 測試帳號逾時案件 -> 必須忽略（不騷擾正式審核員）
    const qaRep = await makeMember(71005);
    const qaTgt = await makeMember(71006);
    await env.DB.prepare("UPDATE members SET account_class = 'test' WHERE id IN (?, ?)").bind(qaRep, qaTgt).run();
    const qaCase = await submitRoomReport(env.DB, {
      reporterId: qaRep,
      roomCode: "QAONLYROOM",
      targetMemberId: "m_qa_t",
      reason: "abuse",
      note: "qa secret note",
      operationId: crypto.randomUUID(),
      roomBridge: bridgeFor(qaTgt, "QA PRIVATE CHAT"),
      now: BASE_NOW,
    });
    await env.DB.prepare("UPDATE room_report_groups SET due_at = ? WHERE id = ?").bind(BASE_NOW - 10_000, qaCase.groupId).run();
    const rQa = await deliverRoomReportDeadlineAlerts(env.DB, WEBHOOK, BASE_NOW, mockSend);
    expect(rQa.sent).toEqual([]);
    expect(sentPayloads).toHaveLength(0);

    // 3. 故意製造一般帳號已逾時 + 證據快到期案件 -> 必須送出脫敏 Discord 提醒
    const normalCase = await submitRoomReport(env.DB, {
      reporterId,
      roomCode: "SECRETROOM",
      targetMemberId: "m_t",
      reason: "abuse",
      note: "DO NOT LEAK NOTE",
      operationId: crypto.randomUUID(),
      roomBridge: bridgeFor(targetId, "CONFIDENTIAL PLAYER INSULT"),
      now: BASE_NOW,
    });
    // 未逾時且證據未到期時仍保持靜默
    expect((await deliverRoomReportDeadlineAlerts(env.DB, WEBHOOK, BASE_NOW + 60_000, mockSend)).sent).toEqual([]);

    // 推進到逾時（>72h）且將證據到期日拉到 12 小時內（<48h 提前量）
    const overdueNow = BASE_NOW + 73 * 3_600_000;
    await env.DB.prepare("UPDATE room_report_evidence SET expires_at = ? WHERE group_id = ?")
      .bind(overdueNow + 12 * 3_600_000, normalCase.groupId).run();

    const r1 = await deliverRoomReportDeadlineAlerts(env.DB, WEBHOOK, overdueNow, mockSend);
    expect(r1.sent).toEqual(["overdue_open", "expiring_open"]);
    expect(sentPayloads).toHaveLength(1);
    const msg = sentPayloads[0].content;
    expect(msg).toContain("已逾時未結案：1 件");
    expect(msg).toContain("證據即將到期未結案：1 件");
    expect(msg).toContain(normalCase.groupId);
    expect(msg).toContain("https://sukisuki.ai/review/rooms");
    // 嚴格檢查：零對話原文、零暱稱、零房間代碼、零 note
    expect(msg).not.toContain("CONFIDENTIAL PLAYER INSULT");
    expect(msg).not.toContain("DO NOT LEAK NOTE");
    expect(msg).not.toContain("secret_bad_nick");
    expect(msg).not.toContain("SECRETROOM");

    // 4. 冷卻期內（1 小時後）再跑 -> 不重複洗頻
    const rCooldown = await deliverRoomReportDeadlineAlerts(env.DB, WEBHOOK, overdueNow + 3_600_000, mockSend);
    expect(rCooldown.sent).toEqual([]);
    expect(rCooldown.cooledDown).toEqual(["overdue_open", "expiring_open"]);
    expect(sentPayloads).toHaveLength(1);

    // 5. 超過 12 小時冷卻且仍未結案 -> 再次提醒
    const rAfterCooldown = await deliverRoomReportDeadlineAlerts(env.DB, WEBHOOK, overdueNow + 13 * 3_600_000, mockSend);
    expect(rAfterCooldown.sent).toEqual(["overdue_open", "expiring_open"]);
    expect(sentPayloads).toHaveLength(2);

    // 6. 唯一人類審核員離職（unreviewable_open）-> 新類別立即通知（不受前兩類冷卻限制）
    await env.DB.prepare("UPDATE reviewers SET revoked_at = ? WHERE member_id = ?").bind(overdueNow, reviewerId).run();
    const rUnrev = await deliverRoomReportDeadlineAlerts(env.DB, WEBHOOK, overdueNow + 13 * 3_600_000 + 60_000, mockSend);
    expect(rUnrev.sent).toEqual(["unreviewable_open"]);
    expect(sentPayloads).toHaveLength(3);
    expect(sentPayloads[2].content).toContain("無可審核人員");

    // 7. 案件結案清零後冷卻自動清除；2 小時內出現新逾時案應立即提醒，不需等 12 小時
    await env.DB.prepare("UPDATE room_report_groups SET closed_at = ? WHERE id = ?").bind(overdueNow + 14 * 3_600_000, normalCase.groupId).run();
    await env.DB.prepare("UPDATE reviewers SET revoked_at = NULL WHERE member_id = ?").bind(reviewerId).run();
    const rClear = await deliverRoomReportDeadlineAlerts(env.DB, WEBHOOK, overdueNow + 14 * 3_600_000, mockSend);
    expect(rClear.sent).toEqual([]);
    const secondCase = await submitRoomReport(env.DB, {
      reporterId,
      roomCode: "SECONDROOM",
      targetMemberId: "m_t2",
      reason: "spam",
      operationId: crypto.randomUUID(),
      roomBridge: bridgeFor(targetId, "ANOTHER SECRET"),
      now: overdueNow + 14 * 3_600_000,
    });
    const reopenNow = overdueNow + 15 * 3_600_000;
    await env.DB.prepare("UPDATE room_report_groups SET due_at = ? WHERE id = ?").bind(reopenNow - 1_000, secondCase.groupId).run();
    const rImmediate = await deliverRoomReportDeadlineAlerts(env.DB, WEBHOOK, reopenNow, mockSend);
    expect(rImmediate.sent).toEqual(["overdue_open"]);
    expect(sentPayloads).toHaveLength(4);
    expect(sentPayloads[3].content).toContain(secondCase.groupId);
    expect(sentPayloads[3].content).not.toContain("ANOTHER SECRET");
    expect(sentPayloads[3].content).not.toContain("SECONDROOM");
  });
});
