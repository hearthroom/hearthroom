/**
 * 聯機房間卡片與擴充快照（獨立私有 bucket env.ROOM_SNAPSHOTS／hearthroom-room-snapshots）。
 * 整個 Worker 只有這個檔案碰 env.ROOM_SNAPSHOTS（測試會掃 src/ 檢查），絕不走公開路由或 r2.dev。
 */
import { Hono } from "hono";
import { API_PROXY_PREFIX } from "../shared/api-proxy";
import { ROOM_CODE_RE, roomApiProxyBase } from "../shared/room-proxy";
import { CARD_NUMBER, getCard, isAdult, type CardRow } from "./cards";
import { cardAssetHeaders } from "./card-asset-credential";
import { hostingKey } from "./hosting";
import { assertRegionCard, requireMember, viewerAllowsNsfw, viewerCountryRegion } from "./members";
import { bumpOp } from "./ops-metrics";
import { ARKOLINK_OPEN_API, DEFAULT_PROVIDER, edgeSecretOf, openApiBaseOf, type ProviderId } from "./providers";
import { testCardIdsForRows } from "./test-accounts";
import { HttpError, type Env } from "./types";
import { localWorkPolicies, readCurrentWorkPolicies } from "./work-read";

export { ROOM_CODE_RE, roomApiProxyBase };

export const ROOM_SNAPSHOT_PREFIX = "room-snapshots/";
/** 單份房間卡片快照上限：16 MiB（寫卡助手 2026-12-25 拍板）。 */
export const ROOM_SNAPSHOT_MAX_BYTES = 16 * 1024 * 1024;
/** 房間最長存活時間（D-20261225-11 規則 11：24 小時）。 */
export const ROOM_VERSION_MAX_TTL_MS = 24 * 60 * 60 * 1000;
/** 保留房預設保留天數與上限（1..90 天），設定鍵為 community_settings.roomSaveKeepDays。 */
export const ROOM_SAVE_DEFAULT_KEEP_DAYS = 30;
export const ROOM_SAVE_MAX_KEEP_DAYS = 90;
export const ROOM_SAVE_KEEP_DAYS_SETTING_KEY = "roomSaveKeepDays";
/** 主站 D1 快照到期緩衝：保留房從最後有人離開才算 30 天，主站從 /enter 起算，多留 25 小時避免早於房間到期。 */
export const ROOM_SAVE_D1_BUFFER_MS = 25 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export async function readRoomSaveKeepDays(db: D1Database): Promise<number> {
  const row = await db.prepare("SELECT value FROM community_settings WHERE key = ?").bind(ROOM_SAVE_KEEP_DAYS_SETTING_KEY).first<{ value: string }>();
  if (!row) return ROOM_SAVE_DEFAULT_KEEP_DAYS;
  try {
    const parsed: unknown = JSON.parse(row.value);
    if (typeof parsed === "number" && Number.isInteger(parsed) && parsed >= 1) {
      return Math.min(ROOM_SAVE_MAX_KEEP_DAYS, parsed);
    }
  } catch { /* 沿用預設 */ }
  return ROOM_SAVE_DEFAULT_KEEP_DAYS;
}
/** 版本代號長度上限（與 SDK 線約定：64 字內，只比對是否相同）。 */
export const ROOM_VERSION_TOKEN_MAX = 64;

const ROOM_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ZERO_UUID = "00000000-0000-0000-0000-000000000000";
const SWEEP_EXPIRED_ROOMS_LIMIT = 100;
const SWEEP_ORPHAN_SNAPSHOTS_LIMIT = 50;
const OPENING_PATH_RE = /^\/open\/v1\/role\/author-asset\/opening(?:\?|$)/;
const PRIVATE_DETAIL_KEYS = new Set([
  "roleDetailDesc", "roleDetailDescEn", "roleDetailDescJa", "roleDetailDescKo",
  "jailbreak", "customInstructions", "outputContract", "roleOutputContract",
  "systemPrompt", "modelPrefer", "model",
  "talkExample", "cardMeta", "responseDefaults", "contexts", "tools", "main",
  "takedownReason",
]);
const PRIVATE_WORLD_KEYS = new Set([
  "description", "detail", "prompt", "lore", "entries", "worldbook", "systemPrompt",
]);
/** 明確白名單：只留 Provider authorAssetView 的畫面與腳本欄位，絕不把房主個人資料或額外設定收進快照。 */
const AUTHOR_ASSET_ALLOWLIST = new Set([
  "rules", "mountTrigger", "mountLayer", "pageMode", "cardFormat",
  "sharedState", "openingPage", "openingMode", "status", "version",
  "rejectReason", "variants", "openingPageBytes", "openingPageUrl",
  "openingPageExpired", "cardCss", "cardCssDialect", "workshopHash", "features",
]);
const encoder = new TextEncoder();

export interface RoomMembershipInfo {
  roomId: string;
  version: string;
  from?: string | null;
}

/**
 * 查詢某位成員當下是否仍在指定房間內（對齊 SDK 線房間服務的 `membership(accountKey)`）。
 * 人還在房裡（含斷線中）才回 `{ roomId, version, from }`；沒進過、離開、被移出、房間結束都回 `null`。
 * 預設 fail-closed（未綁定房間服務時一律回 null）。
 */
export interface RoomMembershipGateway {
  membership(env: Env, roomCode: string, accountKey: string): Promise<RoomMembershipInfo | null>;
  /** 這張卡不能再玩了：請房間開始倒數結束（重複叫沒關係）。回 true 表示房間還開著，原本的成員仍可載入並存檔。 */
  withdraw?(env: Env, roomId: string): Promise<boolean>;
}

const defaultMembershipGateway: RoomMembershipGateway = {
  async membership() {
    return null;
  },
};

let activeMembershipGateway: RoomMembershipGateway = defaultMembershipGateway;

export const roomMembershipGateway: RoomMembershipGateway = {
  membership(env, roomCode, accountKey) {
    return activeMembershipGateway.membership(env, roomCode, accountKey);
  },
  withdraw: async (env, roomId) => await activeMembershipGateway.withdraw?.(env, roomId).catch(() => false) ?? false,
};

export function setRoomMembershipGateway(gateway: RoomMembershipGateway | null): void {
  activeMembershipGateway = gateway ?? defaultMembershipGateway;
}

export type RoomExtensionUnusableReason = "adult_content" | "region_unavailable" | "extension_unavailable";

/** 鎖定在房間裡的單一擴充與發布版本（供進房檢查、安全重驗與之後房間 AI 世界書同步共用）。 */
export interface PinnedRoomExtension {
  workshopId: string;
  releaseId: string;
  version: number;
  name: string;
  rating: string;
  kinds: string[];
  contentHash: string;
}

/** 給開房確認頁與邀請頁用的擴充清單形狀（與 UI/UX 線對齊）。 */
export interface RoomExtensionSummary {
  id: string;
  name: string;
  usable?: boolean;
  reason?: RoomExtensionUnusableReason;
}

export interface RoomWorkshopOpening {
  workshopId: string;
  workshopName: string;
  openingId: string;
  mode: "greeting" | "page";
  greeting: string;
  openingPage: string;
  prologue: string[];
}

export interface RoomWorkshopDlcItem {
  workshopId: string;
  name: string;
  summary: string;
  coverUrl: string;
  rating: string;
  version: number;
  kinds: string[];
  residentChars: number;
  enabled: boolean | null;
  enabledForNew: boolean;
  defaultAttached: boolean;
  needsConfirmation: false;
}

export interface RoomCardVersionRow {
  room_id: string;
  card_id: number;
  provider: string;
  source_role_id: string;
  pinned_role_id: string;
  is_unlisted: number;
  version_token: string;
  snapshot_hash: string;
  extensions_json: string;
  created_at: number;
  expires_at: number;
  ended_at: number | null;
  keep_days?: number;
  last_active_at?: number;
}

export type RoomCardAccessMode = "public" | "unlisted" | "author_only";
const ACCESS_MODE_CODE: Record<RoomCardAccessMode, number> = { public: 0, unlisted: 1, author_only: 2 };
export function roomAccessModeOf(row: Pick<RoomCardVersionRow, "is_unlisted">): RoomCardAccessMode {
  if (row.is_unlisted === 2) return "author_only";
  if (row.is_unlisted === 1) return "unlisted";
  return "public";
}

export interface RoomCardSnapshotPayload {
  schema: 2;
  cardId: number;
  provider: ProviderId;
  sourceRoleId: string;
  pinnedRoleId: string;
  isUnlisted: boolean;
  accessMode?: RoomCardAccessMode;
  workId?: string | null;
  authorNumId?: number;
  authorMemberId?: string;
  cardRating?: string | null;
  roleDetail: Record<string, unknown>;
  authorAsset: Record<string, unknown>;
  openingHtml?: string;
  extensions: PinnedRoomExtension[];
  workshopOpenings: RoomWorkshopOpening[];
  workshopDlc: { items: RoomWorkshopDlcItem[]; canChange: false };
}

export interface RoomAiOpeningInfo {
  hostPay: boolean;
  roomSupported?: boolean;
  workId: string | null;
  versionId: string;
  expectedRevisionHash: string | null;
}

export interface CapturedRoomCardVersion {
  card: CardRow;
  roomId: string;
  cardId: number;
  provider: ProviderId;
  sourceRoleId: string;
  pinnedRoleId: string;
  isUnlisted: boolean;
  accessMode: RoomCardAccessMode;
  versionToken: string;
  workshopHash: string;
  snapshotHash: string;
  byteSize: number;
  expiresAt: number;
  reused: boolean;
  pinnedExtensions: PinnedRoomExtension[];
  extensions: RoomExtensionSummary[];
  /** 舊版計費端未提供 roomSupported 時，從請客或分攤宣告判斷是否開啟房間共同 AI。 */
  hostPay: boolean;
  roomSupported?: boolean;
}

export interface CaptureRoomCardInput {
  /** 房間服務另給的房間編號（不可拿來進房，不存邀請碼）。 */
  roomId: string;
  cardRef: string;
  provider?: ProviderId;
  now?: number;
  ttlMs?: number;
  /** 保留房天數（由主站依 room_save 開關注入，0 或未設代表一般 24h 房間）。 */
  keepDays?: number;
  viewerAllowAdult: boolean;
  viewerCountryRegion?: string | null;
  /** 呼叫者本站成員 ID（作者本人測試未過審／私密／草稿卡時用於驗證作者身分）。 */
  viewerMemberId?: string;
  /** 呼叫者供應商公開帳號編號（比對卡片 author_num_id）。 */
  viewerExternalId?: number;
  /** 呼叫者供應商代號。 */
  viewerProvider?: ProviderId;
  /** 僅供 next() 使用，從房間服務已核對的前一間房取得，不接受頁面指定。 */
  previousRoom?: Pick<RoomCardVersionRow, "is_unlisted" | "snapshot_hash" | "extensions_json">;
  /**
   * 房主的已驗證登入憑證（例如 "Bearer <token>"）：主站直接用房主身分向 Provider 讀取
   * 當下套好擴充的畫面資產與啟用擴充清單，不收頁面自報的擴充清單，也不存入快照。
   */
  hostAuthorization?: string;
  /** 只用於建立快照前向 Provider 讀取房主當前對話的擴充，不存入房間。 */
  conversationId?: string;
  /** 房主頁面當下載入的版本代號；與目前版本不同就回 409 VERSION_MISMATCH（請重新整理）。 */
  expectedVersion?: string;
  /** 房主頁面當下載入的 roleId；與目前核准版不同就回 409 VERSION_MISMATCH。 */
  expectedRoleId?: string;
  /** 房主頁面當下載入的 authorAsset.workshopHash；與房主目前擴充組合不同就回 409 VERSION_MISMATCH。 */
  expectedWorkshopHash?: string;
  /** 不公開列出卡在房主未先讀房卡時可附上的 authorAsset.version；不同一樣回 409 VERSION_MISMATCH。 */
  expectedAssetVersion?: number;
}

export type RoomCardPolicyMode = "member_read" | "join_new";

export type RoomCardPolicyDecision =
  | { allowed: true; card: CardRow; access: "public" | "unlisted" | "private"; canStartNext: boolean }
  | { allowed: false; status: 403 | 404 | 410; reason: "card_version_unavailable" | "card_private_unavailable" | "card_unavailable" };

export type RoomExtensionsPolicyDecision =
  | { allowed: true; extensions: RoomExtensionSummary[] }
  | {
    allowed: false;
    status: 403 | 410;
    error: "extension_unusable" | "room_extension_safety_disabled";
    extensions: RoomExtensionSummary[];
    blockedExtensions: Array<{ id: string; name: string; reason: RoomExtensionUnusableReason }>;
  };

const NEUTRAL_AUTHOR_ASSET = Object.freeze({
  rules: [],
  mountTrigger: "",
  mountLayer: "",
  pageMode: "classic",
  sharedState: {},
  openingPage: "",
  openingPageBytes: 0,
  openingPageUrl: "",
  openingMode: "greeting",
  status: "none",
  version: 0,
  rejectReason: "",
  variants: {},
  workshopHash: "",
});

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function r2KeyForHash(hash: string, generation: string): string {
  return `${ROOM_SNAPSHOT_PREFIX}${hash}-${generation}.json`;
}

/** 64 字以內的版本代號：公開無擴充卡用封存版 roleId（36 字 UUID），含擴充或不公開列出卡用 `snap:<32碼雜湊>`（37 字）。 */
export function buildRoomVersionToken(
  pinnedRoleId: string,
  isUnlisted: boolean,
  hasExtensions: boolean,
  snapshotHash: string,
): string {
  const token = isUnlisted || hasExtensions ? `snap:${snapshotHash.slice(0, 32)}` : pinnedRoleId;
  if (!token || token.length > ROOM_VERSION_TOKEN_MAX) {
    throw new HttpError(422, "room_version_token_invalid");
  }
  return token;
}

function sanitizeWorldObject(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => sanitizeWorldObject(item));
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (PRIVATE_WORLD_KEYS.has(k)) continue;
    out[k] = sanitizeWorldObject(v);
  }
  return out;
}

function sanitizeRoleDetail(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (PRIVATE_DETAIL_KEYS.has(k)) continue;
    if (k === "roomFunding" && v && typeof v === "object") {
      // 可用的個人 AI 依登入者而定，只能在進房後向計費端查詢。
      const funding = { ...v as Record<string, unknown> };
      delete funding.personal;
      out[k] = funding;
    } else out[k] = k === "world" ? sanitizeWorldObject(v) : v;
  }
  return out;
}

function sanitizeAuthorAsset(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!AUTHOR_ASSET_ALLOWLIST.has(k)) continue;
    out[k] = v;
  }
  if (typeof out.workshopHash !== "string") out.workshopHash = "";
  return out;
}

function sanitizeDlcItems(raw: unknown): RoomWorkshopDlcItem[] {
  if (!Array.isArray(raw)) return [];
  const out: RoomWorkshopDlcItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const r = entry as Record<string, unknown>;
    if (typeof r.workshopId !== "string" || !r.workshopId) continue;
    out.push({
      workshopId: r.workshopId,
      name: typeof r.name === "string" ? r.name : "",
      summary: typeof r.summary === "string" ? r.summary : "",
      coverUrl: typeof r.coverUrl === "string" ? r.coverUrl : "",
      rating: typeof r.rating === "string" ? r.rating : "G",
      version: typeof r.version === "number" ? r.version : 0,
      kinds: Array.isArray(r.kinds) ? r.kinds.filter((k): k is string => typeof k === "string") : [],
      residentChars: typeof r.residentChars === "number" ? r.residentChars : 0,
      enabled: typeof r.enabled === "boolean" ? r.enabled : null,
      enabledForNew: Boolean(r.enabledForNew),
      defaultAttached: Boolean(r.defaultAttached),
      needsConfirmation: false,
    });
  }
  return out;
}

function serverUpstreamHeaders(
  env: Env,
  url: string,
  opts: { cardAssetCredential?: boolean; authorization?: string; hosting?: boolean; provider?: ProviderId } = {},
): Record<string, string> {
  const origin = new URL(url).origin;
  const secret = origin === ARKOLINK_OPEN_API ? edgeSecretOf(env) : undefined;
  const hKey = opts.hosting ? hostingKey(env, opts.provider ?? DEFAULT_PROVIDER) : undefined;
  return {
    "User-Agent": "hearthroom-room-version",
    ...(secret ? { "X-Arkolink-Edge-Secret": secret } : {}),
    ...(opts.cardAssetCredential ? cardAssetHeaders(env, "server", url) : {}),
    ...(opts.authorization ? { Authorization: opts.authorization } : {}),
    ...(hKey ? { "X-Hosting-Key": hKey } : {}),
  };
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const declared = response.headers.get("Content-Length");
  if (declared && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new HttpError(413, "room_snapshot_too_large");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new HttpError(413, "room_snapshot_too_large");
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

interface RawSelectionItem {
  workshopId: string;
  name: string;
  enabled: boolean;
  availability: string;
  kinds: string[];
  version: number;
}

function extractSelectionCandidates(parsed: unknown, fromConversation: boolean): RawSelectionItem[] {
  if (!parsed || typeof parsed !== "object") return [];
  const view = parsed as { items?: unknown[]; defaultItems?: unknown[] };
  const seen = new Set<string>();
  const out: RawSelectionItem[] = [];
  const push = (raw: unknown, requireEnabled: boolean) => {
    if (!raw || typeof raw !== "object") return;
    const item = raw as Record<string, unknown>;
    const workshopId = typeof item.workshopId === "string" ? item.workshopId.trim() : "";
    if (!workshopId || seen.has(workshopId)) return;
    const availability = typeof item.availability === "string" ? item.availability : "";
    if (availability !== "open") return;
    const enabled = Boolean(item.enabled);
    if (requireEnabled && !enabled) return;
    seen.add(workshopId);
    out.push({
      workshopId,
      name: typeof item.name === "string" ? item.name : "",
      enabled: true,
      availability,
      kinds: Array.isArray(item.kinds) ? item.kinds.filter((k): k is string => typeof k === "string") : [],
      version: typeof item.version === "number" ? item.version : 0,
    });
  };
  if (Array.isArray(view.defaultItems)) {
    for (const item of view.defaultItems) push(item, false);
  }
  if (Array.isArray(view.items)) {
    // 僅在目前對話加入的包，卡片層的「新對話啟用」為 false。
    for (const item of view.items) push(item, !fromConversation);
  }
  return out;
}

interface HostingWorkshopStateItem {
  workshopId: string;
  publishedReleaseId?: string | null;
  version?: number;
  moderationState?: string;
  ownerState?: string;
  kinds?: string[];
  publication?: { releaseId?: string; contentHash?: string; version?: number } | null;
  sealed?: {
    name?: string;
    rating?: string;
    opening?: {
      mode?: string;
      welcome?: string;
      alternates?: string[];
      prologue?: string[];
      openingPage?: string;
    };
  } | null;
}

interface HostingWorkshopStateResponse {
  allowNew?: boolean;
  items?: HostingWorkshopStateItem[];
}

async function fetchHostingWorkshopState(
  env: Env,
  provider: ProviderId,
  roleId: string,
  workshopIds: string[],
): Promise<HostingWorkshopStateResponse | null> {
  if (!workshopIds.length || !hostingKey(env, provider)) return null;
  const base = openApiBaseOf(env, provider);
  const query = new URLSearchParams();
  if (roleId) query.set("roleId", roleId);
  query.set("workshopIds", workshopIds.join(","));
  const url = `${base}/open/v1/hosting/workshop/state?${query.toString()}`;
  const res = await fetch(url, {
    headers: serverUpstreamHeaders(env, url, { hosting: true, provider }),
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new HttpError(503, "room_snapshot_unavailable");
  }
  try {
    return (await res.json()) as HostingWorkshopStateResponse;
  } catch {
    throw new HttpError(503, "room_snapshot_unavailable");
  }
}

/**
 * 由伺服器封存的原始 OpeningSpec 組成擴充開場（保留原始 {{user}} 巨集，絕不把房主暱稱展開進快照）。
 * openingId 與 Provider `toAssemblyOpenings` 一致（"welcome"、"alt-1"…）。
 */
function buildRawOpeningsFromSealed(
  workshopId: string,
  workshopName: string,
  opening: NonNullable<HostingWorkshopStateItem["sealed"]>["opening"],
): RoomWorkshopOpening[] {
  if (!opening) return [];
  const mode = opening.mode === "page" ? "page" : "greeting";
  const prologue = Array.isArray(opening.prologue)
    ? opening.prologue.filter((p): p is string => typeof p === "string" && p.trim() !== "")
    : [];
  if (mode === "page") {
    const html = typeof opening.openingPage === "string" ? opening.openingPage : "";
    if (!html.trim()) return [];
    return [{
      workshopId,
      workshopName,
      openingId: "welcome",
      mode: "page",
      greeting: typeof opening.welcome === "string" ? opening.welcome : "",
      openingPage: html,
      prologue,
    }];
  }
  const out: RoomWorkshopOpening[] = [];
  if (typeof opening.welcome === "string" && opening.welcome.trim() !== "") {
    out.push({
      workshopId,
      workshopName,
      openingId: "welcome",
      mode: "greeting",
      greeting: opening.welcome,
      openingPage: "",
      prologue,
    });
  }
  if (Array.isArray(opening.alternates)) {
    opening.alternates.forEach((alt, i) => {
      if (typeof alt === "string" && alt.trim() !== "") {
        out.push({
          workshopId,
          workshopName,
          openingId: `alt-${i + 1}`,
          mode: "greeting",
          greeting: alt,
          openingPage: "",
          prologue,
        });
      }
    });
  }
  return out;
}

function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export function parsePinnedExtensions(raw: string | null | undefined): PinnedRoomExtension[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: PinnedRoomExtension[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      if (typeof r.workshopId !== "string" || !r.workshopId) continue;
      out.push({
        workshopId: r.workshopId,
        releaseId: typeof r.releaseId === "string" ? r.releaseId : "",
        version: typeof r.version === "number" ? r.version : 0,
        name: typeof r.name === "string" ? r.name : "",
        rating: typeof r.rating === "string" ? r.rating : "G",
        kinds: Array.isArray(r.kinds) ? r.kinds.filter((k): k is string => typeof k === "string") : [],
        contentHash: typeof r.contentHash === "string" ? r.contentHash : "",
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function resolvePinnedExtensionsMetadata(
  env: Env,
  provider: ProviderId,
  cardId: number,
  queryRoleId: string,
  activeItems: RawSelectionItem[],
): Promise<{ extensions: PinnedRoomExtension[]; workshopOpenings: RoomWorkshopOpening[] }> {
  if (!activeItems.length) return { extensions: [], workshopOpenings: [] };
  const ids = activeItems.map((i) => i.workshopId);

  if (!queryRoleId && cardId > 0) {
    const policyRow = await env.DB.prepare("SELECT allow_new FROM workshop_policies WHERE card_id = ? LIMIT 1")
      .bind(cardId)
      .first<{ allow_new: number }>();
    if (policyRow && policyRow.allow_new === 0) {
      throw new HttpError(410, "room_extension_safety_disabled", undefined, {
        extensions: activeItems.map((i) => ({ id: i.workshopId, name: i.name, usable: false, reason: "extension_unavailable" })),
        blockedExtensions: activeItems.map((i) => ({ id: i.workshopId, name: i.name, reason: "extension_unavailable" })),
      });
    }
  }

  // 公開房帶鎖定的過審版（pinnedRoleId），不公開房帶原稿（pinnedRoleId === sourceRoleId）；
  // 作者私人測試房（queryRoleId === ""）不帶角色編號、改走 workshopIds 分支，allow_new 由上方 D1 workshop_policies 把關。
  const hosting = await fetchHostingWorkshopState(env, provider, queryRoleId, ids);
  if (hosting) {
    if (queryRoleId && hosting.allowNew === false) {
      throw new HttpError(410, "room_extension_safety_disabled", undefined, {
        extensions: activeItems.map((i) => ({ id: i.workshopId, name: i.name, usable: false, reason: "extension_unavailable" })),
        blockedExtensions: activeItems.map((i) => ({ id: i.workshopId, name: i.name, reason: "extension_unavailable" })),
      });
    }
    const byId = new Map<string, HostingWorkshopStateItem>();
    for (const item of hosting.items ?? []) byId.set(item.workshopId, item);

    const extensions: PinnedRoomExtension[] = [];
    const workshopOpenings: RoomWorkshopOpening[] = [];
    const blocked: Array<{ id: string; name: string; reason: RoomExtensionUnusableReason }> = [];
    for (const item of activeItems) {
      const state = byId.get(item.workshopId);
      const releaseId = state?.publishedReleaseId || state?.publication?.releaseId || "";
      const name = state?.sealed?.name || item.name;
      if (!state || state.moderationState !== "approved" || state.ownerState !== "visible" || !releaseId) {
        blocked.push({ id: item.workshopId, name, reason: "extension_unavailable" });
        continue;
      }
      extensions.push({
        workshopId: item.workshopId,
        releaseId,
        version: state.version ?? state.publication?.version ?? item.version,
        name,
        rating: state.sealed?.rating || "G",
        kinds: state.kinds?.length ? state.kinds : item.kinds,
        contentHash: state.publication?.contentHash ?? "",
      });
      workshopOpenings.push(...buildRawOpeningsFromSealed(item.workshopId, name, state.sealed?.opening));
    }
    if (blocked.length) {
      const blockedSet = new Set(blocked.map((b) => b.id));
      throw new HttpError(410, "room_extension_safety_disabled", undefined, {
        extensions: activeItems.map((i) => ({
          id: i.workshopId,
          name: i.name,
          usable: !blockedSet.has(i.workshopId),
          ...(blockedSet.has(i.workshopId) ? { reason: "extension_unavailable" as const } : {}),
        })),
        blockedExtensions: blocked,
      });
    }
    return { extensions, workshopOpenings };
  }

  // 未配置 hostingKey 時退回 D1 既有 workshops／workshop_policies 投影（全走主鍵／索引）
  const policyRow = await env.DB.prepare("SELECT allow_new FROM workshop_policies WHERE card_id = ? LIMIT 1")
    .bind(cardId)
    .first<{ allow_new: number }>();
  if (policyRow && policyRow.allow_new === 0) {
    throw new HttpError(410, "room_extension_safety_disabled", undefined, {
      extensions: activeItems.map((i) => ({ id: i.workshopId, name: i.name, usable: false, reason: "extension_unavailable" })),
      blockedExtensions: activeItems.map((i) => ({ id: i.workshopId, name: i.name, reason: "extension_unavailable" })),
    });
  }

  const placeholders = ids.map((_, idx) => `?${idx + 1}`).join(",");
  const rows = await env.DB.prepare(
    `SELECT id, name, kinds, rating, version_no, approved_release_id, content_hash, moderation_state, owner_state
     FROM workshops
     WHERE id IN (${placeholders})`,
  )
    .bind(...ids)
    .all<{
      id: string;
      name: string;
      kinds: string;
      rating: string | null;
      version_no: number;
      approved_release_id: string | null;
      content_hash: string;
      moderation_state: string;
      owner_state: string;
    }>();
  const byId = new Map(rows.results.map((r) => [r.id, r]));

  const extensions: PinnedRoomExtension[] = [];
  const blocked: Array<{ id: string; name: string; reason: RoomExtensionUnusableReason }> = [];
  for (const item of activeItems) {
    const row = byId.get(item.workshopId);
    if (!row || row.moderation_state !== "approved" || row.owner_state !== "visible" || !row.approved_release_id) {
      blocked.push({ id: item.workshopId, name: row?.name || item.name, reason: "extension_unavailable" });
      continue;
    }
    extensions.push({
      workshopId: item.workshopId,
      releaseId: row.approved_release_id,
      version: row.version_no || item.version,
      name: row.name || item.name,
      rating: row.rating || "G",
      kinds: parseJsonStringArray(row.kinds).length ? parseJsonStringArray(row.kinds) : item.kinds,
      contentHash: row.content_hash || "",
    });
  }
  if (blocked.length) {
    const blockedSet = new Set(blocked.map((b) => b.id));
    throw new HttpError(410, "room_extension_safety_disabled", undefined, {
      extensions: activeItems.map((i) => ({
        id: i.workshopId,
        name: i.name,
        usable: !blockedSet.has(i.workshopId),
        ...(blockedSet.has(i.workshopId) ? { reason: "extension_unavailable" as const } : {}),
      })),
      blockedExtensions: blocked,
    });
  }
  return { extensions, workshopOpenings: [] };
}

function syntheticDraftCard(
  sourceRoleId: string,
  provider: ProviderId,
  authorNumId: number,
  roleDetail: Record<string, unknown>,
): CardRow {
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const fallbackName = str(roleDetail.roleName) || str(roleDetail.name);
  const rawNames = roleDetail.names && typeof roleDetail.names === "object" && !Array.isArray(roleDetail.names)
    ? roleDetail.names
    : {
      zh: fallbackName,
      en: str(roleDetail.roleNameEn) || fallbackName,
      ja: str(roleDetail.roleNameJa) || fallbackName,
      ko: str(roleDetail.roleNameKo) || fallbackName,
    };
  const rawRating = typeof roleDetail.rating === "string" ? roleDetail.rating : null;
  const tagsSrc = Array.isArray(roleDetail.roleTag)
    ? roleDetail.roleTag
    : (Array.isArray(roleDetail.tags) ? roleDetail.tags : []);
  const rawTags = tagsSrc
    .map((t) => (typeof t === "string" ? t : str((t as Record<string, unknown>)?.text) || str((t as Record<string, unknown>)?.tagName)))
    .map((t) => t.trim())
    .filter(Boolean);
  const bg = str(roleDetail.roleBackground)
    || str(roleDetail.roleAvatar)
    || str(roleDetail.backgroundUrl)
    || str(roleDetail.avatar)
    || null;
  return {
    id: "0",
    source_role_id: sourceRoleId,
    zone: "general",
    author_num_id: authorNumId,
    author_name: "",
    author_avatar: "",
    names: JSON.stringify(rawNames),
    summaries: "{}",
    background_url: bg,
    slug: null,
    tags: JSON.stringify(rawTags),
    talk_num: 0,
    follow_num: 0,
    talk_num_prev: 0,
    hot_score: 0,
    heat: 0,
    registered_at: 0,
    board_hidden: 0,
    public_blocked: 0,
    provider_public_blocked: 0,
    last_synced_at: 0,
    provider,
    status: "private",
    reviewed_hash: "",
    featured_at: null,
    rating: rawRating,
    approved_version_id: null,
    approved_hosted_role_id: null,
    is_game: 0,
    game_engine: null,
    cover_sensitive: 0,
    cover_nsfw_locked: 0,
    quality_score: null,
    quality_tier: null,
  } as unknown as CardRow;
}

async function hasBlockedSourceModeration(db: D1Database, provider: string, sourceRoleId: string): Promise<boolean> {
  const [mod, del, perm] = await db.batch([
    db.prepare("SELECT public_blocked FROM moderation_state WHERE provider = ? AND source_role_id = ? LIMIT 1").bind(provider, sourceRoleId),
    db.prepare("SELECT 1 AS hit FROM reviewer_card_deletions WHERE provider = ? AND source_role_id = ? AND state <> 'restored' LIMIT 1").bind(provider, sourceRoleId),
    db.prepare("SELECT 1 AS hit FROM permanent_card_removals WHERE provider = ? AND source_role_id = ? AND removed = 1 LIMIT 1").bind(provider, sourceRoleId),
  ]);
  const modRow = (mod.results as Array<{ public_blocked?: number }>)[0];
  return Boolean(modRow?.public_blocked) || del.results.length > 0 || perm.results.length > 0;
}

/**
 * 向 Provider 抓取這間房要鎖定的完整內容：
 * - role/detail：公開／不公開卡不帶房主 token（只取公開投影）；作者本人私密／未過審測試房（author_only）帶房主 token 並核對作者身分。
 * - role/author-asset/serve（與 openingPageUrl）：帶房主 token，直接取得套好房主當下擴充組合的畫面與腳本（並做欄位白名單過濾）。
 * - workshop/selection ＋ workshop/dlc：帶房主 token，取得房主啟用擴充清單（絕不信頁面自報）與卡內 DLC 清單。
 * - hosting/workshop/state（或 D1 workshops）：以伺服器身分補上 releaseId、分級與未展開 {{user}} 的原始開場。
 */
async function fetchRoomCardBundle(
  env: Env,
  provider: ProviderId,
  card: CardRow | null,
  sourceRoleId: string,
  pinnedRoleId: string,
  accessMode: RoomCardAccessMode,
  workId: string | null,
  hostAuthorization?: string,
  viewerExternalId?: number,
  conversationId?: string,
  previousRoom?: CaptureRoomCardInput["previousRoom"],
): Promise<{
  card: CardRow;
  roleDetail: Record<string, unknown>;
  authorAsset: Record<string, unknown>;
  openingHtml?: string;
  extensions: PinnedRoomExtension[];
  workshopOpenings: RoomWorkshopOpening[];
  workshopDlc: { items: RoomWorkshopDlcItem[]; canChange: false };
}> {
  const base = openApiBaseOf(env, provider);
  const detailUrl = `${base}/open/v1/role/detail?roleId=${encodeURIComponent(pinnedRoleId)}`;
  const assetUrl = `${base}/open/v1/role/author-asset/serve?roleId=${encodeURIComponent(pinnedRoleId)}&includeFeatures=cardContexts`;
  const selectionUrl = `${base}/open/v1/workshop/selection?roleId=${encodeURIComponent(pinnedRoleId)}`;
  const dlcUrl = `${base}/open/v1/workshop/dlc?roleId=${encodeURIComponent(pinnedRoleId)}`;

  const [detailRes, assetRes, selectionRes, dlcRes] = await Promise.all([
    fetch(detailUrl, {
      headers: serverUpstreamHeaders(env, detailUrl, accessMode === "author_only" ? { authorization: hostAuthorization } : {}),
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    }),
    fetch(assetUrl, {
      headers: serverUpstreamHeaders(env, assetUrl, { cardAssetCredential: true, authorization: hostAuthorization }),
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    }),
    hostAuthorization
      ? fetch(selectionUrl, {
        headers: serverUpstreamHeaders(env, selectionUrl, { authorization: hostAuthorization }),
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      })
      : Promise.resolve(null),
    hostAuthorization
      ? fetch(dlcUrl, {
        headers: serverUpstreamHeaders(env, dlcUrl, { authorization: hostAuthorization }),
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      }).catch(() => null)
      : Promise.resolve(undefined),
  ]);

  const cancelExtras = async () => {
    await Promise.all([
      assetRes.body?.cancel().catch(() => {}),
      selectionRes?.body?.cancel().catch(() => {}),
      dlcRes?.body?.cancel().catch(() => {}),
    ]);
  };

  if (detailRes.status === 404 || detailRes.status === 403) {
    await detailRes.body?.cancel().catch(() => {});
    await cancelExtras();
    throw new HttpError(404, accessMode === "author_only" ? "card_unavailable" : "card_version_unavailable");
  }
  if (!detailRes.ok) {
    await detailRes.body?.cancel().catch(() => {});
    await cancelExtras();
    throw new HttpError(503, "room_snapshot_unavailable");
  }

  let rawRoleDetail: Record<string, unknown>;
  let roleDetail: Record<string, unknown>;
  try {
    const parsed = JSON.parse(await readBoundedText(detailRes, ROOM_SNAPSHOT_MAX_BYTES)) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("invalid_role_detail");
    }
    rawRoleDetail = parsed as Record<string, unknown>;
    roleDetail = sanitizeRoleDetail(rawRoleDetail);
  } catch (err) {
    await cancelExtras();
    if (err instanceof HttpError) throw err;
    throw new HttpError(503, "room_snapshot_unavailable");
  }

  // 下架或已刪除卡片一律拒絕開房（含作者本人測試房，驗收 #3）
  if (rawRoleDetail.takenDown === true || rawRoleDetail.isDeleted === true || Boolean(rawRoleDetail.deletedAt)) {
    await cancelExtras();
    throw new HttpError(404, "card_unavailable");
  }

  if (accessMode === "author_only") {
    // 真實 Provider /open/v1/role/detail 傳 accountNumId；僅在缺席時退回 authorNumId
    const detailAuthor = typeof rawRoleDetail.accountNumId === "number"
      ? rawRoleDetail.accountNumId
      : (typeof rawRoleDetail.authorNumId === "number" ? rawRoleDetail.authorNumId : null);
    if (!card) {
      if (detailAuthor === null || typeof viewerExternalId !== "number" || detailAuthor !== viewerExternalId) {
        await cancelExtras();
        throw new HttpError(404, "card_unavailable");
      }
    } else if (detailAuthor !== null && typeof viewerExternalId === "number" && detailAuthor !== viewerExternalId) {
      await cancelExtras();
      throw new HttpError(404, "card_unavailable");
    }
  }
  const effectiveCard = card ?? syntheticDraftCard(sourceRoleId, provider, viewerExternalId!, rawRoleDetail);

  let authorAsset: Record<string, unknown>;
  if (assetRes.status === 404) {
    await assetRes.body?.cancel().catch(() => {});
    authorAsset = { ...NEUTRAL_AUTHOR_ASSET };
  } else if (assetRes.ok) {
    try {
      const parsed = JSON.parse(await readBoundedText(assetRes, ROOM_SNAPSHOT_MAX_BYTES)) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("invalid_author_asset");
      }
      authorAsset = sanitizeAuthorAsset(parsed as Record<string, unknown>);
    } catch (err) {
      await selectionRes?.body?.cancel().catch(() => {});
      await dlcRes?.body?.cancel().catch(() => {});
      if (err instanceof HttpError) throw err;
      throw new HttpError(503, "room_snapshot_unavailable");
    }
  } else {
    await assetRes.body?.cancel().catch(() => {});
    await selectionRes?.body?.cancel().catch(() => {});
    await dlcRes?.body?.cancel().catch(() => {});
    throw new HttpError(503, "room_snapshot_unavailable");
  }

  const scoped = conversationId && hostAuthorization && accessMode !== "author_only";
  const useRoomSelection = previousRoom && accessMode !== "author_only";
  let activeSelection: RawSelectionItem[] = [];
  if (selectionRes) {
    if (selectionRes.ok) {
      try {
        activeSelection = extractSelectionCandidates(JSON.parse(await readBoundedText(selectionRes, ROOM_SNAPSHOT_MAX_BYTES)), Boolean(scoped || useRoomSelection));
      } catch (err) {
        await dlcRes?.body?.cancel().catch(() => {});
        if (err instanceof HttpError) throw err;
        throw new HttpError(503, "room_snapshot_unavailable");
      }
    } else {
      await selectionRes.body?.cancel().catch(() => {});
      await dlcRes?.body?.cancel().catch(() => {});
      throw new HttpError(503, "room_snapshot_unavailable");
    }
  }

  let dlcItems: RoomWorkshopDlcItem[] = [];
  if (dlcRes === null) {
    await bumpOp(env.DB, "room_card_version", "dlc_list", "error");
    throw new HttpError(503, "room_snapshot_unavailable");
  } else if (dlcRes) {
    if (dlcRes.status === 404) {
      await dlcRes.body?.cancel().catch(() => {});
      // Provider 關著 HARBOR_WORKSHOP_DLC_CONTROL 時 /workshop/dlc 固定回 404；照樣開房，
      // 房主實際有開擴充時記一筆低基數計數（不含任何卡片／角色／房間編號）。
      if (activeSelection.length > 0) {
        await bumpOp(env.DB, "room_card_version", "dlc_list", "not_found");
      }
    } else if (dlcRes.ok) {
      try {
        const parsed = JSON.parse(await readBoundedText(dlcRes, ROOM_SNAPSHOT_MAX_BYTES)) as { items?: unknown };
        dlcItems = sanitizeDlcItems(parsed?.items);
      } catch (err) {
        await bumpOp(env.DB, "room_card_version", "dlc_list", "error");
        if (err instanceof HttpError) throw err;
        throw new HttpError(503, "room_snapshot_unavailable");
      }
    } else {
      await dlcRes.body?.cancel().catch(() => {});
      await bumpOp(env.DB, "room_card_version", "dlc_list", "error");
      throw new HttpError(503, "room_snapshot_unavailable");
    }
  }

  // 新對話會自動加入預設包，也可以在該對話停用。卡片層的 serve 只套用個人安裝。
  // 取與舞台同一份已解析的對話資產，房間仍只允許這張卡目前可用的擴充。
  if (scoped && activeSelection.length) {
    const mismatch = () => new HttpError(409, "VERSION_MISMATCH");
    if (!UUID_RE.test(conversationId) || conversationId === ZERO_UUID) throw mismatch();
    const read = async (url: string, cardAssetCredential = false) => {
      const response = await fetch(url, {
        headers: serverUpstreamHeaders(env, url, { authorization: hostAuthorization, cardAssetCredential }),
        redirect: "manual", signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        if (response.status === 403 || response.status === 404) throw mismatch();
        throw new HttpError(503, "room_snapshot_unavailable");
      }
      const data = JSON.parse(await readBoundedText(response, ROOM_SNAPSHOT_MAX_BYTES));
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new HttpError(503, "room_snapshot_unavailable");
      return data as Record<string, unknown>;
    };
    const [view, asset] = await Promise.all([
      read(`${base}/open/v1/workshop/conversation?conversationId=${conversationId}`),
      read(`${assetUrl}&conversationId=${conversationId}`, true),
    ]);
    if (view.trial || view.workshopClosed || !Array.isArray(view.items)
        || typeof view.manifestHash !== "string" || view.manifestHash !== asset.workshopHash) throw mismatch();
    const allowed = new Map(activeSelection.map(item => [item.workshopId, item]));
    activeSelection = [];
    for (const item of view.items) {
      if (item?.status === "disabled" || item?.status === "removed") continue;
      const selected = allowed.get(item?.workshopId);
      if (!selected || (item.status !== "resident" && item.status !== "triggered")) throw mismatch();
      allowed.delete(selected.workshopId);
      activeSelection.push(selected);
    }
    authorAsset = sanitizeAuthorAsset(asset);
    dlcItems = dlcItems.map(item => ({ ...item, enabled: true }));
  }

  // next() 沒有單人對話。保留上一局的啟用順序與停用選擇，不能拿房主現在的
  // 新對話預設值代替。無擴充的卡仍照常載入最新核准版。
  let previous: RoomCardSnapshotPayload | undefined;
  if (previousRoom && (previousRoom.extensions_json !== "[]" || activeSelection.length)) {
    const prior = await readRoomSnapshot(env, previousRoom.snapshot_hash);
    const revision = roleDetail.revisionHash;
    if (JSON.stringify(prior.extensions) !== previousRoom.extensions_json
        || prior.provider !== provider || prior.cardId !== Number(effectiveCard.id) || prior.workId !== workId
        || prior.sourceRoleId !== sourceRoleId || prior.pinnedRoleId !== pinnedRoleId || prior.accessMode !== accessMode
        || (accessMode !== "public" && (!revision || revision !== prior.roleDetail.revisionHash))
        || (accessMode === "author_only" && authorAsset.workshopHash !== prior.authorAsset.workshopHash)
        || prior.authorAsset.version !== authorAsset.version
        || (prior.extensions.length && !prior.authorAsset.workshopHash)) {
      throw new HttpError(409, "VERSION_MISMATCH");
    }
    const eligible = new Map(activeSelection.map(item => [item.workshopId, item]));
    activeSelection = prior.extensions.map(ext => {
      const item = eligible.get(ext.workshopId);
      if (!item) throw new HttpError(409, "VERSION_MISMATCH");
      return item;
    });
    previous = prior;
  }

  // 沒有納管 work_id 的卡片（純草稿與未納管舊卡）不得附掛擴充（複審 #5 與驗收 #10）
  if (!workId && activeSelection.length > 0) {
    throw new HttpError(410, "room_extension_safety_disabled", undefined, {
      extensions: activeSelection.map((i) => ({ id: i.workshopId, name: i.name, usable: false, reason: "extension_unavailable" as const })),
      blockedExtensions: activeSelection.map((i) => ({ id: i.workshopId, name: i.name, reason: "extension_unavailable" as const })),
    });
  }

  const { extensions, workshopOpenings } = await resolvePinnedExtensionsMetadata(
    env,
    provider,
    Number(effectiveCard.id),
    accessMode === "author_only" ? "" : pinnedRoleId,
    activeSelection,
  ).catch(err => {
    if (previous && err instanceof HttpError && err.message === "room_extension_safety_disabled") {
      throw new HttpError(409, "VERSION_MISMATCH");
    }
    throw err;
  });
  if (previous) {
    // 只有仍可供新玩家使用、且每個封存版都吻合，才能沿用整組已合成的畫面。
    if (previous.extensions.some((old, i) => {
      const current = extensions[i];
      return !current || old.workshopId !== current.workshopId || old.releaseId !== current.releaseId
        || old.version !== current.version || old.contentHash !== current.contentHash;
    })) throw new HttpError(409, "VERSION_MISMATCH");
    // 作者測試房沿用此次重新驗明作者身分後取得的資產。
    if (useRoomSelection) {
      authorAsset = sanitizeAuthorAsset(previous.authorAsset);
      dlcItems = previous.workshopDlc.items;
    }
  }
  // 房間內 canChange:false，僅保留房主實際啟用並已通過分級與安全檢查的 DLC，避免把未啟用成人 DLC 中繼資料洩漏給無權限成員。
  const pinnedIdSet = new Set(extensions.map((ext) => ext.workshopId));
  dlcItems = dlcItems.filter((item) => pinnedIdSet.has(item.workshopId));

  let openingHtml: string | undefined;
  const openingUrl = typeof authorAsset.openingPageUrl === "string" ? authorAsset.openingPageUrl : "";
  if (openingUrl && OPENING_PATH_RE.test(openingUrl)) {
    const fullOpeningUrl = `${base}${openingUrl}`;
    const openingRes = await fetch(fullOpeningUrl, {
      headers: serverUpstreamHeaders(env, fullOpeningUrl, { cardAssetCredential: true, authorization: hostAuthorization }),
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
    if (openingRes.status === 404 || openingRes.status === 410) {
      await openingRes.body?.cancel().catch(() => {});
      throw new HttpError(404, "card_version_unavailable");
    }
    if (!openingRes.ok) {
      await openingRes.body?.cancel().catch(() => {});
      throw new HttpError(503, "room_snapshot_unavailable");
    }
    openingHtml = await readBoundedText(openingRes, ROOM_SNAPSHOT_MAX_BYTES);
  }

  return {
    card: effectiveCard,
    roleDetail,
    authorAsset,
    ...(openingHtml !== undefined ? { openingHtml } : {}),
    extensions,
    workshopOpenings,
    workshopDlc: { items: dlcItems, canChange: false },
  };
}

/**
 * 統一判斷 Provider work-access/batch 回傳的單筆結果是否已被停權、要求重審、下架或刪除。
 * sourceLive 在計費伺服器尚未上線新欄時可能為 undefined，未回傳時不擋（上線順序：計費伺服器先）。
 */
function isWorkBlocked(current: { restriction?: string; requiresReview?: boolean; sourceLive?: boolean }): boolean {
  return current.restriction === "suspended" || current.requiresReview === true || current.sourceLive === false;
}

/**
 * 查一張卡現在適不適合「開新房」，並決定要鎖定的 pinnedRoleId、accessMode 與 workId：
 * - 停權、下架、審核員設私人（requiresReview）、封鎖、隱藏：一律拒絕（含作者本人）。
 * - 公開與不公開有連結的卡：照單人可見規則放行。
 * - 未過審、私密、草稿卡：只放行作者本人開房（author_only），非作者回一般「打不開」（不透露存在或狀態）。
 */
async function resolveCardForNewRoom(
  env: Env,
  cardRef: string,
  provider: ProviderId,
  viewerAllowAdult: boolean,
  viewerCountryRegion: string | null | undefined,
  viewerExternalId: number | undefined,
  viewerProvider: ProviderId | undefined,
  hostAuthorization: string | undefined,
): Promise<{
  card: CardRow | null;
  sourceRoleId: string;
  pinnedRoleId: string;
  accessMode: RoomCardAccessMode;
  isUnlisted: boolean;
  workId: string | null;
}> {
  const card = await getCard(env.DB, cardRef, provider);
  const canCheckAuthor = Boolean(hostAuthorization)
    && typeof viewerExternalId === "number"
    && viewerExternalId > 0
    && (!viewerProvider || viewerProvider === provider);

  if (!card) {
    // 站內數字卡號或非 UUID 查不到直接擋，不打 D1 與 Provider；只有合法 UUID 草稿且帶作者憑證才往下驗
    if (CARD_NUMBER.test(cardRef) || !UUID_RE.test(cardRef) || !canCheckAuthor) {
      throw new HttpError(404, "card_unavailable");
    }
    if (await hasBlockedSourceModeration(env.DB, provider, cardRef)) {
      throw new HttpError(404, "card_unavailable");
    }
    if (hostingKey(env, DEFAULT_PROVIDER)) {
      const [current] = await readCurrentWorkPolicies(env, [{ sourceRoleId: cardRef, workId: ZERO_UUID, targetRoleId: cardRef }]);
      if (isWorkBlocked(current)) {
        throw new HttpError(404, "card_unavailable");
      }
    }
    return {
      card: null,
      sourceRoleId: cardRef,
      pinnedRoleId: cardRef,
      accessMode: "author_only",
      isUnlisted: false,
      workId: null,
    };
  }

  if (card.public_blocked || card.provider_public_blocked) {
    throw new HttpError(404, "card_unavailable");
  }
  const hidden = await testCardIdsForRows(env.DB, [card], undefined, env.proofShadowDb);
  if (hidden.has(String(card.id))) {
    throw new HttpError(404, "card_unavailable");
  }

  const isAuthor = canCheckAuthor && card.author_num_id === viewerExternalId;
  const policies = await localWorkPolicies(env, [card]);
  const local = policies.get(card.source_role_id);

  let pinnedRoleId: string;
  let accessMode: RoomCardAccessMode;
  let workId: string | null = local?.work_id ?? null;

  if (local) {
    if (local.restriction === "suspended" || Boolean(local.requires_review)) {
      throw new HttpError(404, "card_unavailable");
    }
    if (local.sync_state !== "complete" || local.moderation_revision !== local.confirmed_moderation_revision) {
      throw new HttpError(503, "visibility_sync_pending");
    }
    const wasApprovedPublic = card.status === "approved" && Boolean(card.approved_hosted_role_id);
    const targetRoleId = local.access === "public" && wasApprovedPublic
      ? card.approved_hosted_role_id!
      : card.source_role_id;
    const [current] = await readCurrentWorkPolicies(env, [{ sourceRoleId: card.source_role_id, workId: local.work_id, targetRoleId }]);
    if (!current.managed || current.epoch < local.epoch) throw new HttpError(503, "visibility_provider_unavailable");
    if (isWorkBlocked(current)) {
      throw new HttpError(404, "card_unavailable");
    }
    if (local.access === "private" || current.access === "private") {
      if (isAuthor) {
        accessMode = "author_only";
        pinnedRoleId = card.source_role_id;
      } else if (wasApprovedPublic) {
        throw new HttpError(403, "card_private_unavailable");
      } else {
        throw new HttpError(404, "card_unavailable");
      }
    } else if (current.access === local.access && current.shareRoleId === targetRoleId && current.targetReadable) {
      accessMode = current.access === "unlisted" ? "unlisted" : "public";
      pinnedRoleId = current.shareRoleId;
    } else {
      // 公開或不公開卡 targetReadable=false 代表下架／撤回／不可讀，不可降級成 author_only 放行
      throw new HttpError(404, "card_unavailable");
    }
  } else if (card.status === "unlisted") {
    if (hostingKey(env, DEFAULT_PROVIDER)) {
      const [current] = await readCurrentWorkPolicies(env, [{ sourceRoleId: card.source_role_id, workId: ZERO_UUID, targetRoleId: card.source_role_id }]);
      if (isWorkBlocked(current)) throw new HttpError(404, "card_unavailable");
      if (current.managed && current.access === "private") {
        if (isAuthor) {
          accessMode = "author_only";
          pinnedRoleId = card.source_role_id;
        } else {
          throw new HttpError(404, "card_unavailable");
        }
      } else if (!current.targetReadable) {
        throw new HttpError(404, "card_unavailable");
      } else {
        accessMode = "unlisted";
        pinnedRoleId = card.source_role_id;
      }
    } else {
      accessMode = "unlisted";
      pinnedRoleId = card.source_role_id;
    }
  } else if (card.status === "approved") {
    const targetRoleId = card.approved_hosted_role_id ?? card.source_role_id;
    if (hostingKey(env, DEFAULT_PROVIDER)) {
      const [current] = await readCurrentWorkPolicies(env, [{ sourceRoleId: card.source_role_id, workId: ZERO_UUID, targetRoleId }]);
      if (isWorkBlocked(current)) throw new HttpError(404, "card_unavailable");
      if (current.managed && current.access === "private") {
        if (isAuthor) {
          accessMode = "author_only";
          pinnedRoleId = card.source_role_id;
        } else {
          throw new HttpError(403, "card_private_unavailable");
        }
      } else if (!current.targetReadable) {
        throw new HttpError(404, "card_unavailable");
      } else {
        accessMode = "public";
        pinnedRoleId = targetRoleId;
      }
    } else {
      accessMode = "public";
      pinnedRoleId = targetRoleId;
    }
    if (accessMode === "public" && !workId && pinnedRoleId !== card.source_role_id) {
      const hv = await env.DB.prepare(
        "SELECT work_id FROM hosting_versions WHERE card_id = ? AND provider = ? AND hosted_revision_id = ? ORDER BY created_at DESC LIMIT 1",
      ).bind(Number(card.id), provider, pinnedRoleId).first<{ work_id: string }>();
      if (hv?.work_id) workId = hv.work_id;
    }
  } else {
    // pending / rejected / needs_review / unshared / private / draft：只放行作者本人開房，非作者先擋且不打上游（不透露卡片存在或狀態）
    if (!isAuthor) {
      throw new HttpError(404, "card_unavailable");
    }
    if (hostingKey(env, DEFAULT_PROVIDER)) {
      const [current] = await readCurrentWorkPolicies(env, [{ sourceRoleId: card.source_role_id, workId: ZERO_UUID, targetRoleId: card.source_role_id }]);
      if (isWorkBlocked(current)) {
        throw new HttpError(404, "card_unavailable");
      }
    }
    accessMode = "author_only";
    pinnedRoleId = card.source_role_id;
  }

  const isUnlisted = accessMode === "unlisted";
  if ((card.rating === "R" || isUnlisted) && viewerCountryRegion === "CN") {
    throw new HttpError(403, "region_unavailable");
  }
  if ((isAdult(card) || isUnlisted) && !viewerAllowAdult) {
    throw new HttpError(403, "adult_content");
  }

  return { card, sourceRoleId: card.source_role_id, pinnedRoleId, accessMode, isUnlisted, workId };
}

/**
 * 建房（含再來一局 `next()` 開新房）時鎖定目前這一版卡片與房主當下啟用的擴充組合，
 * 寫入內容雜湊去重快照（R2）與房間引用列（D1，鍵為 roomId）。
 * - 房主擴充組合由主站用 hostAuthorization 直接向 Provider 讀，絕不收頁面自報清單。
 * - 若房主頁面帶來的 expectedRoleId／expectedWorkshopHash／expectedVersion／expectedAssetVersion 與目前不同，回 409 VERSION_MISMATCH。
 * - 超過 16 MiB 在寫入任何儲存前直接拒絕（413 room_snapshot_too_large）。
 */
export async function captureRoomCardVersion(env: Env, input: CaptureRoomCardInput): Promise<CapturedRoomCardVersion> {
  const provider = input.provider ?? DEFAULT_PROVIDER;
  const now = input.now ?? Date.now();
  const keepDays = typeof input.keepDays === "number" && Number.isSafeInteger(input.keepDays) && input.keepDays >= 1
    ? Math.min(ROOM_SAVE_MAX_KEEP_DAYS, input.keepDays)
    : 0;
  const ttlMs = keepDays > 0
    ? keepDays * DAY_MS + ROOM_SAVE_D1_BUFFER_MS
    : Math.min(Math.max(input.ttlMs ?? ROOM_VERSION_MAX_TTL_MS, 60_000), ROOM_VERSION_MAX_TTL_MS);
  if (!ROOM_ID_RE.test(input.roomId)) throw new HttpError(400, "invalid_room_id");
  if (!env.ROOM_SNAPSHOTS) {
    await bumpOp(env.DB, "room_card_version", "capture", "unavailable");
    throw new HttpError(503, "room_snapshot_unavailable");
  }

  const { card: resolvedCard, sourceRoleId, pinnedRoleId, accessMode, isUnlisted, workId } = await resolveCardForNewRoom(
    env,
    input.cardRef,
    provider,
    input.viewerAllowAdult,
    input.viewerCountryRegion,
    input.viewerExternalId,
    input.viewerProvider,
    input.hostAuthorization,
  );
  // 公開／不公開房按「再來一局」時若卡片已被作者改私人，不得靜默降級成 author_only（否則房內朋友拿到無效房碼）
  if (input.previousRoom && roomAccessModeOf(input.previousRoom) !== "author_only" && accessMode === "author_only") {
    await bumpOp(env.DB, "room_card_version", "capture", "denied");
    throw new HttpError(403, "card_private_unavailable");
  }
  const pinnedIsNonPublic = accessMode !== "public";

  // 公開卡在還沒抓快照前就能先攔下過時的 roleId（或非 snap: 格式的 expectedVersion）
  if (input.expectedRoleId !== undefined && input.expectedRoleId !== pinnedRoleId) {
    await bumpOp(env.DB, "room_card_version", "capture", "denied");
    throw new HttpError(409, "VERSION_MISMATCH", undefined, { version: pinnedRoleId, roleId: pinnedRoleId });
  }
  if (!pinnedIsNonPublic && input.expectedVersion !== undefined && !input.expectedVersion.startsWith("snap:") && input.expectedVersion !== pinnedRoleId) {
    await bumpOp(env.DB, "room_card_version", "capture", "denied");
    throw new HttpError(409, "VERSION_MISMATCH", undefined, { version: pinnedRoleId, roleId: pinnedRoleId });
  }

  let bundle: Awaited<ReturnType<typeof fetchRoomCardBundle>>;
  try {
    bundle = await fetchRoomCardBundle(
      env,
      provider,
      resolvedCard,
      sourceRoleId,
      pinnedRoleId,
      accessMode,
      workId,
      input.hostAuthorization,
      input.viewerExternalId,
      input.conversationId,
      input.previousRoom,
    );
  } catch (err) {
    if (err instanceof HttpError && err.status === 413) {
      await bumpOp(env.DB, "room_card_version", "capture", "too_large");
    } else if (err instanceof HttpError && err.status === 410) {
      await bumpOp(env.DB, "room_card_version", "capture", "unavailable");
    } else {
      await bumpOp(env.DB, "room_card_version", "capture", "error");
    }
    throw err;
  }
  const card = bundle.card;
  if (!resolvedCard) {
    if (card.rating === "R" && input.viewerCountryRegion === "CN") {
      throw new HttpError(403, "region_unavailable");
    }
    if (isAdult(card) && !input.viewerAllowAdult) {
      throw new HttpError(403, "adult_content");
    }
  }

  // 非作者測試房須在卡片清冊明確宣告支援房間（roomFunding.modes 非空，或只宣告 personal）；單人舊卡一律拒開房
  if (accessMode !== "author_only" && !declaresRoomSupport(bundle.roleDetail)) {
    await bumpOp(env.DB, "room_card_version", "capture", "denied");
    throw new HttpError(403, "room_card_not_supported");
  }

  // 房主開房時也核對自己對這些擴充的分級與地區資格（避免繞過成人或地區限制）
  if (bundle.extensions.length > 0) {
    const hostExtCheck = checkViewerExtensionRatings(bundle.extensions, {
      allowAdult: input.viewerAllowAdult,
      countryRegion: input.viewerCountryRegion,
    });
    if (!hostExtCheck.allowed) {
      await bumpOp(env.DB, "room_card_version", "capture", "denied");
      throw new HttpError(hostExtCheck.status, hostExtCheck.error, undefined, {
        extensions: hostExtCheck.extensions,
        blockedExtensions: hostExtCheck.blockedExtensions,
      });
    }
  }

  const workshopHash = typeof bundle.authorAsset.workshopHash === "string" ? bundle.authorAsset.workshopHash : "";
  const payload: RoomCardSnapshotPayload = {
    schema: 2,
    cardId: Number(card.id),
    provider,
    sourceRoleId,
    pinnedRoleId,
    isUnlisted,
    accessMode,
    workId,
    authorNumId: card.author_num_id,
    ...(accessMode === "author_only" && input.viewerMemberId ? { authorMemberId: input.viewerMemberId } : {}),
    cardRating: card.rating,
    roleDetail: bundle.roleDetail,
    authorAsset: bundle.authorAsset,
    ...(bundle.openingHtml !== undefined ? { openingHtml: bundle.openingHtml } : {}),
    extensions: bundle.extensions,
    workshopOpenings: bundle.workshopOpenings,
    workshopDlc: bundle.workshopDlc,
  };

  const bytes = encoder.encode(JSON.stringify(payload));
  if (bytes.byteLength > ROOM_SNAPSHOT_MAX_BYTES) {
    await bumpOp(env.DB, "room_card_version", "capture", "too_large");
    throw new HttpError(413, "room_snapshot_too_large");
  }

  const snapshotHash = await sha256Hex(bytes);
  const versionToken = buildRoomVersionToken(pinnedRoleId, pinnedIsNonPublic, bundle.extensions.length > 0, snapshotHash);

  if (input.expectedWorkshopHash !== undefined && input.expectedWorkshopHash !== workshopHash) {
    await bumpOp(env.DB, "room_card_version", "capture", "denied");
    throw new HttpError(409, "VERSION_MISMATCH", undefined, { version: versionToken, roleId: pinnedRoleId, workshopHash });
  }
  if (input.expectedVersion !== undefined) {
    const versionMatches = input.expectedVersion === versionToken
      || (!input.expectedVersion.startsWith("snap:") && input.expectedVersion === pinnedRoleId);
    if (!versionMatches) {
      await bumpOp(env.DB, "room_card_version", "capture", "denied");
      throw new HttpError(409, "VERSION_MISMATCH", undefined, { version: versionToken, roleId: pinnedRoleId, workshopHash });
    }
  }
  const currentAssetVersion = typeof bundle.authorAsset.version === "number" ? bundle.authorAsset.version : undefined;
  if (pinnedIsNonPublic && input.expectedAssetVersion !== undefined && currentAssetVersion !== undefined && input.expectedAssetVersion !== currentAssetVersion) {
    await bumpOp(env.DB, "room_card_version", "capture", "denied");
    throw new HttpError(409, "VERSION_MISMATCH", undefined, { version: versionToken, roleId: pinnedRoleId, workshopHash });
  }

  const newR2Key = r2KeyForHash(snapshotHash, crypto.randomUUID().slice(0, 8));
  const expiresAt = now + ttlMs;
  const extensionsJson = JSON.stringify(bundle.extensions);

  // 先在同一批 D1 寫入／沿用 room_card_snapshots 與 room_card_versions 活躍引用，再讀回實際綁定的 r2_key：
  // 一旦活躍 room_card_versions 落盤，並發清理的原子條件刪除就不會動到這筆 snapshot；即使前一個世代剛被清掉，
  // 這個世代也會拿到全新的 r2_key，避免舊刪除把新快照刪掉（消除 TOCTOU）。
  let committedR2Key = newR2Key;
  let existedBefore = false;
  try {
    const [, , snapRow] = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO room_card_snapshots (snapshot_hash, r2_key, byte_size, created_at, last_referenced_at)
         VALUES (?1, ?2, ?3, ?4, ?4)
         ON CONFLICT(snapshot_hash) DO UPDATE SET last_referenced_at = MAX(last_referenced_at, excluded.last_referenced_at)`,
      ).bind(snapshotHash, newR2Key, bytes.byteLength, now),
      env.DB.prepare(
        `INSERT INTO room_card_versions
         (room_id, card_id, provider, source_role_id, pinned_role_id, is_unlisted, version_token, snapshot_hash, extensions_json, created_at, expires_at, ended_at, keep_days, last_active_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, NULL, ?12, ?10)`,
      ).bind(
        input.roomId,
        Number(card.id),
        provider,
        sourceRoleId,
        pinnedRoleId,
        ACCESS_MODE_CODE[accessMode],
        versionToken,
        snapshotHash,
        extensionsJson,
        now,
        expiresAt,
        keepDays,
      ),
      env.DB.prepare("SELECT r2_key FROM room_card_snapshots WHERE snapshot_hash = ?").bind(snapshotHash),
    ]);
    const row = (snapRow.results as { r2_key: string }[])[0];
    if (row?.r2_key) {
      committedR2Key = row.r2_key;
      existedBefore = committedR2Key !== newR2Key;
    }
  } catch (err) {
    await bumpOp(env.DB, "room_card_version", "capture", "error");
    throw err;
  }

  let reused = false;
  try {
    if (existedBefore && (await env.ROOM_SNAPSHOTS.head(committedR2Key))) {
      reused = true;
    } else {
      await env.ROOM_SNAPSHOTS.put(committedR2Key, bytes, { httpMetadata: { contentType: "application/json; charset=utf-8" } });
    }
  } catch {
    await env.DB.prepare("DELETE FROM room_card_versions WHERE room_id = ?").bind(input.roomId).run().catch(() => {});
    await cleanupSnapshotIfUnreferenced(env, snapshotHash, now).catch(() => {});
    await bumpOp(env.DB, "room_card_version", "capture", "error");
    throw new HttpError(503, "room_snapshot_unavailable");
  }

  await bumpOp(env.DB, "room_card_version", "capture", reused ? "reused" : "created");
  return {
    card,
    roomId: input.roomId,
    cardId: Number(card.id),
    provider,
    sourceRoleId,
    pinnedRoleId,
    isUnlisted,
    accessMode,
    versionToken,
    workshopHash,
    snapshotHash,
    byteSize: bytes.byteLength,
    expiresAt,
    reused,
    ...roomAiDeclaration(bundle.roleDetail),
    pinnedExtensions: bundle.extensions,
    extensions: bundle.extensions.map((ext) => ({ id: ext.workshopId, name: ext.name })),
  };
}

/**
 * 依 batch1-host.md「那一版後來不能用了」與 room-card-access.md 複審六點重查這間房鎖定的卡片目前能不能用：
 * - 作者發新版：照常（舊封存版仍可讀）
 * - 停權、下架、刪除、審核員設私人（requiresReview）、或這一版核准被撤回：立刻 410（即使 R2 有快照也不給）
 * - 只是不在列表上出現（delisted／board_hidden／unlisted）：照常
 * - 作者自行改成私人（!requiresReview）或不公開卡局中過審上架（unlisted → public）：已在房裡的成員（member_read）照常到結束；沒加入過的新人（join_new）拒絕
 * - 作者測試房（author_only）：只要未被停權／下架／審核設私密／刪除，允許作者繼續玩完（非作者由呼叫端作者身分檢查先以 404 擋下）
 */
export async function evaluateRoomCardPolicy(
  env: Env,
  room: Pick<RoomCardVersionRow, "card_id" | "provider" | "source_role_id" | "pinned_role_id" | "is_unlisted"> & Partial<Pick<RoomCardVersionRow, "snapshot_hash">>,
  mode: RoomCardPolicyMode,
): Promise<RoomCardPolicyDecision> {
  const accessMode = roomAccessModeOf(room);

  // 純上游草稿（尚未寫進 D1 cards，card_id = 0）
  if (room.card_id === 0 && accessMode === "author_only") {
    if (await hasBlockedSourceModeration(env.DB, room.provider, room.source_role_id)) {
      return { allowed: false, status: 410, reason: "card_version_unavailable" };
    }
    if (hostingKey(env, DEFAULT_PROVIDER)) {
      const [current] = await readCurrentWorkPolicies(env, [{
        sourceRoleId: room.source_role_id,
        workId: ZERO_UUID,
        targetRoleId: room.pinned_role_id,
      }]);
      if (isWorkBlocked(current)) {
        return { allowed: false, status: 410, reason: "card_version_unavailable" };
      }
    }
    const snap = room.snapshot_hash ? await readRoomSnapshot(env, room.snapshot_hash).catch(() => null) : null;
    const card = syntheticDraftCard(
      room.source_role_id,
      room.provider as ProviderId,
      snap?.authorNumId ?? 0,
      snap?.roleDetail ?? {},
    );
    return { allowed: true, card, access: "private", canStartNext: false };
  }

  const card = await env.DB.prepare("SELECT * FROM cards WHERE id = ? AND provider = ?")
    .bind(room.card_id, room.provider)
    .first<CardRow>();
  if (!card || card.public_blocked || card.provider_public_blocked) {
    return { allowed: false, status: 410, reason: "card_version_unavailable" };
  }
  const hidden = await testCardIdsForRows(env.DB, [card], undefined, env.proofShadowDb);
  if (hidden.has(String(card.id))) {
    return { allowed: false, status: 410, reason: "card_version_unavailable" };
  }

  if (accessMode === "public" && room.pinned_role_id !== room.source_role_id) {
    const rev = await env.DB.prepare(
      "SELECT state FROM hosting_versions WHERE card_id = ? AND provider = ? AND hosted_revision_id = ? ORDER BY created_at DESC LIMIT 1",
    )
      .bind(room.card_id, room.provider, room.pinned_role_id)
      .first<{ state: string }>();
    if (rev && rev.state !== "approved") {
      return { allowed: false, status: 410, reason: "card_version_unavailable" };
    }
  }

  const policies = await localWorkPolicies(env, [card]);
  const local = policies.get(card.source_role_id);

  if (local) {
    if (local.restriction === "suspended" || Boolean(local.requires_review)) {
      return { allowed: false, status: 410, reason: "card_version_unavailable" };
    }
    if (local.sync_state !== "complete" || local.moderation_revision !== local.confirmed_moderation_revision) {
      throw new HttpError(503, "visibility_sync_pending");
    }
    const [current] = await readCurrentWorkPolicies(env, [{
      sourceRoleId: card.source_role_id,
      workId: local.work_id,
      targetRoleId: room.pinned_role_id,
    }]);
    if (!current.managed || current.epoch < local.epoch) {
      throw new HttpError(503, "visibility_provider_unavailable");
    }
    if (isWorkBlocked(current)) {
      return { allowed: false, status: 410, reason: "card_version_unavailable" };
    }
    if (accessMode === "author_only") {
      return { allowed: true, card, access: "private", canStartNext: false };
    }
    if (current.access === "private") {
      if (mode === "join_new") {
        return { allowed: false, status: 403, reason: "card_private_unavailable" };
      }
      return { allowed: true, card, access: "private", canStartNext: false };
    }
    if (accessMode === "unlisted" && current.access === "public") {
      if (mode === "join_new") {
        return { allowed: false, status: 403, reason: "card_private_unavailable" };
      }
      return { allowed: true, card, access: "public", canStartNext: false };
    }
    if (!current.targetReadable) {
      return { allowed: false, status: 410, reason: "card_version_unavailable" };
    }
    return { allowed: true, card, access: current.access === "unlisted" ? "unlisted" : "public", canStartNext: true };
  }

  if (hostingKey(env, DEFAULT_PROVIDER)) {
    const [current] = await readCurrentWorkPolicies(env, [{
      sourceRoleId: card.source_role_id,
      workId: ZERO_UUID,
      targetRoleId: room.pinned_role_id,
    }]);
    if (isWorkBlocked(current)) {
      return { allowed: false, status: 410, reason: "card_version_unavailable" };
    }
    if (accessMode === "author_only") {
      return { allowed: true, card, access: "private", canStartNext: false };
    }
    if (current.managed && current.access === "private") {
      if (mode === "join_new") {
        return { allowed: false, status: 403, reason: "card_private_unavailable" };
      }
      return { allowed: true, card, access: "private", canStartNext: false };
    }
    if (accessMode === "unlisted" && current.managed && current.access === "public") {
      if (mode === "join_new") {
        return { allowed: false, status: 403, reason: "card_private_unavailable" };
      }
      return { allowed: true, card, access: "public", canStartNext: false };
    }
    if (!current.targetReadable) {
      return { allowed: false, status: 410, reason: "card_version_unavailable" };
    }
    return { allowed: true, card, access: accessMode === "unlisted" ? "unlisted" : "public", canStartNext: true };
  }

  if (accessMode === "author_only") {
    return { allowed: true, card, access: "private", canStartNext: false };
  }
  if (card.status === "private" || card.status === "unshared") {
    if (mode === "join_new") return { allowed: false, status: 403, reason: "card_private_unavailable" };
    return { allowed: true, card, access: "private", canStartNext: false };
  }
  if (accessMode === "unlisted" && card.status === "approved") {
    if (mode === "join_new") return { allowed: false, status: 403, reason: "card_private_unavailable" };
    return { allowed: true, card, access: "public", canStartNext: false };
  }
  if (card.status !== "approved" && card.status !== "unlisted") {
    return { allowed: false, status: 410, reason: "card_version_unavailable" };
  }
  return { allowed: true, card, access: accessMode === "unlisted" || card.status === "unlisted" ? "unlisted" : "public", canStartNext: true };
}

function checkViewerExtensionRatings(
  pinned: PinnedRoomExtension[],
  viewer: { allowAdult: boolean; countryRegion?: string | null },
  safetyBlockedIds: Set<string> = new Set(),
): RoomExtensionsPolicyDecision {
  const extensions: RoomExtensionSummary[] = [];
  const blockedExtensions: Array<{ id: string; name: string; reason: RoomExtensionUnusableReason }> = [];
  let hasSafetyBlock = false;

  for (const ext of pinned) {
    if (safetyBlockedIds.has(ext.workshopId)) {
      hasSafetyBlock = true;
      extensions.push({ id: ext.workshopId, name: ext.name, usable: false, reason: "extension_unavailable" });
      blockedExtensions.push({ id: ext.workshopId, name: ext.name, reason: "extension_unavailable" });
      continue;
    }
    if (ext.rating === "R" && viewer.countryRegion === "CN") {
      extensions.push({ id: ext.workshopId, name: ext.name, usable: false, reason: "region_unavailable" });
      blockedExtensions.push({ id: ext.workshopId, name: ext.name, reason: "region_unavailable" });
      continue;
    }
    if (ext.rating === "R" && !viewer.allowAdult) {
      extensions.push({ id: ext.workshopId, name: ext.name, usable: false, reason: "adult_content" });
      blockedExtensions.push({ id: ext.workshopId, name: ext.name, reason: "adult_content" });
      continue;
    }
    extensions.push({ id: ext.workshopId, name: ext.name, usable: true });
  }

  if (blockedExtensions.length > 0) {
    return {
      allowed: false,
      status: hasSafetyBlock ? 410 : 403,
      error: hasSafetyBlock ? "room_extension_safety_disabled" : "extension_unusable",
      extensions,
      blockedExtensions,
    };
  }
  return { allowed: true, extensions };
}

/**
 * 重查房間鎖定的所有擴充：
 * - 邊界 ②：只要有任一擴充因安全被撤銷／刪除／沒有核准發布，或原卡關掉工坊，全房一起 410（不拆成半套）。
 *   （作者只是發布擴充新版時 moderation_state 仍是 approved，舊房照常讀快照。）
 * - 邊界 ①：逐個核對看的人的地區與成人內容資格，任一不能用就指明哪個並拒絕加入／讀取。
 */
export async function evaluateRoomExtensionsPolicy(
  env: Env,
  room: Pick<RoomCardVersionRow, "card_id" | "provider" | "source_role_id" | "pinned_role_id" | "is_unlisted" | "extensions_json">,
  viewer: { allowAdult: boolean; countryRegion?: string | null },
  opts: { pinnedOverride?: PinnedRoomExtension[]; cardAccess?: "public" | "unlisted" | "private" } = {},
): Promise<RoomExtensionsPolicyDecision> {
  const pinned = opts.pinnedOverride ?? parsePinnedExtensions(room.extensions_json);
  if (!pinned.length) return { allowed: true, extensions: [] };

  const ids = pinned.map((e) => e.workshopId);
  const safetyBlockedIds = new Set<string>();
  const effective = pinned.map((e) => ({ ...e }));

  // 1) D1 本機工坊開關與擴充安全投影（主鍵／索引查詢）
  const policyRow = await env.DB.prepare("SELECT allow_new FROM workshop_policies WHERE card_id = ? LIMIT 1")
    .bind(room.card_id)
    .first<{ allow_new: number }>();
  if (policyRow && policyRow.allow_new === 0) {
    for (const id of ids) safetyBlockedIds.add(id);
  }

  const placeholders = ids.map((_, idx) => `?${idx + 1}`).join(",");
  const dbRows = await env.DB.prepare(
    `SELECT id, name, rating, moderation_state, owner_state, approved_release_id
     FROM workshops
     WHERE id IN (${placeholders})`,
  )
    .bind(...ids)
    .all<{
      id: string;
      name: string;
      rating: string | null;
      moderation_state: string;
      owner_state: string;
      approved_release_id: string | null;
    }>();
  const dbById = new Map(dbRows.results.map((r) => [r.id, r]));

  for (const ext of effective) {
    const row = dbById.get(ext.workshopId);
    if (row) {
      if (row.rating) ext.rating = row.rating;
      if (row.name) ext.name = row.name;
      if (row.moderation_state !== "approved" || row.owner_state !== "visible" || !row.approved_release_id) {
        safetyBlockedIds.add(ext.workshopId);
      }
    }
  }

  // 2) Provider 即時安全狀態（有配置 hostingKey 時一定重驗）。
  // 只有「公開房鎖定核准版且卡片目前仍公開」或「不公開房鎖定原稿且卡片目前仍不公開」時，
  // 匿名帶 roleId 問 Provider 才會放行；卡片已改私人、作者測試房、或不公開房局中過審轉公開時，
  // 原稿對匿名已不可讀，一律改走 workshopIds 分支（該分支 allowNew 預設 false，改由上方 D1 workshop_policies 把關）。
  const accessMode = roomAccessModeOf(room);
  const canQueryByPinnedRole =
    (accessMode === "public" && opts.cardAccess !== "private")
    || (accessMode === "unlisted" && opts.cardAccess === "unlisted");
  const queryRoleId = canQueryByPinnedRole ? room.pinned_role_id : "";
  const hosting = await fetchHostingWorkshopState(
    env,
    room.provider as ProviderId,
    queryRoleId,
    ids,
  );
  if (hosting) {
    if (queryRoleId && hosting.allowNew === false) {
      for (const id of ids) safetyBlockedIds.add(id);
    }
    const liveById = new Map((hosting.items ?? []).map((item) => [item.workshopId, item]));
    for (const ext of effective) {
      const live = liveById.get(ext.workshopId);
      const liveReleaseId = live?.publishedReleaseId || live?.publication?.releaseId || "";
      if (!live || live.moderationState !== "approved" || live.ownerState !== "visible" || !liveReleaseId) {
        safetyBlockedIds.add(ext.workshopId);
        continue;
      }
      if (live.sealed?.rating) ext.rating = live.sealed.rating;
      if (live.sealed?.name) ext.name = live.sealed.name;
    }
  } else if (dbRows.results.length < ids.length) {
    // 沒有 Provider hostingKey 時，D1 查不到的擴充一律視為已刪除／不可用（fail-closed）
    for (const id of ids) {
      if (!dbById.has(id)) safetyBlockedIds.add(id);
    }
  }

  return checkViewerExtensionRatings(effective, viewer, safetyBlockedIds);
}

/** 卡片或擴充被撤回後，已經在房裡的人還有一小段時間能載入與存檔；沒進過房的人立刻擋。 */
const closingForMember = async (env: Env, roomId: string, status: number) => status === 410 && await roomMembershipGateway.withdraw!(env, roomId);
/** 倒數期間仍照每個人的分級與地區擋。卡片可能已經刪了查不到，那就照開房時記下的 cardRating 與擴充分級看。 */
function closingViewerDenied(
  room: RoomCardVersionRow,
  card: CardRow | null,
  viewer: { allowAdult: boolean; countryRegion?: string | null },
  snapshotCardRating?: string | null,
): "region_unavailable" | "adult_content" | null {
  const isUnlisted = roomAccessModeOf(room) === "unlisted";
  const ratings = parsePinnedExtensions(room.extensions_json).map((ext) => ext.rating);
  const effectiveRating = card?.rating ?? snapshotCardRating ?? null;
  if (viewer.countryRegion === "CN" && (isUnlisted || effectiveRating === "R" || ratings.includes("R"))) return "region_unavailable";
  if (!viewer.allowAdult && (isUnlisted || (card ? isAdult(card) : effectiveRating === "R") || ratings.includes("R"))) return "adult_content";
  return null;
}
const pinnedSummaries = (room: RoomCardVersionRow): RoomExtensionSummary[] => parsePinnedExtensions(room.extensions_json).map(({ workshopId, name }) => ({ id: workshopId, name, usable: true }));

/** 作者測試房（author_only）只允許作者本人進房、看邀請頁與讀快照；非作者一律 fail-closed 擋下。 */
async function isAuthorOfRoom(
  env: Env,
  room: RoomCardVersionRow,
  viewer: { memberId?: string; externalId?: number; provider?: ProviderId },
): Promise<boolean> {
  if (typeof viewer.externalId !== "number" || viewer.externalId <= 0) return false;
  if (viewer.provider && viewer.provider !== room.provider) return false;
  let authorNumId: number | null = null;
  let authorMemberId: string | null = null;
  if (room.card_id > 0) {
    const row = await env.DB.prepare("SELECT author_num_id FROM cards WHERE id = ? AND provider = ?")
      .bind(room.card_id, room.provider)
      .first<{ author_num_id: number }>();
    if (row) authorNumId = row.author_num_id;
  }
  if (authorNumId === null) {
    const snap = await readRoomSnapshot(env, room.snapshot_hash).catch(() => null);
    if (snap && typeof snap.authorNumId === "number") authorNumId = snap.authorNumId;
    if (snap?.authorMemberId) authorMemberId = snap.authorMemberId;
  }
  if (authorNumId === null || authorNumId !== viewer.externalId) return false;
  if (authorMemberId && viewer.memberId && viewer.memberId !== authorMemberId) return false;
  return true;
}

/**
 * 供 SDK 線第 3 段在「晚到者首次加入房間」與邀請頁呼叫：依 roomId 檢查卡片＋每個鎖定擴充的資格，
 * 若有擴充不能用，回傳完整 extensions 清單（標記 usable:false 與 reason）供 UI 指明是哪一個。
 */
export async function checkRoomJoinCardEligibility(
  env: Env,
  roomId: string,
  viewer: { allowAdult: boolean; countryRegion?: string | null; memberId?: string; externalId?: number; provider?: ProviderId },
  now = Date.now(),
  mode: RoomCardPolicyMode = "join_new",
): Promise<
  | { ok: true; room: RoomCardVersionRow; /** 卡片已經撤回、房間正要結束時可能查不到。 */ card: CardRow | null; extensions: RoomExtensionSummary[] }
  | {
    ok: false;
    status: 403 | 404 | 410;
    error: string;
    /** 只在擋下的原因是擴充時才有：他有資格看到這張卡。 */
    card?: CardRow;
    extensions?: RoomExtensionSummary[];
    blockedExtensions?: Array<{ id: string; name: string; reason: RoomExtensionUnusableReason }>;
  }
> {
  const room = await readActiveRoomCardVersion(env.DB, roomId, now);
  if (!room) return { ok: false, status: 404, error: "room_unavailable" };
  const accessMode = roomAccessModeOf(room);
  // 作者測試房先擋非作者：一律回一般「打不開」（由 room-cards 映射為 gone），不透露卡片存在、狀態或分級
  if (accessMode === "author_only" && !(await isAuthorOfRoom(env, room, viewer))) {
    return { ok: false, status: 404, error: "card_unavailable" };
  }
  const decision = await evaluateRoomCardPolicy(env, room, mode);
  const closing = async (status: number) => mode === "member_read" && await closingForMember(env, roomId, status);
  if (!decision.allowed) {
    if (await closing(decision.status)) {
      const card = room.card_id > 0 ? await getCard(env.DB, String(room.card_id), room.provider as ProviderId) : null;
      const snapRating = !card ? (await readRoomSnapshot(env, room.snapshot_hash).catch(() => null))?.cardRating : undefined;
      const denied = closingViewerDenied(room, card, viewer, snapRating);
      return denied ? { ok: false, status: 403, error: denied } : { ok: true, room, card, extensions: pinnedSummaries(room) };
    }
    return { ok: false, status: decision.status, error: decision.reason };
  }
  const isUnlisted = accessMode === "unlisted";
  if ((decision.card.rating === "R" || isUnlisted) && viewer.countryRegion === "CN") {
    return { ok: false, status: 403, error: "region_unavailable" };
  }
  if ((isAdult(decision.card) || isUnlisted) && !viewer.allowAdult) {
    return { ok: false, status: 403, error: "adult_content" };
  }
  if (accessMode !== "author_only") {
    const snap = await readRoomSnapshot(env, room.snapshot_hash);
    if (!declaresRoomSupport(snap.roleDetail)) {
      return { ok: false, status: 403, error: "room_card_not_supported" };
    }
  }
  const extDecision = await evaluateRoomExtensionsPolicy(env, room, viewer, { cardAccess: decision.access });
  if (!extDecision.allowed) {
    if (await closing(extDecision.status)) {
      const denied = closingViewerDenied(room, decision.card, viewer);
      return denied ? { ok: false, status: 403, error: denied } : { ok: true, room, card: decision.card, extensions: pinnedSummaries(room) };
    }
    return {
      ok: false,
      status: extDecision.status,
      error: extDecision.error,
      card: decision.card,
      extensions: extDecision.extensions,
      blockedExtensions: extDecision.blockedExtensions,
    };
  }
  return { ok: true, room, card: decision.card, extensions: extDecision.extensions };
}

export async function readActiveRoomCardVersion(db: D1Database, roomId: string, now = Date.now()): Promise<RoomCardVersionRow | null> {
  if (!ROOM_ID_RE.test(roomId)) return null;
  const row = await db
    .prepare("SELECT * FROM room_card_versions WHERE room_id = ?")
    .bind(roomId)
    .first<RoomCardVersionRow>();
  if (!row || row.ended_at !== null || row.expires_at <= now) return null;
  return row;
}

/**
 * 查詢某張卡目前進行中的所有房間 roomId（覆蓋索引，供下架／停權／安全撤回時通知進行中房間使用）。
 */
export async function listActiveRoomIdsByCard(
  db: D1Database,
  provider: ProviderId,
  sourceRoleId: string,
  now = Date.now(),
  limit = 200,
): Promise<string[]> {
  const safeLimit = Math.min(Math.max(limit, 1), 500);
  const rows = await db
    .prepare(
      `SELECT room_id
       FROM room_card_versions
       WHERE provider = ?1 AND source_role_id = ?2 AND ended_at IS NULL AND expires_at > ?3
       LIMIT ?4`,
    )
    .bind(provider, sourceRoleId, now, safeLimit)
    .all<{ room_id: string }>();
  return rows.results.map((r) => r.room_id);
}

const roomAiDeclaration = (roleDetail: Record<string, unknown>) => {
  const { modes } = (roleDetail.roomFunding as { modes?: unknown } | null) ?? {};
  return {
    hostPay: Array.isArray(modes) && (modes.includes("host") || modes.includes("split")),
    ...("roomSupported" in roleDetail ? { roomSupported: roleDetail.roomSupported === true } : {}),
  };
};

/**
 * 卡片是否明確宣告支援多人房間：
 * - 優先認計費端公開角色詳情的頂層布林 `roomSupported`（與登入者、開關、測試名單無關）；
 *   只要 `roomSupported` 為布林即為唯一依據（即使殘留 `roomFunding.modes`，`false` 仍擋）。
 * - 僅在 `roomSupported` 缺席（舊伺服器）時，退回檢查 `roomFunding.modes` 非空字串陣列（不看 `personal`）。
 */
export function declaresRoomSupport(roleDetail: Record<string, unknown>): boolean {
  if ("roomSupported" in roleDetail) return roleDetail.roomSupported === true;
  const modes = (roleDetail.roomFunding as { modes?: unknown } | null | undefined)?.modes;
  return Array.isArray(modes) && modes.some((m) => typeof m === "string" && m.trim().length > 0);
}

/**
 * 房間 AI 開局所需資訊，全部取自房間鎖住的那一版（快照＋pinned_role_id），不讀卡片現在的狀態。
 * 沒有納管紀錄時 workId 為 null。
 */
export async function roomAiOpening(
  env: Env,
  room: Pick<RoomCardVersionRow, "pinned_role_id" | "snapshot_hash">,
): Promise<RoomAiOpeningInfo> {
  const snapshot = await readRoomSnapshot(env, room.snapshot_hash);
  const rawRev = snapshot.roleDetail?.revisionHash;
  const expectedRevisionHash = typeof rawRev === "string" && rawRev.trim() ? rawRev.trim() : null;
  const workId = typeof snapshot.workId === "string" && snapshot.workId && snapshot.workId !== ZERO_UUID
    ? snapshot.workId
    : null;
  return {
    ...roomAiDeclaration(snapshot.roleDetail),
    workId,
    versionId: room.pinned_role_id,
    expectedRevisionHash,
  };
}

/** 看房間鎖住的那一版，不看卡片現在的。 */
export const roomDeclaresAi = async (
  env: Env,
  room: Pick<RoomCardVersionRow, "pinned_role_id" | "snapshot_hash">,
): Promise<boolean> => {
  const { hostPay, roomSupported } = await roomAiOpening(env, room);
  return roomSupported ?? hostPay;
};

async function readRoomSnapshot(env: Env, snapshotHash: string): Promise<RoomCardSnapshotPayload> {
  if (!env.ROOM_SNAPSHOTS) throw new HttpError(503, "room_snapshot_unavailable");
  const snapRow = await env.DB.prepare("SELECT r2_key FROM room_card_snapshots WHERE snapshot_hash = ?")
    .bind(snapshotHash)
    .first<{ r2_key: string }>();
  if (!snapRow?.r2_key) throw new HttpError(503, "room_snapshot_unavailable");
  let obj: R2ObjectBody | null;
  try {
    obj = await env.ROOM_SNAPSHOTS.get(snapRow.r2_key);
  } catch {
    throw new HttpError(503, "room_snapshot_unavailable");
  }
  if (!obj) throw new HttpError(503, "room_snapshot_unavailable");
  try {
    const parsed = (await obj.json()) as Partial<RoomCardSnapshotPayload> & { schema?: number };
    if (!parsed || (parsed.schema !== 2 && parsed.schema !== 1) || !parsed.roleDetail || !parsed.authorAsset) {
      throw new Error("corrupt_snapshot");
    }
    return {
      schema: 2,
      cardId: Number(parsed.cardId),
      provider: (parsed.provider ?? DEFAULT_PROVIDER) as ProviderId,
      sourceRoleId: String(parsed.sourceRoleId ?? ""),
      pinnedRoleId: String(parsed.pinnedRoleId ?? ""),
      isUnlisted: Boolean(parsed.isUnlisted),
      ...(parsed.accessMode ? { accessMode: parsed.accessMode } : {}),
      ...(parsed.workId !== undefined ? { workId: parsed.workId } : {}),
      ...(typeof parsed.authorNumId === "number" ? { authorNumId: parsed.authorNumId } : {}),
      ...(typeof parsed.authorMemberId === "string" ? { authorMemberId: parsed.authorMemberId } : {}),
      ...(parsed.cardRating !== undefined ? { cardRating: parsed.cardRating } : {}),
      roleDetail: sanitizeRoleDetail(parsed.roleDetail),
      authorAsset: parsed.authorAsset,
      ...(parsed.openingHtml !== undefined ? { openingHtml: parsed.openingHtml } : {}),
      extensions: Array.isArray(parsed.extensions) ? parsed.extensions : [],
      workshopOpenings: Array.isArray(parsed.workshopOpenings) ? parsed.workshopOpenings : [],
      workshopDlc: {
        items: Array.isArray(parsed.workshopDlc?.items) ? parsed.workshopDlc.items : [],
        canChange: false,
      },
    };
  } catch {
    throw new HttpError(503, "room_snapshot_unavailable");
  }
}

async function cleanupSnapshotIfUnreferenced(env: Env, snapshotHash: string, now: number): Promise<"deleted" | "retained"> {
  if (!env.ROOM_SNAPSHOTS) return "retained";
  // 原子條件刪除 D1 快照索引列並取回該世代專屬的 r2_key，刪除成功後才刪 R2 物件：
  // 任何並發建房若先寫入 room_card_versions，這條 DELETE 會刪除 0 列（retained）；
  // 若這條 DELETE 先贏，並發建房會配到全新的 r2_key，不互相干擾。
  const deleted = await env.DB.prepare(
    `DELETE FROM room_card_snapshots
     WHERE snapshot_hash = ?1
       AND NOT EXISTS (SELECT 1 FROM room_card_versions WHERE snapshot_hash = ?1 AND ended_at IS NULL AND expires_at > ?2)
     RETURNING r2_key`,
  )
    .bind(snapshotHash, now)
    .first<{ r2_key: string }>();
  if (!deleted) return "retained";

  await env.ROOM_SNAPSHOTS.delete(deleted.r2_key);
  return "deleted";
}

/**
 * 成員透過 /enter 進入或喚醒房間後更新活躍時間；若為保留房，一併延長 D1 到期日（含 +25h 緩衝）與快照最後引用時間。
 */
export async function touchRoomCardVersion(env: Env, roomId: string, keepDays: number, now = Date.now()): Promise<void> {
  if (!ROOM_ID_RE.test(roomId)) return;
  const boundedKeepDays = Number.isSafeInteger(keepDays) && keepDays >= 1 ? Math.min(ROOM_SAVE_MAX_KEEP_DAYS, keepDays) : 0;
  if (boundedKeepDays > 0) {
    const nextExpires = now + boundedKeepDays * DAY_MS + ROOM_SAVE_D1_BUFFER_MS;
    const row = await env.DB.prepare(
      `UPDATE room_card_versions
       SET last_active_at = MAX(last_active_at, ?1),
           expires_at = MAX(expires_at, ?2),
           keep_days = CASE WHEN keep_days > 0 THEN keep_days ELSE ?3 END
       WHERE room_id = ?4 AND ended_at IS NULL
       RETURNING snapshot_hash`,
    ).bind(now, nextExpires, boundedKeepDays, roomId).first<{ snapshot_hash: string }>();
    if (row?.snapshot_hash) {
      await env.DB.prepare(
        "UPDATE room_card_snapshots SET last_referenced_at = MAX(last_referenced_at, ?1) WHERE snapshot_hash = ?2",
      ).bind(now, row.snapshot_hash).run();
    }
    return;
  }
  await env.DB.prepare(
    "UPDATE room_card_versions SET last_active_at = MAX(last_active_at, ?1) WHERE room_id = ?2 AND ended_at IS NULL",
  ).bind(now, roomId).run();
}

/**
 * 房間結束時呼叫（帶 roomId）：標記該房結束；只有最後一間用到該快照的房間也結束後，才刪除 R2 物件。
 */
export async function releaseRoomCardVersion(env: Env, roomId: string, now = Date.now()): Promise<{ released: boolean; snapshotDeleted: boolean }> {
  if (!ROOM_ID_RE.test(roomId)) return { released: false, snapshotDeleted: false };
  const row = await env.DB.prepare(
    "UPDATE room_card_versions SET ended_at = ?1 WHERE room_id = ?2 AND ended_at IS NULL RETURNING snapshot_hash",
  )
    .bind(now, roomId)
    .first<{ snapshot_hash: string }>();
  if (!row) return { released: false, snapshotDeleted: false };

  try {
    const outcome = await cleanupSnapshotIfUnreferenced(env, row.snapshot_hash, now);
    await bumpOp(env.DB, "room_card_version", "release", outcome);
    return { released: true, snapshotDeleted: outcome === "deleted" };
  } catch {
    await bumpOp(env.DB, "room_card_version", "release", "error");
    return { released: true, snapshotDeleted: false };
  }
}

/**
 * 保底排程清理：標記已到期房間並清除不再有任何活躍房間引用的 R2 快照（單次掃描有上限，全走索引）。
 */
export async function sweepExpiredRoomCardVersions(env: Env, now = Date.now()): Promise<{ roomsExpired: number; snapshotsDeleted: number }> {
  const expired = await env.DB.prepare(
    "SELECT room_id, snapshot_hash FROM room_card_versions WHERE ended_at IS NULL AND expires_at <= ? LIMIT ?",
  )
    .bind(now, SWEEP_EXPIRED_ROOMS_LIMIT)
    .all<{ room_id: string; snapshot_hash: string }>();

  const candidateHashes = new Set<string>();
  if (expired.results.length) {
    await env.DB.batch(
      expired.results.map((r) =>
        env.DB.prepare("UPDATE room_card_versions SET ended_at = ?1 WHERE room_id = ?2 AND ended_at IS NULL").bind(now, r.room_id),
      ),
    );
    for (const r of expired.results) candidateHashes.add(r.snapshot_hash);
  }

  const staleCutoff = now - ROOM_VERSION_MAX_TTL_MS;
  const staleSnaps = await env.DB.prepare(
    "SELECT snapshot_hash FROM room_card_snapshots WHERE last_referenced_at <= ? ORDER BY last_referenced_at LIMIT ?",
  )
    .bind(staleCutoff, SWEEP_ORPHAN_SNAPSHOTS_LIMIT)
    .all<{ snapshot_hash: string }>();
  for (const s of staleSnaps.results) candidateHashes.add(s.snapshot_hash);

  let snapshotsDeleted = 0;
  for (const hash of candidateHashes) {
    try {
      const result = await cleanupSnapshotIfUnreferenced(env, hash, now);
      if (result === "deleted") snapshotsDeleted++;
    } catch {
      await bumpOp(env.DB, "room_card_version", "sweep", "error");
    }
  }
  if (snapshotsDeleted > 0) {
    await bumpOp(env.DB, "room_card_version", "sweep", "deleted", snapshotsDeleted);
  }
  return { roomsExpired: expired.results.length, snapshotsDeleted };
}

type MemberContext = Parameters<typeof requireMember>[0] & Parameters<typeof viewerAllowsNsfw>[0];

function requestContext(request: Request, env: Env): MemberContext {
  const url = new URL(request.url);
  return {
    env: { ...env, siteSessionRead: env.siteSessionRead ?? {} },
    req: {
      header: (name: string) => request.headers.get(name) ?? undefined,
      query: (name: string) => url.searchParams.get(name) ?? undefined,
      url: request.url,
      method: request.method,
      raw: request,
    },
  } as unknown as MemberContext;
}

function noStoreJson(body: unknown, status = 200, head = false): Response {
  return new Response(head ? null : JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}

async function authorizeRoomMemberRead(
  c: MemberContext,
  roomCode: string,
  now = Date.now(),
): Promise<{
  room: RoomCardVersionRow;
  snapshot: RoomCardSnapshotPayload;
  extensions: RoomExtensionSummary[];
}> {
  const member = await requireMember(c);
  if (!ROOM_CODE_RE.test(roomCode)) {
    await bumpOp(c.env.DB, "room_card_version", "read", "denied");
    throw new HttpError(404, "room_unavailable");
  }
  const membership = await roomMembershipGateway.membership(c.env, roomCode, member.id);
  if (!membership) {
    await bumpOp(c.env.DB, "room_card_version", "read", "denied");
    throw new HttpError(404, "room_unavailable");
  }
  const room = await readActiveRoomCardVersion(c.env.DB, membership.roomId, now);
  if (!room || room.version_token !== membership.version) {
    await bumpOp(c.env.DB, "room_card_version", "read", "denied");
    throw new HttpError(404, "room_unavailable");
  }
  const accessMode = roomAccessModeOf(room);
  if (accessMode === "author_only" && !(await isAuthorOfRoom(c.env, room, { memberId: member.id, externalId: member.externalId, provider: member.provider }))) {
    await bumpOp(c.env.DB, "room_card_version", "read", "denied");
    throw new HttpError(404, "room_unavailable");
  }
  const decision = await evaluateRoomCardPolicy(c.env, room, "member_read");
  const closing = async () => {
    const card = room.card_id > 0 ? await getCard(c.env.DB, String(room.card_id), room.provider as ProviderId) : null;
    const snapshot = await readRoomSnapshot(c.env, room.snapshot_hash);
    const denied = closingViewerDenied(room, card, { allowAdult: await viewerAllowsNsfw(c, { card: true }), countryRegion: await viewerCountryRegion(c) }, snapshot.cardRating);
    if (denied) { await bumpOp(c.env.DB, "room_card_version", "read", "denied"); throw new HttpError(403, denied); }
    await bumpOp(c.env.DB, "room_card_version", "read", "allowed");
    return { room, snapshot, extensions: pinnedSummaries(room) };
  };
  if (!decision.allowed) {
    if (await closingForMember(c.env, room.room_id, decision.status)) return closing();
    await bumpOp(c.env.DB, "room_card_version", "read", "unavailable");
    throw new HttpError(decision.status, decision.reason);
  }
  const isUnlisted = accessMode === "unlisted";
  await assertRegionCard(c, decision.card);
  if (isUnlisted) {
    await assertRegionCard(c, { rating: "R" });
  }
  const allowAdult = await viewerAllowsNsfw(c, { card: true });
  if ((isAdult(decision.card) || isUnlisted) && !allowAdult) {
    await bumpOp(c.env.DB, "room_card_version", "read", "denied");
    throw new HttpError(403, "adult_content");
  }

  const countryRegion = await viewerCountryRegion(c);
  const extDecision = await evaluateRoomExtensionsPolicy(c.env, room, {
    allowAdult,
    countryRegion,
  }, { cardAccess: decision.access });
  if (!extDecision.allowed) {
    if (await closingForMember(c.env, room.room_id, extDecision.status)) return closing();
    await bumpOp(c.env.DB, "room_card_version", "read", extDecision.status === 410 ? "unavailable" : "denied");
    throw new HttpError(extDecision.status, extDecision.error, undefined, {
      extensions: extDecision.extensions,
      blockedExtensions: extDecision.blockedExtensions,
    });
  }

  const snapshot = await readRoomSnapshot(c.env, room.snapshot_hash);
  if (accessMode !== "author_only" && !declaresRoomSupport(snapshot.roleDetail)) {
    await bumpOp(c.env.DB, "room_card_version", "read", "denied");
    throw new HttpError(403, "room_card_not_supported");
  }
  await bumpOp(c.env.DB, "room_card_version", "read", "allowed");
  return { room, snapshot, extensions: extDecision.extensions };
}

function assertRoleQueryMatches(url: URL, room: RoomCardVersionRow): void {
  const requested = url.searchParams.get("roleId");
  if (requested !== null && requested !== "" && requested !== room.pinned_role_id) {
    throw new HttpError(403, "room_role_mismatch");
  }
}

function pinnedWorkshopViewItems(extensions: PinnedRoomExtension[]) {
  return extensions.map((ext) => ({
    workshopId: ext.workshopId,
    name: ext.name,
    coverUrl: "",
    kinds: ext.kinds,
    residentChars: 0,
    status: "resident" as const,
  }));
}

/**
 * 處理房間專用代理 `/arkolink-api/rooms/:code/open/v1/...`。
 * 僅在路徑以 `/rooms/<10碼>/open/v1/` 開頭時進入，對非房間流量零成本。
 * 所有成員拿到與房主開房時完全一致的卡片＋擴充快照，不讀也不改任何人的單人擴充設定。
 */
export async function handleRoomApiProxy(
  request: Request,
  env: Env,
  roomCode: string,
  rawInnerPath: string,
  forward: (strippedRequest: Request) => Promise<Response>,
): Promise<Response> {
  let innerPath: string;
  try {
    innerPath = decodeURIComponent(rawInnerPath);
  } catch {
    return noStoreJson({ error: "invalid_param" }, 400);
  }
  // 嚴格拒收重複斜線、點段、反斜線與雙重編碼（%），避免繞過下方 normPath 守門直接透傳到上游代理。
  if (/[\\\%]/.test(innerPath) || innerPath.includes("//") || /(?:^|\/)\.\.?(?:\/|$)/.test(innerPath)) {
    return noStoreJson({ error: "not_found" }, 404);
  }

  const ctx = requestContext(request, env);
  let authorized: Awaited<ReturnType<typeof authorizeRoomMemberRead>>;
  try {
    authorized = await authorizeRoomMemberRead(ctx, roomCode);
  } catch (err) {
    if (err instanceof HttpError) return noStoreJson({ error: err.message, ...(err.extra ?? {}) }, err.status);
    return noStoreJson({ error: "temporarily_unavailable" }, 503);
  }

  const { room, snapshot } = authorized;
  const incomingUrl = new URL(request.url);
  const method = request.method.toUpperCase();
  const isHead = method === "HEAD";
  const normPath = innerPath.replace(/\/+$/, "");

  if (normPath === "/open/v1/role/author-asset") {
    return noStoreJson({ error: "forbidden" }, 403, isHead);
  }

  if (normPath === "/open/v1/role/detail") {
    if (method !== "GET" && !isHead) return noStoreJson({ error: "method_not_allowed" }, 405);
    try { assertRoleQueryMatches(incomingUrl, room); } catch (err) { return noStoreJson({ error: (err as HttpError).message }, (err as HttpError).status, isHead); }
    return noStoreJson(snapshot.roleDetail, 200, isHead);
  }

  if (normPath === "/open/v1/role/author-asset/serve") {
    if (method !== "GET" && !isHead) return noStoreJson({ error: "method_not_allowed" }, 405);
    try { assertRoleQueryMatches(incomingUrl, room); } catch (err) { return noStoreJson({ error: (err as HttpError).message }, (err as HttpError).status, isHead); }
    const served = {
      ...snapshot.authorAsset,
      ...(snapshot.openingHtml !== undefined
        ? { openingPageUrl: `/open/v1/role/author-asset/opening?roleId=${encodeURIComponent(room.pinned_role_id)}` }
        : {}),
    };
    return noStoreJson(served, 200, isHead);
  }

  if (normPath === "/open/v1/role/author-asset/opening") {
    if (method !== "GET" && !isHead) return noStoreJson({ error: "method_not_allowed" }, 405);
    try { assertRoleQueryMatches(incomingUrl, room); } catch (err) { return noStoreJson({ error: (err as HttpError).message }, (err as HttpError).status, isHead); }
    if (snapshot.openingHtml !== undefined) {
      return new Response(isHead ? null : snapshot.openingHtml, {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": "sandbox",
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    // 開房時沒有開場網頁，之後才加的不算這一間的
    return noStoreJson({ error: "not_found" }, 404, isHead);
  }

  if (normPath.startsWith("/open/v1/role/author-asset/")) {
    return noStoreJson({ error: "forbidden" }, 403, isHead);
  }

  // 房間內所有擴充讀取皆回房間快照那一份；任何改動擴充設定的寫入全部拒絕，確保不影響玩家單人設定。
  if (normPath === "/open/v1/workshop/openings") {
    if (method !== "GET" && !isHead) return noStoreJson({ error: "room_extensions_locked" }, 403);
    return noStoreJson({ items: snapshot.workshopOpenings }, 200, isHead);
  }
  if (normPath === "/open/v1/workshop/dlc") {
    if (method !== "GET" && !isHead) return noStoreJson({ error: "room_extensions_locked" }, 403);
    return noStoreJson({ items: snapshot.workshopDlc.items, canChange: false }, 200, isHead);
  }
  if (normPath === "/open/v1/workshop/selection") {
    if (method !== "GET" && !isHead) return noStoreJson({ error: "room_extensions_locked" }, 403);
    return noStoreJson({
      revision: 0,
      items: snapshot.extensions.map((ext) => ({
        workshopId: ext.workshopId,
        kind: "dlc",
        enabled: true,
        name: ext.name,
        coverUrl: "",
        kinds: ext.kinds,
        residentChars: 0,
        availability: "open",
        version: ext.version,
      })),
    }, 200, isHead);
  }
  if (normPath === "/open/v1/workshop/conversation") {
    if (method !== "GET" && !isHead) return noStoreJson({ error: "room_extensions_locked" }, 403);
    const workshopHash = typeof snapshot.authorAsset.workshopHash === "string" ? snapshot.authorAsset.workshopHash : "";
    return noStoreJson({
      selectionRevision: 0,
      manifestHash: workshopHash,
      workshopClosed: false,
      capacityRevision: 0,
      openingSource: { kind: "base" },
      items: pinnedWorkshopViewItems(snapshot.extensions),
      triggeredCount: 0,
    }, 200, isHead);
  }
  if (normPath === "/open/v1/workshop/conversation/mods") {
    if (method !== "GET" && !isHead) return noStoreJson({ error: "room_extensions_locked" }, 403);
    return noStoreJson({ version: 0, items: pinnedWorkshopViewItems(snapshot.extensions) }, 200, isHead);
  }
  if (normPath === "/open/v1/workshop/conversation/metadata") {
    if (method !== "GET" && !isHead) return noStoreJson({ error: "room_extensions_locked" }, 403);
    return noStoreJson({ items: pinnedWorkshopViewItems(snapshot.extensions), openingSource: { kind: "base" } }, 200, isHead);
  }
  if (normPath === "/open/v1/workshop" || normPath.startsWith("/open/v1/workshop/")) {
    return noStoreJson({ error: "room_extensions_locked" }, 403);
  }

  const stripped = new URL(request.url);
  stripped.pathname = `${API_PROXY_PREFIX}${normPath}`;
  return forward(new Request(stripped.toString(), request));
}

export const roomVersionRoutes = new Hono<{ Bindings: Env }>();

/**
 * 房間內卡片版本解析端點：只有這間房的活躍成員讀得到，並把 version 代號與擴充清單回給頁面。
 * 忽略且拒絕任何試圖靠查詢參數指定任意舊版本的行為；非成員與被移出者一律 404 room_unavailable。
 */
roomVersionRoutes.get("/v1/rooms/:code/card", async (c) => {
  c.header("Cache-Control", "private, no-store");
  c.header("X-Robots-Tag", "noindex, nofollow");
  const code = c.req.param("code");
  const requestedVersion = c.req.query("version");
  const { room, snapshot, extensions } = await authorizeRoomMemberRead(c as unknown as MemberContext, code);
  if (requestedVersion && requestedVersion !== room.version_token) {
    throw new HttpError(403, "room_version_mismatch");
  }
  return c.json({
    roomId: room.room_id,
    // 還沒登記的草稿沒有卡號，網頁用角色編號認它
    cardNumber: room.card_id ? String(room.card_id) : room.source_role_id,
    provider: room.provider,
    roleId: room.pinned_role_id,
    version: room.version_token,
    workshopHash: typeof snapshot.authorAsset.workshopHash === "string" ? snapshot.authorAsset.workshopHash : "",
    isUnlisted: roomAccessModeOf(room) === "unlisted",
    accessMode: roomAccessModeOf(room),
    extensions,
    pinnedExtensions: snapshot.extensions,
    proxyBase: roomApiProxyBase(code),
    roleDetail: snapshot.roleDetail,
  });
});
