import { introductionFields } from "../shared/review-introduction";
import { reviewLength } from './review-length';
import { cardQualityLength } from '../shared/card-quality-length';
import type { CardQualityLength } from '../shared/card-quality';
import { JSONParser } from '@streamparser/json';
import { streamJson } from './stream-json';
/**
 * 審核讀取：本站自己的事，不靠供應商的分享介面。
 *
 * 作者按下提交的那一刻，本站用作者自己的 token 讀一次整份設定（卡片、開場白、綁定的世界書、
 * 作者資產），存成這張審核單的快照；審核人看的是快照。單子一定案（過審或駁回）快照就刪——
 * 本站不長期保存任何卡片的私有設定，只在審核期間暫存作者主動送審的那一份。
 *
 * 過審後的變更偵測看的是「公開指紋」：名稱、簡介、封面、標籤、開場白這些訪客看得到的欄位。
 * 排程同步本來就匿名讀這些欄位，所以比對不需要任何憑證。私有設定改了本站看不到——
 * 它也不會出現在榜單上；作者想讓審核人看新版，重新送審即可。
 */
import { canonicalAsset, readBooks, type TransferCall } from "./card-transfer-resources";
import { CANONICAL_ASSET_ORIGIN, canonicalAssetUrl, hasBucketAssetOrigin, LEGACY_ASSET_ORIGIN, legacyAssetUrl } from "./asset-origin";
import { DEFAULT_PROVIDER, openApiBaseOf, type ProviderId } from "./providers";
import { type Env, HttpError } from "./types";
import type { UpstreamRole } from "./upstream";
import { projectPromoImages } from "./game-contract";

const UA = "Personae/0.1 (open-source role-card community client)";
/** 寫進 D1 的審核副本（壓縮後）上限。D1 單列上限 2 MB，留餘裕給其他欄位。 */
export const SNAPSHOT_MAX_BYTES = 1_500_000;
/** 公開指紋的版本前綴：舊的 reviewed_hash（供應商給的內容雜湊）沒有這個前綴，同步時改綁、不重審。 */
export const PUBLIC_HASH_PREFIX = "pub1:";

const text = (v: unknown): string => (typeof v === "string" ? v : "");
const list = (v: unknown): string[] => {
  let parsed: unknown = v;
  if (typeof v === "string") {
    if (!v.trim()) return [];
    try { parsed = JSON.parse(v); } catch { return []; }
  }
  return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === "string" && s.trim() !== "") : [];
};

async function sha256(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return digestHex(digest);
}

const digestHex = (digest: ArrayBuffer): string =>
  [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function hashSealedJson(value: unknown): Promise<string> {
  const sink = new crypto.DigestStream("SHA-256");
  const [digest] = await Promise.all([sink.digest, streamJson(value).pipeTo(sink)]);
  return digestHex(digest);
}

function mapNullableUrl(url: string | null, mapUrl: (url: string) => string): string | null {
  return typeof url === "string" ? mapUrl(url) : url;
}

function publicHashFields(role: UpstreamRole, mapUrl: (url: string) => string): unknown[] {
  const fields: unknown[] = [role.names, role.summaries, mapNullableUrl(role.avatarUrl, mapUrl), mapNullableUrl(role.backgroundUrl, mapUrl), role.tags, role.welcome];
  if (role.backgroundLandscapeUrl) fields.push({ landscape: mapUrl(role.backgroundLandscapeUrl) });
  if (role.shareImageUrl) fields.push({ share: mapUrl(role.shareImageUrl) });
  return fields;
}

/**
 * 訪客看得到的那幾個欄位的指紋。欄位順序固定，同一張卡算幾次都一樣。
 * 同桶雙網域（舊素材網域／assets.arkolink.com）正規化為 Arkolink；
 * 橫式背景與分享圖只在有的時候才接在最後（帶欄位名，同一個網址放在哪一欄算不同）：
 * 兩張都沒有的卡（包括加這兩個欄位之前的每一張）指紋一個位元都不變。
 */
export async function publicHash(role: UpstreamRole): Promise<string> {
  return PUBLIC_HASH_PREFIX + (await sha256(publicHashFields(role, canonicalAssetUrl)));
}

/** 比對公開指紋：同時認得正規化後的 Arkolink 指紋，以及切換前以舊網域算出的既有 pub1 值。 */
export async function matchesPublicHash(role: UpstreamRole, expected: string): Promise<boolean> {
  if (!expected.startsWith(PUBLIC_HASH_PREFIX)) return false;
  if ((await publicHash(role)) === expected) return true;
  const urls = [role.avatarUrl, role.backgroundUrl, role.backgroundLandscapeUrl, role.shareImageUrl].filter((u): u is string => typeof u === "string");
  if (!urls.some(hasBucketAssetOrigin)) return false;
  if (PUBLIC_HASH_PREFIX + (await sha256(publicHashFields(role, legacyAssetUrl))) === expected) return true;
  if (urls.some((u) => u.startsWith(CANONICAL_ASSET_ORIGIN)) && urls.some((u) => u.startsWith(LEGACY_ASSET_ORIGIN))) {
    return PUBLIC_HASH_PREFIX + (await sha256(publicHashFields(role, (u) => u))) === expected;
  }
  return false;
}

/** 中日韓一字一 token，其餘四個字元一 token。只是給審核人看的量級，不是計費。 */
export function estimateTokens(s: string): number {
  return estimateTokenParts([s]);
}

function estimateTokenParts(parts: Iterable<string>): number {
  let cjk = 0;
  let other = 0;
  let trailingHighSurrogate = false;
  for (const part of parts) {
    if (!part.length) continue;
    const first = part.charCodeAt(0);
    if (trailingHighSurrogate && first >= 0xdc00 && first <= 0xdfff) other--;
    for (const ch of part) {
      if (/[぀-ヿ㐀-鿿가-힯]/.test(ch)) cjk++;
      else other++;
    }
    const last = part.charCodeAt(part.length - 1);
    trailingHighSurrogate = last >= 0xd800 && last <= 0xdbff;
  }
  return cjk + Math.ceil(other / 4);
}

export const REWARD_WORLDBOOK = 1;
export const REWARD_DISPLAY_RULE = 2;

function enabledRewardFeatures(books: unknown[], rules: unknown): number {
  const hasBook = books.some((value) => {
    const book = value as { isActive?: boolean; entries?: { isEnabled?: boolean }[] } | null;
    return book?.isActive !== false && Array.isArray(book?.entries) &&
      book.entries.some((entry) => entry && entry.isEnabled !== false);
  });
  const hasRule = Array.isArray(rules) && rules.some((rule) =>
    rule && rule.enabled !== false && typeof rule.find === "string" && rule.find.trim() !== "");
  return (hasBook ? REWARD_WORLDBOOK : 0) | (hasRule ? REWARD_DISPLAY_RULE : 0);
}

/** 從封存內容只保留創作季需要的兩個啟用狀態。 */
export function cardRewardFeatures(settings: ReviewSettings): number {
  const books = Array.isArray(settings.worldbooks) ? settings.worldbooks : settings.worldbook ? [settings.worldbook] : [];
  return settings.rewardFeatures ?? enabledRewardFeatures(books, (settings.authorAsset as { rules?: unknown } | undefined)?.rules);
}

export interface ReviewSettings extends Record<string, unknown> {
  promoImages?: string[];
  /** 這版同時投稿成遊戲（審核詳情另外補，不在快照裡） */
  game?: { status: "pending" | "confirmed" | "denied"; tags: number[]; reason?: string };
  qualityLength?: CardQualityLength;
  rewardFeatures?: number;
  hashes: { card: string; welcome: string; worldbook: string; authorAsset: string; content: string };
}

/**
 * 用作者自己的 token 讀整份設定，組成審核頁要的形狀。token 只活在這一串請求裡，不落庫。
 * 讀不到私有設定（不是作者本人、或供應商沒回）就整個失敗：審核人什麼都看不到，排進佇列也只是卡住。
 */
export async function readForReview(env: Env, bearer: string, roleId: string, provider: ProviderId, includeQuality = false): Promise<ReviewSettings> {
  const call: TransferCall = async (path) => {
    const res = await fetch(`${openApiBaseOf(env, provider)}/open/v1${path}`, {
      headers: { Authorization: `Bearer ${bearer}`, language: "zh-Hans", "User-Agent": UA },
      redirect: "manual",
      signal: AbortSignal.timeout(20000),
    }).catch(() => { throw new HttpError(502, "upstream settings read failed"); });
    if (res.status === 401 || res.status === 403) throw new HttpError(401, "upstream rejected the token");
    if (res.status === 404) throw new HttpError(404, "settings not found");
    if (!res.ok) throw new HttpError(502, `upstream settings read failed with ${res.status}`);
    return (await res.json()) as Record<string, any>;
  };

  return projectForReview(call, roleId, includeQuality);
}

/**
 * 審核時向 Harbor 讀作者送審的那一版（封存版）完整設定。本站只拿發行方服務金鑰、不用作者 token；
 * Harbor 回的是同一組唯讀端點的原樣回應，以路徑為鍵，所以沿用同一套投影。
 * 完整設定不存在本站：它可能很大（幾百條世界書加作者版面），本站資料庫單列只有 2 MB。
 */
export async function readSealedForReview(env: Env, roleId: string, provider: ProviderId, purpose?: "moderation"): Promise<ReviewSettings> {
  const call = await sealedReviewCall(env, roleId, provider);
  const settings = await projectForReview(call, roleId, false, hashSealedJson);
  if (purpose !== "moderation") return settings;
  // This reads the same in-memory response envelope. Keep these fields out of
  // regular submission snapshots, diffs and content fingerprints.
  const { nickname, state, responseDefaults, roleSpeech } = await call(`/role/detail?roleId=${encodeURIComponent(roleId)}`);
  // The fingerprint serializes absent speech as JSON string quotes. Only the
  // case view needs an empty value, and literal author text must survive.
  const document = roleSpeech == null ? { ...settings.document as object, roleSpeech: "" } : settings.document;
  return { ...settings, document, nickname, state, responseDefaults };
}

/**
 * 背景封存完成後用發行方服務金鑰讀回封存版：單次請求同時取回公開投影原文（/role/detail）
 * 與完整審核設定（含品質字數），不需要作者 Bearer token。
 */
export async function readSealedBundleForReview(env: Env, roleId: string, provider: ProviderId): Promise<{ rawDetail: Record<string, unknown>; settings: ReviewSettings }> {
  const call = await sealedReviewCall(env, roleId, provider);
  const [rawDetail, settings] = await Promise.all([
    call(`/role/detail?roleId=${encodeURIComponent(roleId)}`),
    projectForReview(call, roleId, true, hashSealedJson),
  ]);
  return { rawDetail, settings };
}

async function readSealedResponses(body: ReadableStream<Uint8Array> | null) {
  if (!body) throw new HttpError(502, "sealed revision read failed");
  const parser = new JSONParser({ paths: ["$.responses"], keepStack: false, stringBufferSize: 64 * 1024 });
  let responses: Record<string, Record<string, unknown>> | undefined;
  parser.onValue = ({ value }) => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      responses = value as Record<string, Record<string, unknown>>;
    }
  };
  const reader = body.getReader();
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      parser.write(next.value);
    }
    if (!parser.isEnded) parser.end();
  } catch {
    await reader.cancel().catch(() => undefined);
    throw new HttpError(502, "sealed revision read failed");
  } finally {
    reader.releaseLock();
  }
  if (!responses) throw new HttpError(502, "sealed revision read failed");
  return responses;
}

async function sealedReviewCall(env: Env, roleId: string, provider: ProviderId, timeout = 30_000): Promise<TransferCall> {
  if (!env.HOSTING_SERVICE_KEY) throw new HttpError(503, "hosting_unavailable");
  const res = await fetch(`${openApiBaseOf(env, provider)}/open/v1/hosting/revisions/${encodeURIComponent(roleId)}/review`, {
    headers: { "X-Hosting-Key": env.HOSTING_SERVICE_KEY, "User-Agent": UA },
    redirect: "manual",
    signal: AbortSignal.timeout(timeout),
  }).catch(() => { throw new HttpError(502, "sealed revision read failed"); });
  if (res.status === 404) throw new HttpError(404, "settings not found");
  if (!res.ok) throw new HttpError(502, `sealed revision read failed with ${res.status}`);
  const responses = await readSealedResponses(res.body);
  return async (path) => {
    const hit = Object.hasOwn(responses, path) ? responses[path] : null;
    if (!hit || typeof hit !== "object" || Array.isArray(hit)) throw new HttpError(404, "settings not found");
    return hit;
  };
}

export async function readSealedCardQuality(env: Env, revisionId: string): Promise<CardQualityLength> {
  const call = await sealedReviewCall(env, revisionId, DEFAULT_PROVIDER, 7_000);
  const { detail, greetings, books, asset } = await readReviewInputs(call, revisionId);
  return cardQualityLength({ document: detail, greetings, worldbooks: books, authorAsset: asset });
}

/**
 * 本站留下的審核紀錄：查重要用的原文（角色描述、名字）與審核頁的統計數字。
 * 其他完整設定審核時向 Harbor 封存版讀（readSealedForReview）。
 */
export function reviewRecord(settings: ReviewSettings): ReviewSettings {
  const doc = (settings.document ?? {}) as Record<string, unknown>;
  return {
    slim: true,
    document: { roleName: doc.roleName ?? "", userName: doc.userName ?? "", roleDetailDesc: doc.roleDetailDesc ?? "" },
    ...(settings.costProfile ? { costProfile: settings.costProfile } : {}),
    reviewLength: reviewLength(settings),
    hashes: settings.hashes,
  };
}

async function readReviewInputs(call: TransferCall, roleId: string) {
  const query = encodeURIComponent(roleId);
  const r = await call(`/role/detail?roleId=${query}`);
  if (!("roleDetailDesc" in r)) throw new HttpError(409, "private settings unavailable");
  const greetings = {
    welcome: text(r.roleWelcome),
    alternates: list(r.welcomeAlternates ?? r.roleWelcomeAlternates ?? r.alternates),
    prologue: list(r.rolePrologue ?? r.prologue),
  };

  const books = await readBooks(call, roleId);
  let asset: Record<string, any> = {};
  try {
    asset = await call(`/role/author-asset?roleId=${encodeURIComponent(roleId)}`);
  } catch (err) {
    if (!(err instanceof HttpError && err.status === 404)) throw err; // 404＝這張卡沒有作者資產
  }
  return { detail: r, greetings, books, asset };
}

async function projectForReview(call: TransferCall, roleId: string, includeQuality = false, hash = sha256): Promise<ReviewSettings> {
  const { detail: r, greetings, books: rawBooks, asset: rawAsset } = await readReviewInputs(call, roleId);
  const document = {
    roleName: text(r.roleName), userName: text(r.userName), roleDesc: text(r.roleDesc),
    roleAvatar: text(r.roleAvatar), roleBackground: text(r.roleBackground), roleDetailDesc: text(r.roleDetailDesc),
    roleTag: typeof r.roleTag === "string" ? r.roleTag : JSON.stringify(r.roleTag ?? []),
    roleType: text(r.roleType), roleSex: text(r.roleSex),
    roleSpeech: typeof r.roleSpeech === "string" ? r.roleSpeech : JSON.stringify(r.roleSpeech ?? ""),
    language: text(r.language),
    customInstructions: text(r.customInstructions) || text(r.jailbreak),
    talkExample: typeof r.talkExample === "string" ? r.talkExample : JSON.stringify(r.talkExample ?? []),
    roleOutputContract: text(r.roleOutputContract),
    // 世界卡的成員（作者 token 讀回的完整版）。只在有的時候才進指紋：普通卡的指紋一個位元都不變，
    // 已上榜的卡不會因此被當成改過；世界卡改了成員就是改了內容。
    ...(r.world ? { world: JSON.stringify(r.world) } : {}),
    // 橫式背景與分享圖（選填）同理：有才進，沒設的卡指紋不變。
    ...(text(r.roleBackgroundLandscape) ? { roleBackgroundLandscape: text(r.roleBackgroundLandscape) } : {}),
    ...(text(r.roleShareImage) ? { roleShareImage: text(r.roleShareImage) } : {}),
  };
  const books = rawBooks.map((b) => ({
    worldbookId: b.sourceId,
    name: text(b.metadata.name), description: text(b.metadata.description), format: text(b.metadata.format),
    entries: b.entries.map((e, i) => ({
      entryId: String(i), name: text(e.name), content: text(e.content),
      keywords: list(e.keywords), secondaryKeywords: list(e.secondaryKeywords),
      category: text(e.category), isEnabled: e.isEnabled !== false, isConstant: e.isConstant === true, triggerRegion: text(e.triggerRegion),
    })),
  }));

  const authorAsset = { ...canonicalAsset(rawAsset), status: text(rawAsset.status), version: Number(rawAsset.version) || 0 };

  const entries = books.flatMap((b) => b.entries);
  const enabled = entries.filter((e) => e.isEnabled);
  const constant = enabled.filter((e) => e.isConstant);
  const persona = document.roleDetailDesc + document.customInstructions + document.talkExample;
  const chars = (es: typeof entries) => es.reduce((n, e) => n + e.content.length, 0);
  const costProfile = {
    personaChars: persona.length,
    worldbookEntryCount: entries.length, worldbookEnabledCount: enabled.length, worldbookConstantCount: constant.length,
    worldbookChars: chars(enabled), worldbookConstantChars: chars(constant),
    estimatedConstantTokens: estimateTokenParts([persona, ...constant.map((e) => e.content)]),
    estimatedMaxTokens: estimateTokenParts([persona, ...enabled.map((e) => e.content)]),
  };

  const parts = {
    card: await hash(document),
    welcome: await hash(greetings),
    worldbook: books.length ? await hash(books) : "",
    authorAsset: await hash(authorAsset),
  };
  const hashes = { ...parts, content: `sha256:${await hash(parts)}` };
  const settings = {
    document, greetings,
    // 審核頁一次看一本；綁了多本的全部放在 worldbooks。
    worldbook: books[0] ?? null, worldbooks: books, worldbookAvailable: true,
    authorAsset: {
      ...authorAsset,
      // The prefix still drives text analysis. Only the review display needs to know it is incomplete.
      ...(rawAsset.openingPageTruncated === true ? { openingPageTruncated: true } : {}),
    },
    hashes, costProfile,
    // 投影給審核頁的世界書不含綁定狀態。分級用原始資料判斷，既有內容指紋不變。
    rewardFeatures: enabledRewardFeatures(rawBooks, authorAsset.rules),
    // Preserve opening-rule semantics for review evidence without changing the canonical transfer fingerprint.
    reviewDisplayRules: authorAsset.rules.map((rule: Record<string, unknown>, i: number) => {
      const raw = rawAsset.rules[i];
      return { ...rule, targets: raw.targets, promptOnly: raw.promptOnly, trimStrings: raw.trimStrings };
    }),
  };
  const promoImages = projectPromoImages(rawAsset.game?.promoImages);
  return {
    ...settings,
    document: { ...document, ...introductionFields(r) },
    ...(promoImages.length ? { promoImages } : {}),
    reviewLength: reviewLength(settings),
    ...(includeQuality ? { qualityLength: cardQualityLength({ document, greetings, worldbooks: rawBooks, authorAsset: rawAsset }) } : {}),
  };
}

/**
 * 審核副本以 gzip 壓縮後存（前綴 gz1:，base64）。D1 單列上限 2 MB；大型世界模擬卡的原文常超過 1.5 MB
 * （幾百條世界書加上作者版面），但文字壓縮後通常只剩三到五分之一。上限檢查看的是壓縮後實際寫進去的大小。
 * 沒有前綴的是壓縮前存的舊副本，照原樣解析。
 */
const GZ_PREFIX = "gz1:";
function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}
async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}
export interface PublicReopenSnapshot {
  names: string;
  summaries: string;
  tags: string;
  cover: string | null;
  welcome: string;
}

export async function encodeSnapshot(detail: ReviewSettings | { publicReopen: PublicReopenSnapshot }): Promise<string> {
  const packed = GZ_PREFIX + toBase64(await pipe(new TextEncoder().encode(JSON.stringify(detail)), new CompressionStream("gzip")));
  if (packed.length > SNAPSHOT_MAX_BYTES) throw new HttpError(400, "card_too_large_for_review");
  return packed;
}
async function decodeSnapshot(stored: string): Promise<Record<string, unknown>> {
  if (!stored.startsWith(GZ_PREFIX)) return JSON.parse(stored) as Record<string, unknown>;
  const bytes = Uint8Array.from(atob(stored.slice(GZ_PREFIX.length)), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(await pipe(bytes, new DecompressionStream("gzip")))) as Record<string, unknown>;
}

/** 存這張單的快照；還在排隊時重送就覆寫，審核人看到的是作者最新送來的那一份。 */
export async function saveSnapshotStatement(db: D1Database, submissionId: string, detail: ReviewSettings, now: number): Promise<D1PreparedStatement> {
  const stored = await encodeSnapshot(detail);
  return db
    .prepare(
      `INSERT INTO review_snapshots (submission_id, detail, created_at) VALUES (?, ?, ?)
       ON CONFLICT (submission_id) DO UPDATE SET detail = excluded.detail, created_at = excluded.created_at`,
    )
    .bind(submissionId, stored, now);
}

export async function loadSnapshot(db: D1Database, submissionId: string): Promise<Record<string, unknown> | null> {
  const row = await db.prepare("SELECT detail FROM review_snapshots WHERE submission_id = ?").bind(submissionId).first<{ detail: string }>();
  if (!row) return null;
  try { return await decodeSnapshot(row.detail); } catch { return null; }
}

/** 單子定案就刪：本站不留任何卡片的私有設定。 */
export function dropSnapshotStatement(db: D1Database, submissionId: string): D1PreparedStatement {
  return db.prepare("DELETE FROM review_snapshots WHERE submission_id = ?").bind(submissionId);
}
