import { auditColumns, auditStmtIfChanged } from "./audit";
import { useGameRateLimit } from "./game-rate-limit";
import { normalizeRoomCode, normalizeRoomMemberId } from "./member-blocks";
import { operationOf } from "./moderation";
import { bumpOp } from "./ops-metrics";
import { HttpError } from "./types";

/**
 * Multiplayer room report submission, evidence extraction/archival, off-room recent-rooms lookup,
 * urgent Discord alert delivery (sanitized), and scheduled retention purge (D-20261225-17).
 *
 * Key invariants:
 * - Never auto-punishes (no auto-kick, auto-mute, or credit deduction on report).
 * - Lock-before-ack: extracts & commits evidence into D1 BEFORE returning "received" and releasing DO lock.
 * - `fromAi === true` / `from === null` messages are never attributable to human players;
 *   card-sent / `asLead: true` messages retain server flags + card version for human reviewer judgment.
 * - Normal follow-up evidence appends to the same open group (<= 3 normal snippets per reporter per target,
 *   does not consume daily new-case quota, supports `replaceReportId` for normal snippets only).
 * - Urgent (`minor`) reports & follow-ups are ALWAYS accepted (bypass daily, 10m, and 3-snippet caps),
 *   deduplicated atomically by `anchorSeq`, coalesced to at most 1 sanitized Discord alert per normal group
 *   (ID + category only; test-account reports never send production Discord alerts), and low-trust reporters
 *   receive `priority = 1` with a hard 24h SLA cap (never starved).
 */

export const ROOM_REPORT_REASONS = ["spam", "abuse", "sexual", "privacy", "other", "minor"] as const;
export type RoomReportReason = (typeof ROOM_REPORT_REASONS)[number];

export const DEFAULT_ROOM_REPORT_DAILY_LIMIT = 10;
export const MAX_ROOM_REPORT_DAILY_LIMIT = 100;
export const ROOM_REPORT_DAILY_LIMIT_SETTING_KEY = "roomReportDailyLimit";
export const ROOM_REPORT_SHORT_WINDOW_MS = 10 * 60_000;
export const ROOM_REPORT_SHORT_WINDOW_LIMIT = 3;
export const ROOM_REPORT_REPLACE_WINDOW_LIMIT = 6;
export const MAX_FOLLOWUP_SNIPPETS_PER_TARGET = 3;
export const MAX_EVIDENCE_MESSAGES = 30;
export const MAX_EVIDENCE_BYTES = 65_536;
export const MAX_EVIDENCE_TEXT_CHARS = 2_000;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const URGENT_SLA_MS = 12 * HOUR;
const LOW_TRUST_URGENT_SLA_MS = 24 * HOUR;
const NORMAL_SLA_MS = 72 * HOUR;
/** Safety fallback ceiling for orphan unclosed evidence purge (30 days); normal closure handles policy purge in Phase 3. */
export const DEFAULT_EVIDENCE_ORPHAN_EXPIRY_MS = 30 * DAY;
const LOW_TRUST_WINDOW_MS = 30 * DAY;
const LOW_TRUST_ABUSIVE_THRESHOLD = 3;
const ALERT_RETRY_MS = 10 * 60_000;
const PAGE_DEFAULT = 30;
const PAGE_MAX = 50;

export interface RoomReportEvidenceMessage {
  seq: number;
  at: number;
  speakerRole: "target" | "reporter" | `other_${number}`;
  asLead: boolean;
  fromAi?: boolean;
  confirmedHumanInput?: boolean;
  text: string;
}

export interface ExtractedRoomEvidence {
  roomCode: string;
  targetAccountKey: string;
  cardId: number | null;
  cardVersion: string;
  restricted: boolean;
  roomEndedAt: number | null;
  retentionMs: number;
  messages: RoomReportEvidenceMessage[];
}

export type ExtractEvidenceFailureCode =
  | "ROOM_NOT_FOUND"
  | "NOT_PARTICIPANT"
  | "TARGET_NOT_FOUND"
  | "AI_MESSAGE_NOT_REPORTABLE"
  | "RETENTION_EXPIRED";

export interface RoomReportBridge {
  /**
   * Extracts reporter-visible `text` messages from the Room DO (live or within post-end retention)
   * and holds a temporary retention lock until `releaseEvidenceLock` is called.
   */
  extractEvidence(input: {
    roomCode: string;
    reporterAccountKey: string;
    targetMemberId: string;
    anchorSeq?: number | null;
  }): Promise<
    | { ok: true; evidence: ExtractedRoomEvidence; lockId?: string }
    | { ok: false; code: ExtractEvidenceFailureCode }
  >;
  releaseEvidenceLock?(roomCode: string, lockId: string): Promise<void>;
}

export interface SubmitRoomReportResult {
  id: string;
  groupId: string;
  reason: RoomReportReason;
  createdAt: number;
  status: "received";
  appended: boolean;
  replaced?: boolean;
  replay?: boolean;
  deduplicated?: boolean;
}

export interface MyRoomReportItem {
  id: string;
  groupId: string;
  reason: RoomReportReason;
  createdAt: number;
  closedAt: number | null;
  result: "upheld" | "dismissed" | null;
}

export interface RecentRoomItem {
  roomCode: string;
  cardId: number | null;
  cardName: string;
  joinedAt: number;
  endedAt: number | null;
  reportUntil: number | null;
}

export function isRoomReportReason(v: unknown): v is RoomReportReason {
  return typeof v === "string" && (ROOM_REPORT_REASONS as readonly string[]).includes(v);
}

export async function readRoomReportDailyLimit(db: D1Database): Promise<number> {
  const row = await db
    .prepare("SELECT value FROM community_settings WHERE key = ?")
    .bind(ROOM_REPORT_DAILY_LIMIT_SETTING_KEY)
    .first<{ value: string }>();
  if (!row) return DEFAULT_ROOM_REPORT_DAILY_LIMIT;
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    return DEFAULT_ROOM_REPORT_DAILY_LIMIT;
  }
  if (typeof parsed !== "number" || !Number.isInteger(parsed) || parsed < 1) {
    return DEFAULT_ROOM_REPORT_DAILY_LIMIT;
  }
  return Math.min(MAX_ROOM_REPORT_DAILY_LIMIT, parsed);
}

async function reporterCodeOf(reporterId: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("room-report-code:" + reporterId));
  return Array.from(new Uint8Array(bytes).slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Sanitizes and bounds extracted evidence messages:
 * - Drops AI-generated (`fromAi: true`) lines so room AI output is never attributed to a human.
 * - Preserves only anonymized `speakerRole` (`target|reporter|other_N`), `seq`, `at`, `asLead`,
 *   `confirmedHumanInput`, and bounded `text` (never bystander `member_id` or card `data`).
 */
export function sanitizeEvidencePayload(
  evidence: ExtractedRoomEvidence,
  anchorSeq: number | null,
): string {
  const clean: Array<{
    seq: number;
    at: number;
    speakerRole: string;
    asLead: boolean;
    confirmedHumanInput: boolean;
    text: string;
  }> = [];

  for (const m of evidence.messages) {
    if (!m || m.fromAi === true) continue;
    if (typeof m.text !== "string" || !m.text.length) continue;
    if (!Number.isSafeInteger(m.seq) || !Number.isFinite(m.at)) continue;
    const role = m.speakerRole === "target" || m.speakerRole === "reporter" || /^other_\d+$/.test(m.speakerRole)
      ? m.speakerRole
      : "other_0";
    clean.push({
      seq: m.seq,
      at: Math.trunc(m.at),
      speakerRole: role,
      asLead: Boolean(m.asLead),
      confirmedHumanInput: Boolean(m.confirmedHumanInput),
      text: Array.from(m.text).slice(0, MAX_EVIDENCE_TEXT_CHARS).join(""),
    });
  }

  let selected = clean;
  if (selected.length > MAX_EVIDENCE_MESSAGES) {
    if (anchorSeq !== null) {
      const idx = selected.findIndex((m) => m.seq === anchorSeq);
      if (idx >= 0) {
        const half = Math.floor(MAX_EVIDENCE_MESSAGES / 2);
        const start = Math.max(0, Math.min(idx - half, selected.length - MAX_EVIDENCE_MESSAGES));
        selected = selected.slice(start, start + MAX_EVIDENCE_MESSAGES);
      } else {
        selected = selected.slice(-MAX_EVIDENCE_MESSAGES);
      }
    } else {
      selected = selected.slice(-MAX_EVIDENCE_MESSAGES);
    }
  }

  const encoder = new TextEncoder();
  const buildJson = (items: typeof selected) => JSON.stringify({
    cardId: evidence.cardId,
    cardVersion: evidence.cardVersion.slice(0, 128),
    anchorSeq,
    messages: items,
  });

  let payload = buildJson(selected);
  while (encoder.encode(payload).byteLength > MAX_EVIDENCE_BYTES && selected.length > 1) {
    if (anchorSeq !== null && selected[0].seq === anchorSeq) {
      selected = selected.slice(0, -1);
    } else {
      selected = selected.slice(1);
    }
    payload = buildJson(selected);
  }
  if (encoder.encode(payload).byteLength > MAX_EVIDENCE_BYTES && selected.length === 1) {
    selected = [{ ...selected[0], text: Array.from(selected[0].text).slice(0, 500).join("") }];
    payload = buildJson(selected);
  }
  return payload;
}

async function memberClassOf(db: D1Database, memberId: string): Promise<"normal" | "test" | null> {
  const row = await db.prepare("SELECT account_class FROM members WHERE id = ?").bind(memberId).first<{ account_class: string }>();
  if (!row) return null;
  return row.account_class === "test" ? "test" : "normal";
}

async function isLowTrustReporter(db: D1Database, reporterId: string, now: number): Promise<boolean> {
  const row = await db.prepare(`
    SELECT COUNT(*) AS n FROM room_reports
    WHERE reporter_member_id = ? AND abusive_flag = 1 AND created_at > ?
  `).bind(reporterId, now - LOW_TRUST_WINDOW_MS).first<{ n: number }>();
  return (row?.n ?? 0) >= LOW_TRUST_ABUSIVE_THRESHOLD;
}

type PriorOpRow = {
  id: string;
  group_id: string;
  room_code: string;
  target_room_member_id: string;
  anchor_seq: number | null;
  reason: RoomReportReason;
  note: string;
  created_at: number;
};

async function findPriorOp(db: D1Database, reporterId: string, operationId: string): Promise<PriorOpRow | null> {
  return (await db.prepare(`
    SELECT id, group_id, room_code, target_room_member_id, anchor_seq, reason, note, created_at
    FROM room_reports
    WHERE reporter_member_id = ? AND operation_id = ?
  `).bind(reporterId, operationId).first<PriorOpRow>()) ?? null;
}

function replayResultOrConflict(
  priorOp: PriorOpRow,
  expected: { roomCode: string; targetRoomMemberId: string; reason: RoomReportReason; note: string; anchorSeq: number | null; replaceReportId: string | null },
): SubmitRoomReportResult {
  if (
    priorOp.room_code !== expected.roomCode ||
    priorOp.target_room_member_id !== expected.targetRoomMemberId ||
    priorOp.reason !== expected.reason ||
    priorOp.note !== expected.note ||
    priorOp.anchor_seq !== expected.anchorSeq ||
    (expected.replaceReportId !== null && priorOp.id !== expected.replaceReportId)
  ) {
    throw new HttpError(409, "room_report_operation_conflict");
  }
  return {
    id: priorOp.id,
    groupId: priorOp.group_id,
    reason: priorOp.reason,
    createdAt: priorOp.created_at,
    status: "received",
    appended: false,
    replay: true,
  };
}

/** Records or updates a member's room participation for off-room reporting (`GET /v1/me/recent-rooms`). */
export async function recordMemberRoomParticipation(
  db: D1Database,
  input: {
    memberId: string;
    roomCode: string;
    cardId?: number | null;
    cardName?: string;
    now: number;
    endedAt?: number | null;
    reportUntil?: number | null;
  },
): Promise<void> {
  const code = normalizeRoomCode(input.roomCode);
  if (!code) throw new HttpError(400, "invalid_arguments");
  await db.prepare(`
    INSERT INTO member_recent_rooms (member_id, room_code, card_id, card_name, joined_at, ended_at, report_until)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
    ON CONFLICT(member_id, room_code) DO UPDATE SET
      card_id = COALESCE(excluded.card_id, member_recent_rooms.card_id),
      card_name = CASE WHEN excluded.card_name <> '' THEN excluded.card_name ELSE member_recent_rooms.card_name END,
      ended_at = COALESCE(excluded.ended_at, member_recent_rooms.ended_at),
      report_until = COALESCE(excluded.report_until, member_recent_rooms.report_until)
  `).bind(
    input.memberId,
    code,
    input.cardId ?? null,
    (input.cardName ?? "").slice(0, 120),
    input.now,
    input.endedAt ?? null,
    input.reportUntil ?? null,
  ).run();
}

/** Lists rooms this member participated in that are still live or within their frozen report retention window. */
export async function listRecentReportableRooms(
  db: D1Database,
  memberId: string,
  now: number,
  limit = 20,
): Promise<RecentRoomItem[]> {
  const bounded = Math.max(1, Math.min(50, Math.floor(limit)));
  const { results } = await db.prepare(`
    SELECT room_code, card_id, card_name, joined_at, ended_at, report_until
    FROM member_recent_rooms
    WHERE member_id = ? AND (report_until IS NULL OR report_until > ?)
    ORDER BY joined_at DESC, room_code ASC
    LIMIT ?
  `).bind(memberId, now, bounded).all<{
    room_code: string;
    card_id: number | null;
    card_name: string;
    joined_at: number;
    ended_at: number | null;
    report_until: number | null;
  }>();
  return results.map((r) => ({
    roomCode: r.room_code,
    cardId: r.card_id,
    cardName: r.card_name,
    joinedAt: r.joined_at,
    endedAt: r.ended_at,
    reportUntil: r.report_until,
  }));
}

/**
 * Submits a player report against a room participant (in-room, left, removed, or within post-end retention).
 * Extracts and locks evidence from the Room DO and persists it atomically to D1 BEFORE acknowledging.
 */
export async function submitRoomReport(
  db: D1Database,
  input: {
    roomCode: unknown;
    reporterId: string;
    targetMemberId: unknown;
    anchorSeq?: unknown;
    reason: unknown;
    note?: unknown;
    operationId: unknown;
    replaceReportId?: unknown;
    roomBridge: RoomReportBridge | null | undefined;
    now: number;
  },
): Promise<SubmitRoomReportResult> {
  const roomCode = normalizeRoomCode(input.roomCode);
  if (!roomCode) throw new HttpError(400, "invalid_arguments");
  const targetRoomMemberId = normalizeRoomMemberId(input.targetMemberId);
  if (!isRoomReportReason(input.reason)) throw new HttpError(400, "invalid_report_reason");
  const reason = input.reason;
  const operationId = operationOf(input.operationId);

  let anchorSeq: number | null = null;
  if (input.anchorSeq !== undefined && input.anchorSeq !== null) {
    if (typeof input.anchorSeq !== "number" || !Number.isSafeInteger(input.anchorSeq) || input.anchorSeq < 0) {
      throw new HttpError(400, "invalid_arguments");
    }
    anchorSeq = input.anchorSeq;
  }

  let note = "";
  if (input.note !== undefined && input.note !== null) {
    if (typeof input.note !== "string") throw new HttpError(400, "invalid_arguments");
    note = input.note.trim();
    if (Array.from(note).length > 300) throw new HttpError(400, "invalid_arguments");
  }
  if (reason === "other" && !note) throw new HttpError(400, "room_report_note_required");

  let replaceReportId: string | null = null;
  if (input.replaceReportId !== undefined && input.replaceReportId !== null && input.replaceReportId !== "") {
    if (typeof input.replaceReportId !== "string" || input.replaceReportId.length > 80) {
      throw new HttpError(400, "invalid_arguments");
    }
    replaceReportId = input.replaceReportId.trim();
    if (reason === "minor") {
      // Urgent 'minor' reports always append freely and must never overwrite existing evidence.
      throw new HttpError(400, "invalid_arguments");
    }
  }

  // 1. Operation-id idempotency check (replays return 200 without hitting DO or rate limits).
  const expectedOp = { roomCode, targetRoomMemberId, reason, note, anchorSeq, replaceReportId };
  const priorOp = await findPriorOp(db, input.reporterId, operationId);
  if (priorOp) return replayResultOrConflict(priorOp, expectedOp);

  // Also check if this operationId was already consumed in append-only audit_log (e.g. a replaced report's old opId).
  const priorAudit = await db
    .prepare("SELECT 1 FROM audit_log WHERE actor_member_id = ? AND operation_id = ?")
    .bind(input.reporterId, operationId)
    .first();
  if (priorAudit) throw new HttpError(409, "room_report_operation_conflict");

  // 2. Extract and lock evidence from Room DO BEFORE persisting or acknowledging.
  if (!input.roomBridge) throw new HttpError(503, "room_service_unavailable");
  let extracted: Awaited<ReturnType<RoomReportBridge["extractEvidence"]>>;
  try {
    extracted = await input.roomBridge.extractEvidence({
      roomCode,
      reporterAccountKey: input.reporterId,
      targetMemberId: targetRoomMemberId,
      anchorSeq,
    });
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(503, "room_service_unavailable");
  }

  if (!extracted.ok) {
    if (extracted.code === "AI_MESSAGE_NOT_REPORTABLE") throw new HttpError(400, "room_report_ai_message");
    if (extracted.code === "NOT_PARTICIPANT") throw new HttpError(403, "room_report_not_participant");
    if (extracted.code === "RETENTION_EXPIRED") throw new HttpError(410, "room_report_expired");
    throw new HttpError(404, "room_report_unavailable");
  }

  const { evidence, lockId } = extracted;
  const releaseLock = async () => {
    if (lockId && input.roomBridge?.releaseEvidenceLock) {
      await input.roomBridge.releaseEvidenceLock(roomCode, lockId).catch(() => undefined);
    }
  };

  try {
    if (evidence.targetAccountKey === input.reporterId) {
      throw new HttpError(400, "cannot_report_self");
    }

    // Same-class isolation: normal <-> test cross-reporting forbidden (QA test <-> test allowed).
    const [reporterClass, targetClass] = await Promise.all([
      memberClassOf(db, input.reporterId),
      memberClassOf(db, evidence.targetAccountKey),
    ]);
    if (!reporterClass || !targetClass || (reporterClass === "normal" && targetClass === "test")) {
      throw new HttpError(404, "room_report_unavailable");
    }
    if (reporterClass === "test" && targetClass === "normal") {
      throw new HttpError(403, "test_account_operation_not_allowed");
    }

    const isUrgent = reason === "minor";
    const openGroup = await db.prepare(`
      SELECT id, priority, due_at, count
      FROM room_report_groups
      WHERE room_code = ? AND target_member_id = ? AND closed_at IS NULL
    `).bind(roomCode, evidence.targetAccountKey).first<{
      id: string;
      priority: number;
      due_at: number;
      count: number;
    }>();

    const myPriorInGroup = openGroup
      ? (await db.prepare(`
          SELECT id, anchor_seq, reason, created_at
          FROM room_reports
          WHERE group_id = ? AND reporter_member_id = ?
          ORDER BY created_at ASC
        `).bind(openGroup.id, input.reporterId).all<{
          id: string;
          anchor_seq: number | null;
          reason: RoomReportReason;
          created_at: number;
        }>()).results
      : [];

    // Urgent anchorSeq dedup: identical snippet returns idempotent receipt without double-storing.
    if (isUrgent && anchorSeq !== null && openGroup) {
      const sameSeq = myPriorInGroup.find((r) => r.anchor_seq === anchorSeq && r.reason === "minor");
      if (sameSeq) {
        await bumpOp(db, "room_reports", "dedup", "success").catch(() => undefined);
        return {
          id: sameSeq.id,
          groupId: openGroup.id,
          reason: sameSeq.reason,
          createdAt: sameSeq.created_at,
          status: "received",
          appended: false,
          deduplicated: true,
        };
      }
    }

    const normalPrior = myPriorInGroup.filter((r) => r.reason !== "minor");
    const isAppend = myPriorInGroup.length > 0;
    const messagesJson = sanitizeEvidencePayload(evidence, anchorSeq);
    const expiresAt = input.now + DEFAULT_EVIDENCE_ORPHAN_EXPIRY_MS;

    // 3. Explicit replacement path (normal snippets only; NEVER overwrites urgent 'minor' reports!).
    if (replaceReportId !== null) {
      if (!openGroup) throw new HttpError(404, "room_report_not_found");
      const targetToReplace = normalPrior.find((r) => r.id === replaceReportId);
      if (!targetToReplace) throw new HttpError(404, "room_report_not_found");

      const replaceBucket = Math.floor(input.now / ROOM_REPORT_SHORT_WINDOW_MS);
      const replaceOk = await useGameRateLimit(
        db,
        "room_report_replace_10m",
        input.reporterId,
        replaceBucket,
        ROOM_REPORT_REPLACE_WINDOW_LIMIT,
      );
      if (!replaceOk) {
        await bumpOp(db, "room_reports", "replace", "rate_limited").catch(() => undefined);
        throw new HttpError(429, "room_report_rate_limited");
      }

      const auditId = crypto.randomUUID();
      const MINE = "EXISTS (SELECT 1 FROM audit_log WHERE id = ?)";
      let batchRes: D1Result[];
      try {
        batchRes = await db.batch([
          // Gate strictly on open group + non-minor report so closed/purged cases can NEVER be resurrected.
          db.prepare(`
            UPDATE room_reports
            SET anchor_seq = ?1, reason = ?2, note = ?3, operation_id = ?4, created_at = ?5
            WHERE id = ?6 AND group_id = ?7 AND reporter_member_id = ?8
              AND closed_at IS NULL AND reason <> 'minor'
              AND EXISTS (SELECT 1 FROM room_report_groups g WHERE g.id = ?7 AND g.closed_at IS NULL)
          `).bind(anchorSeq, reason, note, operationId, input.now, replaceReportId, openGroup.id, input.reporterId),
          auditStmtIfChanged(db, {
            id: auditId,
            subjectKind: "room_report",
            subjectId: openGroup.id,
            actorMemberId: input.reporterId,
            actorKind: "human",
            action: "evidence_replaced",
            before: { reportId: replaceReportId },
            after: { reportId: replaceReportId, reason },
            operationId,
            now: input.now,
          }),
          db.prepare(`
            UPDATE room_report_evidence
            SET messages_json = ?1, created_at = ?2, expires_at = ?3, purged_at = NULL
            WHERE report_id = ?4 AND ${MINE}
          `).bind(messagesJson, input.now, expiresAt, replaceReportId, auditId),
          db.prepare(`
            UPDATE room_report_groups SET revision = revision + 1
            WHERE id = ?1 AND closed_at IS NULL AND ${MINE}
          `).bind(openGroup.id, auditId),
        ]);
      } catch (err) {
        if (/UNIQUE constraint/.test(String(err))) {
          const racedOp = await findPriorOp(db, input.reporterId, operationId);
          if (racedOp) return replayResultOrConflict(racedOp, expectedOp);
          throw new HttpError(409, "room_report_operation_conflict");
        }
        throw err;
      }

      if (!batchRes[0]?.meta.changes) {
        throw new HttpError(409, "room_report_closed");
      }
      await bumpOp(db, "room_reports", "replace", "success").catch(() => undefined);
      return {
        id: replaceReportId,
        groupId: openGroup.id,
        reason,
        createdAt: input.now,
        status: "received",
        appended: true,
        replaced: true,
      };
    }

    // 4. Normal-category rate limits & per-target 3-snippet cap (urgent 'minor' ALWAYS accepted).
    if (!isUrgent) {
      if (!isAppend) {
        const dailyLimit = await readRoomReportDailyLimit(db);
        // Count DISTINCT groups so follow-up snippets on an open case never consume daily new-case quota!
        const dailyCount = await db.prepare(`
          SELECT COUNT(DISTINCT group_id) AS n FROM room_reports
          WHERE reporter_member_id = ? AND reason <> 'minor' AND created_at > ?
        `).bind(input.reporterId, input.now - DAY).first<{ n: number }>();
        if ((dailyCount?.n ?? 0) >= dailyLimit) {
          await bumpOp(db, "room_reports", "submit", "rate_limited").catch(() => undefined);
          throw new HttpError(429, "room_report_rate_limited");
        }
        const shortBucket = Math.floor(input.now / ROOM_REPORT_SHORT_WINDOW_MS);
        const shortOk = await useGameRateLimit(db, "room_report_10m", input.reporterId, shortBucket, ROOM_REPORT_SHORT_WINDOW_LIMIT);
        if (!shortOk) {
          await bumpOp(db, "room_reports", "submit", "rate_limited").catch(() => undefined);
          throw new HttpError(429, "room_report_rate_limited");
        }
      } else if (normalPrior.length >= MAX_FOLLOWUP_SNIPPETS_PER_TARGET) {
        throw new HttpError(409, "room_report_snippet_limit");
      }
    }

    // 5. Priority & SLA computation (3-tier: 0=normal 72h, 1=low-trust urgent 24h, 2=normal urgent 12h).
    let priority = 0;
    let dueAt = input.now + NORMAL_SLA_MS;
    if (isUrgent) {
      const lowTrust = await isLowTrustReporter(db, input.reporterId, input.now);
      priority = lowTrust ? 1 : 2;
      dueAt = input.now + (lowTrust ? LOW_TRUST_URGENT_SLA_MS : URGENT_SLA_MS);
    }

    const fallbackGroupId = crypto.randomUUID();
    const reportId = crypto.randomUUID();
    const auditId = crypto.randomUUID();
    const reporterCode = await reporterCodeOf(input.reporterId);

    // Always include INSERT OR IGNORE into room_report_groups so concurrent first-group races
    // AND mid-flight group closure both resolve cleanly to a valid open group in one atomic batch.
    const resolvedGroupSql = "(SELECT id FROM room_report_groups WHERE room_code = ?2 AND target_member_id = ?3 AND closed_at IS NULL)";
    const writes: D1PreparedStatement[] = [
      db.prepare(`
        INSERT OR IGNORE INTO room_report_groups (
          id, room_code, target_member_id, card_id, card_version, restricted, room_ended_at,
          created_at, due_at, priority, count, revision
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, 0)
      `).bind(
        fallbackGroupId,
        roomCode,
        evidence.targetAccountKey,
        evidence.cardId,
        evidence.cardVersion.slice(0, 128),
        evidence.restricted ? 1 : 0,
        evidence.roomEndedAt,
        input.now,
        dueAt,
        priority,
      ),
      db.prepare(`
        INSERT INTO room_reports (
          id, group_id, room_code, reporter_member_id, reporter_code,
          target_member_id, target_room_member_id, anchor_seq, reason, note,
          operation_id, created_at, due_at
        ) VALUES (
          ?1, ${resolvedGroupSql}, ?2, ?4, ?5,
          ?3, ?6, ?7, ?8, ?9,
          ?10, ?11, ?12
        )
      `).bind(
        reportId,
        roomCode,
        evidence.targetAccountKey,
        input.reporterId,
        reporterCode,
        targetRoomMemberId,
        anchorSeq,
        reason,
        note,
        operationId,
        input.now,
        dueAt,
      ),
      db.prepare(`
        INSERT INTO room_report_evidence (report_id, group_id, messages_json, created_at, expires_at)
        VALUES (?1, ${resolvedGroupSql}, ?4, ?5, ?6)
      `).bind(reportId, roomCode, evidence.targetAccountKey, messagesJson, input.now, expiresAt),
      db.prepare(`
        UPDATE room_report_groups
        SET count = count + 1,
            revision = revision + 1,
            priority = MAX(priority, ?3),
            due_at = MIN(due_at, ?4),
            room_ended_at = COALESCE(room_ended_at, ?5)
        WHERE room_code = ?1 AND target_member_id = ?2 AND closed_at IS NULL
      `).bind(roomCode, evidence.targetAccountKey, priority, dueAt, evidence.roomEndedAt),
      // Resolve authoritative group_id in SQL so concurrent group-creation losers still audit the winning group!
      db.prepare(`
        INSERT INTO audit_log ${auditColumns}
        SELECT ?1, 'room_report', g.id, ?4, 'human', ?5, '', '{}', ?6, ?7, ?8
        FROM room_report_groups g
        WHERE g.room_code = ?2 AND g.target_member_id = ?3 AND g.closed_at IS NULL
      `).bind(
        auditId,
        roomCode,
        evidence.targetAccountKey,
        input.reporterId,
        isAppend ? "evidence_appended" : "received",
        JSON.stringify({ reportId, reason, priority }),
        operationId,
        input.now,
      ),
    ];

    // Never send real production Discord alerts for QA test-account reports!
    if (isUrgent && reporterClass === "normal" && targetClass === "normal") {
      writes.push(
        db.prepare(`
          INSERT OR IGNORE INTO room_report_alerts (group_id, next_at)
          SELECT id, ?3 FROM room_report_groups WHERE room_code = ?1 AND target_member_id = ?2 AND closed_at IS NULL
        `).bind(roomCode, evidence.targetAccountKey, input.now),
      );
    }

    try {
      await db.batch(writes);
    } catch (err) {
      if (/UNIQUE constraint/.test(String(err))) {
        const racedOp = await findPriorOp(db, input.reporterId, operationId);
        if (racedOp) return replayResultOrConflict(racedOp, expectedOp);
        if (isUrgent && anchorSeq !== null) {
          const racedSeq = await db.prepare(`
            SELECT r.id, r.group_id, r.reason, r.created_at
            FROM room_reports r
            JOIN room_report_groups g ON g.id = r.group_id AND g.closed_at IS NULL
            WHERE r.room_code = ? AND r.target_member_id = ? AND r.reporter_member_id = ?
              AND r.reason = 'minor' AND r.anchor_seq = ?
          `).bind(roomCode, evidence.targetAccountKey, input.reporterId, anchorSeq).first<{
            id: string;
            group_id: string;
            reason: RoomReportReason;
            created_at: number;
          }>();
          if (racedSeq) {
            await bumpOp(db, "room_reports", "dedup", "success").catch(() => undefined);
            return {
              id: racedSeq.id,
              groupId: racedSeq.group_id,
              reason: racedSeq.reason,
              createdAt: racedSeq.created_at,
              status: "received",
              appended: false,
              deduplicated: true,
            };
          }
        }
        throw new HttpError(409, "room_report_operation_conflict");
      }
      throw err;
    }

    const saved = await db.prepare("SELECT group_id FROM room_reports WHERE id = ?").bind(reportId).first<{ group_id: string }>();
    const finalGroupId = saved?.group_id ?? fallbackGroupId;

    await bumpOp(db, "room_reports", isAppend ? "append" : "submit", "success").catch(() => undefined);

    return {
      id: reportId,
      groupId: finalGroupId,
      reason,
      createdAt: input.now,
      status: "received",
      appended: isAppend,
    };
  } finally {
    await releaseLock();
  }
}

/** Lists a member's own submitted room reports (receipt status only, never exposes evidence or others' details). */
export async function myRoomReports(
  db: D1Database,
  reporterId: string,
  opts: { offset?: number; limit?: number } = {},
): Promise<{ items: MyRoomReportItem[]; hasNext: boolean }> {
  const offset = Math.max(0, Math.min(30_000, Math.floor(opts.offset ?? 0)));
  const pageSize = Math.max(1, Math.min(PAGE_MAX, Math.floor(opts.limit ?? PAGE_DEFAULT)));
  const { results } = await db.prepare(`
    SELECT r.id, r.group_id, r.reason, r.created_at, g.closed_at, g.result
    FROM room_reports r
    JOIN room_report_groups g ON g.id = r.group_id
    WHERE r.reporter_member_id = ?
    ORDER BY r.created_at DESC, r.id ASC
    LIMIT ? OFFSET ?
  `).bind(reporterId, pageSize + 1, offset).all<{
    id: string;
    group_id: string;
    reason: RoomReportReason;
    created_at: number;
    closed_at: number | null;
    result: "upheld" | "dismissed" | null;
  }>();
  return {
    items: results.slice(0, pageSize).map((r) => ({
      id: r.id,
      groupId: r.group_id,
      reason: r.reason,
      createdAt: r.created_at,
      closedAt: r.closed_at,
      result: r.result,
    })),
    hasNext: results.length > pageSize,
  };
}

/**
 * Coalesced Discord alert delivery for urgent (`minor`) room report groups.
 * Strictly sanitized: sends ONLY report group ID and category — NEVER message text, nicknames, or room code!
 * Defense-in-depth: filters to `account_class = 'normal'` targets so QA test reports never alert production.
 */
export async function deliverRoomReportAlerts(
  db: D1Database,
  webhook: string | undefined,
  now: number,
  send: (url: string, init: RequestInit) => Promise<Response> = fetch,
  site = "https://sukisuki.ai",
): Promise<number> {
  if (!webhook) return 0;
  if (!/^https:\/\/discord\.com\/api\/webhooks\/\d+\/[\w-]+$/.test(webhook)) {
    throw new Error("Invalid room report webhook configuration");
  }
  const due = await db.prepare(`
    SELECT a.group_id FROM room_report_alerts a
    JOIN room_report_groups g ON g.id = a.group_id
    JOIN members m ON m.id = g.target_member_id AND m.account_class = 'normal'
    WHERE a.sent_at IS NULL AND a.next_at <= ? AND g.closed_at IS NULL
    ORDER BY a.next_at ASC LIMIT 5
  `).bind(now).all<{ group_id: string }>();

  let delivered = 0;
  for (const item of due.results) {
    const lease = await db.prepare(`
      UPDATE room_report_alerts SET next_at = ?
      WHERE group_id = ? AND sent_at IS NULL AND next_at <= ?
    `).bind(now + ALERT_RETRY_MS, item.group_id, now).run();
    if (!lease.meta.changes) continue;

    const destination = new URL("/review/room-reports", site);
    destination.search = new URLSearchParams({ group: item.group_id }).toString();

    const response = await send(webhook, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: `聯機房間緊急檢舉需優先處理\n類別：minor\n單號：${item.group_id}\n<${destination.href}>`,
        allowed_mentions: { parse: [] },
      }),
    }).catch(() => null);

    if (response?.ok) {
      await db.prepare(`
        UPDATE room_report_alerts SET sent_at = ?
        WHERE group_id = ? AND next_at = ? AND sent_at IS NULL
      `).bind(now, item.group_id, now + ALERT_RETRY_MS).run();
      await bumpOp(db, "room_reports", "alert", "success").catch(() => undefined);
      delivered += 1;
    } else {
      await bumpOp(db, "room_reports", "alert", "error").catch(() => undefined);
    }
  }
  return delivered;
}

/**
 * Scheduled retention cleanup:
 * 1. Purges `messages_json` from expired `room_report_evidence` rows (`purged_at IS NULL AND expires_at <= now`)
 *    and appends `evidence_purged` via `auditStmtIfChanged` so concurrent cron overlaps never double-audit or overcount.
 * 2. Deletes expired `member_recent_rooms` rows (`report_until IS NOT NULL AND report_until <= now`).
 */
export async function purgeExpiredRoomReportData(
  db: D1Database,
  now: number,
  batchSize = 50,
): Promise<{ evidencePurged: number; recentRoomsDeleted: number }> {
  const bounded = Math.max(1, Math.min(200, Math.floor(batchSize)));
  const due = await db.prepare(`
    SELECT report_id, group_id FROM room_report_evidence
    WHERE purged_at IS NULL AND expires_at <= ?
    ORDER BY expires_at ASC LIMIT ?
  `).bind(now, bounded).all<{ report_id: string; group_id: string }>();

  let evidencePurged = 0;
  if (due.results.length > 0) {
    const writes: D1PreparedStatement[] = [];
    for (const row of due.results) {
      writes.push(
        db.prepare("UPDATE room_report_evidence SET messages_json = NULL, purged_at = ? WHERE report_id = ? AND purged_at IS NULL")
          .bind(now, row.report_id),
        auditStmtIfChanged(db, {
          subjectKind: "room_report",
          subjectId: row.group_id,
          actorMemberId: null,
          actorKind: "system",
          action: "evidence_purged",
          after: { reportId: row.report_id, reason: "expired" },
          operationId: `purge:${row.report_id}`,
          now,
        }),
      );
    }
    const results = await db.batch(writes);
    for (let i = 0; i < due.results.length; i++) {
      evidencePurged += results[i * 2]?.meta.changes ?? 0;
    }
    if (evidencePurged > 0) {
      await bumpOp(db, "room_reports", "purge", "success", evidencePurged).catch(() => undefined);
    }
  }

  const recentRes = await db.prepare(`
    DELETE FROM member_recent_rooms
    WHERE report_until IS NOT NULL AND report_until <= ?
  `).bind(now).run();

  return {
    evidencePurged,
    recentRoomsDeleted: recentRes.meta.changes ?? 0,
  };
}
