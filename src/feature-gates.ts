/**
 * 功能開關與測試分組（任務 2026-12-14-game-zone-frontend，test-group-design.md）。
 *
 * 一個功能有三種狀態：off 全站關、group 只對某個測試分組開、on 全開（feature_gates 表）。
 * 判斷只在伺服器做：前端只拿 /v1/me/features 的結果，遊戲相關介面與卡片欄位由這裡決定給不給。
 *
 * 失敗一律當關（讀不到開關、認不出人、資料庫出錯）——寧可成員暫時看不到，也不讓非成員看到。
 * 沒帶登入的請求在 on 以外不查成員；開關本身在每個 isolate 快取 30 秒，熱路徑（榜單）不會每次打 D1。
 */
import type { Context } from "hono";
import { siteSessionReader } from "./account-auth";
import { providerOf, requestIdentity } from "./members";
import { siteSessionCookie } from "./session-read";
import type { Env } from "./types";

export const FEATURES = ["games"] as const;
export type Feature = (typeof FEATURES)[number];
export type GateMode = { mode: "off" | "group" | "on"; group: string | null };

type Ctx = Pick<Context<{ Bindings: Env }>, "env" | "req">;

const MODE_TTL_MS = 30_000;
const modeCache = new Map<Feature, { value: GateMode; at: number }>();
const OFF: GateMode = { mode: "off", group: null };

/** 測試用：清掉 isolate 內的開關快取。 */
export function resetFeatureGateCache(): void { modeCache.clear(); }

export async function gateMode(db: D1Database, feature: Feature, now = Date.now()): Promise<GateMode> {
  const hit = modeCache.get(feature);
  if (hit && now - hit.at < MODE_TTL_MS) return hit.value;
  const row = await db.prepare("SELECT mode, group_id FROM feature_gates WHERE feature=?").bind(feature)
    .first<{ mode: GateMode["mode"]; group_id: string | null }>();
  const value: GateMode = row && (row.mode === "on" || row.mode === "off" || (row.mode === "group" && row.group_id))
    ? { mode: row.mode, group: row.mode === "group" ? row.group_id : null } : OFF;
  modeCache.set(feature, { value, at: now });
  return value;
}

/** 這個請求的帳號編號：bearer 或本站 session；認不出來回 null。 */
async function viewerAccount(c: Ctx): Promise<{ provider: string; accountNumId: number } | null> {
  const provider = providerOf(c);
  const bearer = c.req.header("Authorization")?.match(/^Bearer\s+(\S+)$/)?.[1];
  if (bearer) {
    const me = await requestIdentity(c as Parameters<typeof requestIdentity>[0], bearer, provider);
    return { provider, accountNumId: me.accountNumId };
  }
  const reader = await siteSessionReader(c as Parameters<typeof siteSessionReader>[0], provider);
  return reader ? { provider, accountNumId: reader.accountNumId } : null;
}

function hasCredentials(c: Ctx): boolean {
  return /^Bearer\s+\S+$/.test(c.req.header("Authorization") ?? "") || !!siteSessionCookie(c.req.header("Cookie"));
}

async function decide(c: Ctx, feature: Feature): Promise<boolean> {
  try {
    const gate = await gateMode(c.env.DB, feature);
    if (gate.mode === "on") return true;
    if (gate.mode === "off" || !gate.group || !hasCredentials(c)) return false;
    const viewer = await viewerAccount(c);
    if (!viewer) return false;
    const row = await c.env.DB.prepare(`SELECT 1 FROM test_group_members g JOIN member_identities i ON i.member_id=g.member_id
      WHERE g.group_id=? AND i.provider=? AND i.external_id=?`).bind(gate.group, viewer.provider, String(viewer.accountNumId)).first();
    return !!row;
  } catch {
    return false;
  }
}

// 同一個請求只判斷一次：遊戲介面閘門、卡片欄位過濾、回應過濾可能各問一次。
const decisions = new WeakMap<object, Map<Feature, Promise<boolean>>>();
export function featureOn(c: Ctx, feature: Feature): Promise<boolean> {
  const key = c.req as object;
  let byFeature = decisions.get(key);
  if (!byFeature) decisions.set(key, byFeature = new Map());
  let pending = byFeature.get(feature);
  if (!pending) byFeature.set(feature, pending = decide(c, feature));
  return pending;
}

/** 非成員看到的遊戲介面：跟已撤下的介面同一個 404（不說「無權限」，不透露有這個功能）。 */
export const GAME_API = /^\/v1\/(?:components(?:\/(?!media\/)|$)|component-sources(?:\/|$)|me\/component-sources(?:\/|$)|component-reports(?:\/|$)|game-tags(?:\/|$)|cards\/[^/]+\/game-tags(?:\/|$))/;

/** 只對成員輸出的卡片欄位。isGame 不刪而是改成 false：一般卡本來就帶 isGame:false，形狀才一樣。 */
export const MEMBER_ONLY_CARD_FIELDS = ["promoImages", "gameTagVotes", "gameVote", "usedComponents"] as const;

function scrub(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrub);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if ((MEMBER_ONLY_CARD_FIELDS as readonly string[]).includes(k)) continue;
    out[k] = k === "isGame" ? false : scrub(v);
  }
  return out;
}

/** 回應裡有沒有遊戲欄位（只看字串，不解析）。 */
export function carriesGameFields(text: string): boolean {
  return text.includes('"isGame":true') || MEMBER_ONLY_CARD_FIELDS.some((k) => text.includes(`"${k}"`));
}

/** 把一份 JSON 回應改成非成員版本：isGame 一律 false、成員專屬欄位拿掉。 */
export function scrubGameFields(text: string): string {
  if (!MEMBER_ONLY_CARD_FIELDS.some((k) => text.includes(`"${k}"`))) return text.replaceAll('"isGame":true', '"isGame":false');
  return JSON.stringify(scrub(JSON.parse(text)));
}
