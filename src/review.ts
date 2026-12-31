import { blogLocale, type Localized as EventTitle } from "./blog";
import { declaresMicrophone } from "./card-transfer-resources";
import { gateMode } from "./feature-gates";
import { staffLabel, type ReviewerNames } from "./reviewer-name";
import { NOT_REVIEWER_DELETED } from "./reviewer-card-visibility";
import { cardForReopen, currentReopenVersion, PUBLIC_REOPEN_SOURCE, reopenApprovalMetadata } from "./review-reopen-metadata";
export { PUBLIC_REOPEN_SOURCE } from "./review-reopen-metadata";
import {effectiveCover,type CoverFlags} from "./cover-sensitive";
import { composeApprovedAlternateCover, reviewAlternateCoverKey } from './alternate-cover';
import { RATING_RANK_SQL } from "./rating-correction";
import { guardAuthorNote } from "./author-note-guard";
import { auditStmtIfChanged } from './audit';
import { cardAuthorMemberSql, memberNsfw, reviewerRole } from './members';
import { serviceRewardOnApproval } from './card-reward-service';
import { reserveUpdateNotification } from './card-update';
import {finalizeManagedReview} from './work-publication';
import {recordPublicationFailure} from './work-publication-telemetry';
import { d1ReadFailure } from './work-read-failures';
import { dropSnapshotStatement, encodeSnapshot, loadSnapshot, matchesPublicHash, PUBLIC_HASH_PREFIX, type PublicReopenSnapshot } from "./review-snapshot";
import { correctReview } from "./review-correction";
import { upstream } from "./upstream";
import type { ProviderId } from "./providers";
import { bumpOp } from "./ops-metrics";
import { reviewLengthStatus, type ReviewLengthStatus } from "../shared/review-length";
import { reviewLength } from "./review-length";
import { reviewLengthExemptForCard } from './review-length-exemption';
import { HttpError, type Env, type Localized, pickLocale } from "./types";
import { submissionType, type SubmissionType } from "./review-author";
import { normalizeRejectReasons, queueContext, reviewEventStatement } from "./review-v2";
import { REVIEW_REASON_VERSION, REVIEW_REASONS, isReviewReason, normalizeDecisionMarks, parseReviewReasons } from "../shared/review-reasons";
import { NOT_DROPPED } from "./review-drop";
import { MANUAL_AUDIT_FIELDS, MANUAL_AUDIT_JOIN, assertNotReviewCardAuthor, canSeeManualReview, reviewCardAuthor, manualReviewView, type ManualReviewRow, type ManualReviewView } from "./review-manual";
import { applyBatchMarks, authorProfiles, deviceSignals, type AuthorTier } from "./review-profile";

/**
 * 社群審核：審核單、共享佇列、蓋章。
 *
 * 規則（owner 2026-09-07）：
 *   - 共享佇列，不派工：審核人自己領（claim），領了就是「我正在看」。逾時（CLAIM_TTL_MS）
 *     自動視為放回——沒有排程，讀取與動作時懶惰判定。
 *   - 初審、重審都是一章（owner 2026-09-24：審核人手不夠，先降成 1/1；恢復兩章只改 STAMPS_REQUIRED）；
 *     任何一個駁回即駁回。
 *   - 審核頁看得到原作者（owner 2026-11-08 取消盲審：「如果看不到作者的話就不知道怎麼抓到」），
 *     並能列出同一位作者的所有卡，見 review-author.ts。佇列本身仍不列作者。
 *   - 過審綁內容版本：approved 時把提交當下的雜湊寫進 cards.reviewed_hash；同步時發現
 *     主站雜湊變了就開重審單、卡片離榜。
 */
export const CLAIM_TTL_MS = 45 * 60 * 1000;
/** 給作者的說明上限（字元，與審核頁輸入框的 maxlength 同一個數） */
export const REVIEW_NOTE_MAX = 2000;
/**
 * 定案要幾章通過。更新已上架的卡是 kind re。AI 快速通道（review-fast-track.ts）蓋的那一章本身就足額，
 * 不看這裡（stamp 的 final.system）：之後這裡調成兩章，快速通道照樣一章定案。
 */
export const STAMPS_REQUIRED: Record<SubmissionKind, number> = { first: 1, re: 1 };

export type SubmissionKind = "first" | "re";
export type SubmissionStatus = "pending" | "approved" | "rejected" | "superseded";
export type CardStatus = "pending" | "approved" | "rejected" | "needs_review" | "unshared";

export interface SubmissionRow {
  id: string;
  card_id: string;
  provider: string;
  source_role_id: string;
  kind: SubmissionKind;
  status: SubmissionStatus;
  content_hash: string;
  submitted_at: number;
  claimed_by: string | null;
  claimed_at: number | null;
  claim_generation: string;
  decided_at: number | null;
  note: string;
  /** 作者問卷算出的級別與情節名稱、問卷原答案（0056 起）。之前的單子只有成人宣告：成人＝R，一般＝NULL */
  rating: string | null;
  rating_descriptors: string | null;
  rating_answers: string | null;
  /** 送審當下的有效字數合計（0099 起）；NULL＝不知道（見 migration） */
  review_length_total: number | null;
  /** 世界書條目數、正規表示式規則數（0100 起，全部含停用）；NULL＝不知道 */
  review_worldbook_entries: number | null;
  review_regex_rules: number | null;
  /** 重審來源：過審單 ID，或舊卡的公開副本標記。作者自己送的單是 NULL。 */
  reopen_of: string | null;
  reopened_by: string | null;
  reopen_reason: string;
  reopen_metadata: string | null;
  /** 審卡 V2（0145 起）：駁回理由代碼（JSON 陣列）、理由表版本、新人輔導、內容指紋 */
  reject_reasons: string | null;
  reason_version: number | null;
  reject_coaching: number;
  content_fingerprint: string | null;
  /** 通過並附改進建議的理由代碼（0146 起） */
  approve_suggestions: string | null;
  /** 駁回改判為通過（0152 起）：改判的是哪一張駁回單、哪位管理員發起、改判理由。其他單是 NULL／空字串 */
  flip_of?: string | null;
  flip_by?: string | null;
  flip_reason?: string;
  manual_review_id: string | null;
}

/**
 * 作者看不到的改判單：還沒通過（待審、撤回改判、作廢）的改判單。通過後就是一張普通的過審單；
 * 通過後又被改判駁回的也照常給作者看（他收過那張單的通知）。s 是 review_submissions 的別名。
 */
export const FLIP_HIDDEN = (s: string) =>
  `(${s}.flip_of IS NOT NULL AND ${s}.status<>'approved' AND NOT EXISTS(SELECT 1 FROM review_corrections fx WHERE fx.submission_id=${s}.id AND fx.state='complete'))`;

/** 這張卡有沒有還在排隊的單；有就回它（提交是冪等的）。 */
export async function pendingSubmissionOf(db: D1Database, cardId: string): Promise<SubmissionRow | null> {
  return await db
    // 只看作者自己送的單：審核員發起的重新審核不是作者的送審，不能拿來判斷作者重送是不是重複
    // 管理員發起的改判單也不是：作者看到的仍是駁回，可以照常改稿重送（重送會讓改判單作廢）
    .prepare("SELECT * FROM review_submissions WHERE card_id = ? AND status = 'pending' AND reopen_of IS NULL AND flip_of IS NULL ORDER BY submitted_at DESC LIMIT 1")
    .bind(cardId)
    .first<SubmissionRow>();
}

/**
 * 同一張卡在這張單之前、審核人真的看過（定案）的單。作者在排隊中重送而被取代的單（superseded）
 * 沒人看過，不算一次送審。用送審時間排，同一毫秒再看 rowid。
 * 改判：改判單跟它改判的那張是同一次送審。改判單自己不把原單算進去（第幾次送審、上一次結果、新卡／更新分頁
 * 都跟原單一樣）；改判通過後，原單由改判單代表；作者看不到的改判單（待審、撤回、作廢）不算。
 */
export const EARLIER_DECIDED = (p: string, s: string) =>
  `${p}.card_id = ${s}.card_id AND ${p}.status IN ('approved', 'rejected') AND ${p}.reopen_of IS NULL
   AND NOT ${FLIP_HIDDEN(p)} AND ${p}.id IS NOT ${s}.flip_of
   AND NOT EXISTS (SELECT 1 FROM review_submissions pf WHERE pf.flip_of = ${p}.id AND NOT ${FLIP_HIDDEN("pf")})
   AND (${p}.submitted_at < ${s}.submitted_at OR (${p}.submitted_at = ${s}.submitted_at AND ${p}.rowid < ${s}.rowid))`;

export interface PreviousSubmission { status: "approved" | "rejected"; note: string; submittedAt: number; decidedAt: number | null; reasons?: string[] }

/** 這張單是同一張卡第幾次送審，以及上一次的結果（給審核頁）。 */
export async function submissionHistory(db: D1Database, submissionId: string): Promise<{ attempt: number; previous: PreviousSubmission | null }> {
  const row = await db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM review_submissions p WHERE ${EARLIER_DECIDED("p", "s")}) AS earlier,
              p.status, p.note, p.submitted_at, p.decided_at, p.reject_reasons
       FROM review_submissions s
       LEFT JOIN review_submissions p ON p.id = (SELECT p.id FROM review_submissions p WHERE ${EARLIER_DECIDED("p", "s")}
                                                 ORDER BY p.submitted_at DESC, p.rowid DESC LIMIT 1)
       WHERE s.id = ?`,
    )
    .bind(submissionId)
    .first<{ earlier: number; status: "approved" | "rejected" | null; note: string | null; submitted_at: number | null; decided_at: number | null; reject_reasons: string | null }>();
  if (!row) throw new HttpError(404, "submission not found");
  return {
    attempt: row.earlier + 1,
    // 上次駁回的理由代碼（審卡 V2）：更新差異把每個理由對到這次有沒有改
    previous: row.status ? { status: row.status, note: row.note ?? "", submittedAt: row.submitted_at!, decidedAt: row.decided_at, ...(row.status === "rejected" ? { reasons: parseReviewReasons(row.reject_reasons) } : {}) } : null,
  };
}

/** 領取還有效嗎。改判單由發起人領著時不逾時（只有他能處理，不會被放回給別人） */
export const claimIsLive = (row: { claimed_by: string | null; claimed_at: number | null; flip_by?: string | null }, now: number) =>
  !!row.claimed_by && row.claimed_at !== null && (now - row.claimed_at < CLAIM_TTL_MS || (!!row.flip_by && row.claimed_by === row.flip_by));

export interface QueueItem {
  event?: { id: string; title: string };
  lengthExempt:boolean;
  id: string;
  kind: SubmissionKind;
  submittedAt: number;
  /** 同一張卡第幾次送審（1＝首送）；只算審核人定案過的單 */
  attempt: number;
  /** 送審類型：首次／更新／退回後再送／重新審核（見 submissionType） */
  type: SubmissionType;
  card: { id: string; roleId: string; name: string; summary: string; avatarUrl: string | null; coverSensitive: boolean; zone: string; tags: string[] };
  stamps: { approve: number; required: number };
  /** 作者問卷算出的級別；null＝問卷上線前送的一般卡 */
  rating: string | null;
  /** free＝沒人在看；mine＝我領的；other＝別人領著（還沒逾時） */
  claim: "free" | "mine" | "other";
  /** 我已經蓋過章：不能再領、也不能再蓋 */
  stampedByMe: boolean;
  claimGeneration?: string;
  /** 送審當下的有效字數與現行門檻；null＝不知道，清單上就不標 */
  reviewLength: ReviewLengthStatus | null;
  /** 世界書全部條目數、正規表示式全部規則數（含停用）；null＝不知道，清單上就不標 */
  worldbookEntries: number | null;
  regexRules: number | null;
  /** 這一版宣告要用麥克風（功能全站關著時一律 false） */
  microphone: boolean;
  /** 冷凍並討論：有人把這張卡擋下來了；null＝沒冷凍 */
  hold: HoldView | null;
  /** 審核員對已發布的卡發起的重新審核 */
  reopen: boolean;
  /** 不受理後作者改版重送 */
  afterDrop: boolean;
  /** 作者標記與同裝置帳號數（只給審核員；不帶身分）。舊流程的單沒有作者紀錄：null */
  authorMark: QueueAuthor | null;
  /** 這版同時投稿成遊戲：作者選的遊戲類型（依作者排序）；通過就一併收錄。null＝一般卡 */
  game: { tags: number[] } | null;
  /** 快速審：頭部作者、沒有疑似批量旗標。只是排序前移與預設重點檢查，不自動通過 */
  fast: boolean;
  fastTrackDuplicate: boolean;
  /** 更新差異的摘要（只有更新單有；pending＝還沒算，no_base／unreadable＝無法比較） */
  diff: QueueDiff | null;
  /** 改判單（駁回改判為通過）：發起人、發起時間、原本駁回的時間；改判理由只給管理員。其他單是 null */
  flip: QueueFlip | null;
  manualReview: ManualReviewView | null;
}

export interface QueueFlip { by: string; at: number; rejectedAt: number | null; mine: boolean; reason?: string; canTakeOver?: boolean }

/** 管理員可以處理任何駁回。一般審核員只能處理自己作成的駁回。 */
export function flipActorAllowed(originalId: string, memberId: string): string {
  return `EXISTS (SELECT 1 FROM reviewers fr WHERE fr.member_id = ${memberId} AND fr.revoked_at IS NULL
    AND (fr.role IN ('manager','owner') OR EXISTS (
      SELECT 1 FROM review_stamps fs JOIN review_submissions fo ON fo.id = fs.submission_id
      WHERE fo.id = ${originalId} AND fo.status = 'rejected' AND fs.member_id = fr.member_id
        AND fs.verdict = 'reject' AND fs.created_at = fo.decided_at)))`;
}

export function flipReviewAgeAllowed(submission: string, memberId: string): string {
  return `((${submission}.rating IS NOT 'R' AND NOT EXISTS (
    SELECT 1 FROM review_rating_floors rf WHERE rf.card_id = ${submission}.card_id AND rf.rating = 'R'))
    OR EXISTS (SELECT 1 FROM members rm WHERE rm.id = ${memberId} AND rm.age_verified_at IS NOT NULL))`;
}

export function flipInitiatorEligible(submission: string, memberId: string): string {
  return `(${flipActorAllowed(`${submission}.flip_of`, memberId)} AND ${flipReviewAgeAllowed(submission, memberId)})`;
}

export async function hasFlipPermission(db: D1Database, flipBy: string | null | undefined, originalId: string): Promise<boolean> {
  if (!flipBy) return false;
  const result = await db.prepare(`SELECT ${flipActorAllowed("?1", "?2")} AS allowed`)
    .bind(originalId, flipBy).first<{ allowed: number }>();
  return !!result?.allowed;
}

/** 發起人失去這張單的改判資格時，現任管理員可以接手或撤回。 */
export async function flipInitiatorActive(db: D1Database, correctionId: string): Promise<boolean> {
  const result = await db.prepare(`SELECT ${flipInitiatorEligible("s", "s.flip_by")} AS allowed
    FROM review_submissions s WHERE s.id = ?`).bind(correctionId).first<{ allowed: number }>();
  return !!result?.allowed;
}

export async function requireFlipReviewAge(db: D1Database, submissionId: string, memberId: string): Promise<void> {
  const result = await db.prepare(`SELECT ${flipReviewAgeAllowed("s", "?2")} AS allowed
    FROM review_submissions s WHERE s.id = ?1`).bind(submissionId, memberId).first<{ allowed: number }>();
  if (!result?.allowed) throw new HttpError(403, "age_verification_required");
}

export interface QueueDiff { state: "pending" | "done" | "no_base" | "unreadable"; summary: Record<string, unknown> | null }

export interface QueueAuthor { tier: AuthorTier; manualTier: boolean; batchSuspected: boolean; deviceAccounts: number | null }
export type QueueTab = "new" | "manual" | "updates" | "entries";
const ENTRY_JOIN = `LEFT JOIN card_event_entries ce ON ce.provider=c.provider AND ce.source_role_id=c.source_role_id AND ce.state='entered'
  LEFT JOIN card_events ev ON ev.id=ce.event_id AND ev.state='open'`;
type ReviewEventRow = { event_id: string | null; event_title: string | null };
function reviewEvent(row: ReviewEventRow, lang: string) {
  if (!row.event_id || !row.event_title) return undefined;
  const title: EventTitle = JSON.parse(row.event_title);
  return { id: row.event_id, title: title[blogLocale(lang)] ?? title["zh-Hant"] ?? Object.values(title)[0] ?? row.event_id };
}
export async function reviewCardEvent(db: D1Database, cardId: string, lang: string) {
  const row = await db.prepare(`SELECT ev.id AS event_id, ev.title AS event_title, ev.intro AS event_intro
    FROM cards c ${ENTRY_JOIN} WHERE c.id=?`)
    .bind(cardId).first<ReviewEventRow & { event_intro: string | null }>();
  const event = row && reviewEvent(row, lang);
  if (!event || !row?.event_intro) return event;
  const intro: EventTitle = JSON.parse(row.event_intro);
  const text = intro[blogLocale(lang)] ?? intro["zh-Hant"] ?? Object.values(intro)[0];
  return text ? { ...event, intro: text } : event;
}
/** 首次通過前，駁回重送仍在「新卡」。退件紀錄照常計入送審次數與前次結果。 */
export const NEW_CARD = (s: string, seekByCard = false) =>
  `(${s}.reopen_of IS NULL AND ${s}.kind='first' AND NOT EXISTS(SELECT 1 FROM review_submissions p${seekByCard ? " INDEXED BY idx_submissions_card" : ""} WHERE p.status='approved' AND ${EARLIER_DECIDED("p", s)}))`;

/**
 * 冷凍給審核員看的樣子。holder 是冷凍人的顯示名（審核員之間本來就看得到彼此，作者看不到）。
 * canRelease 只在一種情況是 false：自己的作品被別人冷凍（見 unhold）。
 */
export interface HoldView { holder: string; at: number; reason: string; byMe: boolean; canRelease: boolean }

const isManager = (role: Awaited<ReturnType<typeof reviewerRole>>) => role === "manager" || role === "owner";
type HoldRow = { hold_by: string | null; hold_at: number | null; hold_reason: string | null; hold_name: string | null; hold_own: number };
const holdView = (h: HoldRow, memberId: string, names?: ReviewerNames): HoldView | null =>
  h.hold_by === null || h.hold_at === null ? null
    : { holder: (staffLabel(names, h.hold_by, h.hold_name) ?? "").slice(0, 80), at: h.hold_at, reason: h.hold_reason ?? "", byMe: h.hold_by === memberId, canRelease: h.hold_by === memberId || !h.hold_own };
const HOLD_JOIN = "LEFT JOIN review_holds h ON h.card_id = s.card_id LEFT JOIN members hm ON hm.id = h.member_id";
const HOLD_COLUMNS = "h.member_id AS hold_by, h.created_at AS hold_at, h.reason AS hold_reason, COALESCE(NULLIF(hm.display_name, ''), hm.handle) AS hold_name";
export const NOT_WITHDRAWING = `NOT EXISTS (SELECT 1 FROM review_author_withdrawals w WHERE w.submission_id=s.id AND w.state='pending') AND ${NOT_REVIEWER_DELETED("s.card_id")}`;

/**
 * 還沒定案的待審單（s 是 review_submissions 的別名）。託管作品核准後先記定案、等上架完成才離開 pending；
 * 壓住的參賽卡會停在這裡好幾天。審核員的清單、計數與提醒都要排除。兩章制還差一章的沒有定案列，照樣算待審。
 */
export const NOT_DECIDED = "NOT EXISTS (SELECT 1 FROM work_review_decisions d WHERE d.submission_id = s.id)";

async function assertNotDecided(db: D1Database, id: string): Promise<void> {
  if (await db.prepare("SELECT 1 FROM work_review_decisions WHERE submission_id = ?").bind(id).first()) throw new HttpError(409, "submission already decided");
}

// Provider takedowns are reversible. Pause these re-reviews without retiring the submission.
export const REOPEN_PROVIDER_BLOCKED = "s.reopen_of IS NOT NULL AND c.provider_public_blocked=1";
const reopenProviderBlocked = () => new HttpError(409, "review_reopen_provider_blocked", { nextAction: "wait_for_provider_restore" });

export async function assertReviewAvailable(db: D1Database, id: string, resumeReopenRejection = false): Promise<void> {
  const state = await db.prepare(`SELECT (SELECT w.state FROM review_author_withdrawals w WHERE w.submission_id=s.id) AS withdrawal,
    EXISTS(SELECT 1 FROM reviewer_card_deletions d WHERE d.card_id=s.card_id AND d.state<>'restored') AS hidden,
    (s.status='pending' AND ${REOPEN_PROVIDER_BLOCKED} AND NOT (? AND EXISTS (
      SELECT 1 FROM review_corrections r WHERE r.operation_id=s.id AND r.submission_id=s.reopen_of
        AND r.state IN ('pending','applying')
    ))) AS provider_blocked
    FROM review_submissions s LEFT JOIN cards c ON c.id=s.card_id AND s.reopen_of IS NOT NULL
    WHERE s.id=?`).bind(Number(resumeReopenRejection), id)
    .first<{withdrawal: string | null; hidden: number; provider_blocked: number | null}>();
  if (state?.hidden) throw new HttpError(404, "card_not_found");
  if (state?.withdrawal === "complete") throw new HttpError(410, "review_author_withdrawn");
  if (state?.withdrawal === "pending") throw new HttpError(409, "review_withdrawal_pending");
  if (state?.provider_blocked) {
    await bumpOp(db, "review_reopen", "provider_block", "denied");
    throw reopenProviderBlocked();
  }
}

/** 各分頁的待審數（獨立計數，不受清單 200 筆上限影響） */
// 審核頁定時重整。同一個 Worker 實例 60 秒內共用一份結果。
interface QueueCounts { entries?: number; new: number; manual: number; updates: number; dropped: number }
let queueCountsMemo: { events: boolean; at: number; value: Promise<QueueCounts> } | null = null;
export const QUEUE_COUNTS_TTL_MS = 60_000;
export function resetQueueCountsMemo() { queueCountsMemo = null; }
export async function queueCounts(db: D1Database, now = Date.now(), fresh = false, events = false): Promise<QueueCounts> {
  if (!fresh && queueCountsMemo?.events === events && now - queueCountsMemo.at < QUEUE_COUNTS_TTL_MS) return queueCountsMemo.value;
  const value = queueCountsFresh(db, events);
  queueCountsMemo = { at: now, value, events };
  value.catch(() => { if (queueCountsMemo?.value === value) queueCountsMemo = null; });
  return value;
}
async function queueCountsFresh(db: D1Database, events: boolean): Promise<QueueCounts> {
  // D1 可能用 (status, submitted_at) 跨卡掃歷史；逐張待審單只查同卡，並以總數扣掉另外兩類求更新數。
  const row = await db.prepare(`SELECT
      COUNT(*) AS total,
      ${events ? `SUM(CASE WHEN ${NOT_DROPPED("s")} AND s.manual_review_id IS NULL AND ev.id IS NOT NULL THEN 1 ELSE 0 END) AS entries,` : ""}
      SUM(CASE WHEN ${NOT_DROPPED("s")} AND s.manual_review_id IS NULL ${events ? "AND ev.id IS NULL" : ""} AND ${NEW_CARD("s", true)} THEN 1 ELSE 0 END) AS new_cards,
      SUM(CASE WHEN ${NOT_DROPPED("s")} AND s.manual_review_id IS NOT NULL THEN 1 ELSE 0 END) AS manual_cards,
      SUM(CASE WHEN NOT ${NOT_DROPPED("s")} THEN 1 ELSE 0 END) AS dropped
    FROM review_submissions s JOIN cards c ON c.id = s.card_id ${events ? ENTRY_JOIN : ""} WHERE s.status = 'pending' AND ${NOT_DECIDED} AND ${NOT_WITHDRAWING} AND NOT (${REOPEN_PROVIDER_BLOCKED})`).first<{ entries?: number | null; total: number; new_cards: number | null; manual_cards: number | null; dropped: number | null }>();
  const newCards = row?.new_cards ?? 0;
  const manual = row?.manual_cards ?? 0;
  const dropped = row?.dropped ?? 0;
  const entries = row?.entries ?? 0;
  return { new: newCards, manual, updates: (row?.total ?? 0) - newCards - manual - dropped - entries, dropped, ...(events ? { entries } : {}) };
}

/**
 * 佇列：待審的單，最舊的在前；不受理的不在這裡。不帶作者身分，只帶作者標記與同裝置帳號數。
 * tab 分「新卡」「更新」；頭部作者的快速審排在前面，但不蓋過冷凍與別人領著的卡。
 */
export async function listQueue(db: D1Database, memberId: string, now: number, lang: string, tab?: QueueTab, managedNew = false, names?: ReviewerNames, events = tab === "entries"): Promise<QueueItem[]> {
  // 人工轉交保持原有權限，參賽標籤仍顯示。分組外的審核人沿用原佇列。
  const ordinary = events && !managedNew ? "AND ev.id IS NULL" : "";
  const filters = {
    entries: "AND s.manual_review_id IS NULL AND ev.id IS NOT NULL",
    new: `AND s.manual_review_id IS NULL ${ordinary} AND ${NEW_CARD("s", true)}`,
    manual: "AND s.manual_review_id IS NOT NULL",
    updates: `AND s.manual_review_id IS NULL ${ordinary} AND NOT ${NEW_CARD("s", true)}`,
  };
  const managedFilter = managedNew ? "AND s.flip_of IS NULL" : "";
  const rows = await db
    .prepare(
      `SELECT s.id, s.kind, s.submitted_at, s.reopen_of, s.claimed_by, s.claimed_at, s.claim_generation, s.rating, s.review_length_total, s.review_worldbook_entries, s.review_regex_rules, s.review_microphone,
              EXISTS(SELECT 1 FROM review_length_exemptions e WHERE e.card_number=s.card_id AND e.enabled=1) AS length_exempt,
              EXISTS(SELECT 1 FROM review_events e WHERE e.event_key='fast_track_duplicate:'||s.id
                AND ${cardAuthorMemberSql("c")} IS NOT ?1) AS fast_track_duplicate,
              c.id AS card_id, c.source_role_id,
              COALESCE(json_extract(v.public_role,'$.names'),c.names) AS names,
              COALESCE(json_extract(v.public_role,'$.summaries'),c.summaries) AS summaries,
              COALESCE(NULLIF(json_extract(v.public_role,'$.backgroundUrl'),''),json_extract(v.public_role,'$.avatarUrl'),c.background_url) AS avatar_url, c.zone, c.tags,
              cn.cover_author_sensitive, cn.cover_review_sensitive,
              (SELECT COUNT(*) FROM review_stamps st WHERE st.submission_id = s.id AND st.verdict = 'approve') AS approvals,
              (SELECT COUNT(*) FROM review_stamps st WHERE st.submission_id = s.id AND st.member_id = ?1) AS mine,
              (SELECT COUNT(*) FROM review_submissions p WHERE ${EARLIER_DECIDED("p", "s")}) AS earlier,
              (SELECT p.status FROM review_submissions p WHERE ${EARLIER_DECIDED("p", "s")} ORDER BY p.submitted_at DESC, p.rowid DESC LIMIT 1) AS previous_status, ${HOLD_COLUMNS},
              CASE WHEN h.card_id IS NULL THEN 0 ELSE ${reviewCardAuthor("s.card_id", "?1")} END AS hold_own,
              ${events ? "ev.id AS event_id, ev.title AS event_title," : ""}
              (SELECT g.author_tags FROM card_game_reviews g WHERE g.version_id = v.version_id AND g.status = 'pending') AS game_tags,
              v.member_id AS author_member, sd.device_hash, COALESCE(f.after_drop, 0) AS after_drop, dd.state AS diff_state, dd.summary AS diff_summary,
              s.flip_of, s.flip_by, s.flip_reason, COALESCE(NULLIF(fm.display_name, ''), fm.handle) AS flip_name,
              (SELECT o.decided_at FROM review_submissions o WHERE o.id = s.flip_of) AS flip_rejected_at,
              ${flipInitiatorEligible("s", "s.flip_by")} AS flip_by_active, ${MANUAL_AUDIT_FIELDS}
       FROM review_submissions s JOIN cards c ON c.id = s.card_id LEFT JOIN card_numbers cn ON cn.num=c.id ${events ? ENTRY_JOIN : ""}
       -- 改判單待審時版本列還在原本駁回的那張單上（見 0152）
       LEFT JOIN hosting_versions v ON v.submission_id IN (s.id, s.flip_of) ${HOLD_JOIN} LEFT JOIN members fm ON fm.id = s.flip_by
       LEFT JOIN review_submission_devices sd ON sd.submission_id = s.id LEFT JOIN review_submission_features f ON f.submission_id = s.id
       LEFT JOIN review_submission_diffs dd ON dd.submission_id = s.id ${MANUAL_AUDIT_JOIN}
       WHERE s.status = 'pending' AND ${NOT_DECIDED} AND ${NOT_WITHDRAWING} AND NOT (${REOPEN_PROVIDER_BLOCKED}) AND ${NOT_DROPPED("s")} ${tab ? filters[tab] : ""} ${managedFilter}
       ${tab === "manual" || !tab ? `AND (s.manual_review_id IS NULL OR (${canSeeManualReview("s", "?1")}))` : ""}
       ORDER BY ${tab === "manual" ? "mh.created_at, s.submitted_at" : "s.submitted_at"} ASC LIMIT 200`,
    )
    .bind(memberId)
    .all<CoverFlags & ManualReviewRow & ReviewEventRow & HoldRow & {
      id: string; kind: SubmissionKind; submitted_at: number; claimed_by: string | null; claimed_at: number | null; claim_generation: string;
      card_id: string; source_role_id: string; names: string; summaries: string; avatar_url: string | null; zone: string; tags: string;
      length_exempt:number;fast_track_duplicate:number;approvals: number; mine: number; rating: string | null; earlier: number; review_length_total: number | null; review_worldbook_entries: number | null; review_regex_rules: number | null; review_microphone: number;
      reopen_of: string | null; previous_status: "approved" | "rejected" | null;
      author_member: string | null; device_hash: string | null; after_drop: number; game_tags: string | null; diff_state: string | null; diff_summary: string | null;
      flip_of: string | null; flip_by: string | null; flip_reason: string; flip_name: string | null; flip_rejected_at: number | null; flip_by_active: number | null;
    }>();
  const microphone = (await gateMode(db, "microphone")).mode !== "off";
  const manager = isManager(await reviewerRole(db, memberId));
  const profiles = await authorProfiles(db, rows.results.map((r) => r.author_member ?? ""), now);
  await applyBatchMarks(db, profiles, now);
  const devices = await deviceSignals(db, rows.results.map((r) => r.device_hash ?? ""), now);
  const items = rows.results.map((r) => {
    const profile = r.author_member ? profiles.get(r.author_member) : undefined;
    const device = r.device_hash ? devices.get(r.device_hash) : undefined;
    const authorMark: QueueAuthor | null = profile ? {
      tier: profile.tier, manualTier: !!profile.manual.tier,
      batchSuspected: profile.manual.batch ? profile.batchSuspected : !!device?.suspected,
      deviceAccounts: device ? device.accounts : null,
    } : null;
    return { r, authorMark, fast: !!authorMark && authorMark.tier === "top" && !authorMark.batchSuspected && !r.reopen_of && !r.flip_of };
  });
  return items.map(({ r, authorMark, fast }) => ({
    lengthExempt:!!r.length_exempt,
    id: r.id,
    kind: r.kind,
    manualReview: manualReviewView(r, names),
    submittedAt: r.submitted_at,
    attempt: r.earlier + 1,
    type: submissionType({ reopen_of: r.reopen_of, kind: r.kind, previous: r.previous_status }),
    card: {
      id: String(r.card_id),
      roleId: r.source_role_id,
      name: pickLocale(JSON.parse(r.names) as Localized, lang),
      summary: pickLocale(JSON.parse(r.summaries) as Localized, lang),
      avatarUrl: r.avatar_url,
      coverSensitive: effectiveCover(r,r.avatar_url),
      zone: r.zone,
      tags: JSON.parse(r.tags) as string[],
    },
    stamps: { approve: r.approvals, required: STAMPS_REQUIRED[r.kind] },
    rating: r.rating,
    // 改判單只有發起人能處理：其他人一律看到「有人在看」；發起人已不是管理員時，現任管理員可以接手
    claim: (r.flip_by && r.flip_by !== memberId ? (manager && !r.flip_by_active ? "free" : "other") : claimIsLive(r, now) ? (r.claimed_by === memberId ? "mine" : "other") : "free") as QueueItem["claim"],
    stampedByMe: r.mine > 0,
    ...(r.claimed_by===memberId && claimIsLive(r,now)?{claimGeneration:r.claim_generation}:{}),
    reviewLength: r.review_length_total === null ? null : reviewLengthStatus(r.review_length_total),
    worldbookEntries: r.review_worldbook_entries,
    regexRules: r.review_regex_rules,
    microphone: microphone && r.review_microphone === 1,
    hold: holdView(r, memberId, names),
    reopen: r.reopen_of !== null,
    afterDrop: !!r.after_drop,
    diff: r.diff_state ? {
      state: r.diff_state as QueueDiff["state"],
      // Previously saved summaries also excluded the cover.
      summary: r.diff_summary ? { ...JSON.parse(r.diff_summary) as Record<string, unknown>, coverCompared: false } : null,
    } : null,
    authorMark,
    ...(events && r.event_id ? { event: reviewEvent(r, lang) } : {}),
    game: r.game_tags === null ? null : { tags: JSON.parse(r.game_tags) as number[] },
    fast,
    fastTrackDuplicate: !!r.fast_track_duplicate && r.author_member !== memberId,
    flip: r.flip_of && r.flip_by ? { by: (staffLabel(names, r.flip_by, r.flip_name) ?? "").slice(0, 80), at: r.submitted_at, rejectedAt: r.flip_rejected_at, mine: r.flip_by === memberId, ...(manager ? { reason: r.flip_reason } : {}),
      ...(manager && r.flip_by !== memberId && !r.flip_by_active ? { canTakeOver: true } : {}) } : null,
  })).sort((a, b) => {
    if (tab === "manual") return (a.manualReview?.at ?? a.submittedAt) - (b.manualReview?.at ?? b.submittedAt) || a.submittedAt - b.submittedAt;
    // 快速審前移；冷凍中、別人領著的維持原位
    const front = (q: QueueItem) => (q.fast && q.claim !== "other" && !q.hold ? 0 : 1);
    return front(a) - front(b) || a.submittedAt - b.submittedAt;
  });
}

/** 這張單所屬的卡現在的冷凍（給審核頁）。 */
export async function holdOf(db: D1Database, cardId: string | number, memberId: string, names?: ReviewerNames): Promise<HoldView | null> {
  const row = await db
    .prepare(`SELECT ${HOLD_COLUMNS}, ${reviewCardAuthor("?1", "?2")} AS hold_own FROM review_holds h LEFT JOIN members hm ON hm.id = h.member_id WHERE h.card_id = ?1`)
    .bind(cardId, memberId)
    .first<HoldRow>();
  return row ? holdView(row, memberId, names) : null;
}

/**
 * 冷凍並討論。跟蓋章同一個前提：領著（沒逾時）才能冷凍。冷凍後放回領取，別人領得到、讀得到，一起討論；
 * 冷凍中誰都不能蓋章（冷凍人自己也要先解凍）。冷凍掛在卡上，作者重送新版本照樣冷凍。
 * 理由選填。同一次領取重送回目前的狀態（placed 為 false）：冷凍時已放回領取，解凍後重送不會再鎖上。
 */
export async function hold(db: D1Database, input: { submissionId: string; memberId: string; now: number; generation?: string; reason?: string }, names?: ReviewerNames): Promise<{ hold: HoldView | null; placed: boolean }> {
  const row = await getSubmission(db, input.submissionId);
  if (row.manual_review_id) await assertNotReviewCardAuthor(db, row.card_id, input.memberId);
  const reason = input.reason?.trim() ?? "";
  if (reason.length > REVIEW_NOTE_MAX) throw new HttpError(400, "note_too_long");
  if (input.generation && await db.prepare("SELECT 1 FROM review_events WHERE event_key = ? AND actor_member_id = ?").bind(`hold:${row.id}:${input.generation}`, input.memberId).first()) {
    return { hold: await holdOf(db, row.card_id, input.memberId, names), placed: false };
  }
  if (row.status !== "pending") throw new HttpError(409, "submission already decided");
  // 託管作品：審核決定已經記下、只差同步完成，等同定案
  await assertNotDecided(db, row.id);
  // 改判單由發起人一人處理，不冷凍討論（冷凍會放回領取）；要放棄就撤回改判
  if (row.flip_of) throw new HttpError(409, "review_flip_no_hold");
  if (!claimIsLive(row, input.now) || row.claimed_by !== input.memberId) throw new HttpError(409, "claim this submission first");
  if (input.generation !== undefined && input.generation !== row.claim_generation) throw new HttpError(409, "claim changed");
  const taken = async () => new HttpError(409, "review_already_held", undefined, { hold: await holdOf(db, row.card_id, input.memberId, names) });
  if (await db.prepare("SELECT 1 FROM review_holds WHERE card_id = ?").bind(row.card_id).first()) throw await taken();
  const key = `hold:${row.id}:${row.claim_generation}`;
  await db.batch([
    // 寫入當下再確認一次：單子還在排隊、還是我這一次的領取、沒有定案。上面的檢查與這裡之間，別人可能剛蓋完章
    db.prepare(`INSERT INTO review_holds (card_id, member_id, submission_id, created_at, reason)
      SELECT card_id, ?, id, ?, ? FROM review_submissions s
      WHERE s.id = ? AND s.status = 'pending' AND s.claimed_by = ? AND s.claim_generation = ? AND s.claimed_at > ?
      AND ${NOT_DECIDED}
      ON CONFLICT(card_id) DO NOTHING`)
      .bind(input.memberId, input.now, reason, row.id, input.memberId, row.claim_generation, input.now - CLAIM_TTL_MS),
    // 稽核與事件同一個編號：審核紀錄從稽核取理由
    auditStmtIfChanged(db, { id: key, subjectKind: "review_hold", subjectId: row.id, actorMemberId: input.memberId, actorKind: "human", action: "hold", reason, after: { cardId: Number(row.card_id) }, operationId: crypto.randomUUID(), now: input.now }),
    reviewEventStatement(db, { key, submissionId: row.id, cardId: row.card_id, at: input.now, action: "hold", from: "pending", to: "held", actorKind: "reviewer", actorMemberId: input.memberId,
      claimElapsedMs: row.claimed_at === null ? null : Math.max(0, input.now - row.claimed_at),
      guard: { sql: "EXISTS(SELECT 1 FROM review_holds WHERE card_id=? AND member_id=? AND submission_id=?)", args: [row.card_id, input.memberId, row.id] } }),
    db.prepare(`UPDATE review_submissions SET claimed_by = NULL, claimed_at = NULL, claim_generation = ''
      WHERE id = ? AND claimed_by = ? AND claim_generation = ? AND EXISTS (SELECT 1 FROM review_holds WHERE card_id = ? AND member_id = ? AND submission_id = ?)`)
      .bind(row.id, input.memberId, row.claim_generation, row.card_id, input.memberId, row.id),
  ]);
  const placed = await holdOf(db, row.card_id, input.memberId, names);
  // 同時有兩個人按：先寫進去的那個算數
  if (!placed?.byMe) throw await taken();
  return { hold: placed, placed: true };
}

/**
 * 解凍（D-20261222-26）。冷凍是審核團隊共用的狀態：任何審核員都能解，不必先領（單子可能正被別人領著讀）。
 * 解別人的要寫理由，並通知原冷凍人。審核員可以審自己的卡（owner 2026-12-22），只有自己的卡被別人冷凍時不能自己解，
 * 不然別人的冷凍就沒有作用。
 * heldAt 指明是哪一次冷凍：畫面停在舊的那一次時，不會誤解後來的新冷凍。回傳 false＝同一個人重送同一次解凍，已經做過。
 */
export async function unhold(db: D1Database, input: { submissionId: string; memberId: string; reason: string; heldAt: number | null; now: number }, names?: ReviewerNames): Promise<boolean> {
  const row = await getSubmission(db, input.submissionId);
  // 轉人工的單對作者藏起來，跟冷凍同一道檢查；要在讀冷凍之前，不然回應會帶出冷凍人與理由
  if (row.manual_review_id) await assertNotReviewCardAuthor(db, row.card_id, input.memberId);
  const reason = input.reason.trim();
  if (reason.length > REVIEW_NOTE_MAX) throw new HttpError(400, "note_too_long");
  const key = `unhold:${row.card_id}:${input.heldAt}`;
  // 卡現在又被冷凍時不能回「已解凍」
  const alreadyReleased = async (): Promise<false> => {
    const now = await holdOf(db, row.card_id, input.memberId, names);
    if (now) throw new HttpError(409, "review_hold_changed", undefined, { hold: now });
    if (await db.prepare("SELECT 1 FROM review_events WHERE event_key = ? AND actor_member_id = ?").bind(key, input.memberId).first()) return false;
    throw new HttpError(409, "review_not_held", undefined, { hold: null });
  };
  const current = await db.prepare("SELECT member_id, created_at FROM review_holds WHERE card_id = ?").bind(row.card_id).first<{ member_id: string; created_at: number }>();
  if (!current || current.created_at !== input.heldAt) return alreadyReleased();
  if (current.member_id !== input.memberId) {
    await assertNotReviewCardAuthor(db, row.card_id, input.memberId);
    if (!reason) throw new HttpError(400, "review_hold_reason_required");
  }
  const operationId = crypto.randomUUID();
  const [released] = await db.batch([
    db.prepare("DELETE FROM review_holds WHERE card_id = ? AND member_id = ? AND created_at = ?").bind(row.card_id, current.member_id, current.created_at),
    auditStmtIfChanged(db, { id: key, subjectKind: "review_hold", subjectId: row.id, actorMemberId: input.memberId, actorKind: "human", action: "release", reason, before: { cardId: Number(row.card_id), heldBy: current.member_id, heldAt: current.created_at }, operationId, now: input.now }),
    reviewEventStatement(db, { key, submissionId: row.id, cardId: row.card_id, at: input.now, action: "unhold", from: "held", to: "pending", actorKind: "reviewer", actorMemberId: input.memberId,
      guard: { sql: "EXISTS(SELECT 1 FROM audit_log WHERE id=? AND operation_id=?)", args: [key, operationId] } }),
    // 理由是審核內部的話：原冷凍人已不是審核員就不通知
    db.prepare(`INSERT OR IGNORE INTO community_notifications (event_key, member_id, kind, path, created_at, card_id, actor_id, extra)
      SELECT ?1, ?2, 'review_hold_released', ?3, ?4, ?5, ?6, ?7
      WHERE ?2 <> ?6 AND EXISTS (SELECT 1 FROM audit_log WHERE id = ?8 AND operation_id = ?9)
      AND EXISTS (SELECT 1 FROM reviewers WHERE member_id = ?2 AND revoked_at IS NULL)`)
      .bind(`review-hold-released:${row.card_id}:${current.created_at}`, current.member_id, `/review/${row.id}`, input.now, Number(row.card_id), input.memberId, JSON.stringify({ reason }), key, operationId),
  ]);
  // 同時有兩個人按：先刪到的那個算數
  return released.meta.changes > 0 || alreadyReleased();
}

export async function getSubmission(db: D1Database, id: string): Promise<SubmissionRow> {
  const row = await db.prepare("SELECT * FROM review_submissions WHERE id = ?").bind(id).first<SubmissionRow>();
  if (!row) throw new HttpError(404, "submission not found");
  return row;
}

export async function hasStamped(db: D1Database, submissionId: string, memberId: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 AS ok FROM review_stamps WHERE submission_id = ? AND member_id = ?")
    .bind(submissionId, memberId)
    .first<{ ok: number }>();
  return !!row;
}

/** 領取。別人領著且沒逾時 → 409；自己蓋過章的不能再領。 */
export async function claim(db: D1Database, submissionId: string, memberId: string, now: number, system = false, managedNew = false): Promise<SubmissionRow> {
  const row = await getSubmission(db, submissionId);
  await assertReviewAvailable(db, row.id);
  if (row.manual_review_id) await assertNotReviewCardAuthor(db, row.card_id, memberId);
  if (row.status !== "pending") throw new HttpError(409, "submission already decided");
  await assertNotDecided(db, row.id);
  if (await hasStamped(db, submissionId, memberId)) throw new HttpError(409, "you already reviewed this submission");
  // 改判單由有改判資格的發起人領。發起人失去資格時，由現任管理員接手。
  const takeOver = !!row.flip_by && row.flip_by !== memberId;
  if (takeOver && (await flipInitiatorActive(db, row.id) || !isManager(await reviewerRole(db, memberId)))) throw new HttpError(409, "review_flip_initiator_only");
  if (row.flip_of && !takeOver && !await hasFlipPermission(db, memberId, row.flip_of)) throw new HttpError(403, "review_flip_manager_required");
  if (row.flip_of) await requireFlipReviewAge(db, row.id, memberId);
  if (!system && row.rating === "R" && (await memberNsfw(db, memberId)).ageVerifiedAt === null) {
    throw new HttpError(403, "age_verification_required");
  }
  if (!takeOver && claimIsLive(row, now) && row.claimed_by !== memberId) throw new HttpError(409, "claimed by another reviewer");
  // 不受理中的單不在佇列裡：要審就先復原
  if (await db.prepare("SELECT 1 FROM review_drops WHERE submission_id=? AND restored_at IS NULL").bind(submissionId).first()) throw new HttpError(409, "review_dropped");
  const result=await db.prepare(`UPDATE review_submissions AS s SET claimed_by=?1,claimed_at=?2,claim_generation=?3,flip_by=CASE WHEN ?7 THEN ?1 ELSE flip_by END
    WHERE id=?4 AND status='pending' AND claim_generation=?5 AND manual_review_id IS ?10
    ${managedNew ? `AND s.flip_of IS NULL AND s.manual_review_id IS NULL AND ${NEW_CARD("s", true)}` : ""}
    AND ${NOT_DECIDED} AND ${NOT_WITHDRAWING}
    AND NOT EXISTS(SELECT 1 FROM cards c WHERE c.id=s.card_id AND ${REOPEN_PROVIDER_BLOCKED})
    AND NOT EXISTS(SELECT 1 FROM review_drops d WHERE d.submission_id=s.id AND d.restored_at IS NULL)
    AND (claimed_by IS NULL OR claimed_at<=?6 OR claimed_by=?1 OR ?7)
    AND (?9 OR s.rating IS NOT 'R' OR EXISTS(SELECT 1 FROM members m WHERE m.id=?1 AND m.age_verified_at IS NOT NULL))
    AND (flip_by IS NULL OR (flip_by=?1 AND ${flipInitiatorEligible("s", "?1")})
      OR (?7 AND flip_by=?8 AND NOT ${flipInitiatorEligible("s", "?8")} AND ${flipReviewAgeAllowed("s", "?1")}
        AND EXISTS (SELECT 1 FROM reviewers r WHERE r.member_id=?1 AND r.role IN ('manager','owner') AND r.revoked_at IS NULL)))
    AND NOT EXISTS(SELECT 1 FROM review_stamps WHERE submission_id=?4 AND member_id=?1) RETURNING *`)
    .bind(memberId,now,crypto.randomUUID(),submissionId,row.claim_generation,now-CLAIM_TTL_MS,takeOver?1:0,row.flip_by??null,Number(system),row.manual_review_id).first<SubmissionRow>();
  if(!result){
    await assertReviewAvailable(db, row.id);
    await assertNotDecided(db, row.id);
    if (!system && (await getSubmission(db, row.id)).rating === "R" && (await memberNsfw(db, memberId)).ageVerifiedAt === null) {
      throw new HttpError(403, "age_verification_required");
    }
    throw new HttpError(409,'claim changed');
  }
  return result;
}

/** 放回。只有領的人能放；不是自己領的當成功（冪等）。 */
export async function release(db: D1Database, submissionId: string, memberId: string, generation?: string): Promise<void> {
  const row=await getSubmission(db,submissionId);
  if(generation!==undefined && row.claimed_by===memberId && row.claim_generation!==generation)throw new HttpError(409,'claim changed');
  await db.prepare("UPDATE review_submissions SET claimed_by=NULL,claimed_at=NULL,claim_generation='' WHERE id=? AND claimed_by=? AND claim_generation=?")
    .bind(submissionId,memberId,generation??row.claim_generation).run();
}

export interface StampResult {
  submission: SubmissionRow;
  cardStatus: CardStatus;
  approvals: number;
  required: number;
}

/**
 * 蓋章。要先領著（沒逾時）才能蓋：蓋章是「我看完了」，沒領就沒看。
 * 通過章數夠了就上榜並把內容版本綁上；任一駁回即駁回。蓋完章就放回，讓下一個人領。
 */
export interface DecisionInput {
  submissionId: string; memberId: string; verdict: "approve" | "reject"; note: string; now: number; generation?: string; managedNew?: boolean; reasons?: unknown; coaching?: boolean; marks?: unknown; suggestions?: unknown;
  /**
   * 通過卡片、不收錄遊戲（2026-12-16 game-review-merge）：作者把這版投稿成遊戲，審核員認為卡可以上架、
   * 但不放進遊戲專區。帶理由（作者看得到）；沒帶就照作者投稿，通過＝一併收錄（0223 觸發器）。
   */
  gameSkipReason?: unknown;
}
/** 兩段式定案附帶的資訊（review-two-stage.ts 組）：寫進同一筆蓋章事件，並決定快照保留多久 */
export interface FinalizeInfo {
  source: string; aiSuggestionId: string | null; aiNoteTypes: string[]; aiNote: string; retainMs: number;
  /**
   * 系統定案（AI 快速通道，review-fast-track.ts）：事件記成系統（不算審核員的工作量）、這一章本身就足額，
   * writes 跟蓋章同一批寫（稽核）。領取與資料庫守衛照常：系統身分要先領取才能蓋。
   */
  system?: { writes: D1PreparedStatement[] };
}
/** 定案後快照預設保留 7 天（給審核員複核與仲裁）；與 AI 不一致的由兩段式定案改成 14 天 */
export const RETAIN_MS = 7 * 86_400_000;
const retainStatement = (db: D1Database, submissionId: string, now: number, retainMs: number) =>
  db.prepare("INSERT OR REPLACE INTO review_snapshot_retention (submission_id, decided_at, expires_at) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM review_snapshots WHERE submission_id=?)")
    .bind(submissionId, now, now + retainMs, submissionId);

/** 定案前的守門：待審、沒冷凍、沒不受理、自己領著、還沒蓋過章。 */
async function guardDecision(db: D1Database, row: SubmissionRow, input: DecisionInput, system: boolean): Promise<void> {
  if (row.status !== "pending") throw new HttpError(409, "submission already decided");
  if (!system && row.rating === "R" && (await memberNsfw(db, input.memberId)).ageVerifiedAt === null) {
    throw new HttpError(403, "age_verification_required");
  }
  // 冷凍中誰都不能定案（資料庫的 trigger 也會擋）。放在領取檢查前：冷凍的單不該被說成「請先領取」
  if (await db.prepare("SELECT 1 FROM review_holds WHERE card_id = ?").bind(row.card_id).first()) throw new HttpError(409, "review_held");
  // 不受理中的單要先復原才能定案（資料庫的 trigger 也會擋）
  if (await db.prepare("SELECT 1 FROM review_drops WHERE submission_id = ? AND restored_at IS NULL").bind(row.id).first()) throw new HttpError(409, "review_dropped");
  if (!claimIsLive(row, input.now) || row.claimed_by !== input.memberId) throw new HttpError(409, "claim this submission first");
  if (input.generation!==undefined && input.generation!==row.claim_generation) throw new HttpError(409,'claim changed');
  if (await hasStamped(db, input.submissionId, input.memberId)) throw new HttpError(409, "you already reviewed this submission");
  await guardFlipDecision(db, row, input.memberId);
}

async function guardFlipDecision(db: D1Database, row: SubmissionRow, memberId: string): Promise<void> {
  if (!row.flip_of) return;
  if (row.flip_by !== memberId) throw new HttpError(403, "review_flip_initiator_only");
  if (!await hasFlipPermission(db, memberId, row.flip_of)) throw new HttpError(403, "review_flip_manager_required");
  await requireFlipReviewAge(db, row.id, memberId);
}

/** 決定內容的規則：字數、說明長度、駁回理由、標記、改進建議。 */
async function normalizeDecision(db: D1Database, row: SubmissionRow, input: DecisionInput) {
  if (input.verdict === "approve") await assertApprovableLength(db, row);
  const note = input.note.trim();
  if (note.length > REVIEW_NOTE_MAX) throw new HttpError(400, "note_too_long");
  const rejection = input.verdict === "reject" ? normalizeRejectReasons({ reasons: input.reasons, note, lengthInsufficient: await lengthInsufficient(db, row) }) : null;
  let marks: string[];
  try { marks = normalizeDecisionMarks(input.marks); } catch { throw new HttpError(400, "review_mark_invalid"); }
  // 通過並附改進建議（owner 2026-11-23）：只在通過時收，代碼跟駁回同一套；空陣列＝沒附
  let suggestions: string[] = [];
  if (input.verdict === "approve" && input.suggestions !== undefined && input.suggestions !== null) {
    // 有效字數不足、分級不符該駁回，不是建議（ui-suggest.md）
    if (!Array.isArray(input.suggestions) || input.suggestions.some((r) => !isReviewReason(r) || NOT_SUGGESTIONS.includes(r as string))) throw new HttpError(400, "review_reason_invalid");
    const set = new Set(input.suggestions as string[]);
    suggestions = REVIEW_REASONS.filter((c) => set.has(c));
  }
  // 駁回說明與附建議時的補充說明會原文給作者（結果頁的「審核員補充」），不能帶內部資訊：額度、送審節奏、裝置、帳號、分數、作者等級。
  // 沒附建議的通過，補充說明只留在審核章上，不擋
  if (input.verdict === "reject" || suggestions.length) guardAuthorNote(note);
  // 建議選了「其他」：作者要從補充說明知道是什麼（跟駁回的「其他」同一條規則）
  if (suggestions.includes("other") && !note) throw new HttpError(400, "review_other_needs_note");
  const coaching = rejection ? input.coaching === true : false;

  return { note, rejection, marks, suggestions, coaching };
}

/** 這張送審單的版本（改判單待審時版本列還在原本那張上）上待收錄的遊戲投稿 */
const PENDING_GAME_OF = "status='pending' AND version_id IN (SELECT version_id FROM hosting_versions WHERE submission_id IN (?1, ?2))";

async function gameSkipStatements(db: D1Database, row: SubmissionRow, input: DecisionInput): Promise<D1PreparedStatement[]> {
  const reason = typeof input.gameSkipReason === "string" ? input.gameSkipReason.trim() : "";
  if (input.verdict !== "approve" || !reason) throw new HttpError(400, "invalid_arguments", undefined, { field: "gameSkipReason" });
  // 理由原文給作者，跟駁回的補充說明同一個欄位、同一套上限與內部資訊檢查
  if (reason.length > REVIEW_NOTE_MAX) throw new HttpError(400, "note_too_long");
  guardAuthorNote(reason);
  const version = await db.prepare(`SELECT version_id FROM card_game_reviews WHERE ${PENDING_GAME_OF}`)
    .bind(row.id, row.flip_of ?? row.id).first<string>("version_id");
  if (!version) throw new HttpError(409, "game_submission_changed");
  const generation = crypto.randomUUID();
  return [
    db.prepare(`UPDATE card_game_reviews SET status='denied', generation=?3 WHERE ${PENDING_GAME_OF}`)
      .bind(row.id, row.flip_of ?? row.id, generation),
    // 作者端讀這一筆的理由（readOwnGameReview：operation_id＝世代）
    auditStmtIfChanged(db, { subjectKind: "game_review", subjectId: version, action: "denied", actorMemberId: input.memberId,
      actorKind: "human", reason, after: { decision: "denied" }, operationId: generation, now: input.now }),
  ];
}

/** 這張卡（綁 cards.id）正在參賽。審核單上的來源編號可能是託管副本，所以從卡片列找。 */
export const ENTERED_CARD = `SELECT 1 FROM cards c JOIN card_event_entries e ON e.provider = c.provider AND e.source_role_id = c.source_role_id AND e.state = 'entered' WHERE c.id = ?`;

export async function stamp(
  db: D1Database,
  input: DecisionInput & { final?: FinalizeInfo },
  env?:Env,
): Promise<StampResult> {
  const row = await getSubmission(db, input.submissionId);
  await assertReviewAvailable(db, row.id, input.verdict === "reject");
  if (row.manual_review_id) await assertNotReviewCardAuthor(db, row.card_id, input.memberId);
  // 改判單待審時版本列還在原本那張駁回單上（0152），核准時才轉過來
  const managed=await db.prepare('SELECT 1 FROM hosting_versions v JOIN managed_work_access p ON p.work_id=v.work_id WHERE v.submission_id IN (?,?)').bind(row.id,row.flip_of??row.id).first();
  if(managed&&await db.prepare('SELECT 1 FROM work_review_decisions WHERE submission_id=?').bind(row.id).first()){
   if(input.verdict!=='approve')throw new HttpError(409,'submission already decided');
   if (input.managedNew) {
     const ownDecision = await db.prepare("SELECT 1 FROM review_stamps WHERE submission_id=? AND member_id=? AND verdict='approve' AND claim_generation=?")
       .bind(row.id, input.memberId, input.generation ?? "").first();
     if (!ownDecision) throw new HttpError(409, "review_lane_conflict");
   }
   await guardFlipDecision(db, row, input.memberId);
   if(!env)throw new HttpError(503,'visibility_sync_pending');
   await finalizeManagedReview(env,row.id,'stamp');
   const count=await db.prepare("SELECT count(*) n FROM review_stamps WHERE submission_id=? AND verdict='approve'").bind(row.id).first<{n:number}>();
   // 參賽卡核准後仍壓著：回卡片的真實狀態，不說成已上榜
   const card=await db.prepare('SELECT status FROM cards WHERE id=?').bind(row.card_id).first<{status:CardStatus}>();
   return {submission:await getSubmission(db,row.id),cardStatus:card!.status,approvals:count?.n??0,required:STAMPS_REQUIRED[row.kind]};
  }

  const system = !!input.final?.system;
  if (row.status === "superseded" && row.reopen_of && !await cardForReopen(db, row.id)) {
    await bumpOp(db, "review_reopen", input.verdict === "approve" ? "keep" : "reject", "conflict");
    throw new HttpError(409, "review_reopen_stale");
  }
  await guardDecision(db, row, input, system);
  if (row.reopen_of) return stampReopen(db, row, input, env);
  // 改判單只有通過或撤回改判兩條路；撤回走 /flip/withdraw（不通知作者、維持原本的駁回）
  if (row.flip_of && input.verdict === "reject") throw new HttpError(409, "review_flip_use_withdraw");
  const { note, rejection, marks, suggestions, coaching } = await normalizeDecision(db, row, input);
  const required = system ? 1 : STAMPS_REQUIRED[row.kind];
  const writes: D1PreparedStatement[] = [
    db
      .prepare("INSERT INTO review_stamps (submission_id, member_id, verdict, note, created_at, claim_generation) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(row.id, input.memberId, input.verdict, note, input.now, row.claim_generation),
    db.prepare("UPDATE review_submissions SET claimed_by = NULL, claimed_at = NULL, claim_generation = '' WHERE id = ?").bind(row.id),
    // 審卡 V2：每一章都是一筆事件（理由代碼、領取後經過時間、當下同作者／同裝置還有幾張在等）
    reviewEventStatement(db, {
      key: `stamp:${row.id}:${input.memberId}`, submissionId: row.id, cardId: row.card_id, at: input.now, action: input.verdict,
      from: "pending", actorKind: system ? "system" : "reviewer", actorMemberId: input.memberId, source: rejection?.legacy ? "legacy_note" : null,
      reasons: rejection?.reasons ?? null, reasonVersion: rejection ? REVIEW_REASON_VERSION : null, coaching: rejection ? coaching : null,
      // 系統領取的時間是倒填的（review-fast-track.ts），不是審核員看了多久
      claimElapsedMs: system || row.claimed_at === null ? null : Math.max(0, input.now - row.claimed_at), ctx: await queueContext(db, row.id), marks,
      finalSource: input.final?.source ?? null, aiSuggestionId: input.final?.aiSuggestionId ?? null, aiNoteTypes: input.final?.aiNoteTypes ?? null, aiNote: input.final?.aiNote ?? null,
      ...(suggestions.length ? { reasons: suggestions, reasonVersion: REVIEW_REASON_VERSION, source: "suggestions" } : {}),
    }),
    ...(input.final?.system?.writes ?? []),
    // 改進建議與給作者的補充說明要在狀態變成通過之前寫好：通知的 trigger 在那一刻讀它（託管作品要等同步完成才變），
    // 作者結果頁讀單上的說明。沒附建議的通過不寫單上的說明（通知的 trigger 會把它帶給作者）
    ...(suggestions.length ? [db.prepare("UPDATE review_submissions SET approve_suggestions = ?, note = ? WHERE id = ? AND status = 'pending'").bind(JSON.stringify(suggestions), note, row.id)] : []),
  ];

  // 通過卡片、不收錄遊戲：要在送審單變成通過之前把這版的遊戲投稿改成未收錄，0223 的觸發器只收錄還在待審的投稿
  if (input.gameSkipReason !== undefined) writes.push(...await gameSkipStatements(db, row, input));

  const prior = await db
    .prepare("SELECT COUNT(*) AS n FROM review_stamps WHERE submission_id = ? AND verdict = 'approve'")
    .bind(row.id)
    .first<{ n: number }>();
  const approvals = (prior?.n ?? 0) + (input.verdict === "approve" ? 1 : 0);
  // 改判單要通過：先把原本駁回那張的版本列轉過來（作者改稿重送過就作廢這張改判單）
  const flipAdopted = !!row.flip_of && input.verdict === "approve" && approvals >= required && await adoptFlipVersion(db, row, input.now);
  // 同一批再搬一次（已搬好就不動），核准的寫入都以「版本列在這張改判單上」為條件
  if (flipAdopted) writes.unshift(adoptFlipStatement(db, row));
  const ownsVersion = "(flip_of IS NULL OR EXISTS (SELECT 1 FROM hosting_versions WHERE submission_id = review_submissions.id))";

  let cardStatus: CardStatus = row.kind === "first" ? "pending" : "needs_review";
  if (input.verdict === "reject") {
    cardStatus = "rejected";
    writes.push(
      db.prepare("UPDATE review_submissions SET status = 'rejected', decided_at = ?, note = ?, reject_reasons = ?, reason_version = ?, reject_coaching = ? WHERE id = ?")
        .bind(input.now, note, JSON.stringify(rejection!.reasons), REVIEW_REASON_VERSION, coaching ? 1 : 0, row.id),
      db.prepare("UPDATE cards SET status = 'rejected' WHERE id = ? AND approved_version_id IS NULL").bind(row.card_id),
      // 定案後快照保留一段時間給審核員複核與仲裁（owner 2026-11-24），到期由排程刪（purgeRetainedSnapshots）
      retainStatement(db, row.id, input.now, input.final?.retainMs ?? RETAIN_MS),
    );
  } else if (approvals >= required && managed) {
    writes.push(db.prepare(`INSERT OR IGNORE INTO work_review_decisions(submission_id,decided_at) SELECT id,? FROM review_submissions WHERE id=? AND ${ownsVersion}`).bind(input.now,row.id));
    // 託管作品要等同步完成才真的過審（work-publication.ts）；保留期從審核員定案這一刻起算
    writes.push(retainStatement(db, row.id, input.now, input.final?.retainMs ?? RETAIN_MS));
  } else if (approvals >= required) {
    // 沒進入託管的卡沒有上架許可可以壓住：報名中就整批不寫
    writes.push(db.prepare(`SELECT CASE WHEN EXISTS (${ENTERED_CARD}) THEN json('event_entry_unmanaged') END`).bind(row.card_id));
    try { await reserveUpdateNotification(db,row.id,input.now); }
    catch (error) { if (flipAdopted) await releaseFlipVersion(db, row); throw error; }
    cardStatus = "approved";
    // 首次送審的改判：卡片此刻是「已駁回」；先回到待審再核准，跟一般首次上架一樣（追蹤者的新作通知看這個轉換）
    if (flipAdopted) writes.push(db.prepare("UPDATE cards SET status = 'pending' WHERE id = ? AND approved_version_id IS NULL AND status = 'rejected'").bind(row.card_id));
    writes.push(db.prepare(`UPDATE review_submissions SET status = 'approved', decided_at = ? WHERE id = ? AND ${ownsVersion}`).bind(input.now, row.id));
    writes.push(auditStmtIfChanged(db, { subjectKind:'card_reward', subjectId:row.id, actorMemberId:null, actorKind:'system', action:'approval', after:{path:'stamp',cardId:Number(row.card_id)}, operationId:crypto.randomUUID(), now:input.now }));
    // 快照保留一段時間給審核員複核與仲裁（owner 2026-11-24），到期由排程刪；本站不長期留卡片的私有設定
    writes.push(retainStatement(db, row.id, input.now, input.final?.retainMs ?? RETAIN_MS));
    if (row.kind === "first") {
      // 上榜時間＝卡片第一次過審、真的出現在榜上的那一刻（owner 2026-09-07：時間是卡片上榜的那一刻）。
      // 以前只在登記時寫一次：昨天送審、今天才過審的卡，上榜時間停在昨天，日榜的 24 小時窗口
      // 已經滑過去，卡片直接出現在週榜（2026-09-15 owner 回報）。重審過關不算重新上榜，不動它。
      writes.push(
        db.prepare("UPDATE cards SET status = 'approved', reviewed_hash = ?, registered_at = ? WHERE id = ?").bind(row.content_hash, input.now, row.card_id),
      );
    } else {
      writes.push(db.prepare("UPDATE cards SET status = 'approved', reviewed_hash = ? WHERE id = ?").bind(row.content_hash, row.card_id));
    }
  }
  let publicationDb = db;
  await db.batch(writes).catch(async (error: unknown) => {
    if (env && managed && input.verdict === "approve" && approvals >= required) {
      const failure = d1ReadFailure(error, true);
      const interrupted = system && (failure === 'd1_timeout' || failure === 'd1_connection' || failure === 'd1_reset');
      if (system && failure !== 'd1_other') {
        await recordPublicationFailure(env, 'approval_batch', error);
      } else if (await db.prepare('SELECT 1 FROM work_review_decisions WHERE submission_id=?').bind(row.id).first().catch(() => null)) {
        await recordPublicationFailure(env, 'approval_batch', error);
      }
      if (interrupted) {
        // A lost reply may also lose the session bookmark. Verify this claim's stamp
        // from the primary and continue on that session without replaying the batch.
        const binding = env.proofShadowDb ?? db;
        const primary = typeof binding.withSession === 'function'
          ? binding.withSession('first-primary') as unknown as D1Database
          : binding;
        const saved = await primary.prepare(`SELECT 1 FROM work_review_decisions d
          JOIN review_stamps st ON st.submission_id=d.submission_id
          WHERE d.submission_id=? AND d.decided_at=? AND st.member_id=? AND st.claim_generation=? AND st.verdict='approve'`)
          .bind(row.id, input.now, input.memberId, row.claim_generation).first().catch(() => null);
        if (saved) {
          publicationDb = primary;
          return;
        }
      }
    }
    if (flipAdopted) await releaseFlipVersion(db, row);
    if (!managed && input.verdict === "approve" && await db.prepare(ENTERED_CARD).bind(row.card_id).first()) throw new HttpError(409, "event_entry_unmanaged");
    if(error instanceof Error && error.message.includes('review_withdrawal_blocked')){
      await assertReviewAvailable(db, row.id);
      throw new HttpError(409, 'claim changed');
    }
    if(error instanceof Error && error.message.includes('age_verification_required')) throw new HttpError(403,'age_verification_required');
    if(error instanceof Error && error.message.includes('claim changed')) throw new HttpError(409,'claim changed');
    if(error instanceof Error && error.message.includes('review_held')) throw new HttpError(409,'review_held');
    if(error instanceof Error && error.message.includes('review_dropped')) throw new HttpError(409,'review_dropped');
    throw error;
  });
  // 版本列沒能轉到改判單上（作者剛重送）：這一批什麼都沒核准
  if (flipAdopted && !await publicationDb.prepare("SELECT 1 FROM hosting_versions WHERE submission_id = ?").bind(row.id).first()) throw new HttpError(409, "review_flip_superseded");
  if(managed&&input.verdict==='approve'&&approvals>=required){
   if(!env)throw new HttpError(503,'visibility_sync_pending');
   await finalizeManagedReview(publicationDb === db ? env : { ...env, DB: publicationDb }, row.id, 'stamp');
  }
  const finalCard = await publicationDb.prepare("SELECT status FROM cards WHERE id=?").bind(row.card_id).first<{status:CardStatus}>();
  if (flipAdopted && !managed) await bumpOp(db, "review_flip", "approve", "success");
  if(!managed&&env&&input.verdict==='approve'&&approvals>=required&&finalCard?.status==='approved'){
   const key=await reviewAlternateCoverKey(db,row);
   if(key)await composeApprovedAlternateCover(env,key);
   await serviceRewardOnApproval(env,Number(row.card_id),'stamp');
  }
  return { submission: await getSubmission(publicationDb, row.id), cardStatus:finalCard?.status ?? cardStatus, approvals, required };
}

/** 作者在這張單之後又送過審（含之後被取代、撤回的）：回最新那張。改判單與重新審核單不算作者送審。 */
export async function newerAuthorSubmission(db: D1Database, originalId: string): Promise<{ id: string; submittedAt: number } | null> {
  return await db.prepare(`SELECT n.id, n.submitted_at AS submittedAt FROM review_submissions n, review_submissions o WHERE o.id = ?1 AND n.card_id = o.card_id AND n.id <> o.id
    AND n.flip_of IS NULL AND n.reopen_of IS NULL AND (n.submitted_at > o.submitted_at OR (n.submitted_at = o.submitted_at AND n.rowid > o.rowid))
    ORDER BY n.submitted_at DESC, n.rowid DESC LIMIT 1`).bind(originalId).first<{ id: string; submittedAt: number }>();
}

/** 改判單作廢（作者改稿重送、原單版本已不在駁回）：結束這張單，不通知作者。 */
export async function retireFlip(db: D1Database, id: string, now: number): Promise<boolean> {
  const r = await db.prepare("UPDATE review_submissions SET status = 'superseded', claimed_by = NULL, claimed_at = NULL, claim_generation = '', decided_at = ? WHERE id = ? AND status = 'pending' AND flip_of IS NOT NULL").bind(now, id).run();
  if (r.meta.changes) { await db.prepare("DELETE FROM review_snapshots WHERE submission_id = ?").bind(id).run(); await bumpOp(db, "review_flip", "retire", "superseded"); }
  return !!r.meta.changes;
}

/**
 * 改判單核准前一刻：把原本駁回那張單的版本列轉給改判單（同一個封存版本、同一張已準備好的上架許可），之後照一般核准。
 * 已經轉過（同步結果不明後重按）就直接回 true。作者之後又送過審、或原單的版本已不在駁回，就作廢這張改判單並回 409。
 */
async function adoptFlipVersion(db: D1Database, row: SubmissionRow, now: number): Promise<boolean> {
  if (await db.prepare("SELECT 1 FROM hosting_versions WHERE submission_id = ?").bind(row.id).first()) return true;
  const newer = await newerAuthorSubmission(db, row.flip_of!);
  const moved = newer ? null : await db.prepare(`UPDATE hosting_versions SET submission_id = ?, state = 'pending' WHERE submission_id = ? AND state = 'rejected'
    AND EXISTS (SELECT 1 FROM review_submissions WHERE id = ? AND status = 'pending' AND flip_of = ?)
    AND EXISTS (SELECT 1 FROM review_submissions WHERE id = ? AND status = 'rejected')`).bind(row.id, row.flip_of, row.id, row.flip_of, row.flip_of).run();
  if (moved?.meta.changes) return true;
  await retireFlip(db, row.id, now);
  await bumpOp(db, "review_flip", "approve", "superseded");
  throw new HttpError(409, "review_flip_superseded", undefined, newer ? { latestSubmissionId: newer.id, latestSubmittedAt: newer.submittedAt } : undefined);
}

/**
 * 核准那一批沒寫成：版本列還給原本的駁回單，核准時預約的重大更新通知一併清掉（同一批）。
 * 只在改判單還待審、沒有通過章、沒記下託管核准決定時才還：別的請求已經核准成功，就不能把版本列搬走。
 */
async function releaseFlipVersion(db: D1Database, row: SubmissionRow): Promise<void> {
  const still = `EXISTS (SELECT 1 FROM review_submissions WHERE id = ?1 AND status = 'pending')
    AND NOT EXISTS (SELECT 1 FROM work_review_decisions WHERE submission_id = ?1)
    AND NOT EXISTS (SELECT 1 FROM review_stamps WHERE submission_id = ?1 AND verdict = 'approve')`;
  await db.batch([
    db.prepare(`DELETE FROM card_update_events WHERE state = 'reserved' AND version_id IN (SELECT version_id FROM hosting_versions WHERE submission_id = ?1) AND ${still}`).bind(row.id),
    db.prepare(`UPDATE hosting_versions SET submission_id = ?2, state = 'rejected' WHERE submission_id = ?1 AND ${still}`).bind(row.id, row.flip_of),
  ]);
}

/** 核准那一批裡再搬一次（已經搬過就不動）：預先搬好之後若被還回去，這一批也不會核准一張沒有版本列的改判單 */
function adoptFlipStatement(db: D1Database, row: SubmissionRow): D1PreparedStatement {
  return db.prepare(`UPDATE hosting_versions SET submission_id = ?1, state = 'pending' WHERE submission_id = ?2 AND state = 'rejected'
    AND EXISTS (SELECT 1 FROM review_submissions WHERE id = ?1 AND status = 'pending' AND flip_of = ?2)
    AND NOT EXISTS (SELECT 1 FROM review_submissions n, review_submissions o WHERE o.id = ?2 AND n.card_id = o.card_id AND n.id <> o.id
      AND n.flip_of IS NULL AND n.reopen_of IS NULL AND (n.submitted_at > o.submitted_at OR (n.submitted_at = o.submitted_at AND n.rowid > o.rowid)))`).bind(row.id, row.flip_of);
}

/**
 * 有效字數是唯一的硬性標準（owner 2026-11-02）：未達標的版本不能通過，只能駁回。
 * 送審時已經擋過；這裡擋的是門檻上線前就在排隊的單，以及舊頁面、直接打 API。
 * 字數優先用審核單上記的，沒記的舊單看審核副本裡的統計（完整副本就現算）；都沒有（同步開的重審單）就算不出來，
 * 不擋——審核頁也會顯示「無法計算」，由審核員自己判斷。
 */
async function assertApprovableLength(db: D1Database, row: SubmissionRow): Promise<void> {
  if(await reviewLengthExemptForCard(db,row.card_id)){await bumpOp(db,'review_length','stamp','exempt');return;}
  let total = row.review_length_total;
  if (total === null) {
    const snapshot = await loadSnapshot(db, row.id);
    const recorded = snapshot?.reviewLength as { total?: unknown } | undefined;
    // 有統計就用統計；精簡副本（slim）只留人設、沒有世界書，自己算會少算，所以只有完整副本才現算
    total = typeof recorded?.total === "number" ? recorded.total : snapshot && !snapshot.slim ? reviewLength(snapshot).total : null;
  }
  if (total === null) { await bumpOp(db, "review_length", "stamp", "unknown"); return; }
  const length = reviewLengthStatus(total);
  await bumpOp(db, "review_length", "stamp", length.eligible ? "eligible" : "insufficient");
  if (!length.eligible) throw new HttpError(400, "review_length_insufficient", undefined, { detail: { reviewLength: length } });
}

/** 只能當駁回理由、不能當改進建議的代碼 */
export const NOT_SUGGESTIONS: readonly string[] = ["content.min_length", "rating.mismatch"];

/** 有效字數確定未達標（有記字數、沒有豁免）：駁回一定帶「有效字數不足」。算不出來不算未達標。 */
async function lengthInsufficient(db: D1Database, row: SubmissionRow): Promise<boolean> {
  if (row.review_length_total === null) return false;
  if (reviewLengthStatus(row.review_length_total).eligible) return false;
  return !(await reviewLengthExemptForCard(db, row.card_id));
}

/** 審核頁讀到完整設定、算出字數時補記到還在排隊的單上（只補沒記的，不改送審時記下的）。 */
export function recordReviewLengthStatement(db: D1Database, submissionId: string, total: number): D1PreparedStatement {
  return db.prepare("UPDATE review_submissions SET review_length_total = ? WHERE id = ? AND status = 'pending' AND review_length_total IS NULL").bind(total, submissionId);
}

/**
 * 清單上的世界書條目數與正規表示式規則數：所有世界書的全部條目、作者資產的全部規則，含停用。
 * 跟審核頁「成本側寫」的條目總數與「正規表示式與版面」的規則數同一個口徑（都是這份設定直接數）。
 */
export function reviewCounts(settings: Record<string, unknown>): { worldbookEntries: number; regexRules: number; microphone: boolean } {
  const books = Array.isArray(settings.worldbooks) ? settings.worldbooks : settings.worldbook ? [settings.worldbook] : [];
  const worldbookEntries = books.reduce((n: number, b) => n + (Array.isArray((b as { entries?: unknown })?.entries) ? ((b as { entries: unknown[] }).entries.length) : 0), 0);
  const rules = (settings.authorAsset as { rules?: unknown } | undefined)?.rules;
  return { worldbookEntries, regexRules: Array.isArray(rules) ? rules.length : 0, microphone: declaresMicrophone(settings.authorAsset) };
}

/** 審核頁讀到完整設定時補記數量（只補沒記的）。 */
export function recordReviewCountsStatement(db: D1Database, submissionId: string, counts: { worldbookEntries: number; regexRules: number }): D1PreparedStatement {
  return db.prepare("UPDATE review_submissions SET review_worldbook_entries = ?, review_regex_rules = ? WHERE id = ? AND status = 'pending' AND review_worldbook_entries IS NULL").bind(counts.worldbookEntries, counts.regexRules, submissionId);
}

export interface AuthorReviewState { status: CardStatus; note: string; rating: string | null; updateStatus?: string; reReview?: boolean; approvedHash?: string; approvedRevision?: string }

/** 作者這幾張卡的審核狀態與最近一次駁回說明（給「我的卡片」）。 */
export async function statusAmong(
  db: D1Database,
  roleIds: string[],
): Promise<Map<string, AuthorReviewState>> {
  const out = new Map<string, AuthorReviewState>();
  if (!roleIds.length) return out;
  const holes = roleIds.map(() => "?").join(",");
  const rows = await db
    .prepare(
      `SELECT c.source_role_id, c.status, CASE WHEN c.status='unlisted' THEN NULL ELSE c.rating END AS rating, c.approved_content_hash, c.approved_revision_hash,
              CASE WHEN c.approved_version_id IS NOT NULL THEN
                (SELECT s.status FROM review_submissions s WHERE s.card_id=c.id AND s.reopen_of IS NULL AND NOT ${FLIP_HIDDEN("s")} ORDER BY s.submitted_at DESC,s.rowid DESC LIMIT 1)
              END AS update_status,
              EXISTS(SELECT 1 FROM review_submissions s WHERE s.card_id=c.id AND s.status='pending' AND s.reopen_of IS NOT NULL) AS re_review,
              (SELECT note FROM review_submissions s WHERE s.card_id = c.id AND s.status = 'rejected' AND NOT ${FLIP_HIDDEN("s")}
               ORDER BY s.decided_at DESC LIMIT 1) AS note
       FROM cards c WHERE c.source_role_id IN (${holes})`,
    )
    .bind(...roleIds)
    .all<{ source_role_id: string; status: CardStatus; note: string | null; rating: string | null; update_status:string|null; re_review:number; approved_content_hash: string|null; approved_revision_hash: string|null }>();
  // approvedHash：過審那一版的內容版本（0052）；approvedRevision：整份內容版本（0055）。「我的卡片」拿來跟草稿現在的比
  // reReview：審核員發起的重新審核還沒結束。作者只看到這一件事，看不到理由與發起人
  for (const r of rows.results) out.set(r.source_role_id, { status: r.status, note: r.note ?? "", rating: r.rating, ...(r.update_status && r.update_status!=="approved"?{updateStatus:r.update_status}:{}), ...(r.re_review&&r.status==='approved'?{reReview:true}:{}), ...(r.approved_content_hash?{approvedHash:r.approved_content_hash}:{}), ...(r.approved_revision_hash?{approvedRevision:r.approved_revision_hash}:{}) });
  return out;
}

/** 同步時發現內容變了：卡片離榜、開一張重審單。已經有待審單就不重複開。 */
export function needsReviewStatements(
  db: D1Database,
  input: { cardId: string; provider: string; roleId: string; contentHash: string; now: number },
): D1PreparedStatement[] {
  return [
    db.prepare("UPDATE cards SET status = 'needs_review' WHERE id = ? AND status = 'approved'").bind(input.cardId),
    db
      .prepare(
        `INSERT INTO review_submissions (id, card_id, provider, source_role_id, kind, status, content_hash, submitted_at)
         SELECT ?, ?, ?, ?, 're', 'pending', ?, ?
         WHERE NOT EXISTS (SELECT 1 FROM review_submissions WHERE card_id = ? AND status = 'pending')`,
      )
      .bind(crypto.randomUUID(), input.cardId, input.provider, input.roleId, input.contentHash, input.now, input.cardId),
  ];
}

/**
 * 重新審核（審核員 2026-11-08）：已發布的卡由一位審核員（不含 AI 審核帳號）發起，回到待審清單。
 * 重審單是一張普通的待審單（kind re），指向目前公開的那張已通過的單：內容讀作者當初送審時封存的那一版，
 * 領取、冷凍照舊。卡片在重審期間照常公開；要立刻止血另按「暫停公開」。理由只給審核員看。
 */
export const REOPEN_REASON_MAX = REVIEW_NOTE_MAX;

interface ReopenCardRow {
  id: number;
  status: string;
  provider_public_blocked: number;
  approved_version_id: string | null;
  original_id: string | null;
  pending_reopen: string | null;
  author_member_id: string | null;
  provider: ProviderId;
  source_role_id: string;
  reviewed_hash: string;
  rating: string | null;
  rating_descriptors: string;
  names: string;
  summaries: string;
  tags: string;
  background_url: string | null;
}

export async function reviewReopenTarget(db: D1Database, cardId: string, memberId: string) {
  const card = await db.prepare(`SELECT c.id,c.status,c.provider_public_blocked,c.approved_version_id,c.provider,c.source_role_id,
    c.reviewed_hash,c.rating,c.rating_descriptors,c.names,c.summaries,c.tags,c.background_url,
    (SELECT s.id FROM hosting_versions v JOIN review_submissions s ON s.id=v.submission_id
      WHERE v.version_id=c.approved_version_id AND s.status='approved') AS original_id,
    (SELECT s.id FROM review_submissions s INDEXED BY idx_submissions_card WHERE s.card_id=c.id AND s.status='pending' AND s.reopen_of IS NOT NULL ORDER BY s.submitted_at DESC LIMIT 1) AS pending_reopen,
    ${cardAuthorMemberSql("c")} AS author_member_id
    FROM cards c
    WHERE c.id=?`).bind(cardId).first<ReopenCardRow>();
  if (!card) throw new HttpError(404, "card not found");
  const unavailable = card.author_member_id === memberId ? "own"
    : card.status !== "approved" ? "not_published"
    : card.pending_reopen ? "already_pending"
    : card.provider_public_blocked ? "not_published"
    : card.approved_version_id && !card.original_id ? "version_unavailable"
    : null;
  return { card, unavailable, source: card.approved_version_id ? "sealed" as const : "public" as const };
}

async function publicReopenSnapshot(env: Env, card: ReopenCardRow): Promise<PublicReopenSnapshot> {
  let welcome = "";
  if (card.reviewed_hash.startsWith(PUBLIC_HASH_PREFIX)) {
    // 此端點匿名，只有確認同一個已發布指紋才採用開場。
    const role = await upstream.fetchRole(env, card.source_role_id, card.provider).catch(() => null);
    if (role?.roleId === card.source_role_id && await matchesPublicHash(role, card.reviewed_hash)) welcome = role.welcome;
  }
  return { names: card.names, summaries: card.summaries, tags: card.tags, cover: card.background_url, welcome };
}

export async function reopenCard(env: Env, input: { cardId: string; memberId: string; reason: string; now: number }) {
  const db = env.DB;
  const reason = input.reason.trim();
  if (!reason) throw new HttpError(400, "review_reopen_reason_required");
  if (reason.length > REOPEN_REASON_MAX) throw new HttpError(400, "note_too_long");
  const { card, unavailable, source } = await reviewReopenTarget(db, input.cardId, input.memberId);
  if (unavailable === "own") throw new HttpError(403, "moderation_self_review");
  if (card.provider_public_blocked) throw reopenProviderBlocked();
  if (unavailable === "already_pending") throw new HttpError(409, "review_reopen_exists");
  if (unavailable) throw new HttpError(409, "review_reopen_not_published");
  const verified = (await memberNsfw(db, input.memberId)).ageVerifiedAt !== null;
  if (card.rating === "R" && !verified) throw new HttpError(403, "age_verification_required");
  const id = crypto.randomUUID();
  const snapshot = source === "public"
    ? await encodeSnapshot({ publicReopen: await publicReopenSnapshot(env, card) })
    : await encodeSnapshot({ slim: true, document: { roleName: "", userName: "", roleDetailDesc: "" } } as never);
  const current = `c.id=? AND c.status='approved' AND c.provider_public_blocked=0 AND c.approved_version_id IS ? AND c.reviewed_hash=?
    AND (c.rating IS NOT 'R' OR ?)
    AND ${cardAuthorMemberSql("c")}<>?
    AND NOT EXISTS (SELECT 1 FROM review_submissions p WHERE p.card_id=c.id AND p.status='pending' AND p.reopen_of IS NOT NULL)`;
  const insert = source === "public"
    ? db.prepare(`INSERT INTO review_submissions (id,card_id,provider,source_role_id,kind,status,content_hash,submitted_at,rating,rating_descriptors,reopen_of,reopened_by,reopen_reason)
        SELECT ?,c.id,c.provider,c.source_role_id,'re','pending',c.reviewed_hash,?,c.rating,c.rating_descriptors,?,?,?
        FROM cards c WHERE ${current}`).bind(id, input.now, PUBLIC_REOPEN_SOURCE, input.memberId, reason, card.id, card.approved_version_id, card.reviewed_hash, Number(verified), input.memberId)
    : db.prepare(`INSERT INTO review_submissions (id,card_id,provider,source_role_id,kind,status,content_hash,submitted_at,rating,rating_descriptors,rating_answers,
        review_length_total,review_worldbook_entries,review_regex_rules,review_microphone,reopen_of,reopened_by,reopen_reason)
        SELECT ?,o.card_id,o.provider,o.source_role_id,'re','pending',o.content_hash,?,
          CASE WHEN ${RATING_RANK_SQL("c.rating")} > ${RATING_RANK_SQL("o.rating")} THEN c.rating ELSE o.rating END,
          o.rating_descriptors,o.rating_answers,o.review_length_total,o.review_worldbook_entries,o.review_regex_rules,o.review_microphone,o.id,?,?
        FROM cards c JOIN hosting_versions v ON v.version_id=c.approved_version_id
        JOIN review_submissions o ON o.id=v.submission_id
        WHERE o.id=? AND o.status='approved' AND ${current}`)
      .bind(id, input.now, input.memberId, reason, card.original_id, card.id, card.approved_version_id, card.reviewed_hash, Number(verified), input.memberId);
  const batch = await db.batch([
    insert,
    auditStmtIfChanged(db, { subjectKind: "review_reopen", subjectId: id, actorMemberId: input.memberId, actorKind: "human", action: "open", reason,
      after: { cardId: card.id, reopenOf: card.original_id, ...(source === "public" ? { source, publicHash: card.reviewed_hash } : {}) }, operationId: crypto.randomUUID(), now: input.now }),
    reviewEventStatement(db, { key: "reopen:" + id, submissionId: id, cardId: card.id, at: input.now, action: "reopen", to: "pending", actorKind: "reviewer", actorMemberId: input.memberId, requireSubmission: true }),
    db.prepare("INSERT INTO review_snapshots (submission_id, detail, created_at) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM review_submissions WHERE id = ?)").bind(id, snapshot, input.now, id),
  ]);
  if (!batch[0]?.meta.changes) {
    const latest = await reviewReopenTarget(db, input.cardId, input.memberId);
    if (latest.unavailable === "own") throw new HttpError(403, "moderation_self_review");
    if (latest.card.provider_public_blocked) throw reopenProviderBlocked();
    if (latest.card.rating === "R" && !verified) throw new HttpError(403, "age_verification_required");
    throw new HttpError(409, latest.unavailable === "already_pending" ? "review_reopen_exists" : "review_reopen_stale");
  }
  return { id, source };
}

/** 撤銷重新審核：限管理員，要寫理由（例如確認是誤會）。卡片完全不動。 */
export async function withdrawReopen(db: D1Database, input: { submissionId: string; memberId: string; reason: string; now: number }): Promise<void> {
  const row = await getSubmission(db, input.submissionId);
  if (!row.reopen_of) throw new HttpError(409, "review_not_reopen");
  if (!isManager(await reviewerRole(db, input.memberId))) throw new HttpError(403, "review_reopen_manager_required");
  const reason = input.reason.trim();
  if (!reason) throw new HttpError(400, "review_reopen_reason_required");
  if (reason.length > REOPEN_REASON_MAX) throw new HttpError(400, "note_too_long");
  if (row.status !== "pending") throw new HttpError(409, "submission already decided");
  await db.batch([
    db.prepare("UPDATE review_submissions SET status = 'superseded', claimed_by = NULL, claimed_at = NULL, claim_generation = '', decided_at = ? WHERE id = ? AND status = 'pending'").bind(input.now, row.id),
    auditStmtIfChanged(db, { subjectKind: "review_reopen", subjectId: row.id, actorMemberId: input.memberId, actorKind: "human", action: "withdraw", reason, after: { cardId: Number(row.card_id) }, operationId: crypto.randomUUID(), now: input.now }),
    reviewEventStatement(db, { key: "reopen_withdraw:" + row.id, submissionId: row.id, cardId: row.card_id, at: input.now, action: "reopen_withdraw", from: "pending", to: "superseded", actorKind: "reviewer", actorMemberId: input.memberId }),
    dropSnapshotStatement(db, row.id),
  ]);
}

/**
 * 重審單的決定。維持通過：結束這張單，並把暫存的標籤與原作套用到仍在公開的同一版。
 * 駁回：限管理員，走改判（Harbor 同步、獎勵保護、作者收到駁回說明）；改判以這張重審單的編號當操作編號，
 * Harbor 那邊結果不明時重按同一個決定會接續同一次改判，不會做兩次。
 */
async function stampReopen(
  db: D1Database, row: SubmissionRow,
  input: { submissionId: string; memberId: string; verdict: "approve" | "reject"; note: string; now: number },
  env?: Env,
): Promise<StampResult> {
  const note = input.note.trim();
  if (note.length > REVIEW_NOTE_MAX) throw new HttpError(400, "note_too_long");
  const operation = input.verdict === "approve" ? "keep" : "reject";
  const publicOnly = row.reopen_of === PUBLIC_REOPEN_SOURCE;
  let current: boolean;
  if (publicOnly) {
    if (input.verdict === "reject") {
      await bumpOp(db, "review_reopen", operation, "denied");
      throw new HttpError(409, "review_reopen_public_only");
    }
    current = !!await db.prepare(`SELECT 1 FROM cards WHERE id=? AND status='approved' AND approved_version_id IS NULL AND reviewed_hash=?`)
      .bind(row.card_id, row.content_hash).first();
  } else {
    const original = await getSubmission(db, row.reopen_of!);
    // 已在駁回時只能接續同一次改判；原單有進行中的改判時也不能維持通過。
    const rejecting = await db.prepare("SELECT 1 FROM review_corrections WHERE operation_id = ? AND state <> 'conflict'").bind(row.id).first();
    if (rejecting && input.verdict === "reject") return rejectReopen(db, row, original, input, note, env);
    if (input.verdict === "approve" && (rejecting || await db.prepare("SELECT 1 FROM review_corrections WHERE submission_id = ? AND state IN ('pending', 'applying')").bind(original.id).first())) {
      await bumpOp(db, "review_reopen", operation, "conflict");
      throw new HttpError(409, "review_reopen_rejecting");
    }
    const published = await db.prepare("SELECT v.submission_id FROM cards c JOIN hosting_versions v ON v.version_id = c.approved_version_id WHERE c.id = ?").bind(row.card_id).first<{ submission_id: string }>();
    current = original.status === "approved" && published?.submission_id === original.id;
    if (current && input.verdict === "reject") return rejectReopen(db, row, original, input, note, env);
  }
  if (!current) {
    await db.batch([
      db.prepare("UPDATE review_submissions SET status = 'superseded', claimed_by = NULL, claimed_at = NULL, claim_generation = '', decided_at = ? WHERE id = ? AND status = 'pending'").bind(input.now, row.id),
      dropSnapshotStatement(db, row.id),
    ]);
    await bumpOp(db, "review_reopen", operation, "conflict");
    throw new HttpError(409, "review_reopen_stale");
  }
  const metadata = row.reopen_metadata ? await reopenApprovalMetadata(db, row, input) : null;
  try {
    const results = await db.batch([
      db.prepare(`INSERT INTO review_stamps (submission_id, member_id, verdict, note, created_at, claim_generation)
        SELECT s.id, ?, 'approve', ?, ?, ? FROM review_submissions s JOIN cards c ON ${currentReopenVersion}
        WHERE s.id=? AND s.status='pending' AND c.provider_public_blocked=0 AND s.reopen_metadata IS ? ${metadata?.check ?? ""}
        AND NOT EXISTS (SELECT 1 FROM review_corrections r WHERE
          (r.operation_id=s.id AND r.state<>'conflict') OR (r.submission_id=s.reopen_of AND r.state IN ('pending','applying')))`)
        .bind(input.memberId, note, input.now, row.claim_generation, row.id, row.reopen_metadata, ...(metadata?.values ?? [])),
      ...(metadata?.writes ?? []),
      db.prepare(`UPDATE review_submissions SET claimed_by=NULL, claimed_at=NULL, claim_generation='', status='approved', decided_at=?, note=''
        WHERE id=? AND status='pending' AND EXISTS (
          SELECT 1 FROM review_stamps WHERE submission_id=? AND member_id=? AND created_at=? AND claim_generation=?
        )`).bind(input.now, row.id, row.id, input.memberId, input.now, row.claim_generation),
      db.prepare("DELETE FROM review_snapshots WHERE submission_id=? AND EXISTS (SELECT 1 FROM review_submissions WHERE id=? AND status='approved')")
        .bind(row.id, row.id),
    ]);
    if (!results[0]?.meta.changes) {
      await assertReviewAvailable(db, row.id);
      await bumpOp(db, "review_reopen", "keep", "conflict");
      if (!await cardForReopen(db, row.id)) throw new HttpError(409, "review_reopen_stale");
      throw new HttpError(409, "review_reopen_metadata_changed");
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes("age_verification_required")) throw new HttpError(403, "age_verification_required");
    if (error instanceof Error && error.message.includes("claim changed")) throw new HttpError(409, "claim changed");
    if (error instanceof Error && error.message.includes("review_held")) throw new HttpError(409, "review_held");
    throw error;
  }
  await bumpOp(db, "review_reopen", "keep", "success");
  if (metadata) await bumpOp(db, "review_reopen", "keep_metadata", "success");
  return { submission: await getSubmission(db, row.id), cardStatus: "approved", approvals: 1, required: STAMPS_REQUIRED[row.kind] };
}

/**
 * 重審駁回：限管理員，走改判。改判把這張重審單記成駁回（同一批寫入，見 correctReview）；
 * 上游結果不明時重按同一個決定會接續同一次改判。審核章也在改判那一批寫（給「我處理過的」用）。
 */
async function rejectReopen(
  db: D1Database, row: SubmissionRow, original: SubmissionRow,
  input: { memberId: string; now: number }, note: string, env?: Env,
): Promise<StampResult> {
  if (!isManager(await reviewerRole(db, input.memberId))) {
    await bumpOp(db, "review_reopen", "reject", "denied");
    throw new HttpError(403, "review_reopen_reject_manager");
  }
  if (!env) throw new HttpError(503, "visibility_sync_pending");
  await correctReview(env, { id: original.id, member: input.memberId, operationId: row.id, reopenId: row.id, note, now: input.now });
  await bumpOp(db, "review_reopen", "reject", "success");
  const card = await db.prepare("SELECT status FROM cards WHERE id = ?").bind(row.card_id).first<{ status: CardStatus }>();
  return { submission: await getSubmission(db, row.id), cardStatus: card?.status ?? "rejected", approvals: 0, required: STAMPS_REQUIRED[row.kind] };
}

/**
 * 刪掉保留期已過的審核快照（排程呼叫）。一張一張刪：轉移中的作品會擋下刪除（draft_transfer_hold），
 * 被擋的那張留到下次，不拖住其他張。一次最多 50 張，回傳刪了幾張。
 */
export async function purgeRetainedSnapshots(db: D1Database, now: number): Promise<number> {
  const due = await db.prepare("SELECT submission_id FROM review_snapshot_retention WHERE expires_at <= ? ORDER BY expires_at LIMIT 50").bind(now).all<{ submission_id: string }>();
  let deleted = 0;
  for (const { submission_id } of due.results) {
    try {
      await db.batch([
        db.prepare("DELETE FROM review_snapshots WHERE submission_id = ?").bind(submission_id),
        db.prepare("DELETE FROM review_snapshot_retention WHERE submission_id = ?").bind(submission_id),
      ]);
      deleted++;
    } catch { /* 被轉移鎖擋下，下次再試 */ }
  }
  return deleted;
}

/** 這張已定案的單，快照還在保留期內嗎（審核員回頭複核、仲裁讀完整內容用） */
export async function retainedUntil(db: D1Database, submissionId: string, now: number): Promise<number | null> {
  const row = await db.prepare("SELECT r.expires_at FROM review_snapshot_retention r JOIN review_snapshots s ON s.submission_id=r.submission_id WHERE r.submission_id=? AND r.expires_at>?").bind(submissionId, now).first<{ expires_at: number }>();
  return row?.expires_at ?? null;
}
