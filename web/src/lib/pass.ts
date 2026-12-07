/**
 * 聖誕通行證的用戶端：數字一律照 Harbor 回的表（等級、星星、每級積分與道具），這裡不寫任何門檻。
 *
 * 讀取：同一個帳號 10 分鐘內最多同步（POST /me/pass/sync，會在 Harbor 結算並更新裝扮鏡像）一次，
 * 其他時候只讀（GET /me/pass）。沒登入不打。404＝活動沒開（或預覽模式下沒有資格），頁面就不顯示；
 * pass_denied＝Harbor 不認這個登入；unavailable＝Harbor 暫時讀不到，擁有的裝扮照列。
 */
import { computed, ref } from "vue";
import { communityRequest } from "./community";
import { ApiError } from "./api";
import { planUrl } from "./topup";
import { refreshOwned } from "./appearance";
import { skinOf } from "./community-appearance";
import { XMAS_2026 } from "../../../shared/xmas-2026";
import { cosmetic } from "../../../shared/cosmetics";

export type Tier = "free" | "basic" | "plus";
export const TIERS: Tier[] = ["free", "basic", "plus"];
export interface PassRow { credits: number; items: string[]; claimed: boolean; reachable: boolean }
/** 今日任務：Harbor 可能只回完成與否，也可能帶進度 */
export type TaskState = boolean | { progress?: number; target?: number; done?: boolean; claimed?: boolean };
export const TASKS = ["checkin", "chat5", "chat15", "rotation"] as const;
export interface Pass {
  key: string;
  saleOpen: boolean;
  tier: Tier;
  stars: number;
  level: number;
  /** 下一級要幾顆星；滿級時沒有 */
  nextThreshold?: number | null;
  today?: Partial<Record<(typeof TASKS)[number], TaskState>>;
  doubleToday?: boolean;
  saleEndsAt?: string;
  rows: Record<Tier, PassRow[]>;
  /** 照近 3 天的速度推算的滿級日（YYYY-MM-DD）；推不出來時沒有 */
  projectedMaxOn?: string | null;
}
export type PassView =
  | { state: "ok"; pass: Pass; owned: string[] }
  | { state: "unavailable"; owned: string[] }
  | { state: "denied" }
  | { state: "gone" };

export const SYNC_EVERY = 10 * 60_000;
const SYNC_KEY = (member: string) => `hearthroom.pass.sync.${member}`;
const SEEN_KEY = (member: string) => `hearthroom.pass.seen.${member}`;
const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* 無痕模式：這次不記 */ } };

/** 最近一次讀到的結果（頁首的星星角標與升級提示共用），換帳號就清掉 */
const current = ref<{ member: string; view: PassView } | null>(null);
const seen = ref(0);

/**
 * fresh：同步不到期時要不要改用唯讀取一份新的（通行證頁要，頁首只在到期時才打）。
 * 回 null＝沒打（頁首、還沒到期、手上也沒有）。其他錯誤照拋，讓頁面顯示重試。
 */
export async function loadPass(token: string, member: string, fresh = true): Promise<PassView | null> {
  if (current.value?.member !== member) { current.value = null; seen.value = Number(read(SEEN_KEY(member))) || 0; }
  const due = Date.now() - (Number(read(SYNC_KEY(member))) || 0) >= SYNC_EVERY;
  if (!due && !fresh) return current.value?.view ?? null;
  let view: PassView;
  try {
    const r = await communityRequest<{ pass: Pass | null; owned?: string[]; unavailable?: boolean }>(due ? "/me/pass/sync" : "/me/pass", token, due ? "POST" : "GET");
    const owned = Array.isArray(r.owned) ? r.owned : [];
    view = r.pass && !r.unavailable ? { state: "ok", pass: r.pass, owned } : { state: "unavailable", owned };
    // 讀不到 Harbor 的那次不算數，下次再同步
    if (due && view.state === "ok") write(SYNC_KEY(member), String(Date.now()));
    if (due) refreshOwned(owned);
  } catch (e) {
    if (!(e instanceof ApiError) || (e.status !== 404 && e.code !== "pass_denied")) throw e;
    view = e.status === 404 ? { state: "gone" } : { state: "denied" };
  }
  current.value = { member, view };
  return view;
}

/** 上次看過之後新升到的等級；0＝沒有 */
export const levelUp = computed(() => {
  const v = current.value?.view;
  return v?.state === "ok" && v.pass.level > seen.value ? v.pass.level : 0;
});
export function markLevelSeen(): void {
  const c = current.value;
  if (c?.view.state !== "ok") return;
  seen.value = c.view.pass.level;
  write(SEEN_KEY(c.member), String(seen.value));
}

/** 一排前 upTo 級的積分總和 */
export const rowCredits = (rows: PassRow[] | undefined, upTo = Infinity): number =>
  (rows ?? []).slice(0, upTo).reduce((n, r) => n + (Number(r.credits) || 0), 0);
/** 標準升高級時補發的：高級那排已達等級的積分 */
export const upgradeCredits = (p: Pass): number => rowCredits(p.rows.plus, p.level);
/** 標準那排累積到幾級，等級積分就追上買標準時立刻收到的積分；追不上回 null */
export function paybackLevel(p: Pass): number | null {
  let sum = 0;
  for (const [i, row] of (p.rows.basic ?? []).entries()) if ((sum += Number(row.credits) || 0) >= XMAS_2026.tiers.basic.credits) return i + 1;
  return null;
}

export const SALE_START = Date.parse(XMAS_2026.sale.start);
export const SALE_END = Date.parse(XMAS_2026.sale.end);
export const saleOpenAt = (now: number): boolean => now >= SALE_START && now < SALE_END;
/** 活動最後一個營業日（結束時刻往前一天，落在 04:00 換日之後） */
export const SALE_LAST_DAY = SALE_END - 86_400_000;

/** 付款沿用月卡的付款頁：商品代號 pass_xmas2026_basic|plus|upgrade */
export const passCheckout = (product: "basic" | "plus" | "upgrade", back?: string): string => planUrl(`pass_${XMAS_2026.pass}_${product}`, back);

/** 裝扮的名字：主題用主題名，稱號牌用牌名，動態版與靜態版同名 */
export function cosmeticName(t: (key: string) => string, key: string): string {
  const item = cosmetic(key);
  if (item?.slot === "theme") return t(`appearance.xmas.${skinOf(key)}`);
  if (item?.slot === "tag") return t(`cosmetics.tag.${key}`);
  const still = key.replace(/_a$/, "");
  return t(`cosmetics.name.${cosmetic(still) ? still : key}`);
}
