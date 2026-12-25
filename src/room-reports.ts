import { auditColumns, auditStmtIfChanged } from "./audit";
import { normalizeRoomCode, normalizeRoomMemberId } from "./member-blocks";
import { operationOf } from "./moderation";
import { bumpOp } from "./ops-metrics";
import { HttpError, pickLocale, type Localized } from "./types";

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
/** Default max full-size (64 KB) urgent evidence snapshots stored per reporter per open group (configurable 1..20). */
export const MAX_URGENT_FULL_SNIPPETS_PER_GROUP = 8;
/** Total urgent evidence snapshots stored per reporter per open group (9th..30th stored compact <= 8 KB; 31st+ explicitly reported as not stored). */
export const MAX_URGENT_TOTAL_SNIPPETS_PER_GROUP = 30;
/** Compact cap ~8 KB so a full 2,000-char CJK anchored message (~6.2 KB) is NEVER truncated while still bounding DB size. */
export const COMPACT_URGENT_EVIDENCE_BYTES = 8_192;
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
  id: string | null;
  groupId: string;
  reason: RoomReportReason;
  createdAt: number;
  status: "received" | "not_stored_case_open";
  stored: boolean;
  appended: boolean;
  compactCapped?: boolean;
  replaced?: boolean;
  replay?: boolean;
  deduplicated?: boolean;
  overflowCounted?: boolean;
}

export interface MyRoomReportItem {
  id: string;
  groupId: string;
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
    payload = buildJson(selected, isCompact);
  }
  if (!isCompact && encoder.encode(payload).byteLength > maxBytes && selected.length === 1) {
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
    SELECT id, group_id, room_code, target_room_member_id, anchor_seq, reason, note, created_at, closed_at
    FROM room_reports
    WHERE reporter_member_id = ? AND operation_id = ?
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
    reason: priorOp.reason,
    createdAt: priorOp.created_at,
    status: "received",
    stored: true,
    appended: false,
    replay: true,
  };
}

type PriorOverflowAudit = {
  subject_kind: string;
  subject_id: string;
  action: string;
  after_json: string;
  created_at: number;
};

async function findPriorAuditOp(db: D1Database, reporterId: string, operationId: string): Promise<PriorOverflowAudit | null> {
  return (await db
    .prepare("SELECT subject_kind, subject_id, action, after_json, created_at FROM audit_log WHERE actor_member_id = ? AND operation_id = ? LIMIT 1")
    .bind(reporterId, operationId)
    .first<PriorOverflowAudit>()) ?? null;
}

function replayOverflowAuditOrConflict(
  priorAudit: PriorOverflowAudit,
  expected: { roomCode: string; targetRoomMemberId: string; reason: RoomReportReason; anchorSeq: number | null; noteHash: string },
): SubmitRoomReportResult {
  if (priorAudit.subject_kind === "room_report" && priorAudit.action === "urgent_overflow_not_stored") {
    let after: Record<string, unknown> = {};
    try { after = JSON.parse(priorAudit.after_json || "{}"); } catch { after = {}; }
    if (
      after.roomCode === expected.roomCode &&
      after.targetRoomMemberId === expected.targetRoomMemberId &&
      after.reason === expected.reason &&
      (after.anchorSeq ?? null) === expected.anchorSeq &&
      after.noteHash === expected.noteHash
    ) {
      return {
        id: null,
        groupId: priorAudit.subject_id,
        reason: expected.reason,
        createdAt: priorAudit.created_at,
        status: "not_stored_case_open",
        stored: false,
        appended: false,
        overflowCounted: true,
        replay: true,
      };
    }
  }
  throw new HttpError(409, "room_report_operation_conflict");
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
  },
): Promise<{ reportTarget: string }> {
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
        joined_at, ended_at, report_until
      )
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
      ON CONFLICT(member_id, room_code) DO UPDATE SET
        card_id = COALESCE(excluded.card_id, member_recent_rooms.card_id),
        card_name = CASE WHEN excluded.card_name <> '' THEN excluded.card_name ELSE member_recent_rooms.card_name END,
        room_member_id = CASE WHEN excluded.room_member_id <> '' THEN excluded.room_member_id ELSE member_recent_rooms.room_member_id END,
        report_token = CASE WHEN member_recent_rooms.report_token <> '' THEN member_recent_rooms.report_token ELSE excluded.report_token END,
        room_nickname = CASE WHEN excluded.room_nickname <> '' THEN excluded.room_nickname ELSE member_recent_rooms.room_nickname END,
        room_avatar = CASE WHEN excluded.room_avatar <> '' THEN excluded.room_avatar ELSE member_recent_rooms.room_avatar END,
        ended_at = COALESCE(excluded.ended_at, member_recent_rooms.ended_at),
        report_until = CASE
          WHEN excluded.ended_at IS NOT NULL THEN excluded.report_until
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
 * Lists rooms this member participated in that are still within their report retention window,
 * including each room's non-expired peers (`peers`: in-room nickname, avatar, and per-room opaque
 * report-only token `reportTarget`; NEVER includes self, site `handle`, or internal `member_id`).
 */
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

  return results.map((r) => ({
    roomCode: r.room_code,
    cardId: r.card_id,
    cardName: r.card_name,
    joinedAt: r.joined_at,
    endedAt: r.ended_at,
    reportUntil: r.report_until,
    peers: (peersByRoom.get(r.room_code) ?? []).map((x) => x.peer),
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
    targetMemberId?: unknown;
    /** Optional per-room opaque report-only token (`rpt_*`) from `GET /v1/me/recent-rooms`. */
    reportTarget?: unknown;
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
    if (reason === "minor") {
      throw new HttpError(400, "invalid_arguments");
    }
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

  const noteHash = await sha256Hex(note, 8);
  const expectedOverflowOp = { roomCode, targetRoomMemberId: resolvedBridgeTargetId, reason, anchorSeq, noteHash };
  const priorAudit = await findPriorAuditOp(db, input.reporterId, operationId);
  if (priorAudit) return replayOverflowAuditOrConflict(priorAudit, expectedOverflowOp);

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

    const isUrgent = reason === "minor";
    // Hash strictly over what is ACTUALLY stored (`fullHash` for full snapshots, `compactHash` for
    // compact snapshots). A cropped-out message from an earlier compact snapshot can NEVER be
    // falsely deduplicated (Round 3 #1)!
    const fullEvidenceHash = await sha256Hex(sanitized.contentCanonical, 16);
    let evidenceHash = fullEvidenceHash;
    let messagesJson = sanitized.payload;
    let isCompactUrgent = false;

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

    // Closed-case dedup (Round 2 #1 + Round 3 #1): ONLY deduplicate for the SAME reporter AND ONLY
    // when the prior closed report's severity is NOT lower than this submission, comparing strictly
    // against the actually-stored evidence hash (which is guaranteed to contain `anchorSeq` because
    // `sanitized.messages` already validated `anchorSeq` and hashes identically!).
    if (!openGroup && replaceReportId === null) {
      const priorClosed = await db.prepare(`
        SELECT id, group_id, reason, created_at
        FROM room_reports
        WHERE room_code = ? AND target_member_id = ? AND reporter_member_id = ? AND evidence_hash = ? AND closed_at IS NOT NULL
          AND (? = 0 OR reason = 'minor')
        LIMIT 1
      `).bind(roomCode, evidence.targetAccountKey, input.reporterId, fullEvidenceHash, isUrgent ? 1 : 0).first<{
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

    const urgentPrior = myPriorInGroup.filter((r) => r.reason === "minor");
    const normalPrior = myPriorInGroup.filter((r) => r.reason !== "minor");

    let isAppend = myPriorInGroup.length > 0;
    const isNormalFollowup = normalPrior.length > 0;

    // Round 2 #2 + Round 3 #1/#2/#4: 3-tier honest urgent evidence cap per reporter per open group:
    // - 1..evidenceLimit (default 8): full snapshot (<= 64 KB), hash = fullEvidenceHash
    // - evidenceLimit+1..30: compact snapshot centered on anchor/target (<= 8 KB, full anchored msg intact,
    //   compactCapped: true), hash = compactEvidenceHash (ONLY what is actually stored!)
    // - 31st+: NEVER roll-overwrite prior evidence, NEVER claim status="received", NEVER bump group
    //   `revision` (so spam cannot block reviewer closure!), and cap overflow `audit_log` writes to at most
    //   1 row per reporter per group per 10 minutes! If the group closed concurrently (`changes === 0`),
    //   fall through to open a brand-new group and store the full evidence!
    if (isUrgent && openGroup) {
      const evidenceLimit = await readRoomReportEvidenceLimit(db);
      const totalUrgentCap = Math.max(evidenceLimit, MAX_URGENT_TOTAL_SNIPPETS_PER_GROUP);

      const willCompact = urgentPrior.length >= evidenceLimit;
      const compactSanitized = willCompact
        ? buildSanitizedEvidence(evidence, anchorSeq, COMPACT_URGENT_EVIDENCE_BYTES)
        : null;
      const compactEvidenceHash = compactSanitized
        ? await sha256Hex(compactSanitized.contentCanonical, 16)
        : null;

      // Deduplicate ONLY when a prior stored snapshot has the exact same stored content hash
      // (either the full snapshot containing anchorSeq OR the exact same compact snapshot containing anchorSeq)!
      const sameUrgent = urgentPrior.find(
        (r) =>
          r.evidence_hash !== null &&
          (r.evidence_hash === fullEvidenceHash || (compactEvidenceHash !== null && r.evidence_hash === compactEvidenceHash)),
      );
      if (sameUrgent) {
        shouldReleaseLock = true;
        await bumpOp(db, "room_reports", "dedup", "success").catch(() => undefined);
        return {
          id: sameUrgent.id,
          groupId: openGroup.id,
          reason: sameUrgent.reason,
          createdAt: sameUrgent.created_at,
          status: "received",
          stored: true,
          appended: false,
          deduplicated: true,
        };
      }

      if (urgentPrior.length >= totalUrgentCap) {
        const auditWindowCutoff = input.now - ROOM_REPORT_SHORT_WINDOW_MS;
        const overflowAuditId = crypto.randomUUID();
        const overflowWrites: D1PreparedStatement[] = [
          // Round 3 #2: DO NOT increment `revision` here so overflow spam cannot cause 409 on reviewer close!
          db.prepare(`
            UPDATE room_report_groups
            SET extra_urgent_count = extra_urgent_count + 1
            WHERE id = ? AND closed_at IS NULL
          `).bind(openGroup.id),
          // Cap overflow audit rows to at most 1 per reporter per group per 10 minutes (uses audit_log_subject index).
          db.prepare(`
            INSERT INTO audit_log ${auditColumns}
            SELECT ?1, 'room_report', ?2, ?3, 'human', 'urgent_overflow_not_stored', '', '{}', ?4, ?5, ?6
            WHERE changes() > 0
              AND NOT EXISTS (
                SELECT 1 FROM audit_log a
                WHERE a.subject_kind = 'room_report'
                  AND a.subject_id = ?2
                  AND a.created_at > ?7
                  AND a.actor_member_id = ?3
                  AND a.action = 'urgent_overflow_not_stored'
              )
          `).bind(
            overflowAuditId,
            openGroup.id,
            input.reporterId,
            JSON.stringify({
              roomCode,
              targetRoomMemberId: resolvedBridgeTargetId,
              reason: "minor",
              anchorSeq,
              noteHash,
              stored: false,
            }),
            operationId,
            input.now,
            auditWindowCutoff,
          ),
        ];
        let overflowRes: D1Result[] | null = null;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            overflowRes = await db.batch(overflowWrites);
            break;
          } catch (err) {
            if (/UNIQUE constraint/.test(String(err))) {
              shouldReleaseLock = true;
              const racedAudit = await findPriorAuditOp(db, input.reporterId, operationId);
              if (racedAudit) return replayOverflowAuditOrConflict(racedAudit, expectedOverflowOp);
              throw new HttpError(409, "room_report_operation_conflict");
            }
            if (attempt === 0) {
              const maybeCommitted = await findPriorAuditOp(db, input.reporterId, operationId).catch(() => null);
              if (maybeCommitted) {
                shouldReleaseLock = true;
                return replayOverflowAuditOrConflict(maybeCommitted, expectedOverflowOp);
              }
              continue;
            }
            console.error("room_report_storage_failed");
            await bumpOp(db, "room_reports", "submit", "error").catch(() => undefined);
            throw new HttpError(503, "room_report_storage_failed");
          }
        }

        if (overflowRes && (overflowRes[0]?.meta.changes ?? 0) > 0) {
          shouldReleaseLock = true;
          await bumpOp(db, "room_reports", "urgent_cap", "alerted").catch(() => undefined);
          return {
            id: null,
            groupId: openGroup.id,
            reason: "minor",
            createdAt: input.now,
            status: "not_stored_case_open",
            stored: false,
            appended: false,
            overflowCounted: true,
          };
        }
        // Group was closed concurrently before UPDATE ran -> fall through to create a new open group
        // and store this urgent submission in full!
        isAppend = false;
      } else if (compactSanitized && compactEvidenceHash) {
        isCompactUrgent = true;
        messagesJson = compactSanitized.payload;
        evidenceHash = compactEvidenceHash;
      }
    }

    const expiresAt = input.now + DEFAULT_EVIDENCE_ORPHAN_EXPIRY_MS;

    // 3. Explicit replacement path (normal snippets only; NEVER overwrites urgent 'minor' reports!).
    // Round 2 #6: rate limit is pre-checked read-only and incremented INSIDE db.batch so D1 write failure
    // never burns rate-limit quota; shares identical 1-short-retry + keep-DO-lock + error metric discipline!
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
      if (await isGameRateLimitExhausted(db, "room_report_replace_10m", input.reporterId, replaceBucket, ROOM_REPORT_REPLACE_WINDOW_LIMIT)) {
        shouldReleaseLock = true;
        await bumpOp(db, "room_reports", "replace", "rate_limited").catch(() => undefined);
        throw new HttpError(429, "room_report_rate_limited");
      }

      const auditId = crypto.randomUUID();
      const MINE = "EXISTS (SELECT 1 FROM audit_log WHERE id = ?)";
      const replaceWrites: D1PreparedStatement[] = [
        db.prepare(`
          UPDATE room_reports
          SET anchor_seq = ?1, evidence_hash = ?2, reason = ?3, note = ?4, operation_id = ?5, created_at = ?6
          WHERE id = ?7 AND group_id = ?8 AND reporter_member_id = ?9
            AND closed_at IS NULL AND reason <> 'minor'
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
        db.prepare(`
          INSERT INTO game_action_limits(operation, subject, bucket, count)
          SELECT 'room_report_replace_10m', ?1, ?2, 1 WHERE ${MINE}
          ON CONFLICT(operation, subject) DO UPDATE SET
            bucket = excluded.bucket,
            count = CASE WHEN game_action_limits.bucket = excluded.bucket THEN game_action_limits.count + 1 ELSE 1 END
        `).bind(input.reporterId, replaceBucket, auditId),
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
        reason,
        createdAt: input.now,
        status: "received",
        stored: true,
        appended: true,
        replaced: true,
      };
    }

    // 4. Normal-category rate limits & per-target 3-snippet cap (urgent 'minor' ALWAYS accepted).
    // Uses `isNormalFollowup` (normalPrior.length > 0), NOT `isAppend`, so submitting an urgent 'minor'
    // report first CANNOT bypass daily or 10-minute normal limits!
    // Short 10-minute rate limit is pre-checked read-only here and committed atomically inside db.batch
    // so transient D1 outages NEVER burn a reporter's rate-limit quota!
    const needsShortRateLimit = !isUrgent && !isNormalFollowup;
    const shortBucket = Math.floor(input.now / ROOM_REPORT_SHORT_WINDOW_MS);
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
        if (await isGameRateLimitExhausted(db, "room_report_10m", input.reporterId, shortBucket, ROOM_REPORT_SHORT_WINDOW_LIMIT)) {
          shouldReleaseLock = true;
          await bumpOp(db, "room_reports", "submit", "rate_limited").catch(() => undefined);
          throw new HttpError(429, "room_report_rate_limited");
        }
      } else if (normalPrior.length >= MAX_FOLLOWUP_SNIPPETS_PER_TARGET) {
        shouldReleaseLock = true;
        const oldest = normalPrior[0];
        throw new HttpError(409, "room_report_snippet_limit", undefined, {
          oldest: { id: oldest.id, reason: oldest.reason, createdAt: oldest.created_at },
        });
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
    const writes: D1PreparedStatement[] = [
      needsShortRateLimit
        ? db.prepare(`
            INSERT OR IGNORE INTO room_report_groups (
              id, room_code, target_member_id, target_account_class, card_id, card_name, card_version, restricted, room_ended_at,
              created_at, due_at, priority, count, revision
            )
            SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 0, 0
            WHERE NOT EXISTS (
              SELECT 1 FROM game_action_limits
              WHERE operation = 'room_report_10m' AND subject = ?13 AND bucket = ?14 AND count >= ?15
            )
          `).bind(
            fallbackGroupId,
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
            priority,
            input.reporterId,
            shortBucket,
            ROOM_REPORT_SHORT_WINDOW_LIMIT,
          )
        : db.prepare(`
            INSERT OR IGNORE INTO room_report_groups (
              id, room_code, target_member_id, target_account_class, card_id, card_name, card_version, restricted, room_ended_at,
              created_at, due_at, priority, count, revision
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 0, 0)
          `).bind(
            fallbackGroupId,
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
            priority,
          ),
      needsShortRateLimit
        ? db.prepare(`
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
          )
        : db.prepare(`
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
            resolvedBridgeTargetId,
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
        SELECT ?1, ${resolvedGroupSql}, ?4, ?5, ?6
        WHERE EXISTS (SELECT 1 FROM room_reports r WHERE r.id = ?1)
      `).bind(reportId, roomCode, evidence.targetAccountKey, messagesJson, input.now, expiresAt),
      db.prepare(`
        UPDATE room_report_groups
        SET count = count + 1,
            revision = revision + 1,
            priority = MAX(priority, ?3),
            due_at = MIN(due_at, ?4),
            room_ended_at = COALESCE(room_ended_at, ?5),
            restricted = MAX(restricted, ?6),
            card_name = CASE WHEN card_name <> '' THEN card_name ELSE ?7 END
        WHERE room_code = ?1 AND target_member_id = ?2 AND closed_at IS NULL
          AND ${REPORT_COMMITTED}
      `).bind(roomCode, evidence.targetAccountKey, priority, dueAt, evidence.roomEndedAt, evidence.restricted ? 1 : 0, snapshotCardName, reportId),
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
        SELECT ?1, 'room_report', g.id, ?4, 'human', ?5, '', '{}', ?6, ?7, ?8
        FROM room_report_groups g
        WHERE g.room_code = ?2 AND g.target_member_id = ?3 AND g.closed_at IS NULL
          AND ${REPORT_COMMITTED}
      `).bind(
        auditId,
        roomCode,
        evidence.targetAccountKey,
        input.reporterId,
        isAppend ? "evidence_appended" : "received",
        JSON.stringify({ reportId, reason, priority, ...(isCompactUrgent ? { compactCapped: true } : {}) }),
        operationId,
        input.now,
        reportId,
      ),
    ];

    if (isUrgent && reporterClass === "normal" && targetClass === "normal") {
      writes.push(
        db.prepare(`
          INSERT OR IGNORE INTO room_report_alerts (group_id, next_at)
          SELECT id, ?3 FROM room_report_groups
          WHERE room_code = ?1 AND target_member_id = ?2 AND closed_at IS NULL
            AND ${REPORT_COMMITTED}
        `).bind(roomCode, evidence.targetAccountKey, input.now, reportId),
      );
    }

    if (needsShortRateLimit) {
      writes.push(
        db.prepare(`
          INSERT INTO game_action_limits(operation, subject, bucket, count)
          SELECT 'room_report_10m', ?1, ?2, 1 WHERE ${REPORT_COMMITTED}
          ON CONFLICT(operation, subject) DO UPDATE SET
            bucket = excluded.bucket,
            count = CASE WHEN game_action_limits.bucket = excluded.bucket THEN game_action_limits.count + 1 ELSE 1 END
        `).bind(input.reporterId, shortBucket, reportId),
      );
    }

    // Blocker 5 + Round 2 #6: short retry (1 retry) on transient D1 errors; if persistence still fails,
    // keep DO retention lock intact (`shouldReleaseLock = false`), record ops_metrics error, and return 503.
    let submitRes: D1Result[] = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        submitRes = await db.batch(writes);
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
                stored: true,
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

    if (needsShortRateLimit && !(submitRes[1]?.meta.changes)) {
      shouldReleaseLock = true;
      await bumpOp(db, "room_reports", "submit", "rate_limited").catch(() => undefined);
      throw new HttpError(429, "room_report_rate_limited");
    }

    shouldReleaseLock = true;
    const saved = await db.prepare("SELECT group_id FROM room_reports WHERE id = ?").bind(reportId).first<{ group_id: string }>();
    const finalGroupId = saved?.group_id ?? fallbackGroupId;

    await bumpOp(db, "room_reports", isAppend ? "append" : "submit", "success").catch(() => undefined);
    if (isCompactUrgent) {
      await bumpOp(db, "room_reports", "urgent_cap", "alerted").catch(() => undefined);
    }

    return {
      id: reportId,
      groupId: finalGroupId,
      reason,
      createdAt: input.now,
      status: "received",
      stored: true,
      appended: isAppend,
      ...(isCompactUrgent ? { compactCapped: true } : {}),
    };
  } finally {
    await releaseLock();
  }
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
    SELECT r.id, r.group_id, g.card_name, c.names AS card_names, r.reason, r.created_at, g.closed_at, g.result
    FROM room_reports r
    JOIN room_report_groups g ON g.id = r.group_id
    LEFT JOIN cards c ON c.id = g.card_id
    WHERE r.reporter_member_id = ?
    ORDER BY r.created_at DESC, r.id ASC
    LIMIT ? OFFSET ?
  `).bind(reporterId, pageSize + 1, offset).all<{
    id: string;
    group_id: string;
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
  //    b) Evidence approaching/past `expires_at` (`expiring_open`).
  //    c) Unreviewable open normal cases where ALL active non-agent human reviewers are recused or ineligible (`unreviewable_open`).
  const [overdueOpen, expiringOpen, unreviewableOpen] = await Promise.all([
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
    `).bind(now + EXPIRING_OPEN_ALERT_LEAD_MS).first<{ n: number }>(),
    db.prepare(`
      SELECT COUNT(*) AS n
      FROM room_report_groups g
      WHERE g.closed_at IS NULL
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
    `).first<{ n: number }>(),
  ]);
  const overdueOpenAlerts = overdueOpen?.n ?? 0;
  const expiringOpenAlerts = expiringOpen?.n ?? 0;
  const unreviewableOpenAlerts = unreviewableOpen?.n ?? 0;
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
