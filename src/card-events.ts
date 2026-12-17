import { auditStmt, auditStmtIfChanged } from "./audit";
import { cleanLocalized, IMAGE_KEY, LOCALES, type Localized } from "./blog";
import { eventPhase, type EntryMode, type EventKind, type EventState, type EventTimes } from "../shared/card-events";
import { HttpError } from "./types";

/**
 * 卡片賽事／活動的設定層：建立、改時間、分組。權限在路由層；階段由時鐘與狀態決定（shared/card-events.ts）。
 * 聖誕屆次（entry_mode='window'）是遷移寫入的唯讀列：這裡不改、不取消。
 */
export interface CardEvent extends EventTimes {
  id: string; kind: EventKind; rehearsal: boolean; title: Localized; intro: Localized;
  bannerKey: string | null; perAuthor: number; groups: { no: number; releaseAt: number }[]; revision: number;
}
export interface EventInput {
  id: string; expectedRevision?: number; kind: EventKind; title: Localized; intro: Localized; bannerKey: string | null;
  signupFrom: number; signupUntil: number; contentUntil: number; perAuthor: number; scoreDays: number;
  groups: { no: number; releaseAt: number }[];
}

type Row = {
  id: string; kind: EventKind; entry_mode: EntryMode; state: EventState; rehearsal: number; title: string; intro: string; banner_key: string | null;
  signup_from: number | null; signup_until: number | null; content_until: number | null; window_from: number | null; window_until: number | null;
  per_author: number; score_days: number; revision: number;
};
type Group = { no: number; releaseAt: number };

const toEvent = (r: Row, groups: Group[]): CardEvent => ({
  id: r.id, kind: r.kind, entryMode: r.entry_mode, state: r.state, rehearsal: r.rehearsal === 1,
  title: JSON.parse(r.title), intro: JSON.parse(r.intro), bannerKey: r.banner_key,
  signupFrom: r.signup_from, signupUntil: r.signup_until, contentUntil: r.content_until, windowFrom: r.window_from, windowUntil: r.window_until,
  perAuthor: r.per_author, scoreDays: r.score_days, groups, releases: groups.map((g) => g.releaseAt), revision: r.revision,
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

/** 開始時間新到旧；草稿還沒有時間的排在建立時間。 */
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
  if (!(signupFrom < signupUntil && signupUntil <= contentUntil && contentUntil <= groups[0]!.releaseAt)) throw new HttpError(400, "event_times_invalid");
  return { id: input.id, kind: input.kind, title, intro, bannerKey, signupFrom, signupUntil, contentUntil, perAuthor, scoreDays: input.scoreDays, groups };
}

// ---- 寫入 ---------------------------------------------------------------------

type EventAction = "create" | "update" | "open" | "cancel" | "assign_groups";

/** 同一個操作編號已做過：回那次的屆次 id，呼叫端照現況回、不再寫。拿去做別的事一律 409。 */
async function priorSubject(db: D1Database, actor: string, operationId: string, action: EventAction, id: string): Promise<string | null> {
  const r = await db.prepare("SELECT subject_kind, subject_id, action FROM audit_log WHERE actor_member_id = ? AND operation_id = ?").bind(actor, operationId)
    .first<{ subject_kind: string; subject_id: string; action: string }>();
  if (!r) return null;
  if (r.subject_kind !== "card_event" || r.action !== action || r.subject_id !== id) throw new HttpError(409, "event_operation_repeated");
  return r.subject_id;
}

/** 稽核只記時間表與設定，不記卡片名稱。 */
const scheduleView = (e: Pick<CardEvent, "state" | "signupFrom" | "signupUntil" | "contentUntil" | "scoreDays" | "perAuthor" | "groups">) => ({
  state: e.state, signupFrom: e.signupFrom, signupUntil: e.signupUntil, contentUntil: e.contentUntil, scoreDays: e.scoreDays, perAuthor: e.perAuthor, groups: e.groups,
});
const audit = (id: string, actor: string, action: EventAction, before: unknown, after: unknown, operationId: string, now: number, auditId?: string) =>
  ({ id: auditId, subjectKind: "card_event" as const, subjectId: id, actorMemberId: actor, actorKind: "human" as const, action, before, after, operationId, now });

const mustEvent = async (db: D1Database, id: string): Promise<CardEvent> => {
  const e = await getEvent(db, id);
  if (!e) throw new HttpError(404, "not_found");
  return e;
};
const readOnly = (e: CardEvent) => { if (e.entryMode === "window") throw new HttpError(409, "event_read_only"); };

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
  const values = [c.kind, JSON.stringify(c.title), JSON.stringify(c.intro), c.bannerKey, c.signupFrom, c.signupUntil, c.contentUntil, c.perAuthor, c.scoreDays];
  const after = scheduleView({ ...c, state: "draft" });
  const groupInserts = (guard?: string) => c.groups.map((g) => guard
    ? db.prepare("INSERT INTO card_event_groups (event_id, no, release_at) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM audit_log WHERE id = ?)").bind(c.id, g.no, g.releaseAt, guard)
    : db.prepare("INSERT INTO card_event_groups (event_id, no, release_at) VALUES (?, ?, ?)").bind(c.id, g.no, g.releaseAt));

  if (creating) {
    if (await db.prepare("SELECT 1 AS ok FROM card_events WHERE id = ?").bind(c.id).first("ok")) throw new HttpError(409, "event_exists");
    try {
      await db.batch([
        db.prepare(`INSERT INTO card_events (id, kind, entry_mode, state, rehearsal, title, intro, banner_key, signup_from, signup_until, content_until, per_author, score_days, revision, created_at, updated_at)
          VALUES (?, ?, 'signup', 'draft', 1, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`).bind(c.id, ...values, now, now),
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
      if (c.signupUntil < (prev.signupUntil ?? 0) || c.contentUntil < (prev.contentUntil ?? 0)) throw new HttpError(409, "event_deadline_earlier");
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
      db.prepare(`UPDATE card_events SET kind = ?, title = ?, intro = ?, banner_key = ?, signup_from = ?, signup_until = ?, content_until = ?, per_author = ?, score_days = ?,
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

/** 開啟只能從草稿；取消草稿與進行中都行（演練就是這樣收掉的），取消後不能再開、不能再改。 */
export async function setEventState(db: D1Database, id: string, state: "open" | "cancelled", actor: string, operationId: string, now: number): Promise<CardEvent> {
  const action = state === "open" ? "open" : "cancel";
  const replay = async () => {
    const p = await priorSubject(db, actor, operationId, action, id);
    return p ? mustEvent(db, p) : null;
  };
  const done = await replay();
  if (done) return done;
  const prev = await mustEvent(db, id);
  readOnly(prev);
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
export async function assignGroups(db: D1Database, id: string, items: { roleId: string; group: number | null }[], actor: string, operationId: string, now: number): Promise<CardEvent> {
  const replay = async () => {
    const p = await priorSubject(db, actor, operationId, "assign_groups", id);
    return p ? mustEvent(db, p) : null;
  };
  const done = await replay();
  if (done) return done;
  const e = await mustEvent(db, id);
  readOnly(e);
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
      ...items.map((it) => db.prepare("UPDATE card_event_entries SET group_no = ?, updated_at = ? WHERE event_id = ? AND source_role_id = ? AND state = 'entered' AND EXISTS (SELECT 1 FROM audit_log WHERE id = ?)")
        .bind(it.group, now, id, it.roleId, auditId)),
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
