import { auditColumns, auditStmtIfChanged } from "./audit";
import { normalizeRoomCode, normalizeRoomMemberId } from "./member-blocks";
import { operationOf } from "./moderation";
import { bumpOp } from "./ops-metrics";
import { readRoomAlertThresholds } from "./room-alerts";
import { generateRoomReportShortCode, normalizeRoomReportShortCode } from "./room-report-code";
import { HttpError, pickLocale, type Localized } from "./types";

/**
 * Multiplayer room report submission, evidence extraction/archival, off-room recent-rooms lookup,
 * and scheduled retention purge (D-20261225-17).
 *
 * Key invariants:
 * - Never auto-punishes (no auto-kick, auto-mute, or credit deduction on report).
 * - Only three reasons exist for text-only multiplayer rooms: `abuse`, `spam`, `other` (owner 2026-12-25);
 *   `other` requires a non-empty explanation note.
 * - Lock-before-ack: extracts & commits evidence into D1 BEFORE returning "received" and releasing DO lock.
 * - `fromAi === true` / `from === null` lines are PRESERVED as context tagged `speakerRole: "ai", fromAi: true`
 *   so human reviewers see full conversation continuity, while AI messages can NEVER be targeted or blamed on a human.
 * - Follow-up evidence appends to the same open group (<= 3 snippets per reporter per target,
 *   does not consume daily new-case quota, supports `replaceReportId` with oldest-snippet metadata on 409).
 * - Scheduled purge NEVER silently wipes unclosed cases' evidence; it alerts when unclosed evidence approaches expiry,
 *   purges closed cases immediately on closure (with self-healing sweep), and only purges unclosed cases if an explicit
 *   `roomReportEvidenceMaxDays` hard ceiling is configured in `community_settings`.
 * - `member_recent_rooms` ALWAYS stores a concrete fallback `report_until` (<= room 24h max lifetime + retention)
 *   so rows expire cleanly even if a room-end notification is never received.
 */

export const ROOM_REPORT_REASONS = ["abuse", "spam", "other"] as const;
export type RoomReportReason = (typeof ROOM_REPORT_REASONS)[number];

export const DEFAULT_ROOM_REPORT_DAILY_LIMIT = 10;
export const MAX_ROOM_REPORT_DAILY_LIMIT = 100;
export const ROOM_REPORT_DAILY_LIMIT_SETTING_KEY = "roomReportDailyLimit";
/** Optional hard ceiling (in days) for purging unclosed case evidence; unset = never auto-purge unclosed cases. */
export const ROOM_REPORT_EVIDENCE_MAX_DAYS_SETTING_KEY = "roomReportEvidenceMaxDays";
export const ROOM_REPORT_SHORT_WINDOW_MS = 10 * 60_000;
export const ROOM_REPORT_SHORT_WINDOW_LIMIT = 3;
export const ROOM_REPORT_REPLACE_WINDOW_LIMIT = 6;
export const MAX_FOLLOWUP_SNIPPETS_PER_TARGET = 3;
export const MAX_EVIDENCE_MESSAGES = 30;
export const MAX_EVIDENCE_BYTES = 65_536;
export const MAX_EVIDENCE_TEXT_CHARS = 2_000;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NORMAL_SLA_MS = 72 * HOUR;
/** Rooms have a hard 24h max lifetime (D-20261225-11 Rule 11); post-end retention is 24h (locked by owner 2026-12-25). */
export const ROOM_MAX_LIFETIME_MS = 24 * HOUR;
export const DEFAULT_ROOM_RETENTION_MS = 24 * HOUR;
/** Default evidence expiry timestamp; for UNCLOSED cases this triggers an overdue alert (NEVER silent purge). */
export const DEFAULT_EVIDENCE_ORPHAN_EXPIRY_MS = 30 * DAY;
const EXPIRING_OPEN_ALERT_LEAD_MS = 48 * HOUR;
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
  /** Optional display name of the card played in this room (snapshotted for reporter receipts). */
  cardName?: string;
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
  shortCode: string | null;
  reason: RoomReportReason;
  createdAt: number;
  status: "received";
  stored: true;
  appended: boolean;
  /** True only when this submission created a brand-new open report group (never on replay, dedup, append, or co-report). */
  groupCreated?: boolean;
  replaced?: boolean;
  replay?: boolean;
  deduplicated?: boolean;
}

export interface MyRoomReportItem {
  id: string;
  groupId: string;
  shortCode: string | null;
  cardName: string | null;
  reason: RoomReportReason;
  createdAt: number;
  closedAt: number | null;
  result: "upheld" | "dismissed" | null;
}

export interface RecentRoomPeer {
  /** Opaque per-room report-only token (`rpt_*`); valid ONLY in this room while within reportUntil. */
  reportTarget: string;
  nickname: string;
  avatarUrl: string;
}

export interface RecentRoomItem {
  roomCode: string;
  cardId: number | null;
  cardName: string;
  joinedAt: number;
  endedAt: number | null;
  reportUntil: number;
  resumable: boolean;
  keepDays: number;
  keepUntil: number | null;
  peers: RecentRoomPeer[];
}

const REPORT_TOKEN_RE = /^rpt_[a-f0-9]{16,64}$/;

function clampInline(raw: unknown, maxChars: number): string {
  if (typeof raw !== "string") return "";
  return Array.from(raw.trim()).slice(0, maxChars).join("");
}

function newReportToken(): string {
  return "rpt_" + crypto.randomUUID().replaceAll("-", "");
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

  const findCenterIndex = (items: SanitizedMessage[]): number => {
    if (anchorSeq !== null) {
      const idx = items.findIndex((m) => m.seq === anchorSeq);
      if (idx >= 0) return idx;
    }
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].speakerRole === "target" && !items[i].fromAi) return i;
    }
    return items.length - 1;
  };

  let selected = clean;
  if (selected.length > MAX_EVIDENCE_MESSAGES) {
    const idx = findCenterIndex(selected);
    const half = Math.floor(MAX_EVIDENCE_MESSAGES / 2);
    const start = Math.max(0, Math.min(idx - half, selected.length - MAX_EVIDENCE_MESSAGES));
    selected = selected.slice(start, start + MAX_EVIDENCE_MESSAGES);
  }

  const encoder = new TextEncoder();
  const buildJson = (items: SanitizedMessage[]) => JSON.stringify({
    cardId: evidence.cardId,
    cardVersion: evidence.cardVersion.slice(0, 128),
    anchorSeq,
    messages: items,
  });

  let payload = buildJson(selected);
  while (encoder.encode(payload).byteLength > maxBytes && selected.length > 1) {
    const centerIdx = findCenterIndex(selected);
    const leftDist = centerIdx;
    const rightDist = selected.length - 1 - centerIdx;
    if (leftDist >= rightDist && leftDist > 0) {
      selected = selected.slice(1);
    } else if (rightDist > 0) {
      selected = selected.slice(0, -1);
    } else {
      selected = selected.slice(1);
    }
    payload = buildJson(selected);
  }
  if (encoder.encode(payload).byteLength > maxBytes && selected.length === 1) {
    const chars = Array.from(selected[0].text);
    let hi = Math.min(chars.length, Math.max(0, Math.floor(maxBytes / 2)));
    let lo = 0;
    let bestItems: SanitizedMessage[] = [{ ...selected[0], text: "", truncated: true }];
    let best = buildJson(bestItems);
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const nextItems: SanitizedMessage[] = [{ ...selected[0], text: chars.slice(0, mid).join(""), truncated: true }];
      const candidate = buildJson(nextItems);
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

async function isGameRateLimitExhausted(
  db: D1Database,
  operation: string,
  subject: string,
  bucket: number,
  limit: number,
): Promise<boolean> {
  const row = await db
    .prepare("SELECT bucket, count FROM game_action_limits WHERE operation = ? AND subject = ?")
    .bind(operation, subject)
    .first<{ bucket: number; count: number }>();
  return Boolean(row && row.bucket === bucket && row.count >= limit);
}

type PriorOpRow = {
  id: string;
  group_id: string;
  short_code: string | null;
  room_code: string;
  target_room_member_id: string;
  anchor_seq: number | null;
  reason: RoomReportReason;
  note: string;
  created_at: number;
  closed_at: number | null;
};

async function findPriorOp(db: D1Database, reporterId: string, operationId: string): Promise<PriorOpRow | null> {
  return (await db.prepare(`
    SELECT r.id, r.group_id, g.short_code, r.room_code, r.target_room_member_id, r.anchor_seq, r.reason, r.note, r.created_at, r.closed_at
    FROM room_reports r
    LEFT JOIN room_report_groups g ON g.id = r.group_id
    WHERE r.reporter_member_id = ? AND r.operation_id = ?
  `).bind(reporterId, operationId).first<PriorOpRow>()) ?? null;
}

function replayResultOrConflict(
  priorOp: PriorOpRow,
  expected: { roomCode: string; targetRoomMemberId: string; reason: RoomReportReason; note: string; anchorSeq: number | null; replaceReportId: string | null },
): SubmitRoomReportResult {
  // Closure intentionally clears `room_reports.note = ''` (Option 1), so post-closure replays
  // match on all durable fields and do not reject solely because the note was purged on close.
  const noteMismatch = priorOp.closed_at === null && priorOp.note !== expected.note;
  if (
    priorOp.room_code !== expected.roomCode ||
    priorOp.target_room_member_id !== expected.targetRoomMemberId ||
    priorOp.reason !== expected.reason ||
    noteMismatch ||
    priorOp.anchor_seq !== expected.anchorSeq ||
    (expected.replaceReportId !== null && priorOp.id !== expected.replaceReportId)
  ) {
    throw new HttpError(409, "room_report_operation_conflict");
  }
  return {
    id: priorOp.id,
    groupId: priorOp.group_id,
    shortCode: priorOp.short_code ?? null,
    reason: priorOp.reason,
    createdAt: priorOp.created_at,
    status: "received",
    stored: true,
    appended: false,
    replay: true,
  };
}

/** Allocates a fresh random short code not currently stored in `room_report_groups`. */
async function allocateUniqueShortCode(
  db: D1Database,
  codeGenerator: () => string = generateRoomReportShortCode,
): Promise<string> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const candidate = normalizeRoomReportShortCode(codeGenerator()) ?? generateRoomReportShortCode();
    const exists = await db
      .prepare("SELECT 1 FROM room_report_groups WHERE short_code = ?")
      .bind(candidate)
      .first();
    if (!exists) return candidate;
  }
  return generateRoomReportShortCode();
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
    /** Room-local member ID from Room DO (e.g. `m_abc`), mapped server-side from opaque `reportTarget`. */
    roomMemberId?: string;
    /** Member's in-room nickname snapshot (never falls back to site handle). */
    nickname?: string;
    /** Member's in-room avatar URL snapshot. */
    avatarUrl?: string;
    now: number;
    endedAt?: number | null;
    retentionMs?: number;
    reportUntil?: number | null;
    keepDays?: number;
    keepUntil?: number | null;
  },
): Promise<{ reportTarget: string }> {
  const code = normalizeRoomCode(input.roomCode);
  if (!code) throw new HttpError(400, "invalid_arguments");
  const retentionMs = typeof input.retentionMs === "number" && Number.isFinite(input.retentionMs) && input.retentionMs > 0
    ? Math.min(7 * DAY, Math.round(input.retentionMs))
    : DEFAULT_ROOM_RETENTION_MS;
  const keepDays = typeof input.keepDays === "number" && Number.isSafeInteger(input.keepDays) && input.keepDays >= 1
    ? Math.min(90, input.keepDays)
    : 0;
  const keepUntil = input.keepUntil !== undefined
    ? input.keepUntil
    : (keepDays > 0 && input.endedAt == null ? input.now + keepDays * DAY + 25 * HOUR : null);
  const effectiveReportUntil = input.reportUntil !== undefined && input.reportUntil !== null
    ? input.reportUntil
    : (input.endedAt !== undefined && input.endedAt !== null
      ? input.endedAt + retentionMs
      : keepUntil !== null
        ? keepUntil + retentionMs
        : input.now + ROOM_MAX_LIFETIME_MS + retentionMs);

  const roomMemberId = clampInline(input.roomMemberId, 64);
  const roomNickname = clampInline(input.nickname, 64);
  const roomAvatar = clampInline(input.avatarUrl, 512);
  const freshToken = newReportToken();

  // Record participation AND immediately sync into any already-open report groups in this room so
  // late-joining reviewers stay durably recused even after member_recent_rooms expires (Blocker 6).
  // `report_token` is generated fresh per (member_id, room_code) and preserved across re-joins in the same room.
  await db.batch([
    db.prepare(`
      INSERT INTO member_recent_rooms (
        member_id, room_code, card_id, card_name,
        room_member_id, report_token, room_nickname, room_avatar,
        joined_at, ended_at, report_until, keep_days, keep_until, last_entered_at
      )
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?9)
      ON CONFLICT(member_id, room_code) DO UPDATE SET
        card_id = COALESCE(excluded.card_id, member_recent_rooms.card_id),
        card_name = CASE WHEN excluded.card_name <> '' THEN excluded.card_name ELSE member_recent_rooms.card_name END,
        room_member_id = CASE WHEN excluded.room_member_id <> '' THEN excluded.room_member_id ELSE member_recent_rooms.room_member_id END,
        report_token = CASE WHEN member_recent_rooms.report_token <> '' THEN member_recent_rooms.report_token ELSE excluded.report_token END,
        room_nickname = CASE WHEN excluded.room_nickname <> '' THEN excluded.room_nickname ELSE member_recent_rooms.room_nickname END,
        room_avatar = CASE WHEN excluded.room_avatar <> '' THEN excluded.room_avatar ELSE member_recent_rooms.room_avatar END,
        ended_at = COALESCE(excluded.ended_at, member_recent_rooms.ended_at),
        keep_days = CASE WHEN excluded.keep_days > 0 THEN excluded.keep_days ELSE member_recent_rooms.keep_days END,
        keep_until = CASE
          WHEN excluded.ended_at IS NOT NULL THEN member_recent_rooms.keep_until
          WHEN excluded.keep_until IS NOT NULL THEN MAX(COALESCE(member_recent_rooms.keep_until, 0), excluded.keep_until)
          ELSE member_recent_rooms.keep_until
        END,
        last_entered_at = MAX(member_recent_rooms.last_entered_at, excluded.last_entered_at),
        report_until = CASE
          WHEN excluded.ended_at IS NOT NULL THEN excluded.report_until
          WHEN excluded.keep_until IS NOT NULL THEN MAX(COALESCE(member_recent_rooms.report_until, 0), excluded.report_until)
          ELSE MIN(COALESCE(member_recent_rooms.report_until, excluded.report_until), excluded.report_until)
        END
    `).bind(
      input.memberId,
      code,
      input.cardId ?? null,
      clampInline(input.cardName, 120),
      roomMemberId,
      freshToken,
      roomNickname,
      roomAvatar,
      input.now,
      input.endedAt ?? null,
      effectiveReportUntil,
      keepDays,
      keepUntil,
    ),
    db.prepare(`
      INSERT OR IGNORE INTO room_report_group_participants (group_id, member_id)
      SELECT g.id, ?1 FROM room_report_groups g
      WHERE g.room_code = ?2 AND g.closed_at IS NULL
    `).bind(input.memberId, code),
  ]);

  const saved = await db
    .prepare("SELECT report_token FROM member_recent_rooms WHERE member_id = ? AND room_code = ?")
    .bind(input.memberId, code)
    .first<{ report_token: string }>();
  return { reportTarget: saved?.report_token || freshToken };
}

/**
 * 房間服務回傳目前成員與被移出名單後，同步 `removed_at` 並僅對未移出成員順延 `keep_until` 與 `report_until`。
 */
export async function syncSavedRoomParticipation(
  db: D1Database,
  input: {
    roomCode: string;
    keepDays: number;
    removedMemberIds?: string[];
    now: number;
  },
): Promise<void> {
  const code = normalizeRoomCode(input.roomCode);
  if (!code) return;
  const statements: D1PreparedStatement[] = [];
  const removed = (input.removedMemberIds ?? []).filter((id) => typeof id === "string" && id.length > 0);
  if (removed.length > 0) {
    statements.push(
      db.prepare(`
        UPDATE member_recent_rooms
        SET removed_at = COALESCE(removed_at, ?1)
        WHERE room_code = ?2 AND member_id IN (SELECT value FROM json_each(?3))
      `).bind(input.now, code, JSON.stringify(removed)),
    );
  }
  const keepDays = Number.isSafeInteger(input.keepDays) && input.keepDays >= 1 ? Math.min(90, input.keepDays) : 0;
  if (keepDays > 0) {
    const keepUntil = input.now + keepDays * DAY + 25 * HOUR;
    const reportUntil = keepUntil + DEFAULT_ROOM_RETENTION_MS;
    statements.push(
      db.prepare(`
        UPDATE member_recent_rooms
        SET keep_days = CASE WHEN keep_days > 0 THEN keep_days ELSE ?1 END,
            keep_until = MAX(COALESCE(keep_until, 0), ?2),
            report_until = MAX(COALESCE(report_until, 0), ?3)
        WHERE room_code = ?4 AND ended_at IS NULL AND removed_at IS NULL
      `).bind(keepDays, keepUntil, reportUntil, code),
    );
  }
  if (statements.length > 0) await db.batch(statements);
}

/** 僅在房間服務明確回報 `ended: true` 時標記該房於近期清單中已結束，收斂檢舉期限至結束後 24h。 */
export async function markRoomEndedForRecentRooms(db: D1Database, roomCode: string, now: number): Promise<void> {
  const code = normalizeRoomCode(roomCode);
  if (!code) return;
  const reportUntil = now + DEFAULT_ROOM_RETENTION_MS;
  await db.prepare(`
    UPDATE member_recent_rooms
    SET ended_at = COALESCE(ended_at, ?1),
        report_until = MIN(COALESCE(report_until, ?2), ?2)
    WHERE room_code = ?3 AND ended_at IS NULL
  `).bind(now, reportUntil, code).run();
}

/**
 * Lists rooms this member participated in that are still within their report retention window,
 * including each room's non-expired peers (`peers`: in-room nickname, avatar, and per-room opaque
 * report-only token `reportTarget`; NEVER includes self, site `handle`, or internal `member_id`).
 */
export async function listRecentReportableRooms(
  db: D1Database,
  memberId: string,
  now: number,
  limit = 20,
  roomsOpen = true,
): Promise<RecentRoomItem[]> {
  const bounded = Math.max(1, Math.min(50, Math.floor(limit)));
  const { results } = await db.prepare(`
    SELECT room_code, card_id, card_name, joined_at, ended_at, report_until, keep_days, keep_until, removed_at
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
    keep_days: number;
    keep_until: number | null;
    removed_at: number | null;
  }>();

  const peersByRoom = new Map<string, Array<{ joinedAt: number; peer: RecentRoomPeer }>>();
  if (results.length > 0) {
    const codes = results.map((r) => r.room_code);
    // Uses covering index `member_recent_rooms_room(room_code, member_id)` with zero full scan or TEMP B-TREE!
    const peerRows = await db.prepare(`
      SELECT room_code, report_token, room_nickname, room_avatar, joined_at
      FROM member_recent_rooms
      WHERE room_code IN (SELECT value FROM json_each(?1))
        AND member_id <> ?2
        AND report_until > ?3
        AND report_token <> ''
    `).bind(JSON.stringify(codes), memberId, now).all<{
      room_code: string;
      report_token: string;
      room_nickname: string;
      room_avatar: string;
      joined_at: number;
    }>();
    for (const p of peerRows.results) {
      let arr = peersByRoom.get(p.room_code);
      if (!arr) {
        arr = [];
        peersByRoom.set(p.room_code, arr);
      }
      arr.push({
        joinedAt: p.joined_at,
        peer: {
          reportTarget: p.report_token,
          nickname: p.room_nickname || "玩家",
          avatarUrl: p.room_avatar || "",
        },
      });
    }
    for (const arr of peersByRoom.values()) {
      arr.sort((a, b) => a.joinedAt - b.joinedAt || a.peer.reportTarget.localeCompare(b.peer.reportTarget));
    }
  }

  return results.map((r) => {
    const keepDays = r.keep_days ?? 0;
    const keepUntil = r.keep_until ?? null;
    const resumable = roomsOpen && keepDays > 0 && r.ended_at === null && r.removed_at === null && keepUntil !== null && keepUntil > now;
    return {
      roomCode: r.room_code,
      cardId: r.card_id,
      cardName: r.card_name,
      joinedAt: r.joined_at,
      endedAt: r.ended_at,
      reportUntil: r.report_until,
      resumable,
      keepDays,
      keepUntil,
      peers: (peersByRoom.get(r.room_code) ?? []).map((x) => x.peer),
    };
  });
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
    targetMemberId?: unknown;
    /** Optional per-room opaque report-only token (`rpt_*`) from `GET /v1/me/recent-rooms`. */
    reportTarget?: unknown;
    anchorSeq?: unknown;
    reason: unknown;
    note?: unknown;
    operationId: unknown;
    replaceReportId?: unknown;
    roomBridge: RoomReportBridge | null | undefined;
    /** Optional short-code generator override for deterministic collision tests. */
    codeGenerator?: () => string;
    now: number;
  },
): Promise<SubmitRoomReportResult> {
  const roomCode = normalizeRoomCode(input.roomCode);
  if (!roomCode) throw new HttpError(400, "invalid_arguments");

  let targetRoomMemberId: string;
  let expectedTokenAccountId: string | null = null;
  const hasReportTarget = input.reportTarget !== undefined && input.reportTarget !== null && input.reportTarget !== "";
  const hasTargetMemberId = input.targetMemberId !== undefined && input.targetMemberId !== null && input.targetMemberId !== "";
  if (!hasReportTarget && !hasTargetMemberId) throw new HttpError(400, "invalid_arguments");

  const rawReportTarget = hasReportTarget
    ? input.reportTarget
    : (typeof input.targetMemberId === "string" && input.targetMemberId.trim().startsWith("rpt_")
      ? input.targetMemberId
      : null);

  if (rawReportTarget !== null) {
    if (typeof rawReportTarget !== "string") throw new HttpError(400, "invalid_arguments");
    const token = rawReportTarget.trim();
    if (!REPORT_TOKEN_RE.test(token)) throw new HttpError(400, "invalid_arguments");
    if (hasReportTarget && hasTargetMemberId && (typeof input.targetMemberId !== "string" || input.targetMemberId.trim() !== token)) {
      throw new HttpError(400, "invalid_arguments");
    }
    targetRoomMemberId = token;
  } else {
    targetRoomMemberId = normalizeRoomMemberId(input.targetMemberId);
  }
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
  }

  // 1. Operation-id idempotency check (replays return 200 without hitting DO or rate limits).
  // When using an opaque per-room reportTarget token (`rpt_*`), resolve it via `member_recent_rooms`
  // (scoped strictly to THIS `roomCode` and non-expired `report_until > now`), rejecting cross-room
  // or expired tokens with unified 404 `room_report_unavailable`!
  let resolvedBridgeTargetId = targetRoomMemberId;
  if (rawReportTarget !== null) {
    const [peerRow, callerRow] = await Promise.all([
      db.prepare(`
        SELECT member_id, room_member_id
        FROM member_recent_rooms
        WHERE room_code = ?1 AND report_token = ?2 AND report_until > ?3
      `).bind(roomCode, targetRoomMemberId, input.now).first<{ member_id: string; room_member_id: string }>(),
      db.prepare(`
        SELECT 1 FROM member_recent_rooms
        WHERE member_id = ?1 AND room_code = ?2 AND report_until > ?3
      `).bind(input.reporterId, roomCode, input.now).first(),
    ]);
    if (peerRow && callerRow) {
      if (peerRow.member_id === input.reporterId) throw new HttpError(400, "cannot_report_self");
      expectedTokenAccountId = peerRow.member_id;
      resolvedBridgeTargetId = peerRow.room_member_id || targetRoomMemberId;
    } else {
      // Allow idempotent replay even if the token expired AFTER the report was already persisted.
      const priorExpiredReplay = await findPriorOp(db, input.reporterId, operationId);
      if (priorExpiredReplay && priorExpiredReplay.room_code === roomCode) {
        return replayResultOrConflict(priorExpiredReplay, {
          roomCode,
          targetRoomMemberId: priorExpiredReplay.target_room_member_id,
          reason,
          note,
          anchorSeq,
          replaceReportId,
        });
      }
      throw new HttpError(404, "room_report_unavailable");
    }
  }

  const expectedOp = { roomCode, targetRoomMemberId: resolvedBridgeTargetId, reason, note, anchorSeq, replaceReportId };
  const priorOp = await findPriorOp(db, input.reporterId, operationId);
  if (priorOp) return replayResultOrConflict(priorOp, expectedOp);

  // 2. Extract and lock evidence from Room DO BEFORE persisting or acknowledging.
  if (!input.roomBridge) throw new HttpError(503, "room_service_unavailable");
  let extracted: Awaited<ReturnType<RoomReportBridge["extractEvidence"]>>;
  try {
    extracted = await input.roomBridge.extractEvidence({
      roomCode,
      reporterAccountKey: input.reporterId,
      targetMemberId: resolvedBridgeTargetId,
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
    if (expectedTokenAccountId !== null && evidence.targetAccountKey !== expectedTokenAccountId) {
      shouldReleaseLock = true;
      throw new HttpError(404, "room_report_unavailable");
    }
    if (evidence.targetAccountKey === input.reporterId) {
      shouldReleaseLock = true;
      throw new HttpError(400, "cannot_report_self");
    }

    // Sanitize messages first -> reject empty snippets, require at least ONE non-AI target message,
    // and validate anchorSeq belongs to the non-AI target!
    const sanitized = buildSanitizedEvidence(evidence, anchorSeq, MAX_EVIDENCE_BYTES);
    if (sanitized.messages.length === 0) {
      shouldReleaseLock = true;
      throw new HttpError(400, "room_report_empty_evidence");
    }
    if (!sanitized.messages.some((m) => m.speakerRole === "target" && !m.fromAi)) {
      shouldReleaseLock = true;
      throw new HttpError(400, "room_report_no_target_message");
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

    const evidenceHash = await sha256Hex(sanitized.contentCanonical, 16);
    const messagesJson = sanitized.payload;
    const expiresAt = input.now + DEFAULT_EVIDENCE_ORPHAN_EXPIRY_MS;
    const dueAt = input.now + NORMAL_SLA_MS;
    const shortBucket = Math.floor(input.now / ROOM_REPORT_SHORT_WINDOW_MS);
    const codeGenerator = input.codeGenerator ?? generateRoomReportShortCode;
    const reportId = crypto.randomUUID();
    const auditId = crypto.randomUUID();
    const reporterCode = await reporterCodeOf(input.reporterId);
    let snapshotCardName = clampInline(evidence.cardName, 120);
    if (!snapshotCardName) {
      const recentCard = await db
        .prepare("SELECT card_name FROM member_recent_rooms WHERE member_id = ? AND room_code = ?")
        .bind(input.reporterId, roomCode)
        .first<{ card_name: string }>();
      snapshotCardName = clampInline(recentCard?.card_name, 120);
    }

    const resolvedGroupSql = "(SELECT id FROM room_report_groups WHERE room_code = ?2 AND target_member_id = ?3 AND closed_at IS NULL)";
    const REPORT_COMMITTED = "EXISTS (SELECT 1 FROM room_reports r WHERE r.id = ?)";

    for (let statePass = 0; statePass < 3; statePass++) {
      const openGroup = await db.prepare(`
        SELECT id, short_code, due_at, count
        FROM room_report_groups
        WHERE room_code = ? AND target_member_id = ? AND closed_at IS NULL
      `).bind(roomCode, evidence.targetAccountKey).first<{
        id: string;
        short_code: string | null;
        due_at: number;
        count: number;
      }>();

      // Closed-case dedup: ONLY deduplicate for the SAME reporter comparing strictly against the
      // stored evidence hash (another reporter's dismissed case NEVER swallows this reporter's report).
      if (!openGroup && replaceReportId === null) {
        const priorClosed = await db.prepare(`
          SELECT r.id, r.group_id, g.short_code, r.reason, r.created_at
          FROM room_reports r
          JOIN room_report_groups g ON g.id = r.group_id
          WHERE r.room_code = ? AND r.target_member_id = ? AND r.reporter_member_id = ? AND r.evidence_hash = ? AND r.closed_at IS NOT NULL
          LIMIT 1
        `).bind(roomCode, evidence.targetAccountKey, input.reporterId, evidenceHash).first<{
          id: string;
          group_id: string;
          short_code: string | null;
          reason: RoomReportReason;
          created_at: number;
        }>();
        if (priorClosed) {
          shouldReleaseLock = true;
          await bumpOp(db, "room_reports", "dedup", "success").catch(() => undefined);
          return {
            id: priorClosed.id,
            groupId: priorClosed.group_id,
            shortCode: priorClosed.short_code ?? null,
            reason: priorClosed.reason,
            createdAt: priorClosed.created_at,
            status: "received",
            stored: true,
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

      const isAppend = openGroup !== null && myPriorInGroup.length > 0;

      // 3. Explicit replacement path (up to 3 stored snippets per reporter per open group).
      if (replaceReportId !== null) {
        if (!openGroup) {
          shouldReleaseLock = true;
          throw new HttpError(404, "room_report_not_found");
        }
        const targetToReplace = myPriorInGroup.find((r) => r.id === replaceReportId);
        if (!targetToReplace) {
          shouldReleaseLock = true;
          throw new HttpError(404, "room_report_not_found");
        }

        const replaceBucket = Math.floor(input.now / ROOM_REPORT_SHORT_WINDOW_MS);
        if (await isGameRateLimitExhausted(db, "room_report_replace_10m", input.reporterId, replaceBucket, ROOM_REPORT_REPLACE_WINDOW_LIMIT)) {
          shouldReleaseLock = true;
          await bumpOp(db, "room_reports", "replace", "rate_limited").catch(() => undefined);
          throw new HttpError(429, "room_report_rate_limited");
        }

        const replaceAuditId = crypto.randomUUID();
        const MINE = "EXISTS (SELECT 1 FROM audit_log WHERE id = ?)";
        const replaceWrites: D1PreparedStatement[] = [
          db.prepare(`
            UPDATE room_reports
            SET anchor_seq = ?1, evidence_hash = ?2, reason = ?3, note = ?4, operation_id = ?5, created_at = ?6
            WHERE id = ?7 AND group_id = ?8 AND reporter_member_id = ?9
              AND closed_at IS NULL
              AND EXISTS (SELECT 1 FROM room_report_groups g WHERE g.id = ?8 AND g.closed_at IS NULL)
              AND NOT EXISTS (
                SELECT 1 FROM game_action_limits
                WHERE operation = 'room_report_replace_10m' AND subject = ?9 AND bucket = ?10 AND count >= ?11
              )
          `).bind(
            anchorSeq,
            evidenceHash,
            reason,
            note,
            operationId,
            input.now,
            replaceReportId,
            openGroup.id,
            input.reporterId,
            replaceBucket,
            ROOM_REPORT_REPLACE_WINDOW_LIMIT,
          ),
          auditStmtIfChanged(db, {
            id: replaceAuditId,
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
          `).bind(messagesJson, input.now, expiresAt, replaceReportId, replaceAuditId),
          db.prepare(`
            UPDATE room_report_groups SET revision = revision + 1, restricted = MAX(restricted, ?2)
            WHERE id = ?1 AND closed_at IS NULL AND ${MINE}
          `).bind(openGroup.id, evidence.restricted ? 1 : 0, replaceAuditId),
          db.prepare(`
            INSERT OR IGNORE INTO room_report_group_participants (group_id, member_id)
            SELECT ?1, mr.member_id FROM member_recent_rooms mr WHERE mr.room_code = ?2 AND ${MINE}
          `).bind(openGroup.id, roomCode, replaceAuditId),
          db.prepare(`
            INSERT OR IGNORE INTO room_report_group_participants (group_id, member_id)
            SELECT ?1, j.value FROM json_each(?2) j WHERE ${MINE}
          `).bind(openGroup.id, JSON.stringify(participantKeys), replaceAuditId),
          db.prepare(`
            INSERT INTO game_action_limits(operation, subject, bucket, count)
            SELECT 'room_report_replace_10m', ?1, ?2, 1 WHERE ${MINE}
            ON CONFLICT(operation, subject) DO UPDATE SET
              bucket = excluded.bucket,
              count = CASE WHEN game_action_limits.bucket = excluded.bucket THEN game_action_limits.count + 1 ELSE 1 END
          `).bind(input.reporterId, replaceBucket, replaceAuditId),
        ];

        let batchRes: D1Result[] = [];
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            batchRes = await db.batch(replaceWrites);
            break;
          } catch (err) {
            if (/UNIQUE constraint/.test(String(err))) {
              shouldReleaseLock = true;
              const racedOp = await findPriorOp(db, input.reporterId, operationId);
              if (racedOp) return replayResultOrConflict(racedOp, expectedOp);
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
            console.error("room_report_storage_failed");
            await bumpOp(db, "room_reports", "replace", "error").catch(() => undefined);
            throw new HttpError(503, "room_report_storage_failed");
          }
        }

        if (!batchRes[0]?.meta.changes) {
          shouldReleaseLock = true;
          if (await isGameRateLimitExhausted(db, "room_report_replace_10m", input.reporterId, replaceBucket, ROOM_REPORT_REPLACE_WINDOW_LIMIT)) {
            await bumpOp(db, "room_reports", "replace", "rate_limited").catch(() => undefined);
            throw new HttpError(429, "room_report_rate_limited");
          }
          throw new HttpError(409, "room_report_closed");
        }
        shouldReleaseLock = true;
        await bumpOp(db, "room_reports", "replace", "success").catch(() => undefined);
        return {
          id: replaceReportId,
          groupId: openGroup.id,
          shortCode: openGroup.short_code ?? null,
          reason,
          createdAt: input.now,
          status: "received",
          stored: true,
          appended: true,
          replaced: true,
        };
      }

      // 4. Rate limits & per-target 3-snippet cap.
      // Short 10-minute rate limit is pre-checked read-only here and committed atomically inside db.batch
      // so transient D1 outages NEVER burn a reporter's rate-limit quota.
      if (!isAppend) {
        const dailyLimit = await readRoomReportDailyLimit(db);
        const dailyCount = await db.prepare(`
          SELECT COUNT(DISTINCT group_id) AS n FROM room_reports
          WHERE reporter_member_id = ? AND created_at > ?
        `).bind(input.reporterId, input.now - DAY).first<{ n: number }>();
        if ((dailyCount?.n ?? 0) >= dailyLimit) {
          shouldReleaseLock = true;
          await bumpOp(db, "room_reports", "submit", "rate_limited").catch(() => undefined);
          throw new HttpError(429, "room_report_rate_limited");
        }
        if (await isGameRateLimitExhausted(db, "room_report_10m", input.reporterId, shortBucket, ROOM_REPORT_SHORT_WINDOW_LIMIT)) {
          shouldReleaseLock = true;
          await bumpOp(db, "room_reports", "submit", "rate_limited").catch(() => undefined);
          throw new HttpError(429, "room_report_rate_limited");
        }
      } else if (myPriorInGroup.length >= MAX_FOLLOWUP_SNIPPETS_PER_TARGET) {
        shouldReleaseLock = true;
        const oldest = myPriorInGroup[0];
        throw new HttpError(409, "room_report_snippet_limit", undefined, {
          oldest: { id: oldest.id, reason: oldest.reason, createdAt: oldest.created_at },
        });
      }

      // Follow-up appends MUST ONLY land on the exact still-open `openGroup.id`; if a reviewer closes
      // that group before `db.batch()` executes, Statement 0 affects 0 rows and we loop to re-evaluate
      // as a fresh report (running closed-case dedup, daily/10m rate limits, and `received` audit!).
      if (isAppend && openGroup) {
        const targetGroupId = openGroup.id;
        const appendWrites: D1PreparedStatement[] = [
          db.prepare(`
            INSERT INTO room_reports (
              id, group_id, room_code, reporter_member_id, reporter_code,
              target_member_id, target_room_member_id, anchor_seq, evidence_hash, reason, note,
              operation_id, created_at, due_at
            )
            SELECT
              ?1, g.id, ?2, ?4, ?5,
              ?3, ?6, ?7, ?8, ?9, ?10,
              ?11, ?12, ?13
            FROM room_report_groups g
            WHERE g.id = ?14 AND g.closed_at IS NULL
          `).bind(
            reportId,
            roomCode,
            evidence.targetAccountKey,
            input.reporterId,
            reporterCode,
            resolvedBridgeTargetId,
            anchorSeq,
            evidenceHash,
            reason,
            note,
            operationId,
            input.now,
            dueAt,
            targetGroupId,
          ),
          db.prepare(`
            INSERT INTO room_report_evidence (report_id, group_id, messages_json, created_at, expires_at)
            SELECT ?1, ?2, ?3, ?4, ?5
            WHERE ${REPORT_COMMITTED}
          `).bind(reportId, targetGroupId, messagesJson, input.now, expiresAt, reportId),
          db.prepare(`
            UPDATE room_report_groups
            SET count = count + 1,
                revision = revision + 1,
                due_at = MIN(due_at, ?2),
                room_ended_at = COALESCE(room_ended_at, ?3),
                restricted = MAX(restricted, ?4),
                card_name = CASE WHEN card_name <> '' THEN card_name ELSE ?5 END
            WHERE id = ?1 AND closed_at IS NULL AND ${REPORT_COMMITTED}
          `).bind(targetGroupId, dueAt, evidence.roomEndedAt, evidence.restricted ? 1 : 0, snapshotCardName, reportId),
          db.prepare(`
            INSERT OR IGNORE INTO room_report_group_participants (group_id, member_id)
            SELECT ?1, mr.member_id
            FROM member_recent_rooms mr
            WHERE mr.room_code = ?2 AND ${REPORT_COMMITTED}
          `).bind(targetGroupId, roomCode, reportId),
          db.prepare(`
            INSERT OR IGNORE INTO room_report_group_participants (group_id, member_id)
            SELECT ?1, j.value
            FROM json_each(?2) j
            WHERE ${REPORT_COMMITTED}
          `).bind(targetGroupId, JSON.stringify(participantKeys), reportId),
          db.prepare(`
            INSERT INTO audit_log ${auditColumns}
            SELECT ?1, 'room_report', ?2, ?3, 'human', 'evidence_appended', '', '{}', ?4, ?5, ?6
            WHERE ${REPORT_COMMITTED}
          `).bind(
            auditId,
            targetGroupId,
            input.reporterId,
            JSON.stringify({ reportId, reason }),
            operationId,
            input.now,
            reportId,
          ),
        ];

        let appendRes: D1Result[] = [];
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            appendRes = await db.batch(appendWrites);
            break;
          } catch (err) {
            if (/UNIQUE constraint/.test(String(err))) {
              shouldReleaseLock = true;
              const racedOp = await findPriorOp(db, input.reporterId, operationId);
              if (racedOp) return replayResultOrConflict(racedOp, expectedOp);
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
            console.error("room_report_storage_failed");
            await bumpOp(db, "room_reports", "append", "error").catch(() => undefined);
            throw new HttpError(503, "room_report_storage_failed");
          }
        }

        if (!appendRes[0]?.meta.changes) {
          // `openGroup` was closed right before `db.batch()` executed -> re-evaluate from scratch as a new case!
          continue;
        }

        shouldReleaseLock = true;
        const saved = await db.prepare(`
          SELECT r.group_id, g.short_code
          FROM room_reports r
          JOIN room_report_groups g ON g.id = r.group_id
          WHERE r.id = ?
        `).bind(reportId).first<{ group_id: string; short_code: string | null }>();
        await bumpOp(db, "room_reports", "append", "success").catch(() => undefined);
        return {
          id: reportId,
          groupId: saved?.group_id ?? targetGroupId,
          shortCode: saved ? saved.short_code : openGroup.short_code ?? null,
          reason,
          createdAt: input.now,
          status: "received",
          stored: true,
          appended: true,
        };
      }

      // New-case path (or another reporter joining an existing open group): always prepare a fresh
      // candidate UUID + unique random short_code (never reuse `openGroup.id`!), so if a reviewer
      // closes an existing open group between read and `db.batch()`, `INSERT OR IGNORE` creates a
      // fresh open group and the player's report succeeds instead of failing with 503.
      let fallbackGroupId = crypto.randomUUID();
      let fallbackShortCode = await allocateUniqueShortCode(db, codeGenerator);
      const buildNewWrites = (candidateGroupId: string, candidateShortCode: string): D1PreparedStatement[] => [
        db.prepare(`
          INSERT OR IGNORE INTO room_report_groups (
            id, short_code, room_code, target_member_id, target_account_class, card_id, card_name, card_version, restricted, room_ended_at,
            created_at, due_at, count, revision
          )
          SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 0, 0
          WHERE NOT EXISTS (
            SELECT 1 FROM game_action_limits
            WHERE operation = 'room_report_10m' AND subject = ?13 AND bucket = ?14 AND count >= ?15
          )
        `).bind(
          candidateGroupId,
          candidateShortCode,
          roomCode,
          evidence.targetAccountKey,
          targetClass,
          evidence.cardId,
          snapshotCardName,
          evidence.cardVersion.slice(0, 128),
          evidence.restricted ? 1 : 0,
          evidence.roomEndedAt,
          input.now,
          dueAt,
          input.reporterId,
          shortBucket,
          ROOM_REPORT_SHORT_WINDOW_LIMIT,
        ),
        db.prepare(`
          INSERT INTO room_reports (
            id, group_id, room_code, reporter_member_id, reporter_code,
            target_member_id, target_room_member_id, anchor_seq, evidence_hash, reason, note,
            operation_id, created_at, due_at
          )
          SELECT
            ?1, ${resolvedGroupSql}, ?2, ?4, ?5,
            ?3, ?6, ?7, ?8, ?9, ?10,
            ?11, ?12, ?13
          WHERE NOT EXISTS (
            SELECT 1 FROM game_action_limits
            WHERE operation = 'room_report_10m' AND subject = ?4 AND bucket = ?14 AND count >= ?15
          )
        `).bind(
          reportId,
          roomCode,
          evidence.targetAccountKey,
          input.reporterId,
          reporterCode,
          resolvedBridgeTargetId,
          anchorSeq,
          evidenceHash,
          reason,
          note,
          operationId,
          input.now,
          dueAt,
          shortBucket,
          ROOM_REPORT_SHORT_WINDOW_LIMIT,
        ),
        db.prepare(`
          INSERT INTO room_report_evidence (report_id, group_id, messages_json, created_at, expires_at)
          SELECT ?1, ${resolvedGroupSql}, ?4, ?5, ?6
          WHERE EXISTS (SELECT 1 FROM room_reports r WHERE r.id = ?1)
        `).bind(reportId, roomCode, evidence.targetAccountKey, messagesJson, input.now, expiresAt),
        db.prepare(`
          UPDATE room_report_groups
          SET count = count + 1,
              revision = revision + 1,
              due_at = MIN(due_at, ?3),
              room_ended_at = COALESCE(room_ended_at, ?4),
              restricted = MAX(restricted, ?5),
              card_name = CASE WHEN card_name <> '' THEN card_name ELSE ?6 END
          WHERE room_code = ?1 AND target_member_id = ?2 AND closed_at IS NULL
            AND ${REPORT_COMMITTED}
        `).bind(roomCode, evidence.targetAccountKey, dueAt, evidence.roomEndedAt, evidence.restricted ? 1 : 0, snapshotCardName, reportId),
        db.prepare(`
          INSERT OR IGNORE INTO room_report_group_participants (group_id, member_id)
          SELECT g.id, mr.member_id
          FROM room_report_groups g
          JOIN member_recent_rooms mr ON mr.room_code = g.room_code
          WHERE g.room_code = ?1 AND g.target_member_id = ?2 AND g.closed_at IS NULL
            AND ${REPORT_COMMITTED}
        `).bind(roomCode, evidence.targetAccountKey, reportId),
        db.prepare(`
          INSERT OR IGNORE INTO room_report_group_participants (group_id, member_id)
          SELECT g.id, j.value
          FROM room_report_groups g
          CROSS JOIN json_each(?3) j
          WHERE g.room_code = ?1 AND g.target_member_id = ?2 AND g.closed_at IS NULL
            AND ${REPORT_COMMITTED}
        `).bind(roomCode, evidence.targetAccountKey, JSON.stringify(participantKeys), reportId),
        db.prepare(`
          INSERT INTO audit_log ${auditColumns}
          SELECT ?1, 'room_report', g.id, ?4, 'human', 'received', '', '{}', ?5, ?6, ?7
          FROM room_report_groups g
          WHERE g.room_code = ?2 AND g.target_member_id = ?3 AND g.closed_at IS NULL
            AND ${REPORT_COMMITTED}
        `).bind(
          auditId,
          roomCode,
          evidence.targetAccountKey,
          input.reporterId,
          JSON.stringify({ reportId, reason }),
          operationId,
          input.now,
          reportId,
        ),
        db.prepare(`
          INSERT OR IGNORE INTO room_report_alerts (group_id, created_at)
          SELECT g.id, g.created_at
          FROM room_report_groups g
          WHERE g.room_code = ?1 AND g.target_member_id = ?2 AND g.closed_at IS NULL
            AND ${REPORT_COMMITTED}
        `).bind(roomCode, evidence.targetAccountKey, reportId),
        db.prepare(`
          INSERT INTO game_action_limits(operation, subject, bucket, count)
          SELECT 'room_report_10m', ?1, ?2, 1 WHERE ${REPORT_COMMITTED}
          ON CONFLICT(operation, subject) DO UPDATE SET
            bucket = excluded.bucket,
            count = CASE WHEN game_action_limits.bucket = excluded.bucket THEN game_action_limits.count + 1 ELSE 1 END
        `).bind(input.reporterId, shortBucket, reportId),
      ];

      // Short retry (1 retry) on transient D1 errors + up to 5 regenerations if a concurrent writer
      // claimed the exact same `short_code` between pre-check and `INSERT OR IGNORE`; if persistence
      // still fails, keep DO retention lock intact (`shouldReleaseLock = false`) and return 503.
      let submitRes: D1Result[] = [];
      let transientRetries = 0;
      let codeCollisionRetries = 0;
      for (;;) {
        try {
          submitRes = await db.batch(buildNewWrites(fallbackGroupId, fallbackShortCode));
          break;
        } catch (err) {
          const msg = String(err);
          if (/UNIQUE constraint/.test(msg)) {
            shouldReleaseLock = true;
            const racedOp = await findPriorOp(db, input.reporterId, operationId);
            if (racedOp) return replayResultOrConflict(racedOp, expectedOp);
            throw new HttpError(409, "room_report_operation_conflict");
          }
          if (/NOT NULL constraint/.test(msg) && codeCollisionRetries < 5) {
            codeCollisionRetries++;
            fallbackGroupId = crypto.randomUUID();
            fallbackShortCode = await allocateUniqueShortCode(db, codeGenerator);
            continue;
          }
          if (transientRetries === 0) {
            transientRetries++;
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

      if (!submitRes[1]?.meta.changes) {
        shouldReleaseLock = true;
        await bumpOp(db, "room_reports", "submit", "rate_limited").catch(() => undefined);
        throw new HttpError(429, "room_report_rate_limited");
      }

      shouldReleaseLock = true;
      const saved = await db.prepare(`
        SELECT r.group_id, g.short_code
        FROM room_reports r
        JOIN room_report_groups g ON g.id = r.group_id
        WHERE r.id = ?
      `).bind(reportId).first<{ group_id: string; short_code: string | null }>();
      const finalGroupId = saved?.group_id ?? fallbackGroupId;
      const finalShortCode = saved ? saved.short_code : null;

      await bumpOp(db, "room_reports", "submit", "success").catch(() => undefined);

      return {
        id: reportId,
        groupId: finalGroupId,
        shortCode: finalShortCode,
        reason,
        createdAt: input.now,
        status: "received",
        stored: true,
        appended: false,
        groupCreated: Boolean(submitRes[0]?.meta.changes),
      };
    }

    console.error("room_report_storage_failed");
    await bumpOp(db, "room_reports", "submit", "error").catch(() => undefined);
    throw new HttpError(503, "room_report_storage_failed");
  } finally {
    await releaseLock();
  }
}

/**
 * Idempotently backfills random unique `short_code` values onto legacy `room_report_groups` rows
 * whose `short_code IS NULL`. Uses `LIMIT batchSize + 1` on the partial index
 * `room_report_groups_missing_short_code` (zero full-backlog COUNT scan: reads <= 2*batchSize + 1
 * rows per batch regardless of backlog size, and 0 rows once complete) and retries on UNIQUE collisions.
 */
export async function backfillRoomReportShortCodes(
  db: D1Database,
  opts: { batchSize?: number; codeGenerator?: () => string } = {},
): Promise<{ updated: number; hasMore: boolean }> {
  const bounded = Math.max(1, Math.min(200, Math.floor(opts.batchSize ?? 100)));
  const codeGenerator = opts.codeGenerator ?? generateRoomReportShortCode;
  const { results } = await db
    .prepare("SELECT id FROM room_report_groups WHERE short_code IS NULL ORDER BY id ASC LIMIT ?")
    .bind(bounded + 1)
    .all<{ id: string }>();
  if (results.length === 0) return { updated: 0, hasMore: false };

  const hasMore = results.length > bounded;
  const page = results.slice(0, bounded);

  let updated = 0;
  for (const row of page) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const candidate = normalizeRoomReportShortCode(codeGenerator()) ?? generateRoomReportShortCode();
      try {
        const res = await db
          .prepare("UPDATE room_report_groups SET short_code = ?1 WHERE id = ?2 AND short_code IS NULL")
          .bind(candidate, row.id)
          .run();
        if (res.meta.changes) updated++;
        break;
      } catch (err) {
        if (/UNIQUE constraint/.test(String(err)) && attempt < 7) continue;
        throw err;
      }
    }
  }

  return { updated, hasMore };
}

/** Lists a member's own submitted room reports (receipt status + cardName only, never exposes evidence or others' details). */
export async function myRoomReports(
  db: D1Database,
  reporterId: string,
  opts: { offset?: number; limit?: number; locale?: string } = {},
): Promise<{ items: MyRoomReportItem[]; hasNext: boolean }> {
  const offset = Math.max(0, Math.min(30_000, Math.floor(opts.offset ?? 0)));
  const pageSize = Math.max(1, Math.min(PAGE_MAX, Math.floor(opts.limit ?? PAGE_DEFAULT)));
  const locale = opts.locale ?? "zh-Hant";
  const { results } = await db.prepare(`
    SELECT r.id, r.group_id, g.short_code, g.card_name, c.names AS card_names, r.reason, r.created_at, g.closed_at, g.result
    FROM room_reports r
    JOIN room_report_groups g ON g.id = r.group_id
    LEFT JOIN cards c ON c.id = g.card_id
    WHERE r.reporter_member_id = ?
    ORDER BY r.created_at DESC, r.id ASC
    LIMIT ? OFFSET ?
  `).bind(reporterId, pageSize + 1, offset).all<{
    id: string;
    group_id: string;
    short_code: string | null;
    card_name: string;
    card_names: string | null;
    reason: RoomReportReason;
    created_at: number;
    closed_at: number | null;
    result: "upheld" | "dismissed" | null;
  }>();
  return {
    items: results.slice(0, pageSize).map((r) => {
      let cardName: string | null = r.card_name.trim() || null;
      if (!cardName && r.card_names) {
        try {
          const picked = pickLocale(JSON.parse(r.card_names) as Localized, locale).trim();
          cardName = picked || null;
        } catch {
          cardName = null;
        }
      }
      return {
        id: r.id,
        groupId: r.group_id,
        shortCode: r.short_code ?? null,
        cardName,
        reason: r.reason,
        createdAt: r.created_at,
        closedAt: r.closed_at,
        result: r.result,
      };
    }),
    hasNext: results.length > pageSize,
  };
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
): Promise<{
  evidencePurged: number;
  expiringOpenAlerts: number;
  overdueOpenAlerts: number;
  unreviewableOpenAlerts: number;
  recentRoomsDeleted: number;
}> {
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

  // 2. Operational alerts for UNCLOSED cases (never silently wipe evidence!):
  //    a) SLA-overdue open cases (`due_at <= now`, uses covering partial index `room_report_groups_open_due`).
  //    b) Evidence approaching/past `expires_at` (`expiring_open`, aligned with tunable `reportExpiringLeadHours`).
  //    c) Unreviewable open normal cases where ALL active non-agent human reviewers are recused or ineligible (`unreviewable_open`).
  const alertThresholds = await readRoomAlertThresholds(db);
  const openAlerts = await queryOpenRoomReportAlerts(db, now, alertThresholds.reportExpiringLeadHours * HOUR, 0);
  const overdueOpenAlerts = openAlerts.overdue.total;
  const expiringOpenAlerts = openAlerts.expiring.total;
  const unreviewableOpenAlerts = openAlerts.unreviewable.total;
  if (overdueOpenAlerts > 0) {
    await bumpOp(db, "room_reports", "overdue_open", "alerted", overdueOpenAlerts).catch(() => undefined);
  }
  if (expiringOpenAlerts > 0) {
    await bumpOp(db, "room_reports", "expiring_open", "alerted", expiringOpenAlerts).catch(() => undefined);
  }
  if (unreviewableOpenAlerts > 0) {
    await bumpOp(db, "room_reports", "unreviewable_open", "alerted", unreviewableOpenAlerts).catch(() => undefined);
  }

  // 3. Delete expired recent-room rows (always have concrete fallback report_until).
  const recentRes = await db.prepare(`
    DELETE FROM member_recent_rooms
    WHERE report_until IS NOT NULL AND report_until <= ?
  `).bind(now).run();

  return {
    evidencePurged,
    expiringOpenAlerts,
    overdueOpenAlerts,
    unreviewableOpenAlerts,
    recentRoomsDeleted: recentRes.meta.changes ?? 0,
  };
}

/**
 * 查詢未結案一般帳號（排除 QA 測試帳號）的三類需提醒案件：
 * - `overdue`：已逾 SLA 期限（due_at <= now）
 * - `expiring`：未清理證據將於 `expiringLeadMs` 內到期或已到期
 * - `unreviewable`：所有在職非代理人類審核員皆迴避或資格不符
 */
export async function queryOpenRoomReportAlerts(
  db: D1Database,
  now: number,
  expiringLeadMs = EXPIRING_OPEN_ALERT_LEAD_MS,
  sampleLimit = 5,
): Promise<{
  overdue: { total: number; groupIds: string[] };
  expiring: { total: number; groupIds: string[] };
  unreviewable: { total: number; groupIds: string[] };
}> {
  const limit = Math.max(0, Math.min(20, Math.floor(sampleLimit)));
  const unreviewableWhere = `
    g.closed_at IS NULL
      AND g.target_account_class = 'normal'
      AND NOT EXISTS (
        SELECT 1
        FROM reviewers rv
        JOIN members rm ON rm.id = rv.member_id
        WHERE rv.revoked_at IS NULL
          AND rm.account_class = g.target_account_class
          AND rv.member_id <> g.target_member_id
          AND NOT EXISTS (SELECT 1 FROM review_agents a WHERE a.member_id = rv.member_id AND a.revoked_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM room_report_group_participants gp WHERE gp.group_id = g.id AND gp.member_id = rv.member_id)
          AND NOT EXISTS (SELECT 1 FROM room_reports rr WHERE rr.room_code = g.room_code AND rr.reporter_member_id = rv.member_id)
          AND NOT EXISTS (SELECT 1 FROM room_reports rr WHERE rr.room_code = g.room_code AND rr.target_member_id = rv.member_id)
          AND NOT EXISTS (SELECT 1 FROM member_recent_rooms mr WHERE mr.member_id = rv.member_id AND mr.room_code = g.room_code)
          AND (
            NOT (g.restricted = 1 OR (g.card_id IS NOT NULL AND EXISTS (SELECT 1 FROM cards c WHERE c.id = g.card_id AND c.rating = 'R')))
            OR (rm.age_verified_at IS NOT NULL AND rm.country_region IS NOT 'CN')
          )
      )
  `;
  const [overdueCount, expiringCount, unreviewableCount, overdueIds, expiringIds, unreviewableIds] = await Promise.all([
    db.prepare(`
      SELECT COUNT(*) AS n
      FROM room_report_groups
      WHERE closed_at IS NULL AND target_account_class = 'normal' AND due_at <= ?
    `).bind(now).first<{ n: number }>(),
    db.prepare(`
      SELECT COUNT(DISTINCT e.group_id) AS n
      FROM room_report_evidence e
      JOIN room_report_groups g ON g.id = e.group_id
      WHERE e.purged_at IS NULL AND e.expires_at <= ? AND g.closed_at IS NULL AND g.target_account_class = 'normal'
    `).bind(now + expiringLeadMs).first<{ n: number }>(),
    db.prepare(`SELECT COUNT(*) AS n FROM room_report_groups g WHERE ${unreviewableWhere}`).first<{ n: number }>(),
    limit > 0
      ? db.prepare(`
          SELECT id FROM room_report_groups
          WHERE closed_at IS NULL AND target_account_class = 'normal' AND due_at <= ?
          ORDER BY due_at ASC, id ASC LIMIT ?
        `).bind(now, limit).all<{ id: string }>()
      : Promise.resolve({ results: [] as Array<{ id: string }> }),
    limit > 0
      ? db.prepare(`
          SELECT e.group_id AS id, MIN(e.expires_at) AS min_exp
          FROM room_report_evidence e
          JOIN room_report_groups g ON g.id = e.group_id
          WHERE e.purged_at IS NULL AND e.expires_at <= ? AND g.closed_at IS NULL AND g.target_account_class = 'normal'
          GROUP BY e.group_id
          ORDER BY min_exp ASC, e.group_id ASC LIMIT ?
        `).bind(now + expiringLeadMs, limit).all<{ id: string }>()
      : Promise.resolve({ results: [] as Array<{ id: string }> }),
    limit > 0
      ? db.prepare(`
          SELECT g.id FROM room_report_groups g
          WHERE ${unreviewableWhere}
          ORDER BY g.due_at ASC, g.id ASC LIMIT ?
        `).bind(limit).all<{ id: string }>()
      : Promise.resolve({ results: [] as Array<{ id: string }> }),
  ]);

  return {
    overdue: { total: overdueCount?.n ?? 0, groupIds: overdueIds.results.map((r) => r.id) },
    expiring: { total: expiringCount?.n ?? 0, groupIds: expiringIds.results.map((r) => r.id) },
    unreviewable: { total: unreviewableCount?.n ?? 0, groupIds: unreviewableIds.results.map((r) => r.id) },
  };
}
