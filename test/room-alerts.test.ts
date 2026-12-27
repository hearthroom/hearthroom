import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { RoomTelemetryEntrypoint } from "../src/index";
import { bumpOp, opsMetrics } from "../src/ops-metrics";
import {
  DEFAULT_ROOM_ALERT_THRESHOLDS,
  evaluateRoomAnomalyAlerts,
  recordRoomRuntimeSignals,
  validateRoomTelemetryBatch,
  type RoomAlertSignal,
} from "../src/room-alerts";
import {
  deliverNewRoomReportAlerts,
  deliverRoomReportDeadlineAlerts,
} from "../src/room-report-alerts";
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
      expect(init.redirect).toBe("manual");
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

  it("immediate new room-report alert: notifies once with sanitized fields, survives webhook failure with retry, coalesces bursts, and supports test-account readback", async () => {
    const reporterA = await makeMember(71003);
    const reporterB = await makeMember(71002);
    const targetId = await makeMember(71004);
    await env.DB.prepare("UPDATE members SET handle = ? WHERE id = ?").bind("secret_target_handle", targetId).run();

    const bridgeFor = (targetAccountKey: string, text: string, cardId = 100999, cardName = "SecretCardTitle"): RoomReportBridge => ({
      async extractEvidence({ roomCode }) {
        return {
          ok: true,
          evidence: {
            roomCode,
            targetAccountKey,
            cardId,
            cardName,
            cardVersion: "v1.0.0",
            restricted: false,
            roomEndedAt: null,
            retentionMs: 24 * 3_600_000,
            messages: [
              { seq: 1, at: BASE_NOW, speakerRole: "target", asLead: false, text },
              { seq: 2, at: BASE_NOW + 1_000, speakerRole: "target", asLead: false, text: `${text} #2` },
            ],
          },
        };
      },
    });

    const sentPayloads: Array<{ url: string; content: string }> = [];
    let failNextWebhook = false;
    const mockSend = async (url: string, init: RequestInit) => {
      if (failNextWebhook) {
        return new Response("upstream error", { status: 500 });
      }
      const body = JSON.parse(String(init.body)) as { content: string; allowed_mentions: { parse: string[] } };
      expect(body.allowed_mentions).toEqual({ parse: [] });
      expect(init.redirect).toBe("manual");
      sentPayloads.push({ url, content: body.content });
      return new Response(null, { status: 204 });
    };

    // 0. 既有的歷史未結案檢舉（遷移 0253 上線前已存在，room_report_alerts 無對應列）不會被當成新件洗頻
    const oldCase = await submitRoomReport(env.DB, {
      reporterId: reporterA,
      roomCode: "OLDROOM001",
      targetMemberId: "m_old",
      reason: "abuse",
      operationId: crypto.randomUUID(),
      roomBridge: bridgeFor(targetId, "OLD CHAT"),
      now: BASE_NOW - 3_600_000,
    });
    await env.DB.prepare("DELETE FROM room_report_alerts WHERE group_id = ?").bind(oldCase.groupId).run();
    const initCron = await deliverNewRoomReportAlerts(env.DB, WEBHOOK, BASE_NOW, mockSend);
    expect(initCron.sentCount).toBe(0);
    expect(initCron.sentGroupIds).toEqual([]);
    expect(sentPayloads).toHaveLength(0);

    // 1. 新房間檢舉透過真實 HTTP 路由送出 -> 立即發一則脫敏通知（含編號、類別、時間與審核連結；零對話/玩家/卡號/房號）
    const waitTasks: Promise<unknown>[] = [];
    const op1 = crypto.randomUUID();
    const res1 = await worker.fetch(
      new Request("https://c.test/v1/rooms/LIVEALERT1/reports", {
        method: "POST",
        headers: { ...bearer("playerA"), "Content-Type": "application/json" },
        body: JSON.stringify({
          targetMemberId: "m_t1",
          reason: "abuse",
          note: "DO NOT LEAK NOTE",
          operationId: op1,
        }),
      }),
      {
        ...env,
        CARD_REPORT_DISCORD_WEBHOOK: WEBHOOK,
        COMMUNITY_SITE_URL: "https://sukisuki.ai",
        roomReportBridge: bridgeFor(targetId, "SECRET INSULT CONTENT", 884422, "HiddenCardName"),
        roomReportAlertSend: mockSend,
      } as never,
      { waitUntil(p: Promise<unknown>) { waitTasks.push(p); }, passThroughOnException() {} } as never,
    );
    expect(res1.status).toBe(201);
    const body1 = (await res1.json()) as { id: string; groupId: string; shortCode: string };
    expect(body1.shortCode).toMatch(/^RR-/);
    // groupCreated 僅供伺服器內部觸發通知，絕不外洩到玩家回應（防止探測別人是否已檢舉過同一目標）
    expect("groupCreated" in body1).toBe(false);
    await Promise.all(waitTasks.splice(0));
    expect(sentPayloads).toHaveLength(1);
    const firstMsg = sentPayloads[0].content;
    expect(firstMsg).toContain(body1.shortCode);
    expect(firstMsg).toContain("辱罵或騷擾");
    expect(firstMsg).toContain("UTC+8");
    expect(firstMsg).toContain(`https://sukisuki.ai/review/rooms?case=${body1.groupId}`);
    // 嚴格檢查：不帶房間內容、note、玩家、卡號、卡名、房間代碼
    expect(firstMsg).not.toContain("SECRET INSULT CONTENT");
    expect(firstMsg).not.toContain("DO NOT LEAK NOTE");
    expect(firstMsg).not.toContain("secret_target_handle");
    expect(firstMsg).not.toContain("884422");
    expect(firstMsg).not.toContain("HiddenCardName");
    expect(firstMsg).not.toContain("LIVEALERT1");
    expect(firstMsg).not.toContain(reporterA);
    expect(firstMsg).not.toContain(targetId);

    // 2. 重送（同 operationId）、同組補充證據、或另一位檢舉人檢舉同一件 -> 不重複通知
    const replayRes = await worker.fetch(
      new Request("https://c.test/v1/rooms/LIVEALERT1/reports", {
        method: "POST",
        headers: { ...bearer("playerA"), "Content-Type": "application/json" },
        body: JSON.stringify({
          targetMemberId: "m_t1",
          reason: "abuse",
          note: "DO NOT LEAK NOTE",
          operationId: op1,
        }),
      }),
      {
        ...env,
        CARD_REPORT_DISCORD_WEBHOOK: WEBHOOK,
        COMMUNITY_SITE_URL: "https://sukisuki.ai",
        roomReportBridge: bridgeFor(targetId, "SECRET INSULT CONTENT", 884422, "HiddenCardName"),
        roomReportAlertSend: mockSend,
      } as never,
      { waitUntil(p: Promise<unknown>) { waitTasks.push(p); }, passThroughOnException() {} } as never,
    );
    expect(replayRes.status).toBe(200);
    await Promise.all(waitTasks.splice(0));

    // 同檢舉人追加證據 + 第二位檢舉人檢舉同一目標（併入同組，groupCreated=false）
    await submitRoomReport(env.DB, {
      reporterId: reporterA,
      roomCode: "LIVEALERT1",
      targetMemberId: "m_t1",
      anchorSeq: 2,
      reason: "abuse",
      operationId: crypto.randomUUID(),
      roomBridge: bridgeFor(targetId, "FOLLOWUP SECRET"),
      now: Date.now() + 2_000,
    });
    const coReport = await submitRoomReport(env.DB, {
      reporterId: reporterB,
      roomCode: "LIVEALERT1",
      targetMemberId: "m_t1",
      reason: "spam",
      operationId: crypto.randomUUID(),
      roomBridge: bridgeFor(targetId, "SECOND REPORTER SAME CASE"),
      now: Date.now() + 3_000,
    });
    expect(coReport.groupCreated).toBe(false);
    const afterDupCron = await deliverNewRoomReportAlerts(env.DB, WEBHOOK, Date.now() + 120_000, mockSend);
    expect(afterDupCron.sentCount).toBe(0);
    expect(sentPayloads).toHaveLength(1);

    // 3. 通知發送失敗不影響玩家送出檢舉，計入 error，且下輪 1 分鐘排程會重試成功（同時涵蓋測試帳號送件讀回）
    await env.DB.prepare("UPDATE community_settings SET value = json_set(value, '$.lastSentAt', ?) WHERE key = 'room_report_new_alert_state'")
      .bind(Date.now() - 120_000).run();
    failNextWebhook = true;
    const qaRep = await makeMember(71005);
    const qaTgt = await makeMember(71006);
    await env.DB.prepare("UPDATE members SET account_class = 'test', test_generation = 1 WHERE id IN (?, ?)").bind(qaRep, qaTgt).run();
    const prevFetchMe = upstream.fetchMe;
    upstream.fetchMe = async (e, token, provider = "arkolink") => {
      if (token === "qaA") return { accountNumId: 71005, accountClass: "test", testGeneration: 1 };
      return prevFetchMe(e, token, provider);
    };
    const resFail = await worker.fetch(
      new Request("https://c.test/v1/rooms/RETRYROOM1/reports", {
        method: "POST",
        headers: { ...bearer("qaA"), "Content-Type": "application/json" },
        body: JSON.stringify({
          targetMemberId: "m_qa_retry",
          reason: "spam",
          operationId: crypto.randomUUID(),
        }),
      }),
      {
        ...env,
        CARD_REPORT_DISCORD_WEBHOOK: WEBHOOK,
        COMMUNITY_SITE_URL: "https://sukisuki.ai",
        roomReportBridge: bridgeFor(qaTgt, "QA TEST REPORT CHAT", 991122, "QACard"),
        roomReportAlertSend: mockSend,
      } as never,
      { waitUntil(p: Promise<unknown>) { waitTasks.push(p); }, passThroughOnException() {} } as never,
    );
    // 即使通知失敗，玩家仍收到 201 Created！
    expect(resFail.status).toBe(201);
    const failBody = (await resFail.json()) as { groupId: string; shortCode: string };
    await Promise.all(waitTasks.splice(0));
    expect(sentPayloads).toHaveLength(1);

    const metricsOnErr = await opsMetrics(env.DB);
    expect(metricsOnErr).toContain('hearthroom_room_alerts_total{operation="report_reminder",outcome="error"} 1');

    // Webhook 恢復後，下一次排程重試成功（同時驗證無效 site URL 會安全退回預設站址、測試帳號送件可讀回）
    failNextWebhook = false;
    const retried = await deliverNewRoomReportAlerts(env.DB, WEBHOOK, Date.now() + 90_000, mockSend, "");
    expect(retried.sentCount).toBe(1);
    expect(retried.sentGroupIds).toEqual([failBody.groupId]);
    expect(sentPayloads).toHaveLength(2);
    expect(sentPayloads[1].content).toContain(failBody.shortCode);
    expect(sentPayloads[1].content).toContain(`https://sukisuki.ai/review/rooms?case=${failBody.groupId}`);
    expect(sentPayloads[1].content).not.toContain("QA TEST REPORT CHAT");
    expect(sentPayloads[1].content).not.toContain("991122");

    // 確認重試成功後不再重發
    const afterRetry = await deliverNewRoomReportAlerts(env.DB, WEBHOOK, Date.now() + 150_000, mockSend);
    expect(afterRetry.sentCount).toBe(0);
    expect(sentPayloads).toHaveLength(2);

    // 4. 短時間大量檢舉（60 秒內 3 件不同案）-> 合併成一則並寫件數（共 3 件）
    const burstBase = Date.now() + 11 * 60_000;
    const b1 = await submitRoomReport(env.DB, {
      reporterId: reporterA,
      roomCode: "BURSTROOM1",
      targetMemberId: "m_b1",
      reason: "abuse",
      operationId: crypto.randomUUID(),
      roomBridge: bridgeFor(targetId, "BURST 1"),
      now: burstBase,
    });
    const rBurst1 = await deliverNewRoomReportAlerts(env.DB, WEBHOOK, burstBase, mockSend, "https://sukisuki.ai");
    expect(rBurst1.sentCount).toBe(1);
    expect(rBurst1.sentGroupIds).toEqual([b1.groupId]);
    expect(sentPayloads).toHaveLength(3);

    const b2 = await submitRoomReport(env.DB, {
      reporterId: reporterA,
      roomCode: "BURSTROOM2",
      targetMemberId: "m_b2",
      reason: "spam",
      operationId: crypto.randomUUID(),
      roomBridge: bridgeFor(targetId, "BURST 2"),
      now: burstBase + 5_000,
    });
    const b3 = await submitRoomReport(env.DB, {
      reporterId: reporterB,
      roomCode: "BURSTROOM3",
      targetMemberId: "m_b3",
      reason: "other",
      note: "custom burst note",
      operationId: crypto.randomUUID(),
      roomBridge: bridgeFor(targetId, "BURST 3"),
      now: burstBase + 10_000,
    });
    const b4 = await submitRoomReport(env.DB, {
      reporterId: reporterB,
      roomCode: "BURSTROOM4",
      targetMemberId: "m_b4",
      reason: "abuse",
      operationId: crypto.randomUUID(),
      roomBridge: bridgeFor(targetId, "BURST 4"),
      now: burstBase + 15_000,
    });
    // 60 秒內觸發：應合併暫緩，不洗頻
    const held = await deliverNewRoomReportAlerts(env.DB, WEBHOOK, burstBase + 20_000, mockSend, "https://sukisuki.ai");
    expect(held.sentCount).toBe(0);
    expect(held.deferredCount).toBe(3);
    expect(held.skipped).toBe("coalescing");
    expect(sentPayloads).toHaveLength(3);

    // 60 秒窗口結束後由排程一次合併發出 1 則並標明件數 3 件
    const flushed = await deliverNewRoomReportAlerts(env.DB, WEBHOOK, burstBase + 65_000, mockSend);
    expect(flushed.sentCount).toBe(3);
    expect(flushed.sentGroupIds).toEqual([b2.groupId, b3.groupId, b4.groupId]);
    expect(sentPayloads).toHaveLength(4);
    const burstMsg = sentPayloads[3].content;
    expect(burstMsg).toContain("共 3 件");
    expect(burstMsg).toContain(b2.shortCode!);
    expect(burstMsg).toContain(b3.shortCode!);
    expect(burstMsg).toContain(b4.shortCode!);
    expect(burstMsg).toContain("廣告或洗版");
    expect(burstMsg).toContain("其他");
    expect(burstMsg).toContain("https://sukisuki.ai/review/rooms");
    expect(burstMsg).not.toContain("custom burst note");
    expect(burstMsg).not.toContain("BURSTROOM2");

    // 5. 超大突發（55 件）與損壞狀態自癒：精準寫出「共 55 件」、列出前 10 件＋其餘 45 件，且一次標完 55 件不遺漏
    const hugeBase = burstBase + 11 * 60_000;
    const hugeInserts: D1PreparedStatement[] = [];
    for (let i = 0; i < 55; i++) {
      const gid = `huge-group-${String(i).padStart(2, "0")}`;
      const rid = `huge-report-${String(i).padStart(2, "0")}`;
      const code = `RR-HUGE-${String(i).padStart(4, "0")}`;
      hugeInserts.push(
        env.DB.prepare(`
          INSERT INTO room_report_groups (id, short_code, room_code, target_member_id, target_account_class, created_at, due_at, count)
          VALUES (?1, ?2, ?3, ?4, 'normal', ?5, ?6, 1)
        `).bind(gid, code, `HUGERM${String(i).padStart(4, "0")}`, targetId, hugeBase + i, hugeBase + 72 * 3_600_000),
        env.DB.prepare(`
          INSERT INTO room_reports (id, group_id, room_code, reporter_member_id, reporter_code, target_member_id, target_room_member_id, reason, operation_id, created_at, due_at)
          VALUES (?1, ?2, ?3, NULL, 'rc', ?4, 'm_t', 'spam', ?5, ?6, ?7)
        `).bind(rid, gid, `HUGERM${String(i).padStart(4, "0")}`, targetId, `op-${rid}`, hugeBase + i, hugeBase + 72 * 3_600_000),
        env.DB.prepare("INSERT INTO room_report_alerts (group_id, created_at) VALUES (?1, ?2)").bind(gid, hugeBase + i),
      );
    }
    await env.DB.batch(hugeInserts);
    // 模擬 community_settings JSON 意外損毀 -> 應自癒重設並照常送出，不永久靜默
    await env.DB.prepare("UPDATE community_settings SET value = '{broken' WHERE key = 'room_report_new_alert_state'").run();
    const hugeRes = await deliverNewRoomReportAlerts(env.DB, WEBHOOK, hugeBase + 100, mockSend);
    expect(hugeRes.sentCount).toBe(55);
    expect(sentPayloads).toHaveLength(5);
    expect(sentPayloads[4].content).toContain("共 55 件");
    expect(sentPayloads[4].content).toContain("其餘 45 件請於審核後台查看");
    expect(sentPayloads[4].content).toContain("RR-HUGE-0000");
    expect(sentPayloads[4].content).toContain("RR-HUGE-0009");
    expect(sentPayloads[4].content).not.toContain("RR-HUGE-0010");
    const leftPending = await env.DB.prepare("SELECT COUNT(*) AS n FROM room_report_alerts WHERE sent_at IS NULL").first<{ n: number }>();
    expect(leftPending?.n).toBe(0);

    // 6. 並行觸發（CAS 租約防重複）＋發送途中晚落庫但 created_at 更早的案件不會被吞掉
    const raceBase = hugeBase + 11 * 60_000;
    const raceCase = await submitRoomReport(env.DB, {
      reporterId: reporterA,
      roomCode: "RACEROOM01",
      targetMemberId: "m_race",
      reason: "abuse",
      operationId: crypto.randomUUID(),
      roomBridge: bridgeFor(targetId, "RACE CONTENT"),
      now: raceBase,
    });
    let lateInserted = false;
    const lateGroupId = "late-commit-earlier-ts";
    const sendWithLateCommit = async (url: string, init: RequestInit) => {
      if (!lateInserted) {
        lateInserted = true;
        // 模擬另一請求在 Discord HTTP 途中才落庫，且 created_at 比 raceCase 更早（時鐘偏差或 DO 延遲）
        await env.DB.batch([
          env.DB.prepare(`
            INSERT INTO room_report_groups (id, short_code, room_code, target_member_id, target_account_class, created_at, due_at, count)
            VALUES (?1, 'RR-LATE-0001', 'LATEROOM01', ?2, 'normal', ?3, ?4, 1)
          `).bind(lateGroupId, targetId, raceBase - 5_000, raceBase + 72 * 3_600_000),
          env.DB.prepare(`
            INSERT INTO room_reports (id, group_id, room_code, reporter_member_id, reporter_code, target_member_id, target_room_member_id, reason, operation_id, created_at, due_at)
            VALUES ('late-r1', ?1, 'LATEROOM01', ?2, 'rc', ?3, 'm_t', 'other', 'op-late-1', ?4, ?5)
          `).bind(lateGroupId, reporterB, targetId, raceBase - 5_000, raceBase + 72 * 3_600_000),
          env.DB.prepare("INSERT INTO room_report_alerts (group_id, created_at) VALUES (?1, ?2)").bind(lateGroupId, raceBase - 5_000),
        ]);
      }
      return mockSend(url, init);
    };
    const [rRaceA, rRaceB] = await Promise.all([
      deliverNewRoomReportAlerts(env.DB, WEBHOOK, raceBase, sendWithLateCommit, "https://sukisuki.ai"),
      deliverNewRoomReportAlerts(env.DB, WEBHOOK, raceBase, sendWithLateCommit),
    ]);
    expect(rRaceA.sentCount + rRaceB.sentCount).toBe(1);
    expect(sentPayloads).toHaveLength(6);
    // 晚落庫且 created_at 更早的案件 id > max_id，下個窗口準確送出、完全不被吞掉
    const lateFlush = await deliverNewRoomReportAlerts(env.DB, WEBHOOK, raceBase + 65_000, mockSend);
    expect(lateFlush.sentCount).toBe(1);
    expect(lateFlush.sentGroupIds).toEqual([lateGroupId]);
    expect(sentPayloads).toHaveLength(7);
    expect(sentPayloads[6].content).toContain("RR-LATE-0001");

    // 確認計數沿用現有 report_reminder sent/error，無高基數標籤
    const metricsFinal = await opsMetrics(env.DB);
    expect(metricsFinal).toContain('hearthroom_room_alerts_total{operation="report_reminder",outcome="sent"} 7');
    expect(metricsFinal).toContain('hearthroom_room_alerts_total{operation="report_reminder",outcome="error"} 1');
  });

  it("uses real workerd fetch with redirect:manual (3xx rejected without following, sanitized warning without webhook URL)", async () => {
    const reporter = await makeMember(72001);
    const target = await makeMember(72002);
    await makeReviewer(72003);
    const webhookPath = "/api/webhooks/999000111/secret-workerd-token";
    const webhookUrl = `https://discord.com${webhookPath}`;
    const bridge: RoomReportBridge = {
      async extractEvidence() {
        return {
          ok: true,
          evidence: {
            roomCode: "WORKERD01",
            targetAccountKey: target,
            cardId: 100001,
            cardVersion: "v1.0.0",
            restricted: false,
            roomEndedAt: BASE_NOW - 10_000,
            retentionMs: 24 * 3_600_000,
            messages: [{ seq: 1, at: BASE_NOW, speakerRole: "target", asLead: false, text: "PRIVATE" }],
          },
        };
      },
    };
    const submitted = await submitRoomReport(env.DB, {
      reporterId: reporter,
      roomCode: "WORKERD01",
      targetMemberId: "m_t",
      reason: "abuse",
      operationId: crypto.randomUUID(),
      roomBridge: bridge,
      now: BASE_NOW,
    });

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const replies = [
      new Response(null, { status: 302, headers: { Location: "https://evil.example/steal" } }),
      new Response(null, { status: 204 }),
      new Response(null, { status: 302, headers: { Location: "https://evil.example/steal" } }),
      new Response(null, { status: 204 }),
    ];
    let seenRequests = 0;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      // Real workerd Request constructor rejects redirect:"error" before any network I/O.
      const req = new Request(input, init);
      expect(req.redirect).toBe("manual");
      seenRequests++;
      return replies.shift()!;
    });
    try {
      // 1. 302 重定向必須視為失敗且不跟轉（且記錄不含 webhook 網址的錯誤）
      const r302 = await deliverNewRoomReportAlerts(env.DB, webhookUrl, BASE_NOW);
      expect(seenRequests).toBe(1);
      expect(r302.sentCount).toBe(0);
      expect(r302.skipped).toBe("delivery_failed");
      expect(warnSpy).toHaveBeenCalled();
      expect(warnSpy.mock.calls.flat().join(" ")).not.toContain("secret-workerd-token");
      expect(warnSpy.mock.calls.flat().join(" ")).not.toContain("discord.com");

      // 2. 60s 後重試走真 workerd fetch 收到 204 成功落盤
      const rOk = await deliverNewRoomReportAlerts(env.DB, webhookUrl, BASE_NOW + 61_000);
      expect(seenRequests).toBe(2);
      expect(rOk.sentCount).toBe(1);
      expect(rOk.sentGroupIds).toEqual([submitted.groupId]);

      // 3. 逾時定期提醒（deliverRoomReportDeadlineAlerts）同樣走真 workerd fetch：先 302 失敗再 204 成功
      await env.DB.prepare("UPDATE room_report_groups SET due_at = ? WHERE id = ?").bind(BASE_NOW - 1000, submitted.groupId).run();
      const d302 = await deliverRoomReportDeadlineAlerts(env.DB, webhookUrl, BASE_NOW + 62_000);
      expect(seenRequests).toBe(3);
      expect(d302.sent).toEqual([]);
      expect(d302.skipped).toBe("delivery_failed");

      const dOk = await deliverRoomReportDeadlineAlerts(env.DB, webhookUrl, BASE_NOW + 63_000);
      expect(seenRequests).toBe(4);
      expect(dOk.sent).toEqual(["overdue_open"]);

      const metrics = await opsMetrics(env.DB);
      expect(metrics).toContain('hearthroom_room_alerts_total{operation="report_reminder",outcome="error"} 2');
      expect(metrics).toContain('hearthroom_room_alerts_total{operation="report_reminder",outcome="sent"} 2');
      expect(warnSpy.mock.calls.flat().join(" ")).not.toContain("secret-workerd-token");
    } finally {
      fetchSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});
