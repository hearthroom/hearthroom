/**
 * 聖誕通行證的用戶端：數字一律照 Harbor 回的表（等級、星星、每級積分與道具），這裡不寫任何門檻。
 *
 * 讀取：同一個帳號 10 分鐘內最多同步（POST /me/pass/sync，會在 Harbor 結算並更新裝扮鏡像）一次，
 * 不論結果；Harbor 讀不到時 2 分鐘後再試；唯讀讀到比上次同步更高的等級時立刻補同步一次（升級提示要等結算完）。其他時候只讀（GET /me/pass）。沒登入不打。404＝活動沒開（或預覽模式下沒有資格），頁面就不顯示；
 * pass_denied＝Harbor 不認這個登入；unavailable＝Harbor 暫時讀不到，擁有的裝扮照列。
 */
import { computed, ref } from "vue";
import { communityRequest } from "./community";
import { ApiError } from "./api";
import { planUrl } from "./topup";
import { festiveOn, refreshOwned, setXmasMode } from "./appearance";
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
  chatCatchUp?: { turnsPerStar: number; bonusStars: number; turnsToNext: number };
  starsEndAt?: string;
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
/** 上次同步（結算）時的等級：唯讀讀到更高的等級，表示新一級還沒入帳 */
const SYNCED_KEY = (member: string) => `hearthroom.pass.syncedLevel.${member}`;
const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* 無痕模式：這次不記 */ } };
export const passSyncDue = (member: string) => Date.now() >= (Number(read(SYNC_KEY(member))) || 0);

/** 最近一次讀到的結果（頁首的星星角標與升級提示共用），換帳號就清掉 */
const current = ref<{ member: string; view: PassView; syncedLevel: number } | null>(null);
const seen = ref(0);
/** 正在路上的那一次：頁首與通行證頁同時要時共用，不多打一次（Harbor 的每分鐘 30 次跟簽到共用） */
let inflight: { member: string; progressOnly?: boolean; queued?: boolean; promise: Promise<PassView | null> } | null = null;

export function passViewFor(member: string): PassView | null {
  return current.value?.member === member ? current.value.view : null;
}

type PassSession = {
  me: { accountNumId: number } | null;
  accessToken(): Promise<string | null>;
};

/** 完成任務後重讀星級。若已有讀取在路上，等該請求結束，再讀提交完成之後的資料。 */
export function refreshPassProgress(session: PassSession, id: number | undefined): void {
  if (!id || session.me?.accountNumId !== id || !festiveOn()) return;
  const member = String(id);
  const view = passViewFor(member);
  const now = Date.now();
  if (!saleOpenAt(now) && !(view?.state === "ok" && now >= SALE_END && now < starDeadline(view.pass))) return;
  const previous = inflight?.member === member ? inflight : null;
  if (previous?.queued) return;
  const samePlayer = () => session.me?.accountNumId === id;
  const promise = Promise.resolve(previous?.promise).catch(() => null).then(async () => {
    const token = samePlayer() ? await session.accessToken() : null;
    request.queued = false;
    if (!token || !samePlayer()) return null;
    return fetchPass(token, member, false, samePlayer, true);
  }).catch(() => null).finally(() => { if (inflight === request) inflight = null; });
  const request = { member, progressOnly: true, queued: true, promise };
  inflight = request;
}

/**
 * fresh：同步不到期時要不要改用唯讀取一份新的（通行證頁要，頁首只在到期時才打）。
 * 回 null＝沒打（頁首、還沒到期、手上也沒有）。其他錯誤照拋，讓頁面顯示重試。
 */
export async function loadPass(token: string, member: string, fresh = true, stillCurrent: () => boolean = () => true): Promise<PassView | null> {
  if (!stillCurrent()) return null;
  if (current.value?.member !== member) { current.value = null; seen.value = Number(read(SEEN_KEY(member))) || 0; }
  const due = passSyncDue(member);
  if (inflight?.member === member) {
    if (!inflight.progressOnly || (!due && !fresh)) return inflight.promise;
    await inflight.promise;
    return loadPass(token, member, fresh, stillCurrent);
  }
  if (!due && !fresh) return current.value?.view ?? null;
  // 送出前就記：出錯、被拒、逾時也算一次，10 分鐘內不再同步
  if (due) write(SYNC_KEY(member), String(Date.now() + SYNC_EVERY));
  const promise = fetchPass(token, member, due, stillCurrent).finally(() => { if (inflight?.promise === promise) inflight = null; });
  inflight = { member, promise };
  return promise;
}

async function fetchPass(token: string, member: string, due: boolean, stillCurrent: () => boolean, progressOnly = false): Promise<PassView> {
  let view: PassView;
  try {
    const r = await communityRequest<{ pass: Pass | null; owned?: string[]; unavailable?: boolean }>(due ? "/me/pass/sync" : "/me/pass", token, due ? "POST" : "GET");
    const owned = Array.isArray(r.owned) ? r.owned : [];
    view = r.pass && !r.unavailable ? { state: "ok", pass: r.pass, owned } : { state: "unavailable", owned };
  } catch (e) {
    if (!(e instanceof ApiError) || (e.status !== 404 && e.code !== "pass_denied")) throw e;
    view = e.status === 404 ? { state: "gone" } : { state: "denied" };
  }
  if (!stillCurrent() || (progressOnly && view.state !== "ok")) return view;
  // Harbor 讀不到：過一小段時間再試同步，期間只讀。
  if (due && view.state === "unavailable") write(SYNC_KEY(member), String(Date.now() + SYNC_RETRY));
  if (due && (view.state === "ok" || view.state === "unavailable")) refreshOwned(view.owned);
  let syncedLevel = Number(read(SYNCED_KEY(member))) || 0;
  if (view.state === "ok") {
    if (due) {
      syncedLevel = view.pass.level;
      write(SYNCED_KEY(member), String(syncedLevel));
    }
    // 唯讀讀到新等級：升級提示說獎勵已送到，所以先同步結算這一級再顯示（每升一級最多多打一次）
    else if (!progressOnly && view.pass.level > syncedLevel) {
      write(SYNC_KEY(member), String(Date.now() + SYNC_EVERY));
      return fetchPass(token, member, true, stillCurrent);
    }
  }
  if (current.value?.member !== member) seen.value = Number(read(SEEN_KEY(member))) || 0;
  current.value = { member, view, syncedLevel };
  return view;
}

/** 上次看過之後新升到的等級；0＝沒有 */
export const levelUp = computed(() => {
  const v = current.value?.view;
  return v?.state === "ok" && v.pass.level > seen.value ? v.pass.level : 0;
});
/** 原有升級提示會說等級獎勵已送到，須等原有同步完成才能顯示。 */
export const settledLevelUp = computed(() => levelUp.value <= (current.value?.syncedLevel ?? 0) ? levelUp.value : 0);
export function markLevelSeen(): void {
  const c = current.value;
  if (c?.view.state !== "ok") return;
  seen.value = c.view.pass.level;
  write(SEEN_KEY(c.member), String(seen.value));
}

/** 一排前 upTo 級的積分總和 */
export const rowCredits = (rows: PassRow[] | undefined, upTo = Infinity): number =>
  (rows ?? []).slice(0, upTo).reduce((n, r) => n + (Number(r.credits) || 0), 0);
/**
 * 同樣價錢平常買點數包拿到的積分（Harbor payment.packs，以百萬分之一美元為鍵）。通行證卡片拿它寫
 * 「滿級是平常儲值的幾倍」；價格對不上任何點數包就不比。
 * ponytail: 手抄 Harbor 的點數包表（Harbor 沒有公開的點數包端點），點數包改價要一起改這裡。
 */
const REGULAR_PACKS: Record<number, number> = { 5_000_000: 30_000, 10_000_000: 61_200, 20_000_000: 124_800, 50_000_000: 318_000 };
/** 共得 total 對比同價點數包；倍數無條件捨去到小數一位，只會說少不會說多；不比點數包多時沒有倍數 */
export function packCompare(usdMicro: number, total: number): { regular: number; times: number | null } | null {
  const regular = REGULAR_PACKS[usdMicro];
  return regular ? { regular, times: total > regular ? Math.floor((total / regular) * 10) / 10 : null } : null;
}
const DAY = 86_400_000;
/** 集星可延長，購買與升級仍看 SALE_END。未設定時沿用原活動期限。 */
export function starDeadline(p: Pass): number {
  const sale = Date.parse(p.saleEndsAt ?? XMAS_2026.sale.end);
  const end = p.key === "xmas2026" && p.starsEndAt ? Date.parse(p.starsEndAt) : NaN;
  return Number.isFinite(end) && end >= sale ? end : sale;
}

/** 只採用伺服器已算好的本期補星，剩餘輪數不預支尚未完成的每日任務。 */
export function chatProgress(p: Pass, now: number) {
  const c = p.chatCatchUp;
  if (!c || p.key !== "xmas2026" || now < SALE_START || !(now < starDeadline(p))) return null;
  const remaining = p.thresholds[p.thresholds.length - 1] - p.stars;
  const { turnsPerStar, turnsToNext, bonusStars } = c;
  if (p.level >= p.thresholds.length || ![remaining, turnsPerStar, turnsToNext, bonusStars].every(Number.isSafeInteger)
    || remaining <= 0 || turnsToNext < 1 || turnsToNext > turnsPerStar || bonusStars < 0 || bonusStars > p.stars) return null;
  const toMax = (remaining - 1) * turnsPerStar + turnsToNext;
  return Number.isSafeInteger(toMax) ? { turnsPerStar, turnsToNext, bonusStars, toMax } : null;
}
/**
 * 從現在起每天把星星任務做滿，到停止集星最多升到幾級：今天沒領的任務各 1 顆，之後每天 4 顆，
 * 加倍日 ×2（同 Harbor seasonpass/stars.go）。活動後期才開始的人升不滿，購買卡照這個寫，不說升滿。
 */
export function reachableLevel(p: Pass, now: number): number {
  // 有不限次數的聊天補星時，任務上限不適用。購買卡只列「若達到滿級」的金額。
  if (chatProgress(p, now)) return p.thresholds.length;
  let stars = p.stars;
  for (let d = SALE_START; d < starDeadline(p); d += DAY) {
    if (d + DAY <= now) continue;
    // 營業日從 04:00（台北）開始，d 本身就是那天 04:00
    const per = (XMAS_2026.doubleDays as readonly string[]).includes(new Date(d + 8 * 3_600_000).toISOString().slice(0, 10)) ? 2 : 1;
    stars += per * (d <= now ? TASKS.filter((k) => !p.today?.[k]?.claimed).length : TASKS.length);
  }
  return Math.max(p.level, p.thresholds.filter((t) => t <= stars).length);
}
/** 標準升高級時補發的：高級那排已達等級的積分 */
export const upgradeCredits = (p: Pass): number => rowCredits(p.rows.plus, p.level);
/** 推算的滿級營業日已超出活動窗口，該日期不顯示。 */
export function projectedTooLate(p: Pass): boolean {
  if (!p.projectedMaxOn) return false;
  // 營業日從當天 04:00（台北）開始，見 shared/xmas-2026.ts
  return Date.parse(`${p.projectedMaxOn}T04:00:00+08:00`) >= starDeadline(p);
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
/** 活動的時刻：台北時間（簡中寫北京时间、英文寫 UTC+8，時區名在字串裡）；日文、韓文換成當地時間 */
export const eventClock = (ms: number, locale: string): string => new Intl.DateTimeFormat(locale, {
  month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  timeZone: ({ ja: "Asia/Tokyo", ko: "Asia/Seoul" } as Record<string, string>)[locale] ?? "Asia/Taipei",
}).format(ms);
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
