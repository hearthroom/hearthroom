import type { Env } from "./types";
import { cardRewardTransport } from "./card-reward-service";
import { eventPath } from "./event-awards";
import { bumpOp } from "./ops-metrics";
import { openApiBaseOf } from "./providers";
import { honorOwnerSql } from "./rank-maintenance";
import type { PayoutReason } from "../shared/event-awards";

/**
 * 放行後的應發，每三分鐘一輪、一輪最多 5 筆，從活動點數池付。付款編號就是 event_payouts.id，重試只會入帳一次。
 * 每筆都帶我們答應的用途，請求不帶天數（永久）；回來的收據也逐項核對，不符就停下整個活動等人處理。
 */
type Input = { key: string; accountNo: number; amount: number; campaignRef: string; contentRef: string; expectedUsageScope: "agent_only" };
export const eventAwardTransport = {
  /** 連不上就拋錯；有回應就把狀態碼與本體交回來分類。 */
  async pay(env: Env, token: string, input: Input): Promise<{ status: number; body: Record<string, unknown> | null }> {
    const r = await fetch(`${openApiBaseOf(env)}/open/v1/campaign-pool/payouts`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(input), signal: AbortSignal.timeout(10_000),
    });
    return { status: r.status, body: await r.json<Record<string, unknown>>().catch(() => null) };
  },
};

type Row = { id: string; event: string; card_id: number; account_no: number; amount: number; attempted_at: number | null };
/** next：這一輪要不要接著付下一筆。stop 用在換一筆也一樣會失敗的情況。 */
type Verdict = { status: "paid" } | { status: "pending" | "manual"; reason: PayoutReason; next: "go" | "stop"; outcome: "pending" | "usage_mismatch" | "manual" | "error" };

export function classifyPayout(row: Pick<Row, "id" | "account_no" | "amount">, status: number, body: Record<string, unknown> | null): Verdict {
  const code = typeof body?.error === "string" ? body.error : "";
  if (status >= 200 && status < 300 && body) {
    const ok = body.key === row.id && body.accountNo === row.account_no && body.amount === row.amount && (body.expiresAt ?? null) === null && body.usageScope === "agent_only" && body.poolKey === "default";
    return ok ? { status: "paid" } : { status: "manual", reason: "terms_mismatch", next: "stop", outcome: "manual" };
  }
  // 讀不懂的成功回應也算不知道結果：同一編號再問一次。
  if (status < 300 || status >= 500 || status === 408 || status === 429) return { status: "pending", reason: "unavailable", next: "go", outcome: "pending" };
  if (status === 401 || status === 403) return { status: "pending", reason: "unauthorized", next: "stop", outcome: "error" };
  if (status === 409 && code === "pool_usage_mismatch") return { status: "pending", reason: "usage_mismatch", next: "stop", outcome: "usage_mismatch" };
  if (status === 409 && code === "payout_over_limit") return { status: "pending", reason: "over_limit", next: "go", outcome: "pending" };
  if (status === 409 && (code === "pool_disabled" || code === "pool_not_configured" || code === "pool_insufficient")) return { status: "pending", reason: code, next: "stop", outcome: "pending" };
  if (code === "account_not_found") return { status: "manual", reason: "account_not_found", next: "go", outcome: "manual" };
  if (code === "idempotency_conflict") return { status: "manual", reason: "key_conflict", next: "go", outcome: "manual" };
  return { status: "manual", reason: "rejected", next: "stop", outcome: "manual" };
}

/** 一張卡的每一筆都入帳了才有這則通知，金額是合計；event_key 固定，只會有一則。帳號要先 CAST，理由同 event-awards.ts 的 NOTICE。 */
const awardNotice = (db: D1Database, row: Row, now: number) => db.prepare(`INSERT OR IGNORE INTO community_notifications(event_key,member_id,kind,path,created_at,extra)
  SELECT ?1,m.id,'event_award',?2,?3,json_object('event',?4,'rank',(SELECT rank FROM event_pick_awards WHERE event=?4 AND card_id=?5),
    'credits',(SELECT SUM(amount) FROM event_payouts WHERE event=?4 AND card_id=?5),'entry',json(iif(EXISTS(SELECT 1 FROM event_payouts WHERE event=?4 AND card_id=?5 AND prize='entry'),'true','false')),'names',json((SELECT names FROM cards WHERE id=?5)))
  FROM members m WHERE m.id=${honorOwnerSql("CAST(?6 AS INTEGER)")} AND NOT EXISTS(SELECT 1 FROM event_payouts WHERE event=?4 AND card_id=?5 AND status<>'paid')`)
  .bind(`event_award:${row.event}:${row.card_id}`, eventPath(row.event), now, row.event, row.card_id, row.account_no);

export async function eventAwardPaymentMaintenance(env: Env, now: number): Promise<void> {
  const db = env.DB;
  // 整個活動被停下時也要算，不然轉人工的告警過了就沒有人再提醒。
  if (await db.prepare("SELECT 1 FROM event_payouts WHERE status='pending' AND created_at<? LIMIT 1").bind(now - 86_400_000).first()) await bumpOp(db, "rank_settlement", "payout", "overdue");
  // 收據不符的活動整個停下：在弄清楚之前，後面每一筆都可能入錯帳。
  const { results } = await db.prepare(`SELECT p.id,p.event,p.card_id,p.account_no,p.amount,p.attempted_at FROM event_payouts p WHERE p.status='pending'
    AND (p.attempted_at IS NULL OR p.attempted_at+MIN(3600000,60000*(1<<MIN(MAX(p.attempts-1,0),6)))<=?)
    AND NOT EXISTS(SELECT 1 FROM event_payouts x WHERE x.event=p.event AND x.status='manual' AND x.reason IN('terms_mismatch','rejected'))
    ORDER BY p.attempted_at IS NOT NULL,p.attempted_at,p.id LIMIT 5`).bind(now).all<Row>();
  if (!results.length) return;
  let token: string;
  try { token = await cardRewardTransport.token(env); } catch (e) {
    // 還沒佔位：只寫下原因，名單頁才看得到為什麼沒有動靜。
    const refused = e instanceof Error && (e.message === "service_refused" || e.message === "service_unconfigured"), reason: PayoutReason = refused ? "unauthorized" : "unavailable";
    await db.prepare("UPDATE event_payouts SET reason=?1 WHERE id IN(SELECT value FROM json_each(?2)) AND status='pending' AND reason IS NOT ?1").bind(reason, JSON.stringify(results.map((r) => r.id))).run();
    await bumpOp(db, "rank_settlement", "payout", refused ? "error" : "pending");
    return;
  }
  for (const row of results) {
    // 先佔位再送：另一個同時跑的排程拿不到同一筆。
    const claim = await db.prepare("UPDATE event_payouts SET attempts=attempts+1,attempted_at=? WHERE id=? AND status='pending' AND attempted_at IS ?").bind(now, row.id, row.attempted_at).run();
    if (!claim.meta.changes) continue;
    const verdict = await eventAwardTransport.pay(env, token, {
      key: row.id, accountNo: row.account_no, amount: row.amount, campaignRef: `event:${row.event}`, contentRef: String(row.card_id), expectedUsageScope: "agent_only",
    }).then((r) => classifyPayout(row, r.status, r.body), (): Verdict => ({ status: "pending", reason: "unavailable", next: "go", outcome: "pending" }));
    if (verdict.status === "paid") {
      const [saved] = await db.batch([
        db.prepare("UPDATE event_payouts SET status='paid',reason=NULL,paid_at=? WHERE id=? AND status='pending'").bind(now, row.id),
        awardNotice(db, row, now),
      ]);
      if (saved!.meta.changes) await bumpOp(db, "rank_settlement", "payout", "success");
      continue;
    }
    await db.prepare("UPDATE event_payouts SET status=?,reason=? WHERE id=? AND status='pending'").bind(verdict.status, verdict.reason, row.id).run();
    await bumpOp(db, "rank_settlement", "payout", verdict.outcome);
    if (verdict.next === "stop") return;
  }
}
