import { SITE_HOSTS } from "../shared/site-hosts";
import { auditStmt, type ActorKind } from "./audit";
import { bumpOp } from "./ops-metrics";
import { HttpError } from "./types";

/**
 * Main-site operational settings & snapshot builder for multiplayer room pre-delivery text rules
 * (D-20261225-21, Batch 1: friend rooms).
 *
 * Storage: ZERO new tables and ZERO schema migrations.
 * - Operational settings live in `community_settings` under key `room_text_rules` (JSON).
 * - Strictly monotonic snapshot version lives in `community_settings` under key `room_text_rules_version`.
 * - Advertising words reuse `comment_keywords` (`category = 'advertising'`), minus `roomTextExcludedKeywords`.
 * - Official own domains (`ownHosts`) come from `../shared/site-hosts` (`SITE_HOSTS`) and are carried
 *   inside the server-to-server snapshot so `moonstage` never hardcodes a duplicate domain list.
 * - Self-contained for public `hearthroom` CI (no runtime import from `stage/`), structurally identical
 *   to `RoomTextRulesSnapshot` in `moonstage/src/common/room-text.ts`.
 */
export const ROOM_TEXT_RULES_SETTING_KEY = "room_text_rules";
export const ROOM_TEXT_RULES_VERSION_KEY = "room_text_rules_version";

const MAX_EXCLUDED_KEYWORDS = 200;
const MAX_KEYWORD_LEN = 100;

const WS_CONTROL_RE = /[\u0009-\u000D]/g;
const STRIP_INVISIBLE_RE =
  /[\u0000-\u0008\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0]/g;

/** Matches `toCompareCopy` in `moonstage/src/common/room-text.ts`. */
export function normalizeRoomTextWord(text: string): string {
  return text.replace(WS_CONTROL_RE, " ").normalize("NFKC").toLowerCase().replace(STRIP_INVISIBLE_RE, "");
}

export interface RoomTextRulesConfig {
  enabled: boolean;
  words: readonly string[];
  ownHosts: readonly string[];
  maxExternalLinks: number | null;
  memberRate: { max: number; windowMs: number } | null;
  leadRate: { minMax: number; perCapacity: number; windowMs: number } | null;
  repeat: { maxConsecutive: number; windowMs: number } | null;
  blockInvisible: boolean;
}

export interface RoomTextRulesSnapshot {
  version: number;
  digest: string;
  rules: RoomTextRulesConfig;
}

export interface RoomTextRulesAdminSettings {
  textRulesEnabled: boolean;
  roomTextMaxExternalLinks: number | null;
  roomTextExcludedKeywords: string[];
  memberRateMax: number | null;
  memberRateWindowMs: number;
  leadRateMinMax: number | null;
  leadRatePerCapacity: number;
  leadRateWindowMs: number;
  repeatMaxConsecutive: number | null;
  repeatWindowMs: number;
  blockInvisible: boolean;
}

export const DEFAULT_ROOM_TEXT_RULES_ADMIN_SETTINGS: Readonly<RoomTextRulesAdminSettings> = Object.freeze({
  textRulesEnabled: true,
  roomTextMaxExternalLinks: 1,
  roomTextExcludedKeywords: [],
  memberRateMax: 10,
  memberRateWindowMs: 10_000,
  leadRateMinMax: 20,
  leadRatePerCapacity: 2,
  leadRateWindowMs: 10_000,
  repeatMaxConsecutive: 3,
  repeatWindowMs: 15_000,
  blockInvisible: true,
});

const ALLOWED_KEYS = new Set<string>(Object.keys(DEFAULT_ROOM_TEXT_RULES_ADMIN_SETTINGS));

function cloneDefaults(): RoomTextRulesAdminSettings {
  return {
    ...DEFAULT_ROOM_TEXT_RULES_ADMIN_SETTINGS,
    roomTextExcludedKeywords: [],
  };
}

function parseIntInRange(v: unknown, min: number, max: number): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) {
    throw new HttpError(400, "invalid_settings");
  }
  return v;
}

function parseNullableIntInRange(v: unknown, min: number, max: number): number | null {
  if (v === null) return null;
  return parseIntInRange(v, min, max);
}

function parseExcludedKeywords(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > MAX_EXCLUDED_KEYWORDS) {
    throw new HttpError(400, "invalid_settings");
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of v) {
    if (typeof item !== "string") throw new HttpError(400, "invalid_settings");
    const trimmed = item.trim();
    if (!trimmed || [...trimmed].length > MAX_KEYWORD_LEN) {
      throw new HttpError(400, "invalid_settings");
    }
    const key = normalizeRoomTextWord(trimmed).trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function validateAndMergeSettings(
  current: RoomTextRulesAdminSettings,
  patch: Record<string, unknown>,
): RoomTextRulesAdminSettings {
  for (const k of Object.keys(patch)) {
    if (!ALLOWED_KEYS.has(k)) throw new HttpError(400, "invalid_settings");
  }
  const next: RoomTextRulesAdminSettings = {
    ...current,
    roomTextExcludedKeywords: [...current.roomTextExcludedKeywords],
  };
  if (Object.hasOwn(patch, "textRulesEnabled")) {
    if (typeof patch.textRulesEnabled !== "boolean") throw new HttpError(400, "invalid_settings");
    next.textRulesEnabled = patch.textRulesEnabled;
  }
  if (Object.hasOwn(patch, "roomTextMaxExternalLinks")) {
    next.roomTextMaxExternalLinks = parseNullableIntInRange(patch.roomTextMaxExternalLinks, 0, 20);
  }
  if (Object.hasOwn(patch, "roomTextExcludedKeywords")) {
    next.roomTextExcludedKeywords = parseExcludedKeywords(patch.roomTextExcludedKeywords);
  }
  if (Object.hasOwn(patch, "memberRateMax")) {
    next.memberRateMax = parseNullableIntInRange(patch.memberRateMax, 1, 100);
  }
  if (Object.hasOwn(patch, "memberRateWindowMs")) {
    next.memberRateWindowMs = parseIntInRange(patch.memberRateWindowMs, 1_000, 60_000);
  }
  if (Object.hasOwn(patch, "leadRateMinMax")) {
    next.leadRateMinMax = parseNullableIntInRange(patch.leadRateMinMax, 1, 200);
  }
  if (Object.hasOwn(patch, "leadRatePerCapacity")) {
    next.leadRatePerCapacity = parseIntInRange(patch.leadRatePerCapacity, 1, 10);
  }
  if (Object.hasOwn(patch, "leadRateWindowMs")) {
    next.leadRateWindowMs = parseIntInRange(patch.leadRateWindowMs, 1_000, 60_000);
  }
  if (Object.hasOwn(patch, "repeatMaxConsecutive")) {
    next.repeatMaxConsecutive = parseNullableIntInRange(patch.repeatMaxConsecutive, 1, 20);
  }
  if (Object.hasOwn(patch, "repeatWindowMs")) {
    next.repeatWindowMs = parseIntInRange(patch.repeatWindowMs, 1_000, 120_000);
  }
  if (Object.hasOwn(patch, "blockInvisible")) {
    if (typeof patch.blockInvisible !== "boolean") throw new HttpError(400, "invalid_settings");
    next.blockInvisible = patch.blockInvisible;
  }
  return next;
}

function parseStoredSettings(raw: string | undefined): RoomTextRulesAdminSettings {
  const base = cloneDefaults();
  if (!raw) return base;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return base;
    const obj = parsed as Record<string, unknown>;
    const cleanPatch: Record<string, unknown> = {};
    for (const k of Object.keys(obj)) {
      if (ALLOWED_KEYS.has(k)) cleanPatch[k] = obj[k];
    }
    return validateAndMergeSettings(base, cleanPatch);
  } catch {
    return base;
  }
}

function parseStoredVersion(raw: string | undefined): number {
  if (!raw) return 1;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 1 ? n : 1;
}

/**
 * Prepared statement that atomically bumps `room_text_rules_version` in `community_settings`.
 * Starts at `2` when absent (since unset DB reads default version `1`), guaranteeing strictly
 * monotonic progression from the very first admin edit.
 */
export function bumpRoomTextRulesVersionStmt(db: D1Database, actorId: string, now: number): D1PreparedStatement {
  return db
    .prepare(
      "INSERT INTO community_settings (key, value, updated_by, updated_at) VALUES (?, '2', ?, ?) " +
        "ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT), updated_by = excluded.updated_by, updated_at = excluded.updated_at",
    )
    .bind(ROOM_TEXT_RULES_VERSION_KEY, actorId, now);
}

/**
 * Atomic conditional version bump for use inside the same `db.batch(...)` as an `auditStmtIfChanged`
 * write: bumps `room_text_rules_version` if and only if that exact audit row was inserted.
 */
export function bumpRoomTextRulesVersionIfAuditStmt(
  db: D1Database,
  actorId: string,
  now: number,
  auditId: string,
): D1PreparedStatement {
  return db
    .prepare(
      "INSERT INTO community_settings (key, value, updated_by, updated_at) " +
        "SELECT ?, '2', ?, ? WHERE EXISTS (SELECT 1 FROM audit_log WHERE id = ?) " +
        "ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT), updated_by = excluded.updated_by, updated_at = excluded.updated_at",
    )
    .bind(ROOM_TEXT_RULES_VERSION_KEY, actorId, now, auditId);
}

export async function readRoomTextRulesSettings(
  db: D1Database,
): Promise<{ settings: RoomTextRulesAdminSettings; version: number }> {
  const rows = await db
    .prepare("SELECT key, value FROM community_settings WHERE key IN (?, ?)")
    .bind(ROOM_TEXT_RULES_SETTING_KEY, ROOM_TEXT_RULES_VERSION_KEY)
    .all<{ key: string; value: string }>();
  let rawSettings: string | undefined;
  let rawVersion: string | undefined;
  for (const r of rows.results) {
    if (r.key === ROOM_TEXT_RULES_SETTING_KEY) rawSettings = r.value;
    else if (r.key === ROOM_TEXT_RULES_VERSION_KEY) rawVersion = r.value;
  }
  return {
    settings: parseStoredSettings(rawSettings),
    version: parseStoredVersion(rawVersion),
  };
}

export async function writeRoomTextRulesSettings(
  db: D1Database,
  patch: Record<string, unknown>,
  actor: { memberId: string; kind: ActorKind },
  operationId: string,
  now: number,
): Promise<{ settings: RoomTextRulesAdminSettings; version: number }> {
  const keys = Object.keys(patch);
  if (!keys.length) return readRoomTextRulesSettings(db);
  const { settings: before } = await readRoomTextRulesSettings(db);
  const after = validateAndMergeSettings(before, patch);

  await db.batch([
    db
      .prepare(
        "INSERT INTO community_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?) " +
          "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
      )
      .bind(ROOM_TEXT_RULES_SETTING_KEY, JSON.stringify(after), actor.memberId, now),
    bumpRoomTextRulesVersionStmt(db, actor.memberId, now),
    auditStmt(db, {
      subjectKind: "community_settings",
      subjectId: ROOM_TEXT_RULES_SETTING_KEY,
      actorMemberId: actor.memberId,
      actorKind: actor.kind,
      action: "update",
      before,
      after,
      operationId,
      now,
    }),
  ]);
  await bumpOp(db, "room_text_rules", "settings", "success");
  return readRoomTextRulesSettings(db);
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export interface RoomTextRulesSnapshotReadResult {
  unchanged: boolean;
  version: number;
  settings: RoomTextRulesAdminSettings;
  snapshot: RoomTextRulesSnapshot | null;
}

/**
 * Builds the server-to-server room text rules snapshot for `enter()` or the 10-minute suspension-recheck
 * piggyback. When `knownVersion >= version`, short-circuits in <= 2 D1 rows without reading `comment_keywords`.
 */
export async function readRoomTextRulesSnapshot(
  db: D1Database,
  options: { knownVersion?: number } = {},
): Promise<RoomTextRulesSnapshotReadResult> {
  const { settings, version } = await readRoomTextRulesSettings(db);
  if (
    typeof options.knownVersion === "number" &&
    Number.isInteger(options.knownVersion) &&
    options.knownVersion >= version
  ) {
    return { unchanged: true, version, settings, snapshot: null };
  }

  const kwRows = await db
    .prepare("SELECT pattern, match_key FROM comment_keywords WHERE category = 'advertising' ORDER BY id")
    .all<{ pattern: string; match_key: string | null }>();

  const excludedSet = new Set(
    settings.roomTextExcludedKeywords.map((w) => normalizeRoomTextWord(w).trim()).filter((w) => w.length > 0),
  );
  const activeWordSet = new Set<string>();
  for (const row of kwRows.results) {
    const normalized = normalizeRoomTextWord(row.match_key ?? row.pattern).trim();
    if (!normalized || excludedSet.has(normalized)) continue;
    activeWordSet.add(normalized);
  }
  const words = Array.from(activeWordSet).sort();

  const rules: RoomTextRulesConfig = {
    enabled: settings.textRulesEnabled,
    words,
    ownHosts: [...SITE_HOSTS],
    maxExternalLinks: settings.roomTextMaxExternalLinks,
    memberRate:
      settings.memberRateMax === null
        ? null
        : { max: settings.memberRateMax, windowMs: settings.memberRateWindowMs },
    leadRate:
      settings.leadRateMinMax === null
        ? null
        : {
            minMax: settings.leadRateMinMax,
            perCapacity: settings.leadRatePerCapacity,
            windowMs: settings.leadRateWindowMs,
          },
    repeat:
      settings.repeatMaxConsecutive === null
        ? null
        : { maxConsecutive: settings.repeatMaxConsecutive, windowMs: settings.repeatWindowMs },
    blockInvisible: settings.blockInvisible,
  };

  const digest = await sha256Hex(JSON.stringify({ version, rules }));
  return {
    unchanged: false,
    version,
    settings,
    snapshot: { version, digest, rules },
  };
}

/**
 * Fault-tolerant wrapper for `enter()` and 10-minute suspension-recheck piggyback.
 * On D1 failure, emits a low-cardinality error metric (best-effort) and returns `{ ok: false, snapshot: null }`
 * so the Room DO falls back cleanly to its SQLite cached snapshot (or words-only fail-open on cold open).
 */
export async function loadRoomTextRulesSnapshotSafe(
  db: D1Database,
  options: { knownVersion?: number } = {},
): Promise<
  | { ok: true; unchanged: boolean; version: number; snapshot: RoomTextRulesSnapshot | null }
  | { ok: false; unchanged: false; version: null; snapshot: null }
> {
  try {
    const res = await readRoomTextRulesSnapshot(db, options);
    return { ok: true, ...res };
  } catch {
    try {
      await bumpOp(db, "room_text_rules", "snapshot", "error");
    } catch {
      // Never block room entry if ops_metrics is also degraded.
    }
    return { ok: false, unchanged: false, version: null, snapshot: null };
  }
}

export async function recordRoomTextRuleOutcome(
  db: D1Database,
  operation: "snapshot" | "words" | "link" | "repeat" | "invisible" | "rate_limited",
  outcome: "success" | "unchanged" | "blocked" | "degraded" | "error",
): Promise<void> {
  await bumpOp(db, "room_text_rules", operation, outcome);
}
