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
 * - `fromAi === true` / `from === null` lines are PRESERVED as context tagged `speakerRole: "ai", fromAi: true`
 *   so human reviewers see full conversation continuity, while AI messages can NEVER be targeted or blamed on a human.
 * - Normal follow-up evidence appends to the same open group (<= 3 normal snippets per reporter per target,
 *   does not consume daily new-case quota, supports `replaceReportId` for normal snippets only).
 * - Urgent (`minor`) reports & follow-ups are ALWAYS accepted (bypass daily, 10m, and 3-snippet caps),
 *   deduplicated atomically by BOTH `anchorSeq` AND SHA-256 `evidence_hash` (so missing `anchorSeq` still deduplicates),
 *   and protected against DB flooding via a per-reporter-per-group full-snapshot cap (compact 4KB summary + flood metric/audit).
 * - Scheduled purge NEVER silently wipes unclosed cases' evidence; it alerts when unclosed evidence approaches expiry,
 *   purges closed expired cases automatically, and only purges unclosed cases if an explicit `roomReportEvidenceMaxDays`
 *   hard ceiling is configured in `community_settings`.
 * - `member_recent_rooms` ALWAYS stores a concrete fallback `report_until` (<= room 24h max lifetime + retention)
 *   so rows expire cleanly even if a room-end notification is never received.
 */

export const ROOM_REPORT_REASONS = ["spam", "abuse", "sexual", "privacy", "other", "minor"] as const;
export type RoomReportReason = (typeof ROOM_REPORT_REASONS)[number];

export const DEFAULT_ROOM_REPORT_DAILY_LIMIT = 10;
export const MAX_ROOM_REPORT_DAILY_LIMIT = 100;
export const ROOM_REPORT_DAILY_LIMIT_SETTING_KEY = "roomReportDailyLimit";
export const ROOM_REPORT_EVIDENCE_LIMIT_SETTING_KEY = "roomReportEvidenceLimit";
/** Optional hard ceiling (in days) for purging unclosed case evidence; unset = never auto-purge unclosed cases. */
export const ROOM_REPORT_EVIDENCE_MAX_DAYS_SETTING_KEY = "roomReportEvidenceMaxDays";
export const ROOM_REPORT_SHORT_WINDOW_MS = 10 * 60_000;
export const ROOM_REPORT_SHORT_WINDOW_LIMIT = 3;
export const ROOM_REPORT_REPLACE_WINDOW_LIMIT = 6;
export const MAX_FOLLOWUP_SNIPPETS_PER_TARGET = 3;
/** Default max distinct urgent evidence snapshots stored per reporter per open group (configurable 1..20). */
export const MAX_URGENT_FULL_SNIPPETS_PER_GROUP = 8;
export const COMPACT_URGENT_EVIDENCE_BYTES = 4_096;
export const MAX_EVIDENCE_MESSAGES = 30;
export const MAX_EVIDENCE_BYTES = 65_536;
export const MAX_EVIDENCE_TEXT_CHARS = 2_000;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const URGENT_SLA_MS = 12 * HOUR;
const LOW_TRUST_URGENT_SLA_MS = 24 * HOUR;
const NORMAL_SLA_MS = 72 * HOUR;
/** Rooms have a hard 24h max lifetime (D-20261225-11 Rule 11); post-end retention is 24h (locked by owner 2026-12-25). */
export const ROOM_MAX_LIFETIME_MS = 24 * HOUR;
export const DEFAULT_ROOM_RETENTION_MS = 24 * HOUR;
/** Default evidence expiry timestamp; for UNCLOSED cases this triggers an overdue alert (NEVER silent purge). */
export const DEFAULT_EVIDENCE_ORPHAN_EXPIRY_MS = 30 * DAY;
const EXPIRING_OPEN_ALERT_LEAD_MS = 48 * HOUR;
const LOW_TRUST_WINDOW_MS = 30 * DAY;
const LOW_TRUST_ABUSIVE_THRESHOLD = 3;
const ALERT_RETRY_MS = 10 * 60_000;
const PAGE_DEFAULT = 30;
const PAGE_MAX = 50;

export interface RoomReportEvidenceMessage {
  seq: number;
  at: number;
  speakerRole: "target" | "reporter" | "ai" | `other_${number}`;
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
  /** Optional authoritative participant account keys from Room DO (persisted for durable reviewer recusal). */
  participantAccountKeys?: string[];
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
  overflowCounted?: boolean;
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
  reportUntil: number;
}

export function isRoomReportReason(v: unknown): v is RoomReportReason {
  return typeof v === "string" && (ROOM_REPORT_REASONS as readonly string[]).includes(v);
}

async function readPositiveIntSetting(db: D1Database, key: string, min: number, max: number): Promise<number | null> {
  const row = await db.prepare("SELECT value FROM community_settings WHERE key = ?").bind(key).first<{ value: string }>();
  if (!row) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    return null;
  }
  if (typeof parsed !== "number" || !Number.isInteger(parsed) || parsed < min) return null;
  return Math.min(max, parsed);
}

export async function readRoomReportDailyLimit(db: D1Database): Promise<number> {
  return (await readPositiveIntSetting(db, ROOM_REPORT_DAILY_LIMIT_SETTING_KEY, 1, MAX_ROOM_REPORT_DAILY_LIMIT)) ?? DEFAULT_ROOM_REPORT_DAILY_LIMIT;
}

export async function readRoomReportEvidenceLimit(db: D1Database): Promise<number> {
  return (await readPositiveIntSetting(db, ROOM_REPORT_EVIDENCE_LIMIT_SETTING_KEY, 1, 20)) ?? MAX_URGENT_FULL_SNIPPETS_PER_GROUP;
}

export async function readRoomReportEvidenceMaxDays(db: D1Database): Promise<number | null> {
  return readPositiveIntSetting(db, ROOM_REPORT_EVIDENCE_MAX_DAYS_SETTING_KEY, 7, 3650);
}

async function sha256Hex(text: string, bytesLen = 32): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes).slice(0, bytesLen), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function reporterCodeOf(reporterId: string): Promise<string> {
  return sha256Hex("room-report-code:" + reporterId, 8);
}

/**
 * Sanitizes and bounds extracted evidence messages:
 * - PRESERVES AI-generated (`fromAi: true`) lines as read-only context tagged `speakerRole: "ai", fromAi: true`
 *   so reviewers keep full conversation continuity without ever attributing AI lines to a human target.
 * - Preserves only anonymized `speakerRole` (`target|reporter|ai|other_N`), `seq`, `at`, `asLead`,
 *   `fromAi`, `confirmedHumanInput`, and bounded `text` (never bystander `member_id` or card `data`).
 */
type SanitizedMessage = {
  seq: number;
  at: number;
  speakerRole: string;
  asLead: boolean;
  fromAi: boolean;
  confirmedHumanInput: boolean;
  text: string;
  truncated?: boolean;
};

function buildSanitizedEvidence(
  evidence: ExtractedRoomEvidence,
  anchorSeq: number | null,
  maxBytes = MAX_EVIDENCE_BYTES,
): { payload: string; contentCanonical: string; messages: SanitizedMessage[] } {
  const clean: SanitizedMessage[] = [];

  for (const m of evidence.messages) {
    if (!m || typeof m.text !== "string" || !m.text.length) continue;
    if (!Number.isSafeInteger(m.seq) || !Number.isFinite(m.at)) continue;
    const isAi = m.fromAi === true || m.speakerRole === "ai";
    const role = isAi
      ? "ai"
      : (m.speakerRole === "target" || m.speakerRole === "reporter" || /^other_\d+$/.test(m.speakerRole)
        ? m.speakerRole
        : "other_0");
    const chars = Array.from(m.text);
    const wasTruncated = chars.length > MAX_EVIDENCE_TEXT_CHARS;
    clean.push({
      seq: m.seq,
      at: Math.trunc(m.at),
      speakerRole: role,
      asLead: isAi ? false : Boolean(m.asLead),
      fromAi: isAi,
      confirmedHumanInput: isAi ? false : Boolean(m.confirmedHumanInput),
      text: wasTruncated ? chars.slice(0, MAX_EVIDENCE_TEXT_CHARS).join("") : m.text,
      ...(wasTruncated ? { truncated: true } : {}),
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
  const buildJson = (items: SanitizedMessage[], compact = false) => JSON.stringify({
    cardId: evidence.cardId,
    cardVersion: evidence.cardVersion.slice(0, 128),
    anchorSeq,
    ...(compact ? { compactCapped: true } : {}),
    messages: items,
  });

  const isCompact = maxBytes < MAX_EVIDENCE_BYTES;
  let payload = buildJson(selected, isCompact);
  while (encoder.encode(payload).byteLength > maxBytes && selected.length > 1) {
    if (anchorSeq !== null && selected[0].seq === anchorSeq) {
      selected = selected.slice(0, -1);
    } else {
      selected = selected.slice(1);
    }
    payload = buildJson(selected, isCompact);
  }
  if (encoder.encode(payload).byteLength > maxBytes && selected.length === 1) {
    const chars = Array.from(selected[0].text);
    let hi = Math.min(chars.length, Math.max(0, Math.floor(maxBytes / 2)));
    let lo = 0;
    let bestItems: SanitizedMessage[] = [{ ...selected[0], text: "", truncated: true }];
    let best = buildJson(bestItems, isCompact);
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const nextItems: SanitizedMessage[] = [{ ...selected[0], text: chars.slice(0, mid).join(""), truncated: true }];
      const candidate = buildJson(nextItems, isCompact);
      if (encoder.encode(candidate).byteLength <= maxBytes) {
        best = candidate;
        bestItems = nextItems;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    selected = bestItems;
    payload = best;
  }
  // Content-only canonical representation (excludes anchorSeq/cardVersion) for dedup hashing!
  const contentCanonical = JSON.stringify(selected);
  return { payload, contentCanonical, messages: selected };
}

export function sanitizeEvidencePayload(
  evidence: ExtractedRoomEvidence,
  anchorSeq: number | null,
  maxBytes = MAX_EVIDENCE_BYTES,
): string {
  return buildSanitizedEvidence(evidence, anchorSeq, maxBytes).payload;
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

/**
 * Records or updates a member's room participation for off-room reporting (`GET /v1/me/recent-rooms`).
 * ALWAYS sets a concrete `report_until` fallback (`now + 24h max room lifetime + retentionMs`, default 48h)
 * so rows never linger indefinitely if a room-end notification is lost; when `endedAt` / explicit `reportUntil`
 * arrives, `report_until` tightens to the actual post-end deadline.
 */
export async function recordMemberRoomParticipation(
  db: D1Database,
  input: {
    memberId: string;
    roomCode: string;
    cardId?: number | null;
    cardName?: string;
    now: number;
    endedAt?: number | null;
    retentionMs?: number;
    reportUntil?: number | null;
  },
): Promise<void> {
  const code = normalizeRoomCode(input.roomCode);
  if (!code) throw new HttpError(400, "invalid_arguments");
  const retentionMs = typeof input.retentionMs === "number" && Number.isFinite(input.retentionMs) && input.retentionMs > 0
    ? Math.min(7 * DAY, Math.round(input.retentionMs))
    : DEFAULT_ROOM_RETENTION_MS;
  const effectiveReportUntil = input.reportUntil !== undefined && input.reportUntil !== null
    ? input.reportUntil
    : (input.endedAt !== undefined && input.endedAt !== null
      ? input.endedAt + retentionMs
      : input.now + ROOM_MAX_LIFETIME_MS + retentionMs);

  // Record participation AND immediately sync into any already-open report groups in this room so
  // late-joining reviewers stay durably recused even after member_recent_rooms expires (Blocker 6).
  await db.batch([
    db.prepare(`
      INSERT INTO member_recent_rooms (member_id, room_code, card_id, card_name, joined_at, ended_at, report_until)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
      ON CONFLICT(member_id, room_code) DO UPDATE SET
        card_id = COALESCE(excluded.card_id, member_recent_rooms.card_id),
        card_name = CASE WHEN excluded.card_name <> '' THEN excluded.card_name ELSE member_recent_rooms.card_name END,
        ended_at = COALESCE(excluded.ended_at, member_recent_rooms.ended_at),
        report_until = CASE
          WHEN excluded.ended_at IS NOT NULL THEN excluded.report_until
          ELSE MIN(COALESCE(member_recent_rooms.report_until, excluded.report_until), excluded.report_until)
        END
    `).bind(
      input.memberId,
      code,
      input.cardId ?? null,
      (input.cardName ?? "").slice(0, 120),
      input.now,
      input.endedAt ?? null,
      effectiveReportUntil,
    ),
    db.prepare(`
      INSERT OR IGNORE INTO room_report_group_participants (group_id, member_id)
      SELECT g.id, ?1 FROM room_report_groups g
      WHERE g.room_code = ?2 AND g.closed_at IS NULL
    `).bind(input.memberId, code),
  ]);
}

/** Lists rooms this member participated in that are still within their report retention window. */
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
    WHERE member_id = ? AND report_until > ?
    ORDER BY joined_at DESC, room_code ASC
    LIMIT ?
  `).bind(memberId, now, bounded).all<{
    room_code: string;
    card_id: number | null;
    card_name: string;
    joined_at: number;
    ended_at: number | null;
    report_until: number;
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
      throw new HttpError(400, "invalid_arguments");
    }
  }

  // 1. Operation-id idempotency check (replays return 200 without hitting DO or rate limits).
  const expectedOp = { roomCode, targetRoomMemberId, reason, note, anchorSeq, replaceReportId };
  const priorOp = await findPriorOp(db, input.reporterId, operationId);
  if (priorOp) return replayResultOrConflict(priorOp, expectedOp);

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
    // Unify ROOM_NOT_FOUND / NOT_PARTICIPANT / TARGET_NOT_FOUND / RETENTION_EXPIRED into 404 (no room-existence oracle!).
    throw new HttpError(404, "room_report_unavailable");
  }

  const { evidence, lockId } = extracted;
  // Lock release discipline (Blocker 5): ONLY release the DO retention lock once D1 persistence
  // succeeded (or a deterministic 4xx client error rejected the request). On transient 5xx DB
  // failure, keep the DO lock intact so its TTL protects the evidence while ops sees the error!
  let shouldReleaseLock = false;
  const releaseLock = async () => {
    if (shouldReleaseLock && lockId && input.roomBridge?.releaseEvidenceLock) {
      await input.roomBridge.releaseEvidenceLock(roomCode, lockId).catch(() => undefined);
    }
  };

  try {
    if (evidence.targetAccountKey === input.reporterId) {
      shouldReleaseLock = true;
      throw new HttpError(400, "cannot_report_self");
    }

    // Sanitize messages first -> reject empty snippets AND validate anchorSeq belongs to target!
    const sanitized = buildSanitizedEvidence(evidence, anchorSeq, MAX_EVIDENCE_BYTES);
    if (sanitized.messages.length === 0) {
      shouldReleaseLock = true;
      throw new HttpError(400, "room_report_empty_evidence");
    }
    if (anchorSeq !== null) {
      const anchored = sanitized.messages.find((m) => m.seq === anchorSeq);
      if (!anchored) {
        shouldReleaseLock = true;
        throw new HttpError(400, "room_report_invalid_anchor");
      }
      if (anchored.fromAi || anchored.speakerRole === "ai") {
        shouldReleaseLock = true;
        throw new HttpError(400, "room_report_ai_message");
      }
      if (anchored.speakerRole !== "target") {
        shouldReleaseLock = true;
        throw new HttpError(400, "room_report_invalid_anchor");
      }
    }

    const participantKeys = Array.from(new Set([
      input.reporterId,
      evidence.targetAccountKey,
      ...(Array.isArray(evidence.participantAccountKeys)
        ? evidence.participantAccountKeys.filter((k): k is string => typeof k === "string" && k.length > 0).slice(0, 64)
        : []),
    ]));

    const [reporterClass, targetClass] = await Promise.all([
      memberClassOf(db, input.reporterId),
      memberClassOf(db, evidence.targetAccountKey),
    ]);
    if (!reporterClass || !targetClass || (reporterClass === "normal" && targetClass === "test")) {
      shouldReleaseLock = true;
      throw new HttpError(404, "room_report_unavailable");
    }
    if (reporterClass === "test" && targetClass === "normal") {
      shouldReleaseLock = true;
      throw new HttpError(403, "test_account_operation_not_allowed");
    }

    const isUrgent = reason === "minor";
    // Content-only hash over sanitized messages (ignores anchorSeq/cardVersion so bogus anchor rotation always deduplicates!).
    const evidenceHash = await sha256Hex(sanitized.contentCanonical, 16);
    const messagesJson = sanitized.payload;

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

    // Blocker 9: if the exact same `(room_code, target_member_id, evidence_hash)` was ALREADY reviewed & closed,
    // do NOT open a new group and do NOT re-alert Discord! Only genuinely new content opens a new case.
    if (!openGroup && replaceReportId === null) {
      const priorClosed = await db.prepare(`
        SELECT id, group_id, reason, created_at
        FROM room_reports
        WHERE room_code = ? AND target_member_id = ? AND evidence_hash = ? AND closed_at IS NOT NULL
        LIMIT 1
      `).bind(roomCode, evidence.targetAccountKey, evidenceHash).first<{
        id: string;
        group_id: string;
        reason: RoomReportReason;
        created_at: number;
      }>();
      if (priorClosed) {
        shouldReleaseLock = true;
        await bumpOp(db, "room_reports", "dedup", "success").catch(() => undefined);
        return {
          id: priorClosed.id,
          groupId: priorClosed.group_id,
          reason: priorClosed.reason,
          createdAt: priorClosed.created_at,
          status: "received",
          appended: false,
          deduplicated: true,
        };
      }
    }

    const myPriorInGroup = openGroup
      ? (await db.prepare(`
          SELECT id, anchor_seq, evidence_hash, reason, created_at
          FROM room_reports
          WHERE group_id = ? AND reporter_member_id = ?
          ORDER BY created_at ASC
        `).bind(openGroup.id, input.reporterId).all<{
          id: string;
          anchor_seq: number | null;
          evidence_hash: string | null;
          reason: RoomReportReason;
          created_at: number;
        }>()).results
      : [];

    const urgentPrior = myPriorInGroup.filter((r) => r.reason === "minor");
    const normalPrior = myPriorInGroup.filter((r) => r.reason !== "minor");

    // Blocker 1: content-only dedup on urgent reports inside an open group.
    if (isUrgent && openGroup) {
      const sameUrgent = urgentPrior.find((r) => r.evidence_hash !== null && r.evidence_hash === evidenceHash);
      if (sameUrgent) {
        shouldReleaseLock = true;
        await bumpOp(db, "room_reports", "dedup", "success").catch(() => undefined);
        return {
          id: sameUrgent.id,
          groupId: openGroup.id,
          reason: sameUrgent.reason,
          createdAt: sameUrgent.created_at,
          status: "received",
          appended: false,
          deduplicated: true,
        };
      }

      // Per-reporter-per-group urgent DB flood guard: once distinct urgent snapshots reach configured
      // `roomReportEvidenceLimit` (default 8), NEVER reject — just increment `extra_urgent_count`
      // on the group without creating unbounded report/evidence/audit rows!
      const evidenceLimit = await readRoomReportEvidenceLimit(db);
      if (urgentPrior.length >= evidenceLimit) {
        await db.prepare(`
          UPDATE room_report_groups
          SET extra_urgent_count = extra_urgent_count + 1
          WHERE id = ? AND closed_at IS NULL
        `).bind(openGroup.id).run();
        shouldReleaseLock = true;
        await bumpOp(db, "room_reports", "urgent_cap", "alerted").catch(() => undefined);
        const latestUrgent = urgentPrior[urgentPrior.length - 1];
        return {
          id: latestUrgent.id,
          groupId: openGroup.id,
          reason: "minor",
          createdAt: input.now,
          status: "received",
          appended: false,
          overflowCounted: true,
        };
      }
    }

    const isAppend = myPriorInGroup.length > 0;
    const isNormalFollowup = normalPrior.length > 0;
    const expiresAt = input.now + DEFAULT_EVIDENCE_ORPHAN_EXPIRY_MS;

    // 3. Explicit replacement path (normal snippets only; NEVER overwrites urgent 'minor' reports!).
    if (replaceReportId !== null) {
      if (!openGroup) {
        shouldReleaseLock = true;
        throw new HttpError(404, "room_report_not_found");
      }
      const targetToReplace = normalPrior.find((r) => r.id === replaceReportId);
      if (!targetToReplace) {
        shouldReleaseLock = true;
        throw new HttpError(404, "room_report_not_found");
      }

      const replaceBucket = Math.floor(input.now / ROOM_REPORT_SHORT_WINDOW_MS);
      const replaceOk = await useGameRateLimit(
        db,
        "room_report_replace_10m",
        input.reporterId,
        replaceBucket,
        ROOM_REPORT_REPLACE_WINDOW_LIMIT,
      );
      if (!replaceOk) {
        shouldReleaseLock = true;
        await bumpOp(db, "room_reports", "replace", "rate_limited").catch(() => undefined);
        throw new HttpError(429, "room_report_rate_limited");
      }

      const auditId = crypto.randomUUID();
      const MINE = "EXISTS (SELECT 1 FROM audit_log WHERE id = ?)";
      let batchRes: D1Result[];
      try {
        batchRes = await db.batch([
          db.prepare(`
            UPDATE room_reports
            SET anchor_seq = ?1, evidence_hash = ?2, reason = ?3, note = ?4, operation_id = ?5, created_at = ?6
            WHERE id = ?7 AND group_id = ?8 AND reporter_member_id = ?9
              AND closed_at IS NULL AND reason <> 'minor'
              AND EXISTS (SELECT 1 FROM room_report_groups g WHERE g.id = ?8 AND g.closed_at IS NULL)
          `).bind(anchorSeq, evidenceHash, reason, note, operationId, input.now, replaceReportId, openGroup.id, input.reporterId),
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
            UPDATE room_report_groups SET revision = revision + 1, restricted = MAX(restricted, ?2)
            WHERE id = ?1 AND closed_at IS NULL AND ${MINE}
          `).bind(openGroup.id, evidence.restricted ? 1 : 0, auditId),
          db.prepare(`
            INSERT OR IGNORE INTO room_report_group_participants (group_id, member_id)
            SELECT ?1, mr.member_id FROM member_recent_rooms mr WHERE mr.room_code = ?2 AND ${MINE}
          `).bind(openGroup.id, roomCode, auditId),
          db.prepare(`
            INSERT OR IGNORE INTO room_report_group_participants (group_id, member_id)
            SELECT ?1, j.value FROM json_each(?2) j WHERE ${MINE}
          `).bind(openGroup.id, JSON.stringify(participantKeys), auditId),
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
        shouldReleaseLock = true;
        throw new HttpError(409, "room_report_closed");
      }
      shouldReleaseLock = true;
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
    // Uses `isNormalFollowup` (normalPrior.length > 0), NOT `isAppend`, so submitting an urgent 'minor'
    // report first CANNOT bypass daily or 10-minute normal limits!
    if (!isUrgent) {
      if (!isNormalFollowup) {
        const dailyLimit = await readRoomReportDailyLimit(db);
        const dailyCount = await db.prepare(`
          SELECT COUNT(DISTINCT group_id) AS n FROM room_reports
          WHERE reporter_member_id = ? AND reason <> 'minor' AND created_at > ?
        `).bind(input.reporterId, input.now - DAY).first<{ n: number }>();
        if ((dailyCount?.n ?? 0) >= dailyLimit) {
          shouldReleaseLock = true;
          await bumpOp(db, "room_reports", "submit", "rate_limited").catch(() => undefined);
          throw new HttpError(429, "room_report_rate_limited");
        }
        const shortBucket = Math.floor(input.now / ROOM_REPORT_SHORT_WINDOW_MS);
        const shortOk = await useGameRateLimit(db, "room_report_10m", input.reporterId, shortBucket, ROOM_REPORT_SHORT_WINDOW_LIMIT);
        if (!shortOk) {
          shouldReleaseLock = true;
          await bumpOp(db, "room_reports", "submit", "rate_limited").catch(() => undefined);
          throw new HttpError(429, "room_report_rate_limited");
        }
      } else if (normalPrior.length >= MAX_FOLLOWUP_SNIPPETS_PER_TARGET) {
        shouldReleaseLock = true;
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

    const resolvedGroupSql = "(SELECT id FROM room_report_groups WHERE room_code = ?2 AND target_member_id = ?3 AND closed_at IS NULL)";
    const writes: D1PreparedStatement[] = [
      db.prepare(`
        INSERT OR IGNORE INTO room_report_groups (
          id, room_code, target_member_id, target_account_class, card_id, card_version, restricted, room_ended_at,
          created_at, due_at, priority, count, revision
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 0, 0)
      `).bind(
        fallbackGroupId,
        roomCode,
        evidence.targetAccountKey,
        targetClass,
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
          target_member_id, target_room_member_id, anchor_seq, evidence_hash, reason, note,
          operation_id, created_at, due_at
        ) VALUES (
          ?1, ${resolvedGroupSql}, ?2, ?4, ?5,
          ?3, ?6, ?7, ?8, ?9, ?10,
          ?11, ?12, ?13
        )
      `).bind(
        reportId,
        roomCode,
        evidence.targetAccountKey,
        input.reporterId,
        reporterCode,
        targetRoomMemberId,
        anchorSeq,
        evidenceHash,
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
            room_ended_at = COALESCE(room_ended_at, ?5),
            restricted = MAX(restricted, ?6)
        WHERE room_code = ?1 AND target_member_id = ?2 AND closed_at IS NULL
      `).bind(roomCode, evidence.targetAccountKey, priority, dueAt, evidence.roomEndedAt, evidence.restricted ? 1 : 0),
      db.prepare(`
        INSERT OR IGNORE INTO room_report_group_participants (group_id, member_id)
        SELECT g.id, mr.member_id
        FROM room_report_groups g
        JOIN member_recent_rooms mr ON mr.room_code = g.room_code
        WHERE g.room_code = ?1 AND g.target_member_id = ?2 AND g.closed_at IS NULL
      `).bind(roomCode, evidence.targetAccountKey),
      db.prepare(`
        INSERT OR IGNORE INTO room_report_group_participants (group_id, member_id)
        SELECT g.id, j.value
        FROM room_report_groups g
        CROSS JOIN json_each(?3) j
        WHERE g.room_code = ?1 AND g.target_member_id = ?2 AND g.closed_at IS NULL
      `).bind(roomCode, evidence.targetAccountKey, JSON.stringify(participantKeys)),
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

    if (isUrgent && reporterClass === "normal" && targetClass === "normal") {
      writes.push(
        db.prepare(`
          INSERT OR IGNORE INTO room_report_alerts (group_id, next_at)
          SELECT id, ?3 FROM room_report_groups WHERE room_code = ?1 AND target_member_id = ?2 AND closed_at IS NULL
        `).bind(roomCode, evidence.targetAccountKey, input.now),
      );
    }

    // Blocker 5: short retry (1 retry) on transient D1 errors; if persistence still fails, keep the DO
    // retention lock intact (`shouldReleaseLock = false`), record ops_metrics error, and return 503.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await db.batch(writes);
        break;
      } catch (err) {
        if (/UNIQUE constraint/.test(String(err))) {
          shouldReleaseLock = true;
          const racedOp = await findPriorOp(db, input.reporterId, operationId);
          if (racedOp) return replayResultOrConflict(racedOp, expectedOp);
          if (isUrgent) {
            const racedDup = await db.prepare(`
              SELECT r.id, r.group_id, r.reason, r.created_at
              FROM room_reports r
              JOIN room_report_groups g ON g.id = r.group_id AND g.closed_at IS NULL
              WHERE r.room_code = ? AND r.target_member_id = ? AND r.reporter_member_id = ?
                AND r.reason = 'minor' AND r.evidence_hash = ?
              LIMIT 1
            `).bind(roomCode, evidence.targetAccountKey, input.reporterId, evidenceHash).first<{
              id: string;
              group_id: string;
              reason: RoomReportReason;
              created_at: number;
            }>();
            if (racedDup) {
              await bumpOp(db, "room_reports", "dedup", "success").catch(() => undefined);
              return {
                id: racedDup.id,
                groupId: racedDup.group_id,
                reason: racedDup.reason,
                createdAt: racedDup.created_at,
                status: "received",
                appended: false,
                deduplicated: true,
              };
            }
          }
          throw new HttpError(409, "room_report_operation_conflict");
        }
        if (attempt === 0) {
          const maybeCommitted = await findPriorOp(db, input.reporterId, operationId).catch(() => null);
          if (maybeCommitted) {
            shouldReleaseLock = true;
            return replayResultOrConflict(maybeCommitted, expectedOp);
          }
          continue;
        }
        // Persistence failed after retry: keep DO lock intact (`shouldReleaseLock = false`)!
        console.error("room_report_storage_failed");
        await bumpOp(db, "room_reports", "submit", "error").catch(() => undefined);
        throw new HttpError(503, "room_report_storage_failed");
      }
    }

    shouldReleaseLock = true;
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
 * Scheduled retention cleanup & self-healing purge retry:
 * 1. Immediately purges any CLOSED case whose evidence is still unpurged (self-healing retry safety net
 *    for Option 1 immediate-purge-on-closure; never waits for `expires_at`).
 * 2. Purges unclosed evidence ONLY if an explicit `roomReportEvidenceMaxDays` hard ceiling is configured
 *    in `community_settings`; otherwise never silently wipes unclosed cases' evidence and instead emits
 *    `expiring_open` alerts when unclosed evidence approaches or passes `expires_at`.
 * 3. Deletes expired `member_recent_rooms` rows (`report_until <= now`).
 */
export async function purgeExpiredRoomReportData(
  db: D1Database,
  now: number,
  batchSize = 50,
): Promise<{ evidencePurged: number; expiringOpenAlerts: number; recentRoomsDeleted: number }> {
  const bounded = Math.max(1, Math.min(200, Math.floor(batchSize)));
  const maxDays = await readRoomReportEvidenceMaxDays(db);
  const hardCutoff = maxDays !== null ? now - maxDays * DAY : null;

  // 1. Self-healing retry sweep: purge any CLOSED case that still has unpurged evidence (regardless of expires_at).
  // CROSS JOIN forces SQLite to drive from the tiny partial index `room_report_groups_closed_unpurged` (0 rows when healthy, zero TEMP B-TREE).
  const dueClosed = await db.prepare(`
    SELECT e.report_id, e.group_id
    FROM room_report_groups g
    CROSS JOIN room_report_evidence e ON e.group_id = g.id
    WHERE g.closed_at IS NOT NULL AND g.evidence_purged_at IS NULL AND e.purged_at IS NULL
    ORDER BY g.closed_at ASC LIMIT ?
  `).bind(bounded).all<{
    report_id: string;
    group_id: string;
  }>();

  const dueMap = new Map<string, { report_id: string; group_id: string; reason: "closed_purge_retry" | "hard_max_retention" }>();
  for (const row of dueClosed.results) {
    dueMap.set(row.report_id, { report_id: row.report_id, group_id: row.group_id, reason: "closed_purge_retry" });
  }
  if (hardCutoff !== null && dueMap.size < bounded) {
    const dueHard = await db.prepare(`
      SELECT e.report_id, e.group_id
      FROM room_report_evidence e
      WHERE e.purged_at IS NULL AND e.created_at <= ?
      ORDER BY e.created_at ASC LIMIT ?
    `).bind(hardCutoff, bounded - dueMap.size).all<{ report_id: string; group_id: string }>();
    for (const row of dueHard.results) {
      if (!dueMap.has(row.report_id)) {
        dueMap.set(row.report_id, { report_id: row.report_id, group_id: row.group_id, reason: "hard_max_retention" });
      }
    }
  }
  const dueRows = Array.from(dueMap.values());

  let evidencePurged = 0;
  if (dueRows.length > 0) {
    const writes: D1PreparedStatement[] = [];
    const touchedGroups = new Set<string>();
    for (const row of dueRows) {
      touchedGroups.add(row.group_id);
      writes.push(
        db.prepare("UPDATE room_report_evidence SET messages_json = NULL, purged_at = ? WHERE report_id = ? AND purged_at IS NULL")
          .bind(now, row.report_id),
        auditStmtIfChanged(db, {
          subjectKind: "room_report",
          subjectId: row.group_id,
          actorMemberId: null,
          actorKind: "system",
          action: "evidence_purged",
          after: { reportId: row.report_id, reason: row.reason },
          operationId: `purge:${row.report_id}`,
          now,
        }),
      );
    }
    // Keep room_report_groups.evidence_purged_at in sync and clear any lingering closed report notes.
    for (const groupId of touchedGroups) {
      writes.push(
        db.prepare(`
          UPDATE room_reports SET note = ''
          WHERE group_id = ?1 AND closed_at IS NOT NULL AND note <> ''
        `).bind(groupId),
        db.prepare(`
          UPDATE room_report_groups
          SET evidence_purged_at = ?1
          WHERE id = ?2 AND evidence_purged_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM room_report_evidence e WHERE e.group_id = ?2 AND e.purged_at IS NULL)
        `).bind(now, groupId),
      );
    }
    const results = await db.batch(writes);
    for (let i = 0; i < dueRows.length; i++) {
      evidencePurged += results[i * 2]?.meta.changes ?? 0;
    }
    if (evidencePurged > 0) {
      await bumpOp(db, "room_reports", "purge", "success", evidencePurged).catch(() => undefined);
    }
  }

  // 2. Alert when UNCLOSED cases have evidence approaching/past expires_at (never silently wipe!).
  const expiringOpen = await db.prepare(`
    SELECT COUNT(DISTINCT e.group_id) AS n
    FROM room_report_evidence e
    JOIN room_report_groups g ON g.id = e.group_id
    WHERE e.purged_at IS NULL AND e.expires_at <= ? AND g.closed_at IS NULL
  `).bind(now + EXPIRING_OPEN_ALERT_LEAD_MS).first<{ n: number }>();
  const expiringOpenAlerts = expiringOpen?.n ?? 0;
  if (expiringOpenAlerts > 0) {
    await bumpOp(db, "room_reports", "expiring_open", "alerted", expiringOpenAlerts).catch(() => undefined);
  }

  // 3. Delete expired recent-room rows (always have concrete fallback report_until).
  const recentRes = await db.prepare(`
    DELETE FROM member_recent_rooms
    WHERE report_until IS NOT NULL AND report_until <= ?
  `).bind(now).run();

  return {
    evidencePurged,
    expiringOpenAlerts,
    recentRoomsDeleted: recentRes.meta.changes ?? 0,
  };
}
