import { bumpOp } from "./ops-metrics";
import { readRoomAlertThresholds } from "./room-alerts";
import { queryOpenRoomReportAlerts } from "./room-reports";

/**
 * 聯機房間檢舉逾時／證據將到期／無可審核人員提醒。
 *
 * 沿用既有 `CARD_REPORT_DISCORD_WEBHOOK`（與 `deliverCardReportAlerts` 同管道）：
 * - 只查 `closed_at IS NULL AND target_account_class = 'normal'`（自動排除測試帳號）。
 * - 透過 `community_settings['room_report_alert_cooldowns']` 做每類冷卻（預設 12 小時，可調），
 *   同類事件不每分鐘洗頻；一旦清零就自動清除冷卻，下次再發生立即提醒。
 * - 訊息內容嚴格脫敏：只含類別、件數、最多 5 筆單號與審核頁連結，絕不含任何對話原文、暱稱、handle 或房間代碼。
 */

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

  const response = await send(webhook, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content: lines.join("\n"),
      allowed_mentions: { parse: [] },
    }),
  }).catch(() => null);

  if (!response?.ok) {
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
