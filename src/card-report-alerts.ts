import { bumpOp } from "./ops-metrics";

const RETRY_MS = 10 * 60_000;

function webhookErrorClass(error: unknown): string {
  if (error instanceof Error) {
    const name = error.name?.trim();
    return name && /^[A-Za-z0-9_.-]{1,64}$/.test(name) ? name : "Error";
  }
  return typeof error;
}

/** The lease fences simultaneous runs. A lost Discord acknowledgement can result in a retry. */
export async function deliverCardReportAlerts(
  db: D1Database, webhook: string | undefined, now: number,
  send: (url: string, init: RequestInit) => Promise<Response> = fetch,
  site = "https://sukisuki.ai",
) {
  if (!webhook) return;
  if (!/^https:\/\/discord\.com\/api\/webhooks\/\d+\/[\w-]+$/.test(webhook)) throw new Error("Invalid card report webhook configuration");
  const due = await db.prepare(`SELECT a.group_id,g.card_id FROM card_report_alerts a
    CROSS JOIN card_report_groups g ON g.id=a.group_id
    WHERE a.sent_at IS NULL AND a.next_at<=? AND g.closed_at IS NULL ORDER BY a.next_at LIMIT 5`)
    .bind(now).all<{ group_id: string; card_id: number }>();
  for (const item of due.results) {
    const lease = await db.prepare(`UPDATE card_report_alerts SET next_at=? WHERE group_id=? AND sent_at IS NULL AND next_at<=?
      AND EXISTS (SELECT 1 FROM card_report_groups g WHERE g.id=card_report_alerts.group_id AND g.closed_at IS NULL)`)
      .bind(now + RETRY_MS, item.group_id, now).run();
    if (!lease.meta.changes) continue;
    const destination = new URL("/review/cards", site);
    destination.search = new URLSearchParams({ q: String(item.card_id), report: item.group_id }).toString();
    let threwClass: string | null = null;
    const response = await send(webhook, {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(8000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: `卡片投訴需優先處理\n已收到涉及未成年的卡片投訴，可開啟處置頁查看。\n<${destination.href}>`,
        allowed_mentions: { parse: [] } }),
    }).catch((error) => {
      threwClass = webhookErrorClass(error);
      return null;
    });
    if (response?.ok) {
      await db.prepare("UPDATE card_report_alerts SET sent_at=? WHERE group_id=? AND next_at=? AND sent_at IS NULL")
        .bind(now, item.group_id, now + RETRY_MS).run();
      await bumpOp(db, "card_report_alerts", "alert", "sent").catch(() => undefined);
    } else {
      console.warn(`[card-report-alerts] webhook delivery failed: ${threwClass ?? `http_${response?.status ?? "unknown"}`}`);
      await bumpOp(db, "card_report_alerts", "alert", "error").catch(() => undefined);
    }
  }
}
