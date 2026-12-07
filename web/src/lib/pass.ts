/**
 * 聖誕通行證的用戶端：數字一律照 Harbor 回的表（等級、星星、每級積分與道具），這裡不寫任何門檻。
 *
 * 讀取：同一個帳號 10 分鐘內最多同步（POST /me/pass/sync，會在 Harbor 結算並更新裝扮鏡像）一次，
 * 不論結果；Harbor 讀不到時 2 分鐘後再試。其他時候只讀（GET /me/pass）。沒登入不打。404＝活動沒開（或預覽模式下沒有資格），頁面就不顯示；
 * pass_denied＝Harbor 不認這個登入；unavailable＝Harbor 暫時讀不到，擁有的裝扮照列。
 */
import { computed, ref } from "vue";
import { communityRequest } from "./community";
import { ApiError } from "./api";
import { planUrl } from "./topup";
import { refreshOwned, setXmasMode } from "./appearance";
import { skinOf } from "./community-appearance";
import { XMAS_2026, xmas2026Mode, type Xmas2026Mode } from "../../../shared/xmas-2026";
import { cosmetic } from "../../../shared/cosmetics";

export type Tier = "free" | "basic" | "plus";
export const TIERS: Tier[] = ["free", "basic", "plus"];
export interface PassRow { credits: number; items: string[]; claimed: boolean; reachable: boolean }
/** 今日任務：進度、目標，領了獎勵才算星星 */
export interface TaskState { progress: number; target: number; claimed: boolean }
export type Product = "basic" | "plus" | "upgrade";
/** 一種購買：價格（百萬分之一美元）、付款就到帳的積分、現在能不能買與不能買的原因（not_on_sale、owned、needs_basic、upgrade_instead） */
export interface Offer { usdMicro: number; credits: number; buyable: boolean; blockedReason: string | null }
export const TASKS = ["checkin", "chat5", "chat15", "rotation"] as const;
export interface Pass {
  key: string;
  saleOpen: boolean;
  tier: Tier;
  stars: number;
  level: number;
  /** 每一級要的累計星星，第 1 到 10 級 */
  thresholds: number[];
  /** 下一級要幾顆星；滿級時沒有 */
  nextThreshold?: number | null;
  today: Record<(typeof TASKS)[number], TaskState>;
  doubleToday?: boolean;
  saleEndsAt?: string;
  rows: Record<Tier, PassRow[]>;
  offers: Record<Product, Offer>;
  /** 照近 3 天的速度推算的滿級營業日（YYYY-MM-DD），可能落在活動結束之後；推不出來時沒有 */
  projectedMaxOn?: string | null;
}
export type PassView =
  | { state: "ok"; pass: Pass; owned: string[] }
  | { state: "unavailable"; owned: string[] }
  | { state: "denied" }
  | { state: "gone" };

export const SYNC_EVERY = 10 * 60_000;
/** Harbor 讀不到時下次同步的間隔：比 10 分鐘短，但有上限，Harbor 出事時不會每次開站都打 */
export const SYNC_RETRY = 2 * 60_000;
/** 這個帳號下次可以同步的時刻；每一次嘗試（成功、讀不到、被拒、出錯）都先記下 */
const SYNC_KEY = (member: string) => `hearthroom.pass.syncAfter.${member}`;
const SEEN_KEY = (member: string) => `hearthroom.pass.seen.${member}`;
const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* 無痕模式：這次不記 */ } };

/** 最近一次讀到的結果（頁首的星星角標與升級提示共用），換帳號就清掉 */
const current = ref<{ member: string; view: PassView } | null>(null);
const seen = ref(0);
/** 正在路上的那一次：頁首與通行證頁同時要時共用，不多打一次（Harbor 的每分鐘 30 次跟簽到共用） */
let inflight: { member: string; promise: Promise<PassView> } | null = null;

/**
 * fresh：同步不到期時要不要改用唯讀取一份新的（通行證頁要，頁首只在到期時才打）。
 * 回 null＝沒打（頁首、還沒到期、手上也沒有）。其他錯誤照拋，讓頁面顯示重試。
 */
export async function loadPass(token: string, member: string, fresh = true): Promise<PassView | null> {
  if (current.value?.member !== member) { current.value = null; seen.value = Number(read(SEEN_KEY(member))) || 0; }
  const due = Date.now() >= (Number(read(SYNC_KEY(member))) || 0);
  if (inflight?.member === member) return inflight.promise;
  if (!due && !fresh) return current.value?.view ?? null;
  // 送出前就記：出錯、被拒、逾時也算一次，10 分鐘內不再同步
  if (due) write(SYNC_KEY(member), String(Date.now() + SYNC_EVERY));
  const promise = fetchPass(token, member, due).finally(() => { if (inflight?.promise === promise) inflight = null; });
  inflight = { member, promise };
  return promise;
}

async function fetchPass(token: string, member: string, due: boolean): Promise<PassView> {
  let view: PassView;
  try {
    const r = await communityRequest<{ pass: Pass | null; owned?: string[]; unavailable?: boolean }>(due ? "/me/pass/sync" : "/me/pass", token, due ? "POST" : "GET");
    const owned = Array.isArray(r.owned) ? r.owned : [];
    view = r.pass && !r.unavailable ? { state: "ok", pass: r.pass, owned } : { state: "unavailable", owned };
    // Harbor 讀不到：過一小段時間再試同步，期間只讀
    if (due && view.state === "unavailable") write(SYNC_KEY(member), String(Date.now() + SYNC_RETRY));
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
/**
 * 標準那排累積到幾級，等級積分就追上買標準付款就到帳的積分。
 * 只在「從現在起每天簽到」還到得了那一級時回傳（「每天簽到就能拿回本金」才是真的）；否則回 null。
 */
export function paybackLevel(p: Pass, now: number): number | null {
  let sum = 0, level = 0;
  for (const [i, row] of (p.rows.basic ?? []).entries()) if ((sum += Number(row.credits) || 0) >= p.offers.basic.credits) { level = i + 1; break; }
  const need = p.thresholds?.[level - 1];
  return level && need != null && p.stars + checkinStarsLeft(p, now) >= need ? level : null;
}

/** 從現在到停止累積還能靠簽到拿的星星：剩下的每個營業日 1 顆，加倍日 2 顆；今天簽過了就不算今天 */
export function checkinStarsLeft(p: Pass, now: number): number {
  const end = Date.parse(p.saleEndsAt ?? XMAS_2026.sale.end);
  let stars = 0;
  for (let t = Math.max(now, SALE_START); t < end; t += 86_400_000) {
    if (t === now && p.today?.checkin?.claimed) continue;
    // 營業日：台北 04:00 換日
    const day = new Date(t + 4 * 3_600_000).toISOString().slice(0, 10);
    stars += (XMAS_2026.doubleDays as readonly string[]).includes(day) ? 2 : 1;
  }
  return stars;
}
/** 推算的滿級日在活動結束（停止累積星星）之後：照這個速度趕不上 */
export function projectedTooLate(p: Pass): boolean {
  if (!p.projectedMaxOn) return false;
  // 營業日從當天 04:00（台北）開始，見 shared/xmas-2026.ts
  return Date.parse(`${p.projectedMaxOn}T04:00:00+08:00`) >= Date.parse(p.saleEndsAt ?? XMAS_2026.sale.end);
}

/** 讀開關最多等這麼久；逾時當作讀不到 */
export const SWITCH_TIMEOUT = 3000;
/** 站台設定裡的 XMAS2026 開關（同一次開站只讀一次）；讀不到或逾時就放行，交給頁面的 404 判斷 */
let switchRead: Promise<Xmas2026Mode> | null = null;
export function xmasSwitch(): Promise<Xmas2026Mode> {
  if (switchRead) return switchRead;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), SWITCH_TIMEOUT);
  return switchRead = communityRequest<{ xmas2026?: string }>("/community/config", null, "GET", undefined, abort.signal)
    .then((r) => { setXmasMode(r.xmas2026); return xmas2026Mode(r.xmas2026); })
    .catch(() => { switchRead = null; return "on" as const; })
    .finally(() => clearTimeout(timer));
}

export const SALE_START = Date.parse(XMAS_2026.sale.start);
export const SALE_END = Date.parse(XMAS_2026.sale.end);
export const saleOpenAt = (now: number): boolean => now >= SALE_START && now < SALE_END;
/** 活動最後一個營業日（結束時刻往前一天，落在 04:00 換日之後） */
export const SALE_LAST_DAY = SALE_END - 86_400_000;

/** 付款沿用月卡的付款頁：商品代號 pass_xmas2026_basic|plus|upgrade */
export const passCheckout = (product: Product, back?: string): string => planUrl(`pass_${XMAS_2026.pass}_${product}`, back);

/** 裝扮的名字：主題用主題名，稱號牌用牌名，動態版與靜態版同名 */
export function cosmeticName(t: (key: string) => string, key: string): string {
  const item = cosmetic(key);
  if (item?.slot === "theme") return t(`appearance.xmas.${skinOf(key)}`);
  if (item?.slot === "tag") return t(`cosmetics.tag.${key}`);
  const still = key.replace(/_a$/, "");
  return t(`cosmetics.name.${cosmetic(still) ? still : key}`);
}
