import { WorkerEntrypoint } from "cloudflare:workers";
import { auditStmt } from "./audit";
import { everyoneHas, ROOM_AI_GATE_TTL_MS } from "./feature-gates";
import { flushMetrics } from "./metrics-buffer";
import { bumpOp } from "./ops-metrics";
import { HttpError, type Env } from "./types";

/**
 * 聯機房間異常告警與內部遙測接收（選項 B）。
 *
 * 1. `RoomTelemetryEntrypoint`：僅供 Cloudflare Service Binding 呼叫的具名 WorkerEntrypoint（絕非公開網址），
 *    只收固定白名單內的 `(event, outcome, count)`，絕不收房間碼、會員編號或任何內容，寫入 `ops_metrics`。
 * 2. 可調門檻：存於 `community_settings['room_alert_thresholds']`（零新遷移），預設皆帶低流量樣本底線，
 *    避免極低流量時單次失敗誤響。
 * 3. 每分鐘由 `RANK_RETRY_CRON` 執行 `evaluateRoomAnomalyAlerts`，依滾動時間窗計出五項固定訊號的 `0/1` 狀態
 *    存於 `community_settings['room_alert_state']`，再由 `/metrics` 以低基數 gauge
 *    `hearthroom_room_alert_firing{signal="..."}` 輸出給既有 Harbor Prometheus → Alertmanager → Discord。
 */

/** 一間房最多 32 位玩家加 32 位觀戰。 */
const ROOM_PEOPLE_MAX = 64;

export const ROOM_ALERT_SIGNALS = [
  "entry_error_rate",
  "room_unhealthy",
  "room_message_failed",
  "resume_refused_rate",
  "lead_paused",
  "room_review_error",
] as const;
export type RoomAlertSignal = (typeof ROOM_ALERT_SIGNALS)[number];

export const ROOM_ALERT_THRESHOLDS_SETTING_KEY = "room_alert_thresholds";
export const ROOM_ALERT_STATE_SETTING_KEY = "room_alert_state";

export const ALLOWED_ROOM_RUNTIME_SIGNALS = {
  resume: ["ok", "refused"],
  message: ["room_unhealthy", "room_message_failed"],
  lead: ["paused"],
} as const;
export type RoomRuntimeEvent = keyof typeof ALLOWED_ROOM_RUNTIME_SIGNALS;

const MAX_TELEMETRY_BATCH = 20;
const MAX_TELEMETRY_COUNT = 10_000;
const MAX_WINDOW_MINUTES = 60;
const MAX_BUCKETS = 65;

export interface RoomAlertThresholds {
  /** 開房／進房／邀請／下一間失敗率門檻（僅計 error，不計正常 4xx denied）。 */
  entryErrorRate: number;
  /** 開房／進房最低樣本數底線（success + error）。 */
  entryErrorMinSamples: number;
  /** 開房／進房最低錯誤次數底線。 */
  entryErrorMinErrors: number;
  /** 開房／進房觀察視窗（分鐘）。 */
  entryWindowMinutes: number;

  /** 同房多人出錯（room_unhealthy）視窗內次數門檻。 */
  roomUnhealthyThreshold: number;
  roomUnhealthyWindowMinutes: number;

  /** 訊息處理失敗（room_message_failed）視窗內次數門檻。 */
  roomMessageFailedThreshold: number;
  roomMessageFailedWindowMinutes: number;

  /** 續連被拒率門檻（refused / (ok + refused)）。 */
  resumeRefusedRate: number;
  /** 續連最低樣本數底線。 */
  resumeRefusedMinSamples: number;
  /** 續連最低被拒次數底線。 */
  resumeRefusedMinRefused: number;
  resumeWindowMinutes: number;

  /** 遊戲停住無人接手（lead_paused）視窗內次數趨勢門檻。 */
  leadPausedThreshold: number;
  leadPausedWindowMinutes: number;

  /** 進行中房間 5 分鐘定期複查（cards／accounts／text）連續失敗次數門檻。 */
  roomReviewErrorThreshold: number;
  roomReviewWindowMinutes: number;

  /** 未結案檢舉證據到期前幾小時提前提醒審核員。 */
  reportExpiringLeadHours: number;
  /** 檢舉逾時／到期提醒的同類冷卻時間（小時），避免每輪重複洗頻。 */
  reportReminderCooldownHours: number;
}

export const DEFAULT_ROOM_ALERT_THRESHOLDS: Readonly<RoomAlertThresholds> = {
  entryErrorRate: 0.05,
  entryErrorMinSamples: 20,
  entryErrorMinErrors: 3,
  entryWindowMinutes: 15,
  roomUnhealthyThreshold: 2,
  roomUnhealthyWindowMinutes: 10,
  roomMessageFailedThreshold: 10,
  roomMessageFailedWindowMinutes: 10,
  resumeRefusedRate: 0.2,
  resumeRefusedMinSamples: 20,
  resumeRefusedMinRefused: 5,
  resumeWindowMinutes: 15,
  leadPausedThreshold: 10,
  leadPausedWindowMinutes: 15,
  roomReviewErrorThreshold: 3,
  roomReviewWindowMinutes: 15,
  reportExpiringLeadHours: 48,
  reportReminderCooldownHours: 12,
};

interface ThresholdSpec {
  min: number;
  max: number;
  integer: boolean;
}

const THRESHOLD_SPECS: Readonly<Record<keyof RoomAlertThresholds, ThresholdSpec>> = {
  entryErrorRate: { min: 0.005, max: 1, integer: false },
  entryErrorMinSamples: { min: 1, max: 100_000, integer: true },
  entryErrorMinErrors: { min: 1, max: 10_000, integer: true },
  entryWindowMinutes: { min: 1, max: MAX_WINDOW_MINUTES, integer: true },
  roomUnhealthyThreshold: { min: 1, max: 1_000, integer: true },
  roomUnhealthyWindowMinutes: { min: 1, max: MAX_WINDOW_MINUTES, integer: true },
  roomMessageFailedThreshold: { min: 1, max: 10_000, integer: true },
  roomMessageFailedWindowMinutes: { min: 1, max: MAX_WINDOW_MINUTES, integer: true },
  resumeRefusedRate: { min: 0.01, max: 1, integer: false },
  resumeRefusedMinSamples: { min: 1, max: 100_000, integer: true },
  resumeRefusedMinRefused: { min: 1, max: 10_000, integer: true },
  resumeWindowMinutes: { min: 1, max: MAX_WINDOW_MINUTES, integer: true },
  leadPausedThreshold: { min: 1, max: 10_000, integer: true },
  leadPausedWindowMinutes: { min: 1, max: MAX_WINDOW_MINUTES, integer: true },
  roomReviewErrorThreshold: { min: 1, max: 1_000, integer: true },
  roomReviewWindowMinutes: { min: 1, max: MAX_WINDOW_MINUTES, integer: true },
  reportExpiringLeadHours: { min: 1, max: 336, integer: true },
  reportReminderCooldownHours: { min: 1, max: 168, integer: true },
};

export interface RoomAlertCounters {
  entrySuccess: number;
  entryError: number;
  roomUnhealthy: number;
  roomMessageFailed: number;
  resumeOk: number;
  resumeRefused: number;
  leadPaused: number;
  roomReviewError: number;
}

interface RoomAlertBucket {
  at: number;
  delta: RoomAlertCounters;
}

interface RoomAlertState {
  updatedAt: number;
  lastCounters: RoomAlertCounters;
  buckets: RoomAlertBucket[];
  firing: Record<RoomAlertSignal, 0 | 1>;
}

const ZERO_COUNTERS = (): RoomAlertCounters => ({
  entrySuccess: 0,
  entryError: 0,
  roomUnhealthy: 0,
  roomMessageFailed: 0,
  resumeOk: 0,
  resumeRefused: 0,
  leadPaused: 0,
  roomReviewError: 0,
});

const ZERO_FIRING = (): Record<RoomAlertSignal, 0 | 1> => ({
  entry_error_rate: 0,
  room_unhealthy: 0,
  room_message_failed: 0,
  resume_refused_rate: 0,
  lead_paused: 0,
  room_review_error: 0,
});

function isAllowedRoomRuntimeSignal(
  event: unknown,
  outcome: unknown,
): event is RoomRuntimeEvent {
  if (typeof event !== "string" || typeof outcome !== "string") return false;
  if (!Object.hasOwn(ALLOWED_ROOM_RUNTIME_SIGNALS, event)) return false;
  return (ALLOWED_ROOM_RUNTIME_SIGNALS[event as RoomRuntimeEvent] as readonly string[]).includes(outcome);
}

/**
 * 嚴格檢驗來自房間 Worker 的內部遙測批次：
 * - 只允許 `{ event, outcome, count }` 三個欄位（夾帶任何額外欄位如 roomCode／memberId／text 一律拒收）。
 * - `(event, outcome)` 必須落在固定白名單內，count 必須為 `1..10_000` 的安全整數。
 */
export function validateRoomTelemetryBatch(raw: unknown): {
  valid: Array<{ event: RoomRuntimeEvent; outcome: string; count: number }>;
  rejected: number;
} {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_TELEMETRY_BATCH) {
    return { valid: [], rejected: Array.isArray(raw) ? raw.length : 1 };
  }
  const aggregated = new Map<string, { event: RoomRuntimeEvent; outcome: string; count: number }>();
  let rejected = 0;

  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      rejected += 1;
      continue;
    }
    const keys = Object.keys(item);
    if (keys.length !== 3 || !keys.every((k) => k === "event" || k === "outcome" || k === "count")) {
      rejected += 1;
      continue;
    }
    const rec = item as Record<string, unknown>;
    if (!isAllowedRoomRuntimeSignal(rec.event, rec.outcome)) {
      rejected += 1;
      continue;
    }
    if (typeof rec.count !== "number" || !Number.isSafeInteger(rec.count) || rec.count < 1 || rec.count > MAX_TELEMETRY_COUNT) {
      rejected += 1;
      continue;
    }
    const key = `${rec.event}:${rec.outcome}`;
    const existing = aggregated.get(key);
    if (existing) {
      existing.count = Math.min(MAX_TELEMETRY_COUNT, existing.count + rec.count);
    } else {
      aggregated.set(key, { event: rec.event, outcome: rec.outcome as string, count: rec.count });
    }
  }
  return { valid: [...aggregated.values()], rejected };
}

/** 把驗證通過的房間執行期計數寫入 `ops_metrics`（kind=`room_runtime`）。 */
export async function recordRoomRuntimeSignals(
  db: D1Database,
  rawEvents: unknown,
): Promise<{ accepted: number; rejected: number }> {
  const { valid, rejected } = validateRoomTelemetryBatch(rawEvents);
  if (valid.length === 0) {
    await bumpOp(db, "room_alerts", "telemetry_ingest", "denied").catch(() => undefined);
    return { accepted: 0, rejected };
  }
  let accepted = 0;
  for (const item of valid) {
    await bumpOp(
      db,
      "room_runtime",
      item.event,
      item.outcome as "ok" | "refused" | "room_unhealthy" | "room_message_failed" | "paused",
      item.count,
    );
    accepted += item.count;
  }
  await bumpOp(db, "room_alerts", "telemetry_ingest", "success").catch(() => undefined);
  return { accepted, rejected };
}

/**
 * 主站對房間 Worker 開放的具名內部 RPC 入口（Service Binding 專用，不掛載任何公開 HTTP 路由）。
 * 僅在 `rooms/wrangler.toml` 第二班加上 `entrypoint = "RoomTelemetryEntrypoint"` 後啟用。
 */
export class RoomTelemetryEntrypoint extends WorkerEntrypoint<Env> {
  async recordRoomSignals(events: unknown): Promise<{ accepted: number; rejected: number }> {
    return recordRoomRuntimeSignals(this.env.DB, events);
  }
  /**
   * 房間共同 AI 對房裡每一位（站內成員編號）是不是都開著。房間服務每次叫 AI 前都問，自己不記；
   * 這裡最多用 5 秒前的，關掉後才停得夠快。不記是誰問的。
   */
  async roomAiOpen(people: unknown): Promise<boolean> {
    if (!Array.isArray(people) || people.length === 0 || people.length > ROOM_PEOPLE_MAX || !people.every((p) => typeof p === "string" && p.length > 0)) return false;
    return everyoneHas(this.env.DB, "room_ai", people, ROOM_AI_GATE_TTL_MS);
  }
}

function parseThresholds(raw: string | null | undefined): RoomAlertThresholds {
  const base: RoomAlertThresholds = { ...DEFAULT_ROOM_ALERT_THRESHOLDS };
  if (!raw) return base;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return base;
    const rec = parsed as Record<string, unknown>;
    for (const key of Object.keys(THRESHOLD_SPECS) as Array<keyof RoomAlertThresholds>) {
      const val = rec[key];
      const spec = THRESHOLD_SPECS[key];
      if (typeof val !== "number" || !Number.isFinite(val)) continue;
      if (spec.integer && !Number.isSafeInteger(val)) continue;
      if (val < spec.min || val > spec.max) continue;
      base[key] = val;
    }
  } catch {
    return base;
  }
  return base;
}

async function readRoomAlertThresholdsStrict(db: D1Database): Promise<RoomAlertThresholds> {
  const row = await db
    .prepare("SELECT value FROM community_settings WHERE key = ?")
    .bind(ROOM_ALERT_THRESHOLDS_SETTING_KEY)
    .first<{ value: string }>();
  return parseThresholds(row?.value);
}

export async function readRoomAlertThresholds(db: D1Database): Promise<RoomAlertThresholds> {
  return readRoomAlertThresholdsStrict(db).catch(() => ({ ...DEFAULT_ROOM_ALERT_THRESHOLDS }));
}

export async function writeRoomAlertThresholds(
  db: D1Database,
  patch: Record<string, unknown>,
  actor: { memberId: string; kind: "human" },
  operationId: string,
  now = Date.now(),
): Promise<{ before: RoomAlertThresholds; after: RoomAlertThresholds }> {
  const allowedKeys = new Set<string>(Object.keys(THRESHOLD_SPECS));
  const unknown = Object.keys(patch).filter((k) => !allowedKeys.has(k));
  if (unknown.length > 0 || Object.keys(patch).length === 0) {
    throw new HttpError(400, "invalid_arguments");
  }

  const before = await readRoomAlertThresholds(db);
  const after: RoomAlertThresholds = { ...before };

  for (const [k, v] of Object.entries(patch)) {
    const key = k as keyof RoomAlertThresholds;
    const spec = THRESHOLD_SPECS[key];
    if (typeof v !== "number" || !Number.isFinite(v)) {
      throw new HttpError(400, "invalid_arguments");
    }
    if (spec.integer && !Number.isSafeInteger(v)) {
      throw new HttpError(400, "invalid_arguments");
    }
    if (v < spec.min || v > spec.max) {
      throw new HttpError(400, "invalid_arguments");
    }
    after[key] = v;
  }

  const serialized = JSON.stringify(after);
  await db.batch([
    db
      .prepare(
        `INSERT INTO community_settings (key, value, updated_by, updated_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      )
      .bind(ROOM_ALERT_THRESHOLDS_SETTING_KEY, serialized, actor.memberId, now),
    auditStmt(db, {
      subjectKind: "community_settings",
      subjectId: ROOM_ALERT_THRESHOLDS_SETTING_KEY,
      actorMemberId: actor.memberId,
      actorKind: actor.kind,
      action: "update",
      before,
      after,
      operationId,
      now,
    }),
  ]);
  await bumpOp(db, "room_alerts", "settings", "success").catch(() => undefined);
  return { before, after };
}

function safeNonNeg(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
}

function parseCounters(raw: unknown): RoomAlertCounters {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return ZERO_COUNTERS();
  const r = raw as Record<string, unknown>;
  return {
    entrySuccess: safeNonNeg(r.entrySuccess),
    entryError: safeNonNeg(r.entryError),
    roomUnhealthy: safeNonNeg(r.roomUnhealthy),
    roomMessageFailed: safeNonNeg(r.roomMessageFailed),
    resumeOk: safeNonNeg(r.resumeOk),
    resumeRefused: safeNonNeg(r.resumeRefused),
    leadPaused: safeNonNeg(r.leadPaused),
    roomReviewError: safeNonNeg(r.roomReviewError),
  };
}

function parseAlertState(raw: string | null | undefined): RoomAlertState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const r = parsed as Record<string, unknown>;
    const firing = ZERO_FIRING();
    if (r.firing && typeof r.firing === "object" && !Array.isArray(r.firing)) {
      const f = r.firing as Record<string, unknown>;
      for (const sig of ROOM_ALERT_SIGNALS) {
        firing[sig] = f[sig] === 1 ? 1 : 0;
      }
    }
    const buckets: RoomAlertBucket[] = Array.isArray(r.buckets)
      ? r.buckets
          .filter((b): b is Record<string, unknown> => !!b && typeof b === "object" && !Array.isArray(b) && typeof (b as Record<string, unknown>).at === "number")
          .slice(-MAX_BUCKETS)
          .map((b) => ({ at: b.at as number, delta: parseCounters(b.delta) }))
      : [];
    return {
      updatedAt: typeof r.updatedAt === "number" && Number.isFinite(r.updatedAt) ? r.updatedAt : 0,
      lastCounters: parseCounters(r.lastCounters),
      buckets,
      firing,
    };
  } catch {
    return null;
  }
}

export async function readRoomAlertFiringState(db: D1Database): Promise<{
  firing: Record<RoomAlertSignal, 0 | 1>;
  updatedAt: number | null;
}> {
  const row = await db
    .prepare("SELECT value FROM community_settings WHERE key = ?")
    .bind(ROOM_ALERT_STATE_SETTING_KEY)
    .first<{ value: string }>()
    .catch(() => null);
  const state = parseAlertState(row?.value);
  return {
    firing: state?.firing ?? ZERO_FIRING(),
    updatedAt: state && state.updatedAt > 0 ? state.updatedAt : null,
  };
}

async function readCurrentRoomCounters(db: D1Database): Promise<RoomAlertCounters> {
  const rows = await db
    .prepare("SELECT metric, operation, outcome, value FROM ops_metrics WHERE metric IN ('room_entry', 'room_runtime', 'room_review')")
    .all<{ metric: string; operation: string; outcome: string; value: number }>();
  const c = ZERO_COUNTERS();
  for (const r of rows.results) {
    const val = safeNonNeg(r.value);
    if (r.metric === "room_entry") {
      // 僅看 error 與 success；denied 為正常 4xx（滿房、處分、版本不同）不列入異常失敗率
      if (r.outcome === "success" && (r.operation === "open" || r.operation === "invite" || r.operation === "enter" || r.operation === "next")) {
        c.entrySuccess += val;
      } else if (r.outcome === "error" && (r.operation === "open" || r.operation === "invite" || r.operation === "enter" || r.operation === "next" || r.operation === "attend")) {
        c.entryError += val;
      }
    } else if (r.metric === "room_runtime") {
      if (r.operation === "message" && r.outcome === "room_unhealthy") c.roomUnhealthy += val;
      else if (r.operation === "message" && r.outcome === "room_message_failed") c.roomMessageFailed += val;
      else if (r.operation === "resume" && r.outcome === "ok") c.resumeOk += val;
      else if (r.operation === "resume" && r.outcome === "refused") c.resumeRefused += val;
      else if (r.operation === "lead" && r.outcome === "paused") c.leadPaused += val;
    } else if (r.metric === "room_review") {
      if (r.outcome === "error" && (r.operation === "cards" || r.operation === "accounts" || r.operation === "text")) {
        c.roomReviewError += val;
      }
    }
  }
  return c;
}

function diffCounters(current: RoomAlertCounters, previous: RoomAlertCounters): RoomAlertCounters {
  const d = (cur: number, prev: number) => (cur >= prev ? cur - prev : cur);
  return {
    entrySuccess: d(current.entrySuccess, previous.entrySuccess),
    entryError: d(current.entryError, previous.entryError),
    roomUnhealthy: d(current.roomUnhealthy, previous.roomUnhealthy),
    roomMessageFailed: d(current.roomMessageFailed, previous.roomMessageFailed),
    resumeOk: d(current.resumeOk, previous.resumeOk),
    resumeRefused: d(current.resumeRefused, previous.resumeRefused),
    leadPaused: d(current.leadPaused, previous.leadPaused),
    roomReviewError: d(current.roomReviewError, previous.roomReviewError),
  };
}

function hasNonZeroDelta(d: RoomAlertCounters): boolean {
  return (
    d.entrySuccess > 0 ||
    d.entryError > 0 ||
    d.roomUnhealthy > 0 ||
    d.roomMessageFailed > 0 ||
    d.resumeOk > 0 ||
    d.resumeRefused > 0 ||
    d.leadPaused > 0 ||
    d.roomReviewError > 0
  );
}

function sumWindow(buckets: RoomAlertBucket[], now: number, windowMinutes: number): RoomAlertCounters {
  const cutoff = now - windowMinutes * 60_000;
  const total = ZERO_COUNTERS();
  for (const b of buckets) {
    if (b.at <= cutoff || b.at > now) continue;
    total.entrySuccess += b.delta.entrySuccess;
    total.entryError += b.delta.entryError;
    total.roomUnhealthy += b.delta.roomUnhealthy;
    total.roomMessageFailed += b.delta.roomMessageFailed;
    total.resumeOk += b.delta.resumeOk;
    total.resumeRefused += b.delta.resumeRefused;
    total.leadPaused += b.delta.leadPaused;
    total.roomReviewError += b.delta.roomReviewError;
  }
  return total;
}

export interface RoomAlertEvaluationResult {
  updatedAt: number;
  thresholds: RoomAlertThresholds;
  firing: Record<RoomAlertSignal, 0 | 1>;
  windows: {
    entry: { success: number; error: number; samples: number; rate: number };
    roomUnhealthy: number;
    roomMessageFailed: number;
    resume: { ok: number; refused: number; samples: number; rate: number };
    leadPaused: number;
    roomReviewError: number;
  };
}

/**
 * 每分鐘由排程執行：對齊 `ops_metrics` 累計值、維護滾動視窗增量、依可調門檻與低流量底線
 * 產出五項告警狀態，寫入 `community_settings['room_alert_state']` 供 `/metrics` 暴露給 Prometheus。
 */
export async function evaluateRoomAnomalyAlerts(
  db: D1Database,
  now = Date.now(),
): Promise<RoomAlertEvaluationResult> {
  await flushMetrics(db, { force: true }).catch(() => undefined);
  // 嚴格讀取既有狀態與門檻（不可用 .catch(() => null)）：
  // 暫時性 D1 讀取失敗時必須中止本輪、下分鐘再試，絕不可把 prev 歸零導致累計值一次傾倒誤響告警風暴。
  const [thresholds, prevRow, current] = await Promise.all([
    readRoomAlertThresholdsStrict(db),
    db.prepare("SELECT value FROM community_settings WHERE key = ?").bind(ROOM_ALERT_STATE_SETTING_KEY).first<{ value: string }>(),
    readCurrentRoomCounters(db),
  ]);

  const prev = parseAlertState(prevRow?.value);
  const prevCounters = prev?.lastCounters ?? ZERO_COUNTERS();
  const delta = diffCounters(current, prevCounters);

  const maxWindowMs =
    Math.max(
      thresholds.entryWindowMinutes,
      thresholds.roomUnhealthyWindowMinutes,
      thresholds.roomMessageFailedWindowMinutes,
      thresholds.resumeWindowMinutes,
      thresholds.leadPausedWindowMinutes,
      thresholds.roomReviewWindowMinutes,
    ) * 60_000;

  const buckets = (prev?.buckets ?? []).filter((b) => b.at > now - maxWindowMs && b.at <= now);
  if (hasNonZeroDelta(delta)) {
    const last = buckets.at(-1);
    // 同一分鐘內重複執行（或測試連跑）合併至同一格，避免浪費空間
    if (last && Math.floor(last.at / 60_000) === Math.floor(now / 60_000)) {
      last.at = now;
      last.delta.entrySuccess += delta.entrySuccess;
      last.delta.entryError += delta.entryError;
      last.delta.roomUnhealthy += delta.roomUnhealthy;
      last.delta.roomMessageFailed += delta.roomMessageFailed;
      last.delta.resumeOk += delta.resumeOk;
      last.delta.resumeRefused += delta.resumeRefused;
      last.delta.leadPaused += delta.leadPaused;
      last.delta.roomReviewError += delta.roomReviewError;
    } else {
      buckets.push({ at: now, delta });
    }
  }
  const trimmedBuckets = buckets.slice(-MAX_BUCKETS);

  const entryWin = sumWindow(trimmedBuckets, now, thresholds.entryWindowMinutes);
  const entrySamples = entryWin.entrySuccess + entryWin.entryError;
  const entryRate = entrySamples > 0 ? entryWin.entryError / entrySamples : 0;

  const unhealthyWin = sumWindow(trimmedBuckets, now, thresholds.roomUnhealthyWindowMinutes).roomUnhealthy;
  const msgFailWin = sumWindow(trimmedBuckets, now, thresholds.roomMessageFailedWindowMinutes).roomMessageFailed;

  const resumeWin = sumWindow(trimmedBuckets, now, thresholds.resumeWindowMinutes);
  const resumeSamples = resumeWin.resumeOk + resumeWin.resumeRefused;
  const resumeRate = resumeSamples > 0 ? resumeWin.resumeRefused / resumeSamples : 0;

  const leadPausedWin = sumWindow(trimmedBuckets, now, thresholds.leadPausedWindowMinutes).leadPaused;
  const roomReviewErrorWin = sumWindow(trimmedBuckets, now, thresholds.roomReviewWindowMinutes).roomReviewError;

  const firing: Record<RoomAlertSignal, 0 | 1> = {
    entry_error_rate:
      entrySamples >= thresholds.entryErrorMinSamples &&
      entryWin.entryError >= thresholds.entryErrorMinErrors &&
      entryRate >= thresholds.entryErrorRate
        ? 1
        : 0,
    room_unhealthy: unhealthyWin >= thresholds.roomUnhealthyThreshold ? 1 : 0,
    room_message_failed: msgFailWin >= thresholds.roomMessageFailedThreshold ? 1 : 0,
    resume_refused_rate:
      resumeSamples >= thresholds.resumeRefusedMinSamples &&
      resumeWin.resumeRefused >= thresholds.resumeRefusedMinRefused &&
      resumeRate >= thresholds.resumeRefusedRate
        ? 1
        : 0,
    lead_paused: leadPausedWin >= thresholds.leadPausedThreshold ? 1 : 0,
    room_review_error: roomReviewErrorWin >= thresholds.roomReviewErrorThreshold ? 1 : 0,
  };

  const nextState: RoomAlertState = {
    updatedAt: now,
    lastCounters: current,
    buckets: trimmedBuckets,
    firing,
  };
  await db
    .prepare(
      `INSERT INTO community_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(ROOM_ALERT_STATE_SETTING_KEY, JSON.stringify(nextState), now)
    .run();

  const anyFiring = Object.values(firing).some((v) => v === 1);
  await bumpOp(db, "room_alerts", "evaluate", anyFiring ? "firing" : "success").catch(() => undefined);

  return {
    updatedAt: now,
    thresholds,
    firing,
    windows: {
      entry: { success: entryWin.entrySuccess, error: entryWin.entryError, samples: entrySamples, rate: entryRate },
      roomUnhealthy: unhealthyWin,
      roomMessageFailed: msgFailWin,
      resume: { ok: resumeWin.resumeOk, refused: resumeWin.resumeRefused, samples: resumeSamples, rate: resumeRate },
      leadPaused: leadPausedWin,
      roomReviewError: roomReviewErrorWin,
    },
  };
}
