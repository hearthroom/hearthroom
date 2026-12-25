import { HANDLE_RE } from "./members";
import { HttpError } from "./types";

/**
 * Player-to-player block list (2026-12-25-mp-report-block, D-20261225-17).
 *
 * - Cap defaults to 500 per blocker (configurable via `community_settings` key `memberBlockLimit`,
 *   hard-clamped to [1, 1000] to stay within the Room DO's MUTES_MAX=1000).
 * - Blocking NEVER notifies the blocked user and NEVER exposes internal `members.id` to browsers.
 * - Inside an active room, the host page passes `{ roomCode, targetMemberId }`; the server resolves
 *   `targetMemberId -> members.id` server-to-server via `RoomBlockSyncBridge` and pushes the updated
 *   block list via `setMutes` so the blocker's room immediately folds messages.
 */
export const DEFAULT_MEMBER_BLOCK_LIMIT = 500;
export const MAX_MEMBER_BLOCK_LIMIT = 1000;
export const MEMBER_BLOCK_LIMIT_SETTING_KEY = "memberBlockLimit";
const PAGE_MAX = 100;
const PAGE_DEFAULT = 50;
const ROOM_CODE_RE = /^[A-Z0-9]{6,20}$/;
const ROOM_MEMBER_ID_RE = /^[A-Za-z0-9_-]{2,64}$/;

export interface RoomBlockSyncBridge {
  /** Resolves a room-local memberId to internal `members.id` after confirming requester is in that room. */
  resolveMemberAccount(roomCode: string, requesterAccountKey: string, targetMemberId: string): Promise<string | null>;
  /** Pushes blocker's latest full block list into an active Room DO so `muted` updates immediately. */
  setMutes(roomCode: string, accountKey: string, mutes: string[]): Promise<void>;
}

export interface BlockedMemberItem {
  handle: string;
  displayName: string;
  avatarUrl: string;
  createdAt: number;
}

export interface BlockListResult {
  items: BlockedMemberItem[];
  hasNext: boolean;
  total: number;
  limit: number;
}

export interface BlockActionResult {
  blocked: boolean;
  alreadyBlocked?: boolean;
  handle: string;
}

export function normalizeRoomCode(raw: unknown): string | null {
  if (raw == null || raw === "") return null;
  if (typeof raw !== "string") throw new HttpError(400, "invalid_arguments");
  const code = raw.trim().toUpperCase();
  if (!ROOM_CODE_RE.test(code)) throw new HttpError(400, "invalid_arguments");
  return code;
}

export function normalizeRoomMemberId(raw: unknown): string {
  if (typeof raw !== "string") throw new HttpError(400, "invalid_arguments");
  const id = raw.trim();
  if (!ROOM_MEMBER_ID_RE.test(id)) throw new HttpError(400, "invalid_arguments");
  return id;
}

export function normalizeHandle(raw: unknown): string {
  if (typeof raw !== "string") throw new HttpError(400, "invalid_arguments");
  const handle = raw.trim().replace(/^@/, "").toLowerCase();
  if (!HANDLE_RE.test(handle)) throw new HttpError(400, "invalid_arguments");
  return handle;
}

/** Reads configured block-list cap from `community_settings`, falling back to 500 (max 1000). */
export async function readBlockLimit(db: D1Database): Promise<number> {
  const row = await db
    .prepare("SELECT value FROM community_settings WHERE key = ?")
    .bind(MEMBER_BLOCK_LIMIT_SETTING_KEY)
    .first<{ value: string }>();
  if (!row) return DEFAULT_MEMBER_BLOCK_LIMIT;
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    return DEFAULT_MEMBER_BLOCK_LIMIT;
  }
  if (typeof parsed !== "number" || !Number.isInteger(parsed) || parsed < 1) {
    return DEFAULT_MEMBER_BLOCK_LIMIT;
  }
  return Math.min(MAX_MEMBER_BLOCK_LIMIT, parsed);
}

/**
 * Full list of `members.id` blocked by `blockerMemberId` (bounded by cap <= 1000).
 * Passed to the Room DO on `enter` / `preview` / `next` / `setMutes`; NEVER sent to browsers.
 */
export async function listBlockedIds(db: D1Database, blockerMemberId: string, limit?: number): Promise<string[]> {
  const cap = Math.min(MAX_MEMBER_BLOCK_LIMIT, Math.max(1, limit ?? await readBlockLimit(db)));
  const { results } = await db
    .prepare("SELECT blocked_member_id FROM member_blocks WHERE blocker_member_id = ? ORDER BY created_at DESC LIMIT ?")
    .bind(blockerMemberId, cap)
    .all<{ blocked_member_id: string }>();
  return results.map((r) => r.blocked_member_id);
}

/** Public-safe paginated list of accounts blocked by `blockerMemberId` (no internal IDs). */
export async function listBlocks(
  db: D1Database,
  blockerMemberId: string,
  opts: { offset?: number; limit?: number } = {},
): Promise<BlockListResult> {
  const offset = Math.max(0, Math.min(MAX_MEMBER_BLOCK_LIMIT, Math.floor(opts.offset ?? 0)));
  const pageSize = Math.max(1, Math.min(PAGE_MAX, Math.floor(opts.limit ?? PAGE_DEFAULT)));
  const [cap, countRow, rows] = await Promise.all([
    readBlockLimit(db),
    db.prepare("SELECT COUNT(*) AS n FROM member_blocks WHERE blocker_member_id = ?").bind(blockerMemberId).first<{ n: number }>(),
    db.prepare(`
      SELECT m.handle, COALESCE(NULLIF(m.display_name, ''), m.handle) AS display_name,
             COALESCE(m.avatar_url, '') AS avatar_url, b.created_at
      FROM member_blocks b
      JOIN members m ON m.id = b.blocked_member_id
      WHERE b.blocker_member_id = ?
      ORDER BY b.created_at DESC, b.blocked_member_id ASC
      LIMIT ? OFFSET ?
    `).bind(blockerMemberId, pageSize + 1, offset).all<{ handle: string; display_name: string; avatar_url: string; created_at: number }>(),
  ]);
  const hasNext = rows.results.length > pageSize;
  const items = rows.results.slice(0, pageSize).map((r) => ({
    handle: r.handle,
    displayName: r.display_name,
    avatarUrl: r.avatar_url,
    createdAt: r.created_at,
  }));
  return { items, hasNext, total: countRow?.n ?? 0, limit: cap };
}

/** Bidirectional block check using primary & reverse indexes (supports future matchmaking). */
export async function isMutuallyBlocked(db: D1Database, memberA: string, memberB: string): Promise<boolean> {
  if (memberA === memberB) return false;
  const hit = await db.prepare(`
    SELECT 1 AS hit FROM member_blocks WHERE blocker_member_id = ?1 AND blocked_member_id = ?2
    UNION ALL
    SELECT 1 AS hit FROM member_blocks WHERE blocker_member_id = ?2 AND blocked_member_id = ?1
    LIMIT 1
  `).bind(memberA, memberB).first<{ hit: number }>();
  return Boolean(hit);
}

async function syncRoomMutesBestEffort(
  db: D1Database,
  blockerMemberId: string,
  roomCode: string | null | undefined,
  roomBridge: RoomBlockSyncBridge | null | undefined,
): Promise<void> {
  if (!roomCode || !roomBridge) return;
  try {
    const mutes = await listBlockedIds(db, blockerMemberId);
    await roomBridge.setMutes(roomCode, blockerMemberId, mutes);
  } catch {
    // Room may have ended concurrently; durable D1 block state is already committed.
  }
}

async function activeMemberById(db: D1Database, memberId: string): Promise<{ id: string; handle: string } | null> {
  const row = await db.prepare(`
    SELECT m.id, m.handle FROM members m
    WHERE m.id = ?
      AND m.account_class = 'normal'
      AND NOT EXISTS (SELECT 1 FROM legacy_account_fence f WHERE f.member_id = m.id)
  `).bind(memberId).first<{ id: string; handle: string }>();
  return row ?? null;
}

async function activeMemberByHandle(db: D1Database, handle: string): Promise<{ id: string; handle: string } | null> {
  const row = await db.prepare(`
    SELECT m.id, m.handle FROM members m
    WHERE m.handle = ?
      AND m.account_class = 'normal'
      AND NOT EXISTS (SELECT 1 FROM legacy_account_fence f WHERE f.member_id = m.id)
  `).bind(handle).first<{ id: string; handle: string }>();
  return row ?? null;
}

/**
 * Commits a one-way block (never notifies the blocked target).
 * Enforces the configurable cap atomically in SQL to prevent concurrent-insert overflow.
 */
export async function blockMemberById(
  db: D1Database,
  input: {
    blockerMemberId: string;
    targetMemberId: string;
    now: number;
    roomCode?: string | null;
    roomBridge?: RoomBlockSyncBridge | null;
  },
): Promise<BlockActionResult> {
  if (input.blockerMemberId === input.targetMemberId) {
    throw new HttpError(400, "cannot_block_self");
  }
  const target = await activeMemberById(db, input.targetMemberId);
  if (!target) throw new HttpError(404, "member_not_found");

  const existing = await db
    .prepare("SELECT 1 FROM member_blocks WHERE blocker_member_id = ? AND blocked_member_id = ?")
    .bind(input.blockerMemberId, target.id)
    .first();
  if (existing) {
    await syncRoomMutesBestEffort(db, input.blockerMemberId, input.roomCode, input.roomBridge);
    return { blocked: true, alreadyBlocked: true, handle: target.handle };
  }

  const limit = await readBlockLimit(db);
  const res = await db.prepare(`
    INSERT OR IGNORE INTO member_blocks (blocker_member_id, blocked_member_id, created_at)
    SELECT ?1, ?2, ?3
    WHERE (SELECT COUNT(*) FROM member_blocks WHERE blocker_member_id = ?1) < ?4
  `).bind(input.blockerMemberId, target.id, input.now, limit).run();

  if (!res.meta.changes) {
    const raced = await db
      .prepare("SELECT 1 FROM member_blocks WHERE blocker_member_id = ? AND blocked_member_id = ?")
      .bind(input.blockerMemberId, target.id)
      .first();
    if (raced) {
      await syncRoomMutesBestEffort(db, input.blockerMemberId, input.roomCode, input.roomBridge);
      return { blocked: true, alreadyBlocked: true, handle: target.handle };
    }
    throw new HttpError(409, "block_limit_reached");
  }

  await syncRoomMutesBestEffort(db, input.blockerMemberId, input.roomCode, input.roomBridge);
  return { blocked: true, alreadyBlocked: false, handle: target.handle };
}

export async function blockMemberByHandle(
  db: D1Database,
  input: {
    blockerMemberId: string;
    handle: unknown;
    now: number;
    roomCode?: string | null;
    roomBridge?: RoomBlockSyncBridge | null;
  },
): Promise<BlockActionResult> {
  const handle = normalizeHandle(input.handle);
  const target = await activeMemberByHandle(db, handle);
  if (!target) throw new HttpError(404, "member_not_found");
  return blockMemberById(db, {
    blockerMemberId: input.blockerMemberId,
    targetMemberId: target.id,
    now: input.now,
    roomCode: input.roomCode,
    roomBridge: input.roomBridge,
  });
}

/**
 * Blocks a participant identified only by room-local `targetMemberId` (e.g. `m_abc`),
 * resolving internal `members.id` server-to-server via the Room DO without leaking it.
 */
export async function blockRoomMember(
  db: D1Database,
  input: {
    blockerMemberId: string;
    roomCode: string;
    targetMemberId: unknown;
    now: number;
    roomBridge: RoomBlockSyncBridge | null | undefined;
  },
): Promise<BlockActionResult> {
  const code = normalizeRoomCode(input.roomCode);
  if (!code) throw new HttpError(400, "invalid_arguments");
  const roomMemberId = normalizeRoomMemberId(input.targetMemberId);
  if (!input.roomBridge) throw new HttpError(503, "room_service_unavailable");
  let targetAccountKey: string | null;
  try {
    targetAccountKey = await input.roomBridge.resolveMemberAccount(code, input.blockerMemberId, roomMemberId);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(503, "room_service_unavailable");
  }
  if (!targetAccountKey) throw new HttpError(404, "member_not_found");
  return blockMemberById(db, {
    blockerMemberId: input.blockerMemberId,
    targetMemberId: targetAccountKey,
    now: input.now,
    roomCode: code,
    roomBridge: input.roomBridge,
  });
}

export async function unblockMemberByHandle(
  db: D1Database,
  input: {
    blockerMemberId: string;
    handle: unknown;
    roomCode?: string | null;
    roomBridge?: RoomBlockSyncBridge | null;
  },
): Promise<BlockActionResult> {
  const handle = normalizeHandle(input.handle);
  // Look up by handle without active/fence filters so a blocker can always remove
  // rows they own even if the blocked target was later fenced or retired.
  const target = await db
    .prepare("SELECT id FROM members WHERE handle = ?")
    .bind(handle)
    .first<{ id: string }>();
  if (target) {
    await db
      .prepare("DELETE FROM member_blocks WHERE blocker_member_id = ? AND blocked_member_id = ?")
      .bind(input.blockerMemberId, target.id)
      .run();
  }
  await syncRoomMutesBestEffort(db, input.blockerMemberId, input.roomCode, input.roomBridge);
  return { blocked: false, handle };
}

/**
 * Explicit account-deletion cleanup for multiplayer safety tables:
 * - Deletes all blocks in BOTH directions (also enforced via FK ON DELETE CASCADE on `members`).
 * - Deletes active `room_mutes` (also enforced via FK ON DELETE CASCADE).
 * - Scrubs `reporter_member_id`, `reporter_code`, and closed personal `note` on `room_reports`
 *   while preserving open moderation cases and append-only `audit_log`.
 */
export async function purgeMemberMultiplayerData(db: D1Database, memberId: string): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM member_blocks WHERE blocker_member_id = ?").bind(memberId),
    db.prepare("DELETE FROM member_blocks WHERE blocked_member_id = ?").bind(memberId),
    db.prepare("DELETE FROM room_mutes WHERE member_id = ?").bind(memberId),
    db.prepare(`
      UPDATE room_reports
      SET reporter_member_id = NULL,
          reporter_code = 'deleted',
          note = CASE WHEN closed_at IS NOT NULL THEN '' ELSE note END
      WHERE reporter_member_id = ?
    `).bind(memberId),
  ]);
}
