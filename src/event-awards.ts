import { auditStmtIfChanged } from "./audit";
import { audit, NOT_DELETED, priorSubject } from "./card-events";
import { listed, NOT_A_COPY } from "./cards";
import { invite } from "./community/service";
import { bumpOp } from "./ops-metrics";
import { DEFAULT_PROVIDER } from "./providers";
import { honorOwnerSql } from "./rank-maintenance";
import { rankCohort } from "./rank-settlement";
import { HttpError, pickLocale, type Env } from "./types";
import type { AwardAction, AwardCard, AwardChange, AwardExclusion, AwardListView, AwardPayout, AwardPrize, AwardProposal, AwardStatus } from "../shared/event-awards";
import { XMAS_2026 } from "../shared/xmas-2026";

/**
 * 活動發獎名單：結算只寫下成績快照；審核員核對、管理員放行之後，才寫名次、裝扮與應發（付款在 event-award-payments.ts）。
 *
 * 名單不另外存：每次都由「最新一版快照、已確認的剔除、此刻仍合格的卡」算出來（buildAwardList），畫面、核對與放行用同一份。
 * 摘要只涵蓋會影響發獎的欄位，熱度或聊天數變了不算名單變動。
 */
const DAY = 86_400_000;
/** 確認剔除後，作者有這麼久可以申訴；期間不能放行。 */
export const APPEAL_MS = 2 * DAY;
/** 平台單筆發放的最高值（上游 MaxPayoutCeiling）；超過就平均拆成幾筆。 */
export const MAX_PAYOUT = 1_000_000;
const BADGE = "event_xmas_2026_pick", SOURCE = "xmas_pick", LOOKS = ["frame_xmas_crystal_a", "tag_xmas_pick"];

export interface AwardPrizes { rankCredits: readonly number[]; entryCredits: number }
const PRIZES: Readonly<Record<string, AwardPrizes>> = { [XMAS_2026.pick.eventId]: XMAS_2026.pick };
const prizesOf = (event: string): AwardPrizes => {
  const prizes = Object.hasOwn(PRIZES, event) ? PRIZES[event] : undefined;
  if (!prizes) throw new HttpError(404, "not_found");
  return prizes;
};

/** 公開名單與發獎用同一個標準。 */
export const PUBLIC_CARD = `${listed(true)} AND ${NOT_A_COPY("c")} AND c.provider='${DEFAULT_PROVIDER}'`;
/** 合格的參賽卡（c 是 cards 的別名）：還在這一屆、沒被作者刪除，而且此刻真的公開。event 只收程式裡的常數。 */
export const awardEligible = (event: string) => `EXISTS(SELECT 1 FROM card_event_entries e WHERE e.event_id='${event}'
 AND e.provider=c.provider AND e.source_role_id=c.source_role_id AND e.state='entered' AND e.group_no=1 AND ${NOT_DELETED("e")})
 AND c.event_release_held=0 AND ${PUBLIC_CARD}`;

// ---- 名單（純函式）--------------------------------------------------------------

export interface AwardCandidate { id: number; heat: number; talkNum: number; registeredAt: number; accountNo: number; unscored?: true }
export interface AwardPart { key: string; prize: AwardPrize; part: number; parts: number; amount: number }
export interface AwardRow { id: number; accountNo: number; rank: number | null; credits: number; parts: AwardPart[] }

/** 平均拆成幾筆；除不盡就不產生名單，總額不能靠進位湊。 */
export function splitPayout(amount: number, max = MAX_PAYOUT): number[] {
  const parts = Math.ceil(amount / max);
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount % parts !== 0) throw new Error("event_award_split_invalid");
  return Array<number>(parts).fill(amount / parts);
}

export function buildAwardList(event: string, cards: readonly AwardCandidate[], excluded: ReadonlySet<number>, eligible: ReadonlySet<number>, prizes: AwardPrizes, max = MAX_PAYOUT): AwardRow[] {
  const rows = cards.filter((c) => eligible.has(c.id) && !excluded.has(c.id));
  // 金額照名次查：rankCohort 的 band 把第 2、3 名算成同一檔。
  const ranks = new Map(rankCohort(rows.map((c) => ({ ...c, adult: false })), "all", prizes.rankCredits.length).map((c) => [c.id, c.rank]));
  const parts = (id: number, prize: AwardPrize, amount: number): AwardPart[] => splitPayout(amount, max).map((each, i, all) => ({
    key: `${prize === "rank" ? "pick" : "entry"}-${event}-${id}${all.length > 1 ? `-${i + 1}` : ""}`, prize, part: i + 1, parts: all.length, amount: each,
  }));
  return rows.map((c): AwardRow => {
    const rank = ranks.get(c.id) ?? null;
    const due = [...(rank ? parts(c.id, "rank", prizes.rankCredits[rank - 1]!) : []), ...parts(c.id, "entry", prizes.entryCredits)];
    return { id: c.id, accountNo: c.accountNo, rank, credits: due.reduce((n, p) => n + p.amount, 0), parts: due };
  }).sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.id - b.id);
}

export async function awardDigest(rows: readonly AwardRow[]): Promise<string> {
  const body = JSON.stringify([...rows].sort((a, b) => a.id - b.id).map((r) => [r.id, r.accountNo, r.rank, r.parts.map((p) => [p.key, p.amount])]));
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---- 讀取 -----------------------------------------------------------------------

type ListRow = { revision: number; snapshot: string; created_at: number };
type MarkRow = {
  id: number; card_id: number; action: AwardAction; reason: string; proposed_by: string; proposed_at: number; proposer: string; confirmed_at: number | null; cancelled_at: number | null;
  appeal_until: number | null; appeal_opened_at: number | null; appeal_resolved_at: number | null;
};
type ReviewRow = { revision: number; marks: number; digest: string; standings: string; reviewed_at: number; reviewer: string };
type ReleaseRow = { revision: number; digest: string; released_at: number; releaser: string };
type EventRow = { title: string; results_expected_at: number | null };
type CardRow = { id: number; eligible: number; entered: number; names: string | null; adult: number; author: string };
type PayoutRow = { id: string; card_id: number; prize: AwardPrize; part: number; parts: number; amount: number; status: AwardPayout["status"]; reason: AwardPayout["reason"] };
type Standings = Record<string, number | null>;

const NAME = "COALESCE(NULLIF(m.display_name,''),m.handle,'')";

interface State {
  event: string; info: EventRow; revision: number; createdAt: number; candidates: AwardCandidate[];
  marks: MarkRow[]; confirmed: number; excluded: Map<number, MarkRow>; pending: MarkRow[];
  cards: Map<number, CardRow>; rows: AwardRow[]; digest: string;
  review: ReviewRow | null; release: ReleaseRow | null; payouts: PayoutRow[]; ranks: Map<number, number>;
}

/** 還沒結算就沒有名單：404 event_awards_not_ready。 */
async function readState(db: D1Database, event: string): Promise<State> {
  const prizes = prizesOf(event);
  const [info, list, markRows, reviews, releases, payouts, awards] = await db.batch([
    db.prepare("SELECT title, results_expected_at FROM card_events WHERE id=?").bind(event),
    db.prepare("SELECT revision, snapshot, created_at FROM event_award_lists WHERE event=? ORDER BY revision DESC LIMIT 1").bind(event),
    db.prepare(`SELECT k.*, ${NAME} AS proposer FROM event_award_marks k LEFT JOIN members m ON m.id=k.proposed_by WHERE k.event=? ORDER BY k.id`).bind(event),
    db.prepare(`SELECT r.revision, r.marks, r.digest, r.standings, r.reviewed_at, ${NAME} AS reviewer FROM event_award_reviews r LEFT JOIN members m ON m.id=r.reviewed_by
      WHERE r.event=? ORDER BY r.id DESC LIMIT 1`).bind(event),
    db.prepare(`SELECT r.revision, r.digest, r.released_at, ${NAME} AS releaser FROM event_award_releases r LEFT JOIN members m ON m.id=r.released_by WHERE r.event=?`).bind(event),
    db.prepare("SELECT id, card_id, prize, part, parts, amount, status, reason FROM event_payouts WHERE event=? ORDER BY card_id, prize DESC, part").bind(event),
    db.prepare("SELECT card_id, rank FROM event_pick_awards WHERE event=?").bind(event),
  ]);
  const latest = list!.results[0] as ListRow | undefined;
  if (!latest) throw new HttpError(404, "event_awards_not_ready");
  const candidates = JSON.parse(latest.snapshot) as AwardCandidate[];
  const marks = markRows!.results as unknown as MarkRow[];
  const review = (reviews!.results[0] as ReviewRow | undefined) ?? null;
  const settled = new Map<number, MarkRow>();
  for (const m of marks) if (m.confirmed_at !== null) settled.set(m.card_id, m);
  const excluded = new Map([...settled].filter(([, m]) => m.action === "exclude"));
  const { results: cardRows } = await db.prepare(`SELECT c.id, (${awardEligible(event)}) AS eligible,
      EXISTS(SELECT 1 FROM card_event_entries e WHERE e.event_id=? AND e.provider=c.provider AND e.source_role_id=c.source_role_id AND e.state='entered' AND ${NOT_DELETED("e")}) AS entered,
      c.names, c.rating IS 'R' AS adult, c.author_name AS author
    FROM json_each(?) ids CROSS JOIN cards c ON c.id=ids.value`).bind(event, JSON.stringify(candidates.map((c) => c.id))).all<CardRow>();
  const cards = new Map(cardRows.map((c) => [c.id, c]));
  const rows = buildAwardList(event, candidates, new Set(excluded.keys()), new Set(cardRows.filter((c) => c.eligible).map((c) => c.id)), prizes);
  return {
    event, info: info!.results[0] as EventRow, revision: latest.revision, createdAt: latest.created_at, candidates, marks, confirmed: marks.filter((m) => m.confirmed_at !== null).length,
    excluded, pending: marks.filter((m) => m.confirmed_at === null && m.cancelled_at === null), cards, rows, digest: await awardDigest(rows),
    review, release: (releases!.results[0] as ReleaseRow | undefined) ?? null, payouts: payouts!.results as unknown as PayoutRow[],
    ranks: new Map((awards!.results as { card_id: number; rank: number }[]).map((a) => [a.card_id, a.rank])),
  };
}

const reviewedNow = (s: State) => !!s.review && s.review.revision === s.revision && s.review.marks === s.confirmed && s.review.digest === s.digest;
const goneAs = (s: State, id: number): "unlisted" | "withdrawn" => (s.cards.get(id)?.entered ? "unlisted" : "withdrawn");
const openAppeals = (s: State) => [...s.excluded.values()].filter((m) => m.appeal_opened_at !== null && m.appeal_resolved_at === null).map((m) => m.card_id);
/** 還沒過的申訴期限裡最晚的那個。 */
const appealUntil = (s: State, now: number) => [...s.excluded.values()].reduce<number | null>((max, m) => (m.appeal_until! > now && m.appeal_until! > (max ?? 0) ? m.appeal_until : max), null);

function changesSince(s: State, name: (id: number) => string | null): AwardChange[] {
  if (!s.review || reviewedNow(s)) return [];
  const before = JSON.parse(s.review.standings) as Standings, after = new Map(s.rows.map((r) => [r.id, r.rank]));
  const changes: AwardChange[] = [];
  for (const [key, rank] of Object.entries(before)) {
    const id = Number(key);
    if (!after.has(id)) changes.push({ cardId: id, name: name(id), kind: s.excluded.has(id) ? "excluded" : goneAs(s, id) });
    else if (after.get(id) !== rank) changes.push({ cardId: id, name: name(id), kind: "rank", from: rank, to: after.get(id)! });
  }
  for (const id of after.keys()) if (!Object.hasOwn(before, String(id))) changes.push({ cardId: id, name: name(id), kind: "restored" });
  return changes;
}

export interface AwardViewer { memberId: string; admin: boolean; adultAllowed: boolean; lang: string }

function present(s: State, v: AwardViewer, now: number): AwardListView {
  const withheld = (id: number) => !!s.cards.get(id)?.adult && !v.adultAllowed;
  const name = (id: number) => {
    const names = s.cards.get(id)?.names;
    return names && !withheld(id) ? pickLocale(JSON.parse(names), v.lang) || null : null;
  };
  const rows = new Map(s.rows.map((r) => [r.id, r]));
  const proposals = new Map(s.pending.map((m): [number, AwardProposal] => [m.card_id, { id: m.id, cardId: m.card_id, action: m.action, reason: m.reason, by: m.proposer, at: m.proposed_at, mine: m.proposed_by === v.memberId }]));
  const payouts = new Map<number, AwardPayout[]>();
  for (const { id, card_id, ...p } of s.payouts) payouts.set(card_id, [...(payouts.get(card_id) ?? []), { key: id, ...p }]);
  const cards = s.candidates.map((c): AwardCard => {
    const row = rows.get(c.id), mark = s.excluded.get(c.id), due = payouts.get(c.id);
    const exclusion: AwardExclusion | undefined = mark && { id: mark.id, reason: mark.reason, until: mark.appeal_until!, appeal: mark.appeal_opened_at === null ? "none" : mark.appeal_resolved_at === null ? "open" : "resolved" };
    // 放行後照已經寫下的應發顯示，不再跟著卡片現在的狀態變。
    const counted = s.release ? !!due : !!row;
    return {
      cardId: c.id, name: name(c.id), ...(withheld(c.id) ? { adultHidden: true as const } : {}), author: s.cards.get(c.id)?.author ?? "", accountNo: c.accountNo,
      rank: (s.release ? s.ranks.get(c.id) : row?.rank) ?? null, heat: c.heat, talks: c.talkNum, ...(c.unscored ? { unscored: true as const } : {}),
      prizes: [...new Set((s.release ? due : row?.parts)?.map((p) => p.prize) ?? [])], credits: s.release ? due?.reduce((n, p) => n + p.amount, 0) ?? 0 : row?.credits ?? 0,
      state: counted ? "listed" : mark ? "excluded" : goneAs(s, c.id),
      ...(exclusion ? { exclusion } : {}), ...(proposals.has(c.id) ? { proposal: proposals.get(c.id)! } : {}), ...(due ? { payouts: due } : {}),
    };
  }).sort((a, b) => Number(a.state !== "listed") - Number(b.state !== "listed") || (a.rank ?? Infinity) - (b.rank ?? Infinity) || b.heat - a.heat || b.talks - a.talks || a.cardId - b.cardId);
  const manual = s.payouts.filter((p) => p.status === "manual").length, paid = s.payouts.filter((p) => p.status === "paid").length;
  const status: AwardStatus = !s.release ? (reviewedNow(s) ? "reviewed" : "pending_review") : manual ? "partial" : paid < s.payouts.length ? "releasing" : "done";
  const counted = cards.filter((c) => c.state === "listed");
  return {
    event: { id: s.event, title: JSON.parse(s.info.title) }, canManage: v.admin, status, revision: s.revision, createdAt: s.createdAt, digest: s.digest, expectedAt: s.info.results_expected_at,
    reviewed: s.review && (s.release || reviewedNow(s)) ? { by: s.review.reviewer, at: s.review.reviewed_at } : null, released: s.release ? { by: s.release.releaser, at: s.release.released_at } : null,
    cards, changes: s.release ? [] : changesSince(s, name),
    totals: { cards: counted.length, credits: counted.reduce((n, c) => n + c.credits, 0), payouts: s.release ? s.payouts.length : s.rows.reduce((n, r) => n + r.parts.length, 0), paid, manual },
    blocked: { proposals: s.pending.map((m) => m.card_id), appeals: openAppeals(s), until: appealUntil(s, now) },
  };
}

export async function awardListView(db: D1Database, event: string, viewer: AwardViewer, now: number): Promise<AwardListView> {
  return present(await readState(db, event), viewer, now);
}

/** 活動頁用：到了結算時間、還沒放行。名次與剔除都不在公開介面裡。 */
export async function awardsReview(db: D1Database, event: { id: string; resultsExpectedAt: number | null }, now: number): Promise<{ expectedAt: number | null } | null> {
  if (event.id !== XMAS_2026.pick.eventId || now < Date.parse(XMAS_2026.pick.settle)) return null;
  return (await db.prepare("SELECT 1 FROM event_award_releases WHERE event=?").bind(event.id).first()) ? null : { expectedAt: event.resultsExpectedAt };
}

// ---- 動作 -----------------------------------------------------------------------

export interface AwardAct { event: string; viewer: AwardViewer; operationId: string; now: number }
const conflict = (code: string, extra?: Record<string, unknown>) => new HttpError(409, code, undefined, extra);
const NOT_RELEASED = "NOT EXISTS(SELECT 1 FROM event_award_releases WHERE event=?)";
const reasonOf = (v: unknown): string => {
  const reason = typeof v === "string" ? v.trim() : "";
  if (!reason || reason.length > 300) throw new HttpError(400, "event_invalid", undefined, { field: "reason" });
  return reason;
};
const view = (env: Env, a: AwardAct) => awardListView(env.DB, a.event, a.viewer, a.now);
const entry = (a: AwardAct, action: Parameters<typeof audit>[2], before: unknown, after: unknown, reason = "", id?: string) =>
  ({ ...audit(a.event, a.viewer.memberId, action, before, after, a.operationId, a.now, id), reason });

/**
 * 每個動作的外框：同一個操作編號做過就照現況回；寫入時第一句帶條件，輸給別人就回 409，什麼都不留。
 * write 回傳要寫的整批，稽核一定緊接在第一句後面。
 */
async function act(env: Env, a: AwardAct, action: Parameters<typeof audit>[2], lost: string, write: () => Promise<D1PreparedStatement[]>): Promise<AwardListView> {
  prizesOf(a.event);
  if (await priorSubject(env.DB, a.viewer.memberId, a.operationId, action, a.event)) return view(env, a);
  const statements = await write();
  let changed: number;
  try { changed = (await env.DB.batch(statements))[0]!.meta.changes; } catch (e) {
    if (!/UNIQUE constraint failed/.test(String(e))) throw e;
    // 同一個操作同時送兩次：另一個先寫完了。
    if (await priorSubject(env.DB, a.viewer.memberId, a.operationId, action, a.event)) return view(env, a);
    throw conflict(lost);
  }
  if (!changed) {
    if (await priorSubject(env.DB, a.viewer.memberId, a.operationId, action, a.event)) return view(env, a);
    // 放行前的動作輸掉，多半是別人剛放行；轉人工的重送本來就在放行之後。
    throw conflict(action !== "award_payout_retry" && await released(env.DB, a.event) ? "event_awards_released" : lost);
  }
  return view(env, a);
}
const released = async (db: D1Database, event: string) => !!await db.prepare("SELECT 1 FROM event_award_releases WHERE event=?").bind(event).first();
async function open(db: D1Database, event: string): Promise<State> {
  const s = await readState(db, event);
  if (s.release) throw conflict("event_awards_released");
  return s;
}

/** 核對完成：看到的那版就是現在這版，而且沒有等待確認的提案。 */
export const reviewAwards = (env: Env, a: AwardAct, digest: unknown) => act(env, a, "award_review", "event_awards_changed", async () => {
  const db = env.DB, s = await open(db, a.event), name = (id: number) => present(s, a.viewer, a.now).cards.find((c) => c.cardId === id)?.name ?? null;
  if (s.pending.length) throw conflict("event_awards_pending", { cards: s.pending.map((m) => ({ cardId: m.card_id, name: name(m.card_id) })) });
  if (digest !== s.digest) throw conflict("event_awards_changed");
  return [
    db.prepare(`INSERT INTO event_award_reviews(event,revision,marks,digest,standings,reviewed_by,reviewed_at) SELECT ?,?,?,?,?,?,? WHERE ${NOT_RELEASED}
      AND (SELECT MAX(revision) FROM event_award_lists WHERE event=?)=? AND (SELECT COUNT(*) FROM event_award_marks WHERE event=? AND confirmed_at IS NOT NULL)=?
      AND NOT EXISTS(SELECT 1 FROM event_award_marks WHERE event=? AND confirmed_at IS NULL AND cancelled_at IS NULL)`)
      .bind(a.event, s.revision, s.confirmed, s.digest, JSON.stringify(Object.fromEntries(s.rows.map((r) => [r.id, r.rank]))), a.viewer.memberId, a.now, a.event, a.event, s.revision, a.event, s.confirmed, a.event),
    auditStmtIfChanged(db, entry(a, "award_review", {}, { revision: s.revision, digest: s.digest })),
  ];
});

const STATE_OF = "COALESCE((SELECT action FROM event_award_marks WHERE event=? AND card_id=? AND confirmed_at IS NOT NULL ORDER BY id DESC LIMIT 1),'restore')";
export const proposeMark = (env: Env, a: AwardAct, input: { cardId: unknown; action: unknown; reason: unknown }) => act(env, a, "award_propose", "event_award_mark_conflict", async () => {
  const { cardId, action } = input, reason = reasonOf(input.reason), db = env.DB;
  if (action !== "exclude" && action !== "restore") throw new HttpError(400, "event_invalid", undefined, { field: "action" });
  const s = await open(db, a.event);
  if (!s.candidates.some((c) => c.id === cardId)) throw new HttpError(404, "not_found");
  const id = cardId as number;
  return [
    db.prepare(`INSERT INTO event_award_marks(event,card_id,action,reason,proposed_by,proposed_at) SELECT ?,?,?,?,?,? WHERE ${NOT_RELEASED} AND ${STATE_OF}<>?`)
      .bind(a.event, id, action, reason, a.viewer.memberId, a.now, a.event, a.event, id, action),
    auditStmtIfChanged(db, entry(a, "award_propose", {}, { cardId: id, action }, reason)),
  ];
});

/** 帳號要先 CAST：D1 把數字綁成浮點數，直接轉文字會變成「11.0」而找不到人。
 * 通知寫給這個帳號現在的社群身分；沒有社群身分就沒有地方可寫。event_key 固定，重送不會多一則。 */
const NOTICE = `INSERT OR IGNORE INTO community_notifications(event_key,member_id,kind,path,created_at,extra) SELECT ?,m.id,?,?,?,?`;
export const eventPath = (event: string) => `/events?editions=${event}`;

export const confirmMark = (env: Env, a: AwardAct, markId: number) => act(env, a, "award_confirm", "event_award_mark_conflict", async () => {
  const db = env.DB, s = await open(db, a.event), mark = s.pending.find((m) => m.id === markId);
  if (!mark) throw conflict("event_award_mark_conflict");
  if (mark.proposed_by === a.viewer.memberId) throw new HttpError(403, "event_award_self_confirm");
  const exclude = mark.action === "exclude", until = a.now + APPEAL_MS, auditId = crypto.randomUUID();
  const account = s.candidates.find((c) => c.id === mark.card_id)?.accountNo ?? 0;
  // 卡名放進內容，不寫 card_id：綁了卡片，成人卡的作者在部分地區會收不到這則通知。
  const names = JSON.parse(s.cards.get(mark.card_id)?.names ?? "{}") as Record<string, string>;
  const notice = exclude
    ? [`event_award_excluded:${mark.id}`, "event_award_excluded", invite(env) ?? "/me/notifications", a.now, JSON.stringify({ event: a.event, names, reason: mark.reason, deadline: until })]
    : [`event_award_restored:${mark.id}`, "event_award_restored", eventPath(a.event), a.now, JSON.stringify({ event: a.event, names, expectedAt: s.info.results_expected_at })];
  return [
    db.prepare(`UPDATE event_award_marks SET confirmed_by=?,confirmed_at=?,appeal_until=? WHERE id=? AND event=? AND confirmed_at IS NULL AND cancelled_at IS NULL AND proposed_by<>? AND ${NOT_RELEASED}`)
      .bind(a.viewer.memberId, a.now, exclude ? until : null, mark.id, a.event, a.viewer.memberId, a.event),
    auditStmtIfChanged(db, entry(a, "award_confirm", { proposedBy: mark.proposed_by }, { cardId: mark.card_id, action: mark.action }, mark.reason, auditId)),
    db.prepare(`${NOTICE} FROM members m WHERE m.id=${honorOwnerSql("CAST(? AS INTEGER)")} AND EXISTS(SELECT 1 FROM audit_log WHERE id=?)`).bind(...notice, account, account, auditId),
    // 恢復後，先前那則剔除通知不再給申訴入口。
    ...(exclude ? [] : [closeAppeal(db, s.excluded.get(mark.card_id)?.id ?? 0, auditId)]),
  ];
});
const closeAppeal = (db: D1Database, markId: number, auditId: string, closed = true) =>
  db.prepare("UPDATE community_notifications SET extra=json_set(extra,'$.closed',json(?)) WHERE event_key=? AND EXISTS(SELECT 1 FROM audit_log WHERE id=?)").bind(String(closed), `event_award_excluded:${markId}`, auditId);

/** 撤回自己的，或由管理員不採用別人的；兩者都是取消，紀錄分得出是誰。 */
export const cancelMark = (env: Env, a: AwardAct, markId: number) => act(env, a, "award_cancel", "event_award_mark_conflict", async () => {
  const db = env.DB, s = await open(db, a.event), mark = s.pending.find((m) => m.id === markId);
  if (!mark) throw conflict("event_award_mark_conflict");
  const own = mark.proposed_by === a.viewer.memberId;
  if (!own && !a.viewer.admin) throw new HttpError(403, "community_admin_required");
  return [
    db.prepare(`UPDATE event_award_marks SET cancelled_by=?,cancelled_at=? WHERE id=? AND event=? AND confirmed_at IS NULL AND cancelled_at IS NULL AND ${NOT_RELEASED}`).bind(a.viewer.memberId, a.now, mark.id, a.event, a.event),
    auditStmtIfChanged(db, entry(a, "award_cancel", { proposedBy: mark.proposed_by }, { cardId: mark.card_id, action: mark.action, own }, mark.reason)),
  ];
});

/** 處理完的申訴可以再標記一次：按錯了，或作者又補了證據。 */
export const markAppeal = (env: Env, a: AwardAct, markId: number, resolved: boolean) => act(env, a, "award_appeal", "event_award_mark_conflict", async () => {
  const db = env.DB, s = await open(db, a.event), mark = [...s.excluded.values()].find((m) => m.id === markId), auditId = crypto.randomUUID();
  if (!mark) throw conflict("event_award_mark_conflict");
  return [
    db.prepare(`UPDATE event_award_marks SET ${resolved ? "appeal_resolved_at=?" : "appeal_opened_at=?,appeal_resolved_at=NULL"} WHERE id=? AND event=? AND appeal_until IS NOT NULL
      AND ${resolved ? "appeal_opened_at IS NOT NULL AND appeal_resolved_at IS NULL" : "(appeal_opened_at IS NULL OR appeal_resolved_at IS NOT NULL)"} AND ${NOT_RELEASED}`).bind(a.now, mark.id, a.event, a.event),
    auditStmtIfChanged(db, entry(a, "award_appeal", {}, { cardId: mark.card_id, appeal: resolved ? "resolved" : "open" }, "", auditId)),
    closeAppeal(db, mark.id, auditId, resolved),
  ];
});

export const setExpectedDate = (env: Env, a: AwardAct, input: { expectedAt: unknown; reason: unknown }) => act(env, a, "award_expected_date", "event_awards_released", async () => {
  const db = env.DB, reason = reasonOf(input.reason), at = input.expectedAt;
  if (!Number.isSafeInteger(at) || (at as number) <= a.now - DAY || (at as number) > a.now + 366 * DAY) throw new HttpError(400, "event_invalid", undefined, { field: "expectedAt" });
  const s = await open(db, a.event);
  return [
    db.prepare(`UPDATE card_events SET results_expected_at=?,updated_at=? WHERE id=? AND ${NOT_RELEASED}`).bind(at, a.now, a.event, a.event),
    auditStmtIfChanged(db, entry(a, "award_expected_date", { expectedAt: s.info.results_expected_at }, { expectedAt: at }, reason)),
  ];
});

/**
 * 重算：向供應商重讀每張合格卡的熱度，新增一版。score 讀不齊就拋錯，什麼都不寫。
 * 此刻不合格的卡照上一版留著：不排名也不發獎，但上面的提案與申訴還要有人處理得到，之後恢復公開也才算得回來。
 */
export const recalculateAwards = (env: Env, a: AwardAct, input: { reason: unknown }, score: () => Promise<AwardCandidate[]>) => act(env, a, "award_recalculate", "event_awards_changed", async () => {
  const db = env.DB, reason = reasonOf(input.reason), s = await open(db, a.event);
  let cards: AwardCandidate[];
  try { cards = await score(); } catch { throw new HttpError(503, "event_awards_heat_unavailable"); }
  const scored = new Set(cards.map((c) => c.id));
  cards = [...cards, ...s.candidates.filter((c) => !scored.has(c.id))];
  return [
    db.prepare(`INSERT INTO event_award_lists(event,revision,snapshot,created_at,created_by,reason) SELECT ?,?,?,?,?,? WHERE ${NOT_RELEASED} AND (SELECT MAX(revision) FROM event_award_lists WHERE event=?)=?`)
      .bind(a.event, s.revision + 1, JSON.stringify(cards), a.now, a.viewer.memberId, reason, a.event, a.event, s.revision),
    auditStmtIfChanged(db, entry(a, "award_recalculate", { revision: s.revision }, { revision: s.revision + 1 }, reason)),
  ];
});

/** 冪等：從名次推出來，之後才連結社群帳號的得獎人也補得到。 */
export const awardGrants = (db: D1Database, event: string) => [
  db.prepare(`INSERT OR IGNORE INTO community_awards(member_id,badge,source,created_at)
   SELECT member_id,?,?,MIN(awarded_at) FROM event_pick_awards WHERE event=? AND member_id IS NOT NULL GROUP BY member_id`).bind(BADGE, SOURCE, event),
  db.prepare(`INSERT OR IGNORE INTO member_cosmetics(member_id,item_key,source,granted_at)
   SELECT a.member_id,k.value,?,MIN(a.awarded_at) FROM event_pick_awards a,json_each(?) k WHERE a.event=? AND a.member_id IS NOT NULL GROUP BY a.member_id,k.value`).bind(SOURCE, JSON.stringify(LOOKS), event),
];

/**
 * 放行：送來的摘要要等於當場重算的這一份，而且有人核對過。第一句把所有條件再驗一次——
 * 還沒放行、版本與已確認的動作沒變、沒有新提案或未處理的申訴、合格的卡恰好就是名單上這些。
 * 其餘各句只認這次放行自己的收據：同時送出的另一次放行寫不進不同的名單。
 */
export async function releaseAwards(env: Env, a: AwardAct, digest: unknown): Promise<AwardListView> {
  const db = env.DB;
  const result = await act(env, a, "award_release", "event_awards_changed", async () => {
    const s = await open(db, a.event), until = appealUntil(s, a.now);
    if (s.pending.length) throw conflict("event_awards_pending", { cards: s.pending.map((m) => ({ cardId: m.card_id })) });
    if (openAppeals(s).length) throw conflict("event_awards_appeal_open");
    if (until !== null) throw conflict("event_awards_appeal_until", { until });
    if (digest !== s.digest) throw conflict("event_awards_changed", { changes: present(s, a.viewer, a.now).changes });
    if (!reviewedNow(s)) throw conflict("event_awards_not_reviewed");
    if (!s.rows.length) throw conflict("event_awards_empty");
    const receipt = crypto.randomUUID(), mine = "EXISTS(SELECT 1 FROM event_award_releases WHERE event=? AND receipt=?)";
    const candidates = JSON.stringify(s.candidates.filter((c) => !s.excluded.has(c.id)).map((c) => c.id)), ids = JSON.stringify(s.rows.map((r) => r.id));
    const winners = JSON.stringify(s.rows.filter((r) => r.rank !== null).map((r) => ({ id: `pick-${a.event}-${r.id}`, card: r.id, rank: r.rank, account: r.accountNo })));
    const dues = JSON.stringify(s.rows.flatMap((r) => r.parts.map((p) => ({ ...p, card: r.id, account: r.accountNo }))));
    return [
      db.prepare(`INSERT INTO event_award_releases(event,revision,digest,receipt,released_by,released_at) SELECT ?1,?2,?3,?4,?5,?6
        WHERE NOT EXISTS(SELECT 1 FROM event_award_releases WHERE event=?1)
        AND (SELECT MAX(revision) FROM event_award_lists WHERE event=?1)=?2
        AND (SELECT COUNT(*) FROM event_award_marks WHERE event=?1 AND confirmed_at IS NOT NULL)=?7
        AND NOT EXISTS(SELECT 1 FROM event_award_marks WHERE event=?1 AND confirmed_at IS NULL AND cancelled_at IS NULL)
        AND NOT EXISTS(SELECT 1 FROM event_award_marks k WHERE k.event=?1 AND k.action='exclude' AND k.appeal_opened_at IS NOT NULL AND k.appeal_resolved_at IS NULL
          AND k.id=(SELECT MAX(x.id) FROM event_award_marks x WHERE x.event=k.event AND x.card_id=k.card_id AND x.confirmed_at IS NOT NULL))
        AND (SELECT COUNT(*)=?8 AND COALESCE(SUM(c.id IN(SELECT value FROM json_each(?9))),0)=?8
          FROM json_each(?10) ids CROSS JOIN cards c ON c.id=ids.value WHERE ${awardEligible(a.event)})`)
        .bind(a.event, s.revision, s.digest, receipt, a.viewer.memberId, a.now, s.confirmed, s.rows.length, ids, candidates),
      auditStmtIfChanged(db, entry(a, "award_release", {}, { revision: s.revision, digest: s.digest, cards: s.rows.length, credits: s.rows.reduce((n, r) => n + r.credits, 0) })),
      db.prepare(`INSERT INTO event_pick_awards(id,event,card_id,rank,member_id,account_no,awarded_at)
        SELECT json_extract(value,'$.id'),?,json_extract(value,'$.card'),json_extract(value,'$.rank'),${honorOwnerSql("json_extract(value,'$.account')")},json_extract(value,'$.account'),?
        FROM json_each(?) WHERE ${mine}`).bind(a.event, a.now, winners, a.event, receipt),
      db.prepare(`INSERT INTO event_payouts(id,event,card_id,account_no,prize,part,parts,amount,created_at)
        SELECT json_extract(value,'$.key'),?,json_extract(value,'$.card'),json_extract(value,'$.account'),json_extract(value,'$.prize'),json_extract(value,'$.part'),json_extract(value,'$.parts'),json_extract(value,'$.amount'),?
        FROM json_each(?) WHERE ${mine}`).bind(a.event, a.now, dues, a.event, receipt),
      ...awardGrants(db, a.event),
      // 名單快照的鍵帶這個版本號：放行後名次立刻出現，不等快取過期。
      db.prepare(`UPDATE moderation_clock SET revision=revision+1 WHERE id=1 AND ${mine}`).bind(a.event, receipt),
    ];
  }).catch(async (e) => {
    // 重算與寫入之間才變的：補上變動明細，畫面不必猜。
    if (e instanceof HttpError && e.message === "event_awards_changed" && !e.extra) throw conflict("event_awards_changed", { changes: (await view(env, a)).changes });
    throw e;
  });
  await bumpOp(db, "rank_settlement", "pick", "success");
  return result;
}

/** 轉人工的那一筆處理好了：改回待付，編號不變，下一輪排程照送。收據不符的除外：積分已經入帳，重送只會拿回同一張收據。 */
export const retryPayout = (env: Env, a: AwardAct, key: string) => act(env, a, "award_payout_retry", "event_award_payout_conflict", async () => [
  env.DB.prepare("UPDATE event_payouts SET status='pending',reason=NULL,attempts=0,attempted_at=NULL WHERE id=? AND event=? AND status='manual' AND reason<>'terms_mismatch'").bind(key, a.event),
  auditStmtIfChanged(env.DB, entry(a, "award_payout_retry", { status: "manual" }, { key, status: "pending" })),
]);
