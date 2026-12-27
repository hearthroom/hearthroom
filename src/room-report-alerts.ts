import { bumpOp } from "./ops-metrics";
import { readRoomAlertThresholds } from "./room-alerts";
import { queryOpenRoomReportAlerts, type RoomReportReason } from "./room-reports";

/**
 * 聯機房間檢舉逾時／證據將到期／無可審核人員提醒。
 *
 * 沿用既有 `CARD_REPORT_DISCORD_WEBHOOK`（與 `deliverCardReportAlerts` 同管道）：
 * - 只查 `closed_at IS NULL AND target_account_class = 'normal'`（自動排除測試帳號）。
 * - 透過 `community_settings['room_report_alert_cooldowns']` 做每類冷卻（預設 12 小時，可調），
 *   同類事件不每分鐘洗頻；一旦清零就自動清除冷卻，下次再發生立即提醒。
 * - 訊息內容嚴格脫敏：只含類別、件數、最多 5 筆單號與審核頁連結，絕不含任何對話原文、暱稱、handle 或房間代碼。
 */

function webhookErrorClass(error: unknown): string {
  if (error instanceof Error) {
    const name = error.name?.trim();
    return name && /^[A-Za-z0-9_.-]{1,64}$/.test(name) ? name : "Error";
  }
  return typeof error;
}

export const ROOM_REPORT_ALERT_COOLDOWNS_SETTING_KEY = "room_report_alert_cooldowns";
export type RoomReportAlertKind = "overdue_open" | "expiring_open" | "unreviewable_open";

interface CooldownEntry {
  sentAt: number;
  count: number;
}
type CooldownMap = Partial<Record<RoomReportAlertKind, CooldownEntry>>;

const LABELS: Readonly<Record<RoomReportAlertKind, string>> = {
  overdue_open: "已逾時未結案",
  expiring_open: "證據即將到期未結案",
  unreviewable_open: "無可審核人員（全員迴避或資格不符）",
};

const HOUR_MS = 3_600_000;

function parseCooldowns(raw: string | null | undefined): CooldownMap {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: CooldownMap = {};
    for (const kind of ["overdue_open", "expiring_open", "unreviewable_open"] as const) {
      const entry = (parsed as Record<string, unknown>)[kind];
      if (
        entry &&
        typeof entry === "object" &&
        !Array.isArray(entry) &&
        typeof (entry as Record<string, unknown>).sentAt === "number" &&
        typeof (entry as Record<string, unknown>).count === "number"
      ) {
        out[kind] = {
          sentAt: (entry as Record<string, unknown>).sentAt as number,
          count: (entry as Record<string, unknown>).count as number,
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export interface RoomReportDeadlineAlertResult {
  sent: RoomReportAlertKind[];
  cooledDown: RoomReportAlertKind[];
  counts: Record<RoomReportAlertKind, number>;
  skipped?: "no_webhook" | "none_due" | "delivery_failed";
}

export async function deliverRoomReportDeadlineAlerts(
  db: D1Database,
  webhook: string | undefined,
  now = Date.now(),
  send: (url: string, init: RequestInit) => Promise<Response> = fetch,
  site = "https://sukisuki.ai",
): Promise<RoomReportDeadlineAlertResult> {
  const zeroCounts: Record<RoomReportAlertKind, number> = {
    overdue_open: 0,
    expiring_open: 0,
    unreviewable_open: 0,
  };
  if (!webhook) {
    return { sent: [], cooledDown: [], counts: zeroCounts, skipped: "no_webhook" };
  }
  if (!/^https:\/\/discord\.com\/api\/webhooks\/\d+\/[\w-]+$/.test(webhook)) {
    throw new Error("Invalid card report webhook configuration");
  }

  const [thresholds, cooldownRow] = await Promise.all([
    readRoomAlertThresholds(db),
    db
      .prepare("SELECT value FROM community_settings WHERE key = ?")
      .bind(ROOM_REPORT_ALERT_COOLDOWNS_SETTING_KEY)
      .first<{ value: string }>()
      .catch(() => null),
  ]);

  const expiringLeadMs = thresholds.reportExpiringLeadHours * HOUR_MS;
  const cooldownMs = thresholds.reportReminderCooldownHours * HOUR_MS;
  const summary = await queryOpenRoomReportAlerts(db, now, expiringLeadMs, 5);

  const counts: Record<RoomReportAlertKind, number> = {
    overdue_open: summary.overdue.total,
    expiring_open: summary.expiring.total,
    unreviewable_open: summary.unreviewable.total,
  };
  const samples: Record<RoomReportAlertKind, string[]> = {
    overdue_open: summary.overdue.groupIds,
    expiring_open: summary.expiring.groupIds,
    unreviewable_open: summary.unreviewable.groupIds,
  };

  const cooldowns = parseCooldowns(cooldownRow?.value);
  let cooldownChanged = false;
  const due: RoomReportAlertKind[] = [];
  const cooledDown: RoomReportAlertKind[] = [];

  for (const kind of ["overdue_open", "expiring_open", "unreviewable_open"] as const) {
    if (counts[kind] === 0) {
      if (cooldowns[kind]) {
        delete cooldowns[kind];
        cooldownChanged = true;
      }
      continue;
    }
    const prev = cooldowns[kind];
    if (prev && now - prev.sentAt < cooldownMs) {
      cooledDown.push(kind);
    } else {
      due.push(kind);
    }
  }

  const saveCooldowns = async () => {
    await db
      .prepare(
        `INSERT INTO community_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(ROOM_REPORT_ALERT_COOLDOWNS_SETTING_KEY, JSON.stringify(cooldowns), now)
      .run();
  };

  if (due.length === 0) {
    if (cooldownChanged) await saveCooldowns();
    if (cooledDown.length > 0) {
      await bumpOp(db, "room_alerts", "report_reminder", "cooldown").catch(() => undefined);
    }
    return { sent: [], cooledDown, counts, skipped: "none_due" };
  }

  const destination = new URL("/review/rooms", site);
  const lines: string[] = ["聯機房間檢舉提醒（僅列類別與單號，不含對話或成員資訊）"];
  for (const kind of due) {
    const ids = samples[kind].length > 0 ? `（單號：${samples[kind].join("、")}${counts[kind] > samples[kind].length ? "…" : ""}）` : "";
    lines.push(`• ${LABELS[kind]}：${counts[kind]} 件${ids}`);
  }
  lines.push(`<${destination.href}>`);

  let threwClass: string | null = null;
  const response = await send(webhook, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content: lines.join("\n"),
      allowed_mentions: { parse: [] },
    }),
  }).catch((error) => {
    threwClass = webhookErrorClass(error);
    return null;
  });

  if (!response?.ok) {
    console.warn(`[room-report-alerts] deadline webhook delivery failed: ${threwClass ?? `http_${response?.status ?? "unknown"}`}`);
    if (cooldownChanged) await saveCooldowns();
    await bumpOp(db, "room_alerts", "report_reminder", "error").catch(() => undefined);
    return { sent: [], cooledDown, counts, skipped: "delivery_failed" };
  }

  for (const kind of due) {
    cooldowns[kind] = { sentAt: now, count: counts[kind] };
  }
  await saveCooldowns();
  await bumpOp(db, "room_alerts", "report_reminder", "sent").catch(() => undefined);
  return { sent: due, cooledDown, counts };
}

/**
 * 新房間檢舉即時提醒（沿用既有 `CARD_REPORT_DISCORD_WEBHOOK` 與 `room_alerts/report_reminder` 計數）：
 * - 新建案件由 `submitRoomReport` 在同一批交易內寫入 `room_report_alerts`（`INSERT OR IGNORE`），
 *   並由 `POST /v1/rooms/:code/reports` 透過 `waitUntil` 立刻送出，不阻塞也不影響玩家送出檢舉。
 * - 每分鐘 `RANK_RETRY_CRON`（`* * * * *`）接手重試失敗件與送出 60 秒內合併的短時間大量檢舉；
 *   無待送件時只讀 `room_report_alerts_pending` 部分索引（0 列讀取）。
 * - 透過單調提交序號 `room_report_alerts.id` 與 `community_settings['room_report_new_alert_state']`
 *   CAS 租約確保同一件只發一次、短時間大量檢舉（不限 50 件）準確合併計數且不漏掉晚落庫的並行件。
 * - 嚴格脫敏：只帶檢舉編號、類別、時間與審核後台連結，絕不帶房間內容、說明、玩家、卡號或房間代碼。
 */
export const ROOM_REPORT_NEW_ALERT_STATE_KEY = "room_report_new_alert_state";
const NEW_ALERT_BURST_WINDOW_MS = 60_000;
const NEW_ALERT_RETRY_MS = 60_000;
const NEW_ALERT_LEASE_MS = 30_000;
const NEW_ALERT_MAX_LISTED = 10;

const REASON_LABELS: Readonly<Record<RoomReportReason, string>> = {
  abuse: "辱罵或騷擾",
  spam: "廣告或洗版",
  other: "其他",
};

interface NewRoomReportAlertState {
  lastSentAt: number;
  nextAt: number;
  leaseUntil: number;
  leaseId: string;
}

const EMPTY_NEW_ALERT_STATE: NewRoomReportAlertState = {
  lastSentAt: 0,
  nextAt: 0,
  leaseUntil: 0,
  leaseId: "",
};

function parseNewAlertState(raw: string | null | undefined): NewRoomReportAlertState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
    return {
      lastSentAt: num(obj.lastSentAt),
      nextAt: num(obj.nextAt),
      leaseUntil: num(obj.leaseUntil),
      leaseId: typeof obj.leaseId === "string" ? obj.leaseId : "",
    };
  } catch {
    return null;
  }
}

function formatUtc8Minute(ms: number): string {
  const shifted = new Date(ms + 8 * HOUR_MS);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())} ${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())} UTC+8`;
}

function reasonLabelOf(reason: string | null | undefined): string {
  if (reason === "abuse" || reason === "spam" || reason === "other") return REASON_LABELS[reason];
  return REASON_LABELS.other;
}

function resolveReviewBaseUrl(site: string | undefined): URL {
  const trimmed = typeof site === "string" ? site.trim() : "";
  try {
    return new URL("/review/rooms", trimmed || "https://sukisuki.ai");
  } catch {
    return new URL("/review/rooms", "https://sukisuki.ai");
  }
}

export interface NewRoomReportAlertResult {
  sentCount: number;
  sentGroupIds: string[];
  deferredCount: number;
  skipped?: "no_webhook" | "none_due" | "coalescing" | "leased" | "delivery_failed";
}

export async function deliverNewRoomReportAlerts(
  db: D1Database,
  webhook: string | undefined,
  now = Date.now(),
  send: (url: string, init: RequestInit) => Promise<Response> = fetch,
  site = "https://sukisuki.ai",
  opts: { burstWindowMs?: number; retryMs?: number } = {},
): Promise<NewRoomReportAlertResult> {
  if (!webhook) {
    return { sentCount: 0, sentGroupIds: [], deferredCount: 0, skipped: "no_webhook" };
  }
  if (!/^https:\/\/discord\.com\/api\/webhooks\/\d+\/[\w-]+$/.test(webhook)) {
    throw new Error("Invalid card report webhook configuration");
  }

  // Validate site URL before touching leases so invalid config never strands a lease.
  const reviewBaseUrl = resolveReviewBaseUrl(site);
  const burstWindowMs = opts.burstWindowMs ?? NEW_ALERT_BURST_WINDOW_MS;
  const retryMs = opts.retryMs ?? NEW_ALERT_RETRY_MS;

  // 0-row fast path when idle (partial index `room_report_alerts_pending`).
  const hasAny = await db
    .prepare("SELECT 1 FROM room_report_alerts WHERE sent_at IS NULL LIMIT 1")
    .first();
  if (!hasAny) {
    return { sentCount: 0, sentGroupIds: [], deferredCount: 0, skipped: "none_due" };
  }

  let rawRow = await db
    .prepare("SELECT value FROM community_settings WHERE key = ?")
    .bind(ROOM_REPORT_NEW_ALERT_STATE_KEY)
    .first<{ value: string }>();

  if (!rawRow) {
    await db
      .prepare("INSERT OR IGNORE INTO community_settings (key, value, updated_at) VALUES (?1, ?2, ?3)")
      .bind(ROOM_REPORT_NEW_ALERT_STATE_KEY, JSON.stringify(EMPTY_NEW_ALERT_STATE), now)
      .run();
    rawRow = await db
      .prepare("SELECT value FROM community_settings WHERE key = ?")
      .bind(ROOM_REPORT_NEW_ALERT_STATE_KEY)
      .first<{ value: string }>();
    if (!rawRow) return { sentCount: 0, sentGroupIds: [], deferredCount: 0, skipped: "leased" };
  }

  let state = parseNewAlertState(rawRow.value);
  if (!state) {
    console.warn("Corrupted room_report_new_alert_state; resetting to default");
    const resetJson = JSON.stringify(EMPTY_NEW_ALERT_STATE);
    const resetRes = await db
      .prepare("UPDATE community_settings SET value = ?1, updated_at = ?2 WHERE key = ?3 AND value = ?4")
      .bind(resetJson, now, ROOM_REPORT_NEW_ALERT_STATE_KEY, rawRow.value)
      .run();
    if (!resetRes.meta.changes) {
      return { sentCount: 0, sentGroupIds: [], deferredCount: 0, skipped: "leased" };
    }
    rawRow = { value: resetJson };
    state = EMPTY_NEW_ALERT_STATE;
  }

  const holdUntil = Math.max(state.nextAt, state.lastSentAt > 0 ? state.lastSentAt + burstWindowMs : 0);
  if (now < holdUntil) {
    const countRow = await db
      .prepare("SELECT COUNT(*) AS total FROM room_report_alerts WHERE sent_at IS NULL")
      .first<{ total: number }>();
    await bumpOp(db, "room_alerts", "report_reminder", "cooldown").catch(() => undefined);
    return { sentCount: 0, sentGroupIds: [], deferredCount: countRow?.total ?? 0, skipped: "coalescing" };
  }

  if (state.leaseUntil > now) {
    return { sentCount: 0, sentGroupIds: [], deferredCount: 1, skipped: "leased" };
  }

  const leasedState: NewRoomReportAlertState = {
    ...state,
    leaseUntil: now + NEW_ALERT_LEASE_MS,
    leaseId: crypto.randomUUID(),
  };
  const leasedJson = JSON.stringify(leasedState);
  const leaseRes = await db
    .prepare("UPDATE community_settings SET value = ?1, updated_at = ?2 WHERE key = ?3 AND value = ?4")
    .bind(leasedJson, now, ROOM_REPORT_NEW_ALERT_STATE_KEY, rawRow.value)
    .run();
  if (!leaseRes.meta.changes) {
    return { sentCount: 0, sentGroupIds: [], deferredCount: 1, skipped: "leased" };
  }

  const releaseLeaseOnly = async () => {
    const released: NewRoomReportAlertState = { ...leasedState, leaseUntil: 0, leaseId: "" };
    await db
      .prepare("UPDATE community_settings SET value = ?1, updated_at = ?2 WHERE key = ?3 AND value = ?4")
      .bind(JSON.stringify(released), now, ROOM_REPORT_NEW_ALERT_STATE_KEY, leasedJson)
      .run()
      .catch(() => undefined);
  };

  let total = 0;
  let maxId: number | null = null;
  let rows: Array<{ id: number; group_id: string; short_code: string | null; created_at: number; reason: RoomReportReason | null }> = [];
  try {
    const snap = await db
      .prepare("SELECT COUNT(*) AS total, MAX(id) AS max_id FROM room_report_alerts WHERE sent_at IS NULL")
      .first<{ total: number; max_id: number | null }>();
    total = snap?.total ?? 0;
    maxId = snap?.max_id ?? null;
    if (total === 0 || maxId === null) {
      await releaseLeaseOnly();
      return { sentCount: 0, sentGroupIds: [], deferredCount: 0, skipped: "none_due" };
    }

    const listed = await db
      .prepare(`
        SELECT a.id, a.group_id, g.short_code, a.created_at,
               (SELECT r.reason FROM room_reports r WHERE r.group_id = a.group_id ORDER BY r.created_at ASC, r.id ASC LIMIT 1) AS reason
        FROM room_report_alerts a
        JOIN room_report_groups g ON g.id = a.group_id
        WHERE a.sent_at IS NULL AND a.id <= ?1
        ORDER BY a.id ASC
        LIMIT ?2
      `)
      .bind(maxId, NEW_ALERT_MAX_LISTED)
      .all<{ id: number; group_id: string; short_code: string | null; created_at: number; reason: RoomReportReason | null }>();
    rows = listed.results;
  } catch (err) {
    await releaseLeaseOnly();
    throw err;
  }

  if (rows.length === 0) {
    await releaseLeaseOnly();
    return { sentCount: 0, sentGroupIds: [], deferredCount: 0, skipped: "none_due" };
  }

  const lines: string[] = [];
  if (total === 1) {
    const item = rows[0];
    const code = item.short_code ?? item.group_id;
    const destination = new URL(reviewBaseUrl.href);
    destination.search = new URLSearchParams({ case: item.group_id }).toString();
    lines.push("新房間檢舉（共 1 件）");
    lines.push(`• 編號：${code}｜類別：${reasonLabelOf(item.reason)}｜時間：${formatUtc8Minute(item.created_at)}`);
    lines.push(`<${destination.href}>`);
  } else {
    lines.push(`新房間檢舉（共 ${total} 件，短時間合併通知）`);
    for (const item of rows) {
      const code = item.short_code ?? item.group_id;
      lines.push(`• 編號：${code}｜類別：${reasonLabelOf(item.reason)}｜時間：${formatUtc8Minute(item.created_at)}`);
    }
    if (total > rows.length) {
      lines.push(`• 其餘 ${total - rows.length} 件請於審核後台查看`);
    }
    lines.push(`<${reviewBaseUrl.href}>`);
  }

  let threwClass: string | null = null;
  const response = await send(webhook, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content: lines.join("\n"),
      allowed_mentions: { parse: [] },
    }),
  }).catch((error) => {
    threwClass = webhookErrorClass(error);
    return null;
  });

  if (!response?.ok) {
    console.warn(`[room-report-alerts] new-report webhook delivery failed: ${threwClass ?? `http_${response?.status ?? "unknown"}`}`);
    const failedState: NewRoomReportAlertState = {
      ...leasedState,
      leaseUntil: 0,
      leaseId: "",
      nextAt: now + retryMs,
    };
    await db
      .prepare("UPDATE community_settings SET value = ?1, updated_at = ?2 WHERE key = ?3 AND value = ?4")
      .bind(JSON.stringify(failedState), now, ROOM_REPORT_NEW_ALERT_STATE_KEY, leasedJson)
      .run()
      .catch(() => undefined);
    await bumpOp(db, "room_alerts", "report_reminder", "error").catch(() => undefined);
    return { sentCount: 0, sentGroupIds: [], deferredCount: total, skipped: "delivery_failed" };
  }

  const committedState: NewRoomReportAlertState = {
    lastSentAt: now,
    nextAt: 0,
    leaseUntil: 0,
    leaseId: "",
  };
  const commitBatch = [
    db.prepare("UPDATE room_report_alerts SET sent_at = ?1 WHERE sent_at IS NULL AND id <= ?2").bind(now, maxId),
    db
      .prepare("UPDATE community_settings SET value = ?1, updated_at = ?2 WHERE key = ?3 AND value = ?4")
      .bind(JSON.stringify(committedState), now, ROOM_REPORT_NEW_ALERT_STATE_KEY, leasedJson),
  ];

  let committed = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await db.batch(commitBatch);
      committed = true;
      break;
    } catch {
      if (attempt === 1) {
        console.error("Failed to commit sent room_report_alerts state after webhook delivery");
        await bumpOp(db, "room_alerts", "report_reminder", "error").catch(() => undefined);
        await releaseLeaseOnly();
      }
    }
  }
  if (!committed) {
    return { sentCount: 0, sentGroupIds: [], deferredCount: total, skipped: "delivery_failed" };
  }

  await bumpOp(db, "room_alerts", "report_reminder", "sent").catch(() => undefined);
  return { sentCount: total, sentGroupIds: rows.map((r) => r.group_id), deferredCount: 0 };
}
