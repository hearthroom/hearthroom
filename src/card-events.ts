import { ensureCardNumber } from "./cards";
import { prepareEntryReview } from "./card-event-review";
import { auditStmt, auditStmtIfChanged } from "./audit";
import { cleanLocalized, IMAGE_KEY, LOCALES, type Localized } from "./blog";
import { eventContentLocked, eventPhase, type EntryMode, type EventKind, type EventState, type EventTimes } from "../shared/card-events";
import { XMAS_2026 } from "../shared/xmas-2026";
import { REVIEW_ERA_START } from "./card-reward";
import { beginHostedEdit } from "./hosting";
import { bumpOp } from "./ops-metrics";
import { DEFAULT_PROVIDER, type ProviderId } from "./providers";
import { weekWindow } from "./quota";
import { FLIP_HIDDEN, resetQueueCountsMemo, retireFlip } from "./review";
import { type Env, HttpError, pickLocale } from "./types";
import { ownerCardSource, readOwnerVisibility } from "./work-sharing";

/**
 * 卡片賽事／活動：建立、改時間、分組，以及作者報名、換卡、退出。權限在路由層；階段由時鐘與狀態決定（shared/card-events.ts）。
 * 聖誕屆次（時間與獎勵結算共用）是遷移寫入的唯讀列：這裡不改、不取消。
 */
export interface CardEvent extends EventTimes {
  id: string; kind: EventKind; rehearsal: boolean; title: Localized; intro: Localized;
  bannerKey: string | null; perAuthor: number; groups: { no: number; releaseAt: number }[]; revision: number;
  /** 預計公布結果的日期；只有要核對發獎名單的屆次才有 */
  resultsExpectedAt: number | null;
}
export interface EventInput {
  id: string; expectedRevision?: number; kind: EventKind; title: Localized; intro: Localized; bannerKey: string | null;
  signupFrom: number; signupUntil: number; contentUntil: number; contentResumeAt?: number; perAuthor: number; scoreDays: number;
  groups: { no: number; releaseAt: number }[];
}

type Row = {
  id: string; kind: EventKind; entry_mode: EntryMode; state: EventState; rehearsal: number; title: string; intro: string; banner_key: string | null;
  signup_from: number | null; signup_until: number | null; content_until: number | null; content_resume_at: number | null; window_from: number | null; window_until: number | null;
  per_author: number; score_days: number; revision: number; results_expected_at: number | null;
};
type Group = { no: number; releaseAt: number };

const toEvent = (r: Row, groups: Group[]): CardEvent => ({
  id: r.id, kind: r.kind, entryMode: r.entry_mode, state: r.state, rehearsal: r.rehearsal === 1,
  title: JSON.parse(r.title), intro: JSON.parse(r.intro), bannerKey: r.banner_key,
  signupFrom: r.signup_from, signupUntil: r.signup_until, contentUntil: r.content_until, contentResumeAt: r.content_resume_at, windowFrom: r.window_from, windowUntil: r.window_until,
  perAuthor: r.per_author, scoreDays: r.score_days, groups, releases: groups.map((g) => g.releaseAt), revision: r.revision, resultsExpectedAt: r.results_expected_at,
});

type GroupRow = { event_id: string; no: number; release_at: number };
const groupsOf = (rows: GroupRow[], id: string): Group[] => rows.filter((g) => g.event_id === id).map((g) => ({ no: g.no, releaseAt: g.release_at }));

export async function getEvent(db: D1Database, id: string): Promise<CardEvent | null> {
  const [row, groups] = await db.batch<Row | GroupRow>([
    db.prepare("SELECT * FROM card_events WHERE id = ?").bind(id),
    db.prepare("SELECT event_id, no, release_at FROM card_event_groups WHERE event_id = ? ORDER BY no").bind(id),
  ]);
  const r = row!.results[0] as Row | undefined;
  return r ? toEvent(r, groupsOf(groups!.results as GroupRow[], id)) : null;
}

/** 開始時間新到舊；草稿還沒有時間的排在建立時間。 */
export async function listEvents(db: D1Database): Promise<CardEvent[]> {
  const [rows, groups] = await db.batch<Row | GroupRow>([
    db.prepare("SELECT * FROM card_events ORDER BY COALESCE(signup_from, window_from, created_at) DESC, id"),
    db.prepare("SELECT event_id, no, release_at FROM card_event_groups ORDER BY event_id, no"),
  ]);
  return (rows!.results as Row[]).map((r) => toEvent(r, groupsOf(groups!.results as GroupRow[], r.id)));
}

// ---- 驗證 ---------------------------------------------------------------------

const invalid = (field: string): never => { throw new HttpError(400, "event_invalid", undefined, { field }); };
const int = (v: unknown, field: string, min = 0, max = Number.MAX_SAFE_INTEGER): number =>
  Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max ? (v as number) : invalid(field);

function cleanInput(input: EventInput) {
  if (typeof input.id !== "string" || !/^[a-z0-9-]{2,40}$/.test(input.id)) invalid("id");
  if (input.kind !== "contest" && input.kind !== "activity") invalid("kind");
  const title = cleanLocalized(input.title, "title", 120, true, "event_invalid");
  if (!LOCALES.every((l) => title[l])) invalid("title");
  const intro = cleanLocalized(input.intro ?? {}, "intro", 5000, false, "event_invalid");
  const bannerKey = input.bannerKey ?? null;
  if (bannerKey !== null && (typeof bannerKey !== "string" || !IMAGE_KEY.test(bannerKey))) invalid("bannerKey");
  const [signupFrom, signupUntil, contentUntil] = [int(input.signupFrom, "signupFrom"), int(input.signupUntil, "signupUntil"), int(input.contentUntil, "contentUntil")];
  const perAuthor = int(input.perAuthor, "perAuthor", 1, 20);
  if (!Number.isSafeInteger(input.scoreDays) || input.scoreDays < 1 || input.scoreDays > 30) throw new HttpError(400, "event_score_days_invalid");
  if (!Array.isArray(input.groups) || input.groups.length < 1 || input.groups.length > 20) invalid("groups");
  const groups = input.groups.map((g, i) => {
    if (!g || typeof g !== "object" || g.no !== i + 1) return invalid("groups");
    return { no: g.no, releaseAt: int(g.releaseAt, "groups") };
  });
  if (groups.some((g, i) => i > 0 && g.releaseAt <= groups[i - 1]!.releaseAt)) invalid("groups");
  const contentResumeAt = int(input.contentResumeAt === undefined ? groups.at(-1)!.releaseAt + input.scoreDays * 86400000 : input.contentResumeAt, "contentResumeAt");
  if (!(signupFrom < signupUntil && signupUntil <= contentUntil && contentUntil < contentResumeAt && signupUntil <= groups[0]!.releaseAt)) throw new HttpError(400, "event_times_invalid");
  return { id: input.id, kind: input.kind, title, intro, bannerKey, signupFrom, signupUntil, contentUntil, contentResumeAt, perAuthor, scoreDays: input.scoreDays, groups };
}

// ---- 寫入 ---------------------------------------------------------------------

type EventAction = "create" | "update" | "open" | "cancel" | "assign_groups" | "remove_entry" | "unban_entry" | "grant_update" | "revoke_update"
  | "award_review" | "award_propose" | "award_confirm" | "award_cancel" | "award_appeal" | "award_recalculate" | "award_expected_date" | "award_release" | "award_payout_retry";

/** 同一個操作編號已做過：回那次的屆次 id，呼叫端照現況回、不再寫。拿去做別的事一律 409。 */
export async function priorSubject(db: D1Database, actor: string, operationId: string, action: EventAction, id: string): Promise<string | null> {
  const r = await db.prepare("SELECT subject_kind, subject_id, action FROM audit_log WHERE actor_member_id = ? AND operation_id = ?").bind(actor, operationId)
    .first<{ subject_kind: string; subject_id: string; action: string }>();
  if (!r) return null;
  if (r.subject_kind !== "card_event" || r.action !== action || r.subject_id !== id) throw new HttpError(409, "event_operation_repeated");
  return r.subject_id;
}

/** 稽核只記時間表與設定，不記卡片名稱。 */
const scheduleView = (e: Pick<CardEvent, "state" | "signupFrom" | "signupUntil" | "contentUntil" | "contentResumeAt" | "scoreDays" | "perAuthor" | "groups">) => ({
  state: e.state, signupFrom: e.signupFrom, signupUntil: e.signupUntil, contentUntil: e.contentUntil, contentResumeAt: e.contentResumeAt, scoreDays: e.scoreDays, perAuthor: e.perAuthor, groups: e.groups,
});
export const audit = (id: string, actor: string, action: EventAction, before: unknown, after: unknown, operationId: string, now: number, auditId?: string) =>
  ({ id: auditId, subjectKind: "card_event" as const, subjectId: id, actorMemberId: actor, actorKind: "human" as const, action, before, after, operationId, now });

const mustEvent = async (db: D1Database, id: string): Promise<CardEvent> => {
  const e = await getEvent(db, id);
  if (!e) throw new HttpError(404, "not_found");
  return e;
};
const readOnly = (e: CardEvent) => { if (e.entryMode === "window" || e.id === XMAS_2026.pick.eventId) throw new HttpError(409, "event_read_only"); };

/** 並發重送會輸在稽核唯一鍵上：已做過就回現況，否則照原錯誤拋。 */
async function replayOr<T>(db: D1Database, e: unknown, again: () => Promise<T | null>): Promise<T> {
  if (e instanceof HttpError || !/UNIQUE constraint failed/.test(String(e))) throw e;
  const r = await again();
  if (r !== null) return r;
  if (/card_events\.id/.test(String(e))) throw new HttpError(409, "event_exists");
  throw e;
}

/** 沒給 expectedRevision 是建立草稿（id 已存在 409 event_exists）；給了是改，版本不符 409 event_revision_conflict。 */
export async function saveEvent(db: D1Database, input: EventInput, actor: string, operationId: string, now: number): Promise<CardEvent> {
  const creating = input.expectedRevision === undefined;
  const action = creating ? "create" : "update";
  const replay = async () => {
    const prior = typeof input.id === "string" ? await priorSubject(db, actor, operationId, action, input.id) : null;
    return prior ? mustEvent(db, prior) : null;
  };
  const prior = await replay();
  if (prior) return prior;
  const c = cleanInput(input);
  const values = [c.kind, JSON.stringify(c.title), JSON.stringify(c.intro), c.bannerKey, c.signupFrom, c.signupUntil, c.contentUntil, c.contentResumeAt, c.perAuthor, c.scoreDays];
  const after = scheduleView({ ...c, state: "draft" });
  const groupInserts = (guard?: string) => c.groups.map((g) => guard
    ? db.prepare("INSERT INTO card_event_groups (event_id, no, release_at) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM audit_log WHERE id = ?)").bind(c.id, g.no, g.releaseAt, guard)
    : db.prepare("INSERT INTO card_event_groups (event_id, no, release_at) VALUES (?, ?, ?)").bind(c.id, g.no, g.releaseAt));

  if (creating) {
    if (await db.prepare("SELECT 1 AS ok FROM card_events WHERE id = ?").bind(c.id).first("ok")) throw new HttpError(409, "event_exists");
    try {
      await db.batch([
        db.prepare(`INSERT INTO card_events (id, kind, entry_mode, state, rehearsal, title, intro, banner_key, signup_from, signup_until, content_until, content_resume_at, per_author, score_days, revision, created_at, updated_at)
          VALUES (?, ?, 'signup', 'draft', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`).bind(c.id, ...values, now, now),
        ...groupInserts(),
        auditStmt(db, audit(c.id, actor, "create", {}, after, operationId, now)),
      ]);
    } catch (e) {
      return replayOr(db, e, replay);
    }
    return mustEvent(db, c.id);
  }

  const prev = await mustEvent(db, c.id);
  readOnly(prev);
  if (prev.state === "cancelled" || prev.state === "settled") throw new HttpError(409, "event_phase_conflict");
  if (!Number.isSafeInteger(input.expectedRevision)) invalid("expectedRevision");
  if (prev.revision !== input.expectedRevision) throw new HttpError(409, "event_revision_conflict", undefined, { revision: prev.revision });
  if (prev.state === "open") {
    // 報名開始後：開始時間凍結，兩個截止時間只能維持或延後；已放出的組不能動（包含改成過去的時間）。
    if (now >= (prev.signupFrom ?? Infinity)) {
      if (c.signupFrom !== prev.signupFrom) throw new HttpError(409, "event_signup_started");
      if (c.signupUntil < (prev.signupUntil ?? 0) || c.contentUntil < (prev.contentUntil ?? 0) || (prev.contentResumeAt != null && now >= prev.contentResumeAt && c.contentResumeAt !== prev.contentResumeAt)) throw new HttpError(409, "event_deadline_earlier");
    }
    for (const g of c.groups) {
      const old = prev.groups.find((p) => p.no === g.no);
      if ((!old || old.releaseAt !== g.releaseAt) && g.releaseAt <= now) throw new HttpError(409, "event_group_released");
    }
    for (const old of prev.groups) {
      if (old.releaseAt <= now && !c.groups.some((g) => g.no === old.no && g.releaseAt === old.releaseAt)) throw new HttpError(409, "event_group_released");
    }
  }
  const dropped = prev.groups.filter((p) => !c.groups.some((g) => g.no === p.no)).map((p) => p.no);
  if (dropped.length) {
    const used = await db.prepare(`SELECT 1 AS ok FROM card_event_entries WHERE event_id = ? AND state = 'entered' AND group_no IN (SELECT value FROM json_each(?)) LIMIT 1`)
      .bind(c.id, JSON.stringify(dropped)).first("ok");
    if (used) throw new HttpError(409, "event_group_in_use");
  }
  const auditId = crypto.randomUUID();
  let changed: number;
  try {
    // 稽核與分組都以「這次的更新真的改到列」為條件：輸掉版本競爭時兩者都不寫。
    const results = await db.batch([
      db.prepare(`UPDATE card_events SET kind = ?, title = ?, intro = ?, banner_key = ?, signup_from = ?, signup_until = ?, content_until = ?, content_resume_at = ?, per_author = ?, score_days = ?,
        revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?`).bind(...values, now, c.id, prev.revision),
      auditStmtIfChanged(db, audit(c.id, actor, "update", scheduleView(prev), after, operationId, now, auditId)),
      db.prepare("DELETE FROM card_event_groups WHERE event_id = ? AND EXISTS (SELECT 1 FROM audit_log WHERE id = ?)").bind(c.id, auditId),
      ...groupInserts(auditId),
    ]);
    changed = results[0]!.meta.changes;
  } catch (e) {
    return replayOr(db, e, replay);
  }
  if (!changed) {
    const again = await replay();
    if (again) return again;
    throw new HttpError(409, "event_revision_conflict", undefined, { revision: (await mustEvent(db, c.id)).revision });
  }
  return mustEvent(db, c.id);
}

/** 畫面讀到的版本：一定要帶，之後有人改過就 409，按下去的人沒看過的內容不會被開啟、取消或蓋掉。 */
function sameRevision(e: CardEvent, expected: unknown) {
  if (int(expected, "expectedRevision") !== e.revision) throw new HttpError(409, "event_revision_conflict", undefined, { revision: e.revision });
}

/** 開啟只能從草稿；取消草稿與進行中都行（演練就是這樣收掉的），取消後不能再開、不能再改。 */
export async function setEventState(db: D1Database, id: string, state: "open" | "cancelled", actor: string, operationId: string, now: number, expectedRevision: unknown): Promise<CardEvent> {
  const action = state === "open" ? "open" : "cancel";
  const replay = async () => {
    const p = await priorSubject(db, actor, operationId, action, id);
    return p ? mustEvent(db, p) : null;
  };
  const done = await replay();
  if (done) return done;
  const prev = await mustEvent(db, id);
  readOnly(prev);
  sameRevision(prev, expectedRevision);
  if (prev.state === state) return prev;
  if (!(state === "open" ? prev.state === "draft" : prev.state === "draft" || prev.state === "open")) throw new HttpError(409, "event_phase_conflict");
  let changed: number;
  try {
    const results = await db.batch([
      db.prepare("UPDATE card_events SET state = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?").bind(state, now, id, prev.revision),
      auditStmtIfChanged(db, audit(id, actor, action, { state: prev.state }, { state }, operationId, now)),
    ]);
    changed = results[0]!.meta.changes;
  } catch (e) {
    return replayOr(db, e, replay);
  }
  if (!changed) {
    const again = await replay();
    if (again) return again;
    throw new HttpError(409, "event_revision_conflict", undefined, { revision: (await mustEvent(db, id)).revision });
  }
  return mustEvent(db, id);
}

/** 只在報名截止後、第一組放出前（closed、locked）分組；只收這一屆「已報名」的卡，組號要存在，null 是取消分組。 */
export async function assignGroups(db: D1Database, id: string, items: { roleId: string; group: number | null }[], actor: string, operationId: string, now: number, expectedRevision: unknown): Promise<CardEvent> {
  const replay = async () => {
    const p = await priorSubject(db, actor, operationId, "assign_groups", id);
    return p ? mustEvent(db, p) : null;
  };
  const done = await replay();
  if (done) return done;
  const e = await mustEvent(db, id);
  readOnly(e);
  sameRevision(e, expectedRevision);
  const phase = eventPhase(e, now);
  if (phase !== "closed" && phase !== "locked") throw new HttpError(409, "event_phase_conflict");
  const bad = () => new HttpError(400, "event_group_invalid");
  if (!Array.isArray(items) || items.length < 1 || items.length > 1000) throw bad();
  const ids = new Set<string>();
  for (const it of items) {
    if (!it || typeof it.roleId !== "string" || !it.roleId || ids.has(it.roleId)) throw bad();
    ids.add(it.roleId);
    if (it.group !== null && !e.groups.some((g) => g.no === it.group)) throw bad();
  }
  const entered = await db.prepare(`SELECT source_role_id FROM card_event_entries WHERE event_id = ? AND state = 'entered' AND source_role_id IN (SELECT value FROM json_each(?))`)
    .bind(id, JSON.stringify([...ids])).all<{ source_role_id: string }>();
  if (entered.results.length !== ids.size) throw bad();
  // 分組與時間表共用 revision 當鎖：輸掉競爭（同時有人改組數或另一次分組）時，稽核與分組都不寫。
  const auditId = crypto.randomUUID();
  let changed: number;
  try {
    const results = await db.batch([
      db.prepare("UPDATE card_events SET revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?").bind(now, id, e.revision),
      auditStmtIfChanged(db, audit(id, actor, "assign_groups", {}, { items }, operationId, now, auditId)),
      // 一句改完：一張一句的話，一千張會超過單次請求的查詢上限，每句還得掃過整屆。DISTINCT 讓清單先存成暫存表，資料庫才會替它建索引，不逐列重讀 JSON
      db.prepare(`UPDATE card_event_entries SET group_no = j.no, updated_at = ?1
        FROM (SELECT DISTINCT value ->> '$.roleId' AS role, value ->> '$.group' AS no FROM json_each(?2)) j
        WHERE event_id = ?3 AND provider = ?4 AND source_role_id = j.role AND state = 'entered' AND EXISTS (SELECT 1 FROM audit_log WHERE id = ?5)`)
        .bind(now, JSON.stringify(items), id, DEFAULT_PROVIDER, auditId),
    ]);
    changed = results[0]!.meta.changes;
  } catch (err) {
    return replayOr(db, err, replay);
  }
  if (!changed) {
    const again = await replay();
    if (again) return again;
    throw new HttpError(409, "event_revision_conflict", undefined, { revision: (await mustEvent(db, id)).revision });
  }
  return mustEvent(db, id);
}

// ---- 報名 ---------------------------------------------------------------------

export type EntryReview = "none" | "pending" | "approved" | "rejected";
/** removed：被站方移出這一屆，不能再報；不佔名額。自己退出的不列。resubmit：被拒，而且截止時不會自動送審。 */
export interface MyEntry { roleId: string; name: string | null; coverUrl: string | null; review: EntryReview; group: number | null; enteredAt: number; removed?: true; published?: true; updateCredits?: number; autoStatus?: string; waitsUntil?: number; resubmit?: true;
  /** 發獎名單核對後被剔除：還在這一屆，但沒有名次也沒有獎勵。 */
  awardExcluded?: true }
type Entry = { member_id: string; state: "entered" | "withdrawn" | "removed" };

// 以下片段的 e 是 card_event_entries 的別名。
/** 作者已刪除（或正在刪除）的卡：不佔名額，也不出現在任何清單。 */
export const NOT_DELETED = (e: string) =>
  `NOT EXISTS (SELECT 1 FROM author_card_deletions d WHERE d.member_id = ${e}.member_id AND d.source_role_id = ${e}.source_role_id AND d.state <> 'rejected')`;
const DECIDED = "EXISTS (SELECT 1 FROM work_review_decisions w WHERE w.submission_id = s.id)";
/**
 * 公開過，或核准已記下、正在同步上架（此時報名攔不住公開）。只看現在的審核結果不夠：核准改判為駁回後，單子不再是 approved。
 * last_public_version_id 在每次公開時寫入，下架與改判都不清；它跟 hosting_versions.published_at 由同一個觸發器寫，
 * 但 0092 也替更早公開的卡補了值。審核制度開始之前登記就等於上架，那些卡只有登記流水（card-reward.ts）。
 */
const WAS_PUBLIC = (provider: string, source: string) => `(EXISTS (SELECT 1 FROM cards c WHERE c.provider = ${provider} AND c.source_role_id = ${source} AND (c.last_public_version_id IS NOT NULL
    OR EXISTS (SELECT 1 FROM review_submissions s WHERE s.card_id = c.id AND (s.status = 'approved' OR (s.status = 'pending' AND ${DECIDED})))))
  OR EXISTS (SELECT 1 FROM card_registrations r WHERE r.provider = ${provider} AND r.source_role_id = ${source} AND r.registered_at < ${REVIEW_ERA_START}))`;
/** 寫入當下仍收報名：讀現況到寫入之間隔著好幾次上游呼叫，活動可能已取消、改期或截止。 */
const SIGNUP_OPEN = (id: string, at: string) => `EXISTS (SELECT 1 FROM card_events v WHERE v.id = ${id} AND v.entry_mode = 'signup' AND v.state = 'open' AND v.signup_from <= ${at} AND v.signup_until > ${at}
  AND NOT EXISTS (SELECT 1 FROM card_event_groups g WHERE g.event_id=v.id AND g.release_at <= ${at}))`;
/** 已經分享，或作者剛按下的分享正在同步：先報名的話，這個分享會在報名之後才生效。 */
const SHARING = (provider: string, source: string) =>
  `EXISTS (SELECT 1 FROM managed_work_access p WHERE p.provider = ${provider} AND p.source_role_id = ${source} AND (p.access <> 'private' OR p.sync_state <> 'complete'))`;
/** 還有機會變成公開的送審：待審的單，或還沒成單的版本（含排隊中的背景封存）。範圍與 beginHostedEdit 作廢的一致。 */
const LIVE_REVIEW = (e: string) => `(EXISTS (SELECT 1 FROM cards c JOIN review_submissions s ON s.card_id = c.id WHERE c.provider = ${e}.provider AND c.source_role_id = ${e}.source_role_id AND s.status = 'pending')
  OR EXISTS (SELECT 1 FROM works k JOIN hosting_versions v ON v.work_id = k.id WHERE k.source_provider = ${e}.provider AND k.source_role_id = ${e}.source_role_id
    AND v.submission_id IS NULL AND v.state IN ('preparing','cancelling','failed')))`;

const conflict = (code: string) => new HttpError(409, code);
const entryOf = (db: D1Database, eventId: string, provider: ProviderId, roleId: string) =>
  db.prepare("SELECT member_id, state FROM card_event_entries WHERE event_id = ? AND provider = ? AND source_role_id = ?").bind(eventId, provider, roleId).first<Entry>();

/** 報名、換卡、退出都只在報名期間；時間窗活動不收報名。 */
function signupOnly(e: CardEvent, now: number): void {
  const phase = eventPhase(e, now);
  if (phase === "draft") throw new HttpError(404, "not_found");
  if (e.entryMode === "signup" && phase === "upcoming") throw conflict("event_signup_not_open");
  if (phase !== "signup" || (e.releases[0] ?? Infinity) <= now) throw conflict("event_signup_closed");
}

/** 這張卡正在參加哪一屆；一張卡同一時間最多一屆（card_event_one_active）。 */
export async function activeEntry(db: D1Database, provider: ProviderId, roleId: string): Promise<{ eventId: string; memberId: string; updateCredits: number } | null> {
  const r = await db.prepare("SELECT event_id, member_id, update_credits FROM card_event_entries WHERE provider = ? AND source_role_id = ? AND state = 'entered'")
    .bind(provider, roleId).first<{ event_id: string; member_id: string; update_credits: number }>();
  return r && { eventId: r.event_id, memberId: r.member_id, updateCredits: r.update_credits };
}

/**
 * 這張參賽卡已經隨賽事公開過：它那一組放出了，它自己也上架過。之後設回公開照一般卡的判斷（裁決 D-20261226-09）；
 * 恢復的是核准版，不會繞過禁止更新。只看這張卡，不等同組其他還沒處理完的。依序綁供應商、卡片代號、現在時間。
 */
export const EVENT_RELEASED = `EXISTS (SELECT 1 FROM card_event_entries e JOIN card_events ev ON ev.id = e.event_id
  JOIN card_event_groups g ON g.event_id = e.event_id AND g.no = e.group_no
  JOIN cards c ON c.provider = e.provider AND c.source_role_id = e.source_role_id
  WHERE e.provider = ? AND e.source_role_id = ? AND e.state = 'entered' AND ev.rehearsal = 0 AND ev.state IN ('open','settled')
    AND g.release_at <= ? AND c.last_public_version_id IS NOT NULL AND c.event_release_held = 0)`;
export const eventReleased = async (db: D1Database, provider: ProviderId, roleId: string, now: number): Promise<boolean> =>
  !!(await db.prepare(`SELECT ${EVENT_RELEASED} AS ok`).bind(provider, roleId, now).first("ok"));

/**
 * 內容截止前允許原卡更新送審，與報名截止和開賽分開判斷。沒參賽的卡只付一次索引查詢。
 * 帶了 memberId 而卡片不是他報的就放行，由呼叫端照原本的規則拒絕，不先透露這張卡在參賽。
 */
export async function assertEntryEditable(db: D1Database, provider: ProviderId, roleId: string, now: number, memberId?: string): Promise<void> {
  const entry = await activeEntry(db, provider, roleId);
  if (!entry || (memberId !== undefined && entry.memberId !== memberId)) return;
  const event = await mustEvent(db, entry.eventId);
  if (!entry.updateCredits && eventContentLocked(eventPhase(event, now), event.contentUntil, now, event.contentResumeAt)) throw conflict("event_content_locked");
}

/**
 * 作廢這張卡所有還能走到公開的路。必須在報名列離開 entered 之前做完：先放手的話，卡就變回一般作品，
 * 手上的審核單或上架許可隨時能把作者以為已收回的私人卡公開。失敗就整個拋出，卡仍是報名中。
 */
async function retireReviews(env: Env, memberId: string, provider: ProviderId, roleId: string, now: number): Promise<void> {
  const db = env.DB;
  await beginHostedEdit(db, memberId, roleId, now, provider, env);
  // beginHostedEdit 只管作者自己的待審單。被駁回的卡，管理員還能用同一版開改判單再核准：
  // 開著的改判單作廢，駁回的版本也退役，之後就不能再改判。
  const flip = await db.prepare(`SELECT s.id FROM cards c JOIN review_submissions s ON s.card_id = c.id
    WHERE c.provider = ? AND c.source_role_id = ? AND s.status = 'pending' AND s.flip_of IS NOT NULL AND NOT ${DECIDED}`).bind(provider, roleId).first<string>("id");
  if (flip) await retireFlip(db, flip, now);
  await db.prepare(`UPDATE hosting_versions SET state = 'superseded' WHERE state = 'rejected'
    AND work_id = (SELECT id FROM works WHERE source_provider = ? AND source_role_id = ?)`).bind(provider, roleId).run();
}

export async function enterEvent(env: Env, input: { event: CardEvent; memberId: string; provider: ProviderId; roleId: string; token: string; deviceHash?: string | null; replaceRoleId?: string; now: number }): Promise<void> {
  const { event, memberId, provider, replaceRoleId, now } = input, db = env.DB;
  signupOnly(event, now);
  const { source, row } = await ownerCardSource(env, input.roleId);
  // 不是作者本人在這裡就是 403
  const { workVisibility, provider: owner } = await readOwnerVisibility(env, source, input.token, row, true);
  const [current, old, taken, card] = await Promise.all([
    entryOf(db, event.id, provider, source),
    replaceRoleId === undefined ? null : entryOf(db, event.id, provider, replaceRoleId),
    activeEntry(db, provider, source),
    db.prepare(`SELECT ${WAS_PUBLIC("?2", "?3")} AS public, EXISTS (SELECT 1 FROM author_card_deletions d WHERE d.member_id = ?1 AND d.source_role_id = ?3 AND d.state <> 'rejected') AS deleted`)
      .bind(memberId, provider, source).first<{ public: number; deleted: number }>(),
  ]);
  if (card!.deleted) throw new HttpError(404, "card_not_found");
  const mine = replaceRoleId !== source && old?.member_id === memberId ? old.state : null;
  const replacing = replaceRoleId !== undefined && mine === "entered" ? replaceRoleId : null;
  if (current?.state === "entered") {
    // 舊卡已退出：上一次的回應遺失了，照樣成功
    if (replaceRoleId !== undefined && !replacing && mine !== "withdrawn") throw conflict("event_replace_invalid");
    if (replacing) await withdrawEntry(env, { ...input, roleId: replacing });
    return;
  }
  if (current?.state === "removed") throw conflict("event_entry_removed");
  if (workVisibility.everPublic || workVisibility.access === "public" || card!.public) throw conflict("event_card_public");
  if (workVisibility.syncState !== "complete") throw new HttpError(503, "visibility_sync_pending");
  if (workVisibility.access !== "private") throw conflict("event_card_shared");
  if (replaceRoleId !== undefined && !replacing) throw conflict("event_replace_invalid");
  if (taken) throw conflict("event_card_taken");

  // 已有試辦報名資料可沿用舊的手動送審流程。完整賽程與正式賽均預約截止送審。
  const review = event.rehearsal && event.contentResumeAt == null ? null
    : await prepareEntryReview(env, provider, memberId, source, input.token, owner);
  await ensureCardNumber(db, provider, source);
  // 新卡若在最後這一批輸掉競爭，舊卡仍是報名中，但它的審核單此時已經作廢；作者重新送審即可。
  if (replacing) await retireReviews(env, memberId, provider, replacing, now);
  const at = Date.now();
  let entered: number;
  try {
    // 報名期間、名額、是否公開過、舊卡狀態都在寫入這一句裡再判斷一次；退過的卡沿用自己那一列。舊卡只在新卡真的寫進去時才退出。
    const results = await db.batch([
      db.prepare(`INSERT INTO card_event_entries (event_id, provider, source_role_id, member_id, state, group_no, entered_at, updated_at, auto_status, auto_consent, device_hash, signup_preview)
        SELECT ?1, ?2, ?3, ?4, 'entered', (SELECT MIN(no) FROM card_event_groups WHERE event_id=?1 HAVING COUNT(*)=1), ?5, ?5, CASE WHEN ?8 IS NOT NULL THEN 'ready' END, ?8, ?9, ?10
        WHERE (SELECT COUNT(*) FROM card_event_entries e INDEXED BY card_event_by_member WHERE e.member_id = ?4 AND e.event_id = ?1 AND e.state = 'entered' AND e.source_role_id IS NOT ?7 AND ${NOT_DELETED("e")}) < (SELECT per_author FROM card_events WHERE id=?1 AND revision=?6)
          AND ${SIGNUP_OPEN("?1", "?5")} AND NOT ${WAS_PUBLIC("?2", "?3")} AND NOT ${SHARING("?2", "?3")}
          AND (?7 IS NULL OR EXISTS (SELECT 1 FROM card_event_entries o WHERE o.event_id = ?1 AND o.provider = ?2 AND o.source_role_id = ?7 AND o.member_id = ?4 AND o.state = 'entered' AND NOT ${LIVE_REVIEW("o")}))
        ON CONFLICT(event_id, provider, source_role_id) DO UPDATE SET member_id = excluded.member_id, state = 'entered', group_no = excluded.group_no, entered_at = excluded.entered_at, updated_at = excluded.updated_at, update_credits = 0, auto_status = excluded.auto_status, auto_consent = excluded.auto_consent, auto_version = NULL, device_hash = excluded.device_hash, signup_preview = excluded.signup_preview
          WHERE card_event_entries.state = 'withdrawn'`).bind(event.id, provider, source, memberId, at, event.revision, replacing, review?.consent ?? null, input.deviceHash ?? null, review?.preview ?? null),
      ...(replacing ? [db.prepare("UPDATE card_event_entries SET state = 'withdrawn', auto_status = NULL, auto_consent = NULL, device_hash = NULL, signup_preview = NULL, updated_at = ? WHERE event_id = ? AND provider = ? AND source_role_id = ? AND changes() > 0").bind(at, event.id, provider, replacing)] : []),
    ]);
    entered = results[0]!.meta.changes;
  } catch (e) {
    if (/UNIQUE constraint failed/.test(String(e))) throw conflict("event_card_taken");
    throw e;
  }
  if (entered) { resetQueueCountsMemo(); return; }
  // 檢查之後被搶先：讀現況說明是哪一條
  const after = await entryOf(db, event.id, provider, source);
  if (after?.state === "entered") return;
  if (after?.state === "removed") throw conflict("event_entry_removed");
  const latest = await mustEvent(db, event.id);
  signupOnly(latest, at);
  if (latest.revision !== event.revision) throw conflict("event_revision_conflict");
  if (await db.prepare(`SELECT ${WAS_PUBLIC("?1", "?2")} AS ok`).bind(provider, source).first("ok")) throw conflict("event_card_public");
  const sharing = await db.prepare("SELECT access, sync_state FROM managed_work_access WHERE provider = ? AND source_role_id = ?").bind(provider, source).first<{ access: string; sync_state: string }>();
  if (sharing && sharing.access !== "private") throw conflict("event_card_shared");
  if (sharing && sharing.sync_state !== "complete") throw new HttpError(503, "visibility_sync_pending");
  if (replacing) {
    const kept = await db.prepare(`SELECT ${LIVE_REVIEW("o")} AS live FROM card_event_entries o WHERE o.event_id = ? AND o.provider = ? AND o.source_role_id = ? AND o.state = 'entered'`)
      .bind(event.id, provider, replacing).first<{ live: number }>();
    if (!kept) throw conflict("event_replace_invalid");
    if (kept.live) throw conflict("visibility_operation_conflict");
  }
  throw conflict("event_entry_limit");
}

/** 已經退出的再退一次照樣成功；不是自己的、被站方移出的都當成沒有。 */
export async function withdrawEntry(env: Env, input: { event: CardEvent; memberId: string; provider: ProviderId; roleId: string; now: number }): Promise<void> {
  const { event, memberId, provider, roleId, now } = input, db = env.DB;
  signupOnly(event, now);
  const entry = await entryOf(db, event.id, provider, roleId);
  if (!entry || entry.member_id !== memberId || entry.state === "removed") throw new HttpError(404, "not_found");
  if (entry.state === "withdrawn") return;
  await retireReviews(env, memberId, provider, roleId, now);
  // 作廢之後又有新的送審（另一個分頁）：那張單是以報名身分送的，不能跟著卡片變回一般作品，請作者再按一次
  const at = Date.now();
  const done = await db.prepare(`UPDATE card_event_entries SET state = 'withdrawn', auto_status = NULL, auto_consent = NULL, device_hash = NULL, signup_preview = NULL, updated_at = ?1 WHERE event_id = ?2 AND provider = ?3 AND source_role_id = ?4 AND state = 'entered'
    AND ${SIGNUP_OPEN("?2", "?1")} AND NOT ${LIVE_REVIEW("card_event_entries")}`).bind(at, event.id, provider, roleId).run();
  if (done.meta.changes) resetQueueCountsMemo();
  if (done.meta.changes || (await entryOf(db, event.id, provider, roleId))?.state !== "entered") return;
  signupOnly(await mustEvent(db, event.id), at);
  throw conflict("visibility_operation_conflict");
}

type EntryKey = { event_id: string; provider: ProviderId; source_role_id: string; member_id: string };

/** 審核員刪了卡、還沒塵埃落定：30 天內可能復原。期間 Harbor 找不到這張卡，作廢不了核准，只能等。前一個條件讓查詢用得到部分索引。 */
const STAFF_HIDDEN = (provider: string, source: string) =>
  `EXISTS (SELECT 1 FROM reviewer_card_deletions d WHERE d.provider = ${provider} AND d.source_role_id = ${source} AND d.state <> 'restored' AND d.state <> 'purged')`;

/**
 * 站方把報名移出 entered（移除、屆次取消）：先作廢審核，再回傳改狀態的那一句，由呼叫端執行。
 * 作者已刪除、審核員刪除且已清除的卡沒有東西能公開，不必再問 Harbor；作者正在刪除的（pending）還可能被拒絕，照一般的走。
 */
async function leaveEntry(env: Env, e: EntryKey, state: "withdrawn" | "removed", now: number): Promise<D1PreparedStatement> {
  const gone = `(EXISTS (SELECT 1 FROM author_card_deletions d WHERE d.member_id = ?1 AND d.source_role_id = ?2 AND d.state IN ('confirmed','complete'))
    OR EXISTS (SELECT 1 FROM reviewer_card_deletions d WHERE d.provider = ?4 AND d.source_role_id = ?2 AND d.state = 'purged'))`;
  const card = (await env.DB.prepare(`SELECT ${gone} AS gone, ${STAFF_HIDDEN("?4", "?2")} AS hidden`).bind(e.member_id, e.source_role_id, e.event_id, e.provider).first<{ gone: number; hidden: number }>())!;
  if (card.hidden) throw conflict("event_entry_hidden");
  if (!card.gone) await retireReviews(env, e.member_id, e.provider, e.source_role_id, now);
  return env.DB.prepare(`UPDATE card_event_entries SET state = ?5, update_credits = 0, auto_status = NULL, auto_consent = NULL, device_hash = NULL, signup_preview = NULL, updated_at = ?6 WHERE event_id = ?3 AND provider = ?4 AND source_role_id = ?2 AND state = 'entered'
    AND (${gone} OR NOT ${LIVE_REVIEW("card_event_entries")})`).bind(e.member_id, e.source_role_id, e.event_id, e.provider, state, now);
}

/** 一般退卡回到可報名的 withdrawn，只有明確禁止重報才進入 removed。 */
export async function removeEntry(env: Env, input: { eventId: string; provider: ProviderId; roleId: string; reason: unknown; ban?: boolean; actor: string; operationId: string; now: number }): Promise<void> {
  const { eventId, provider, roleId, actor, operationId, now } = input, db = env.DB;
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!reason || reason.length > 300) invalid("reason");
  // 固定賽程的報名制活動也能退卡；時間窗活動沒有報名列。
  if ((await mustEvent(db, eventId)).entryMode !== "signup") throw conflict("event_read_only");
  const entry = await entryOf(db, eventId, provider, roleId);
  if (entry?.state === "removed") return;
  if (entry?.state === "withdrawn" && await priorSubject(db, actor, operationId, "remove_entry", eventId)) return;
  if (entry?.state !== "entered") throw new HttpError(404, "not_found");
  // 編號用過、這張卡卻還在名單上：那次移的是別張
  if (await priorSubject(db, actor, operationId, "remove_entry", eventId)) throw conflict("event_operation_repeated");
  // 名單核對期間改從發獎名單剔除：那裡有第二人確認、理由通知與申訴期限。
  if (await db.prepare("SELECT 1 FROM event_award_lists WHERE event=? AND NOT EXISTS(SELECT 1 FROM event_award_releases WHERE event=?) LIMIT 1").bind(eventId, eventId).first()) throw conflict("event_awards_in_review");
  const state = input.ban ? "removed" : "withdrawn";
  const leave = await leaveEntry(env, { event_id: eventId, provider, source_role_id: roleId, member_id: entry.member_id }, state, now);
  let changed: number;
  try {
    const results = await db.batch([
      leave,
      auditStmtIfChanged(db, { ...audit(eventId, actor, "remove_entry", { roleId, state: "entered" }, { roleId, state }, operationId, now), reason }),
      // 退卡要同時讓賽事名單與聖誕榜單快照失效，已公開的卡本身維持原狀。
      db.prepare("UPDATE moderation_clock SET revision=revision+1 WHERE id=1 AND changes()>0"),
    ]);
    changed = results[0]!.meta.changes;
  } catch (e) {
    if (/UNIQUE constraint failed/.test(String(e))) throw conflict("event_operation_repeated");
    throw e;
  }
  if (changed) { resetQueueCountsMemo(); return; }
  const after = await entryOf(db, eventId, provider, roleId);
  if (after?.state === "withdrawn") throw new HttpError(404, "not_found");
  if (after?.state === "entered") throw conflict("visibility_operation_conflict");
}

/** 撤銷單卡禁賽不會自動報名。次數與操作紀錄一起寫，重送相同操作不重複加減。 */
export async function manageEntry(db: D1Database, input: {
  eventId: string; roleId: string; action: "unban_entry" | "grant_update" | "revoke_update"; actor: string; operationId: string; now: number;
}): Promise<number> {
  const { eventId, roleId, action, actor, operationId, now } = input;
  const event = await mustEvent(db, eventId);
  if (event.entryMode !== "signup") throw conflict("event_read_only");
  const read = () => db.prepare("SELECT state, update_credits AS credits FROM card_event_entries WHERE event_id=? AND provider=? AND source_role_id=?")
    .bind(eventId, DEFAULT_PROVIDER, roleId).first<{ state: Entry["state"]; credits: number }>();
  const replay = async () => {
    if (!await priorSubject(db, actor, operationId, action, eventId)) return null;
    const previous = await db.prepare("SELECT json_extract(after_json,'$.roleId') AS role FROM audit_log WHERE actor_member_id=? AND operation_id=?")
      .bind(actor, operationId).first("role");
    if (previous !== roleId) throw conflict("event_operation_repeated");
    return (await read())?.credits ?? 0;
  };
  const done = await replay();
  if (done !== null) return done;
  const row = await read(), unban = action === "unban_entry";
  if (!row || row.state !== (unban ? "removed" : "entered")) throw conflict("event_phase_conflict");
  const credits = unban ? 0 : row.credits + (action === "grant_update" ? 1 : -1);
  if (credits < 0 || (!unban && (event.state !== "open" || now >= (event.contentResumeAt ?? Infinity)))) throw conflict("event_phase_conflict");
  const state = unban ? "withdrawn" : "entered";
  try {
    const [change] = await db.batch([
      db.prepare("UPDATE card_event_entries SET state=?, update_credits=?, updated_at=? WHERE event_id=? AND provider=? AND source_role_id=? AND state=? AND update_credits=?")
        .bind(state, credits, now, eventId, DEFAULT_PROVIDER, roleId, row.state, row.credits),
      auditStmtIfChanged(db, audit(eventId, actor, action, { roleId, state: row.state, credits: row.credits }, { roleId, state, credits }, operationId, now)),
    ]);
    if (change.meta.changes) return credits;
    const again = await replay();
    if (again !== null) return again;
    throw conflict("event_revision_conflict");
  } catch (err) { return replayOr(db, err, replay); }
}

/** 每分鐘收掉已取消屆次的報名，每次最多 5 張；取消之後才出現的列也一樣。審核員刪了、還沒塵埃落定的卡先不動。沒事可做時只有這一次查詢，不記指標。 */
export async function retireCancelledEntries(env: Env, now: number): Promise<void> {
  const db = env.DB;
  const { results } = await db.prepare(`SELECT e.event_id, e.provider, e.source_role_id, e.member_id
    FROM card_events v INDEXED BY card_event_cancelled CROSS JOIN card_event_entries e INDEXED BY card_event_entered ON e.event_id = v.id AND e.state = 'entered'
    WHERE v.state = 'cancelled' AND NOT ${STAFF_HIDDEN("e.provider", "e.source_role_id")} ORDER BY e.updated_at LIMIT 5`).all<EntryKey>();
  for (const e of results) {
    try {
      if (!(await (await leaveEntry(env, e, "withdrawn", now)).run()).meta.changes) throw conflict("visibility_operation_conflict");
      await bumpOp(db, "card_event", "retire", "success");
    } catch (error) {
      // 排到最後：一張一直失敗的卡不能擋住其他人；它仍是 entered，所以照樣壓著。
      // 沒有改到任何列：同時跑的另一輪已經收掉，或審核員剛刪了卡（等塵埃落定），都不算失敗
      const failed = await db.prepare(`UPDATE card_event_entries SET updated_at = ? WHERE event_id = ? AND provider = ? AND source_role_id = ? AND state = 'entered'
        AND NOT ${STAFF_HIDDEN("card_event_entries.provider", "card_event_entries.source_role_id")}`).bind(now, e.event_id, e.provider, e.source_role_id).run();
      if (!failed.meta.changes) continue;
      console.warn("Card event retire failed", error instanceof HttpError ? error.status : "internal");
      await bumpOp(db, "card_event", "retire", "error");
    }
  }
}

/**
 * 一張參賽卡的最新一張單（s）與那次送審封存的公開資料（v）；e 是報名列，c 是站上的卡片列。結果、名稱與封面都看這一張，才不會對不上。
 * 作者看不到還沒通過的改判單。站上卡片列的名稱與封面要到公開時才更新，首次公開前是最初登記的舊資料，所以改讀封存的；
 * 公開過的卡相反，還沒過審的新版不能蓋掉公開中的名稱，所以不接。
 * 寫成函式：review.ts 跟這裡互相引用，載入時還拿不到 FLIP_HIDDEN。
 */
const LATEST_REVIEW = () => `LEFT JOIN review_submissions s ON s.id = (SELECT s.id FROM review_submissions s
      WHERE s.card_id = c.id AND (NOT ${FLIP_HIDDEN("s")} OR ${DECIDED}) ORDER BY s.submitted_at DESC, s.rowid DESC LIMIT 1)
    LEFT JOIN hosting_versions v ON c.last_public_version_id IS NULL AND v.submission_id = s.id AND v.source_role_id = e.source_role_id AND v.provider = e.provider`;
/** 審核結果，接在 LATEST_REVIEW 之後用。封存還在排隊時沒有單，但對作者來說已經送審。 */
const ENTRY_REVIEW = `CASE WHEN EXISTS (SELECT 1 FROM hosting_seal_jobs j WHERE j.provider = e.provider AND j.source_role_id = e.source_role_id AND j.state = 'queued') THEN 'pending'
      WHEN s.id IS NULL OR s.status = 'superseded' THEN 'none' WHEN s.status = 'rejected' THEN 'rejected' WHEN s.status = 'approved' OR ${DECIDED} THEN 'approved' ELSE 'pending' END`;
/** 截止時的自動送審看哪一張單（e 是報名列）：還在審或通過的，或報名之後才送的。有這樣的單而且沒有作廢，就不會自動送。 */
export const AUTO_REVIEW_SEEN = `(SELECT s.status FROM review_submissions s JOIN cards c ON c.id=s.card_id
      WHERE c.provider=e.provider AND c.source_role_id=e.source_role_id AND (s.status IN ('pending','approved') OR s.submitted_at>=e.entered_at)
      ORDER BY s.submitted_at DESC,s.rowid DESC LIMIT 1)`;

/**
 * 截止自動送審時只差送審名額的卡，最多等到什麼時候（裁決 D-20261223-39）：內容截止或那一週名額重算，先到為準，
 * 新一週的名額留給作者自己用。內容截止不晚於報名截止的活動不等，回 null。
 */
export function entryWaitsUntil(signupUntil: number | null, contentUntil: number | null): number | null {
  return signupUntil === null || contentUntil === null || contentUntil <= signupUntil ? null : Math.min(contentUntil, weekWindow(signupUntil).end);
}
/** 給畫面看的自動送審狀態。edited：等名額時改過稿，要作者自己送。期限過了、排程還沒收掉的那一分鐘，直接當成未成功。 */
const autoState = (auto: string | null, review: EntryReview, until: number | null) =>
  review !== "none" ? {} : auto === "waiting" && until !== null && Date.now() < until ? { autoStatus: "waiting", waitsUntil: until }
    : auto === "edited" ? { autoStatus: "edited" } : auto === "failed" || auto === "waiting" ? { autoStatus: "failed" } : {};

/** 還沒送審的卡站上沒有名稱與封面，回 null，由網頁用作者自己的卡片清單補。 */
export async function myEntries(db: D1Database, eventId: string, memberId: string, lang = "zh"): Promise<MyEntry[]> {
  // 指定索引：不指定時會掃整屆的報名列。
  const { results } = await db.prepare(`SELECT e.source_role_id, e.state, e.update_credits, e.auto_status, ev.signup_until, ev.content_until, e.group_no, e.entered_at, COALESCE(json_extract(v.public_role, '$.names'), c.names) AS names,
      COALESCE(NULLIF(json_extract(v.public_role, '$.backgroundUrl'), ''), NULLIF(json_extract(v.public_role, '$.avatarUrl'), ''), NULLIF(c.background_url, '')) AS cover,
      c.last_public_version_id IS NOT NULL AND c.event_release_held=0 AS published, ${ENTRY_REVIEW} AS review, ${AUTO_REVIEW_SEEN} AS auto_seen,
      (SELECT k.action FROM event_award_marks k WHERE k.event = e.event_id AND k.card_id = c.id AND k.confirmed_at IS NOT NULL ORDER BY k.id DESC LIMIT 1) AS award_mark
    FROM card_event_entries e INDEXED BY card_event_by_member JOIN card_events ev ON ev.id = e.event_id LEFT JOIN cards c ON c.provider = e.provider AND c.source_role_id = e.source_role_id
    ${LATEST_REVIEW()}
    WHERE e.member_id = ? AND e.event_id = ? AND e.state IN ('entered','removed') AND ${NOT_DELETED("e")} ORDER BY e.entered_at, e.source_role_id`)
    .bind(memberId, eventId).all<{ source_role_id: string; state: Entry["state"]; update_credits: number; auto_status: string | null; signup_until: number | null; content_until: number | null; group_no: number | null; entered_at: number; published: number; names: string | null; cover: string | null; review: EntryReview; auto_seen: string | null; award_mark: string | null }>();
  return results.map((r) => ({
    roleId: r.source_role_id, name: r.names ? pickLocale(JSON.parse(r.names), lang) : null, coverUrl: r.cover, review: r.review, group: r.group_no, enteredAt: r.entered_at,
    ...(r.state === "removed" ? { removed: true as const } : {}),
    ...(r.award_mark === "exclude" ? { awardExcluded: true as const } : {}),
    ...(r.update_credits ? { updateCredits: r.update_credits } : {}),
    ...autoState(r.auto_status, r.review, entryWaitsUntil(r.signup_until, r.content_until)),
    ...(r.published ? { published: true as const } : {}),
    ...(r.review === "rejected" && r.auto_seen && r.auto_seen !== "superseded" ? { resubmit: true as const } : {}),
  }));
}

/** hidden：審核員刪了、還能復原；purged：已清除；deleted：作者刪了（或正在刪）；removed：站方移出這一屆。自己退出的不列。 */
export interface StaffEntry {
  roleId: string; cardId: string | null; name: string | null; author: string; adult: boolean; adultHidden?: true; review: EntryReview; group: number | null;
  updateCredits?: number; autoStatus?: string; waitsUntil?: number;
  state: "entered" | "hidden" | "purged" | "deleted" | "removed";
}

/**
 * 站方看一屆的全部參賽卡，一次查完。名稱是還沒公開的卡，只給審核人；已清除與作者刪除的不給名稱，
 * 沒驗過年齡的審核人看不到成人卡的名稱（跟審核清單同一條規則）。還沒過審的卡，分級只在最新一張單上。
 */
export async function eventEntries(db: D1Database, eventId: string, lang: string, adultAllowed: boolean): Promise<StaffEntry[]> {
  const { results } = await db.prepare(`SELECT e.source_role_id AS roleId, CAST(COALESCE(c.id, n.num) AS TEXT) AS cardId,
      e.update_credits AS credits, e.auto_status AS auto, ev.signup_until AS signupUntil, ev.content_until AS contentUntil, e.group_no AS "group",
      COALESCE(json_extract(v.public_role, '$.names'), c.names, json_extract(e.signup_preview, '$.names')) AS names, COALESCE(NULLIF(c.author_name, ''), NULLIF(m.display_name, ''), m.handle, '') AS author,
      json_extract(e.signup_preview, '$.adult') IS 1 OR c.rating IS 'R' OR (SELECT s.rating FROM review_submissions s WHERE s.card_id = c.id ORDER BY s.submitted_at DESC, s.rowid DESC LIMIT 1) IS 'R' AS adult, ${ENTRY_REVIEW} AS review,
      CASE WHEN e.state = 'removed' THEN 'removed' WHEN NOT ${NOT_DELETED("e")} THEN 'deleted' WHEN ${STAFF_HIDDEN("e.provider", "e.source_role_id")} THEN 'hidden'
        WHEN EXISTS (SELECT 1 FROM reviewer_card_deletions d WHERE d.provider = e.provider AND d.source_role_id = e.source_role_id AND d.state <> 'restored') THEN 'purged' ELSE 'entered' END AS state
    FROM card_event_entries e JOIN card_events ev ON ev.id = e.event_id LEFT JOIN cards c ON c.provider = e.provider AND c.source_role_id = e.source_role_id
    LEFT JOIN card_numbers n ON n.provider = e.provider AND n.source_role_id = e.source_role_id
    LEFT JOIN members m ON m.id = e.member_id
    ${LATEST_REVIEW()}
    WHERE e.event_id = ? AND e.state <> 'withdrawn' ORDER BY e.entered_at, e.source_role_id`)
    .bind(eventId).all<Omit<StaffEntry, "name" | "adult"> & { names: string | null; adult: number; credits: number; auto: string | null; signupUntil: number | null; contentUntil: number | null }>();
  return results.map(({ names, adult, credits, auto, signupUntil, contentUntil, ...r }) => {
    const withheld = adult === 1 && !adultAllowed;
    return { ...r, ...(credits ? { updateCredits: credits } : {}), ...autoState(auto, r.review, entryWaitsUntil(signupUntil, contentUntil)), adult: adult === 1, name: names && !withheld && r.state !== "purged" && r.state !== "deleted" ? pickLocale(JSON.parse(names), lang) || null : null, ...(withheld ? { adultHidden: true as const } : {}) };
  });
}
