/**
 * 多人房間共同 AI 由一個人全付或多人平均分攤，回覆一則扣一則。見 host-pay-api.md 與 split-pay-api.md。
 *
 * 房間服務只通知「支付狀態變了」，內容由這裡用玩家自己的登入重讀。這些請求只能從平台面板發出：
 * 不經卡片的橋接，roomId 也不交給卡片。金額、上限、時間一律用伺服器給的，畫面不自己算。
 */
import { onScopeDispose, shallowRef, watch } from "vue";
import { authHeaders } from "./api";
import { UPSTREAM_API } from "./config";

/** 房間那一側給的：哪一間、支付狀態第幾版。每次重新連上都換一個新的物件。 */
export interface RoomFundingLink { roomId: string; revision: number; reconnecting?: boolean }

/** 一般全付與停用演練沿用原同意。分攤及從分攤接手全付都涉及局末義務。 */
export const FUNDING_TERMS = "2026-12-26";
export const SPLIT_TERMS = "2026-12-26-v2";
export const FUNDING_UPDATED_DATE = "2026-12-26";
export type FundingMode = "host" | "split";
export interface FundingStart { roomId: string; mode?: FundingMode; creditLimit: number | null; fromSplit?: boolean }
export const fundingTerms = (input: FundingStart) => input.mode === "split" || input.fromSplit ? SPLIT_TERMS : FUNDING_TERMS;
export type FundingAi = "ready" | "needs_payer" | "payer_short" | "card_unavailable" | "off";
export interface FundingPayer { memberId: string; isSelf: boolean }
export interface FundingState {
  /** 只屬於目前登入者，與共同支付是否可用無關。 */
  personal?: string[];
  revision: number;
  available: boolean;
  /** 計費端按鎖定卡片與開關給的選項。舊版只有 host，省略這個欄位。 */
  modes?: FundingMode[];
  ai: { status: FundingAi };
  /** 無在場付款人時可為 null，自己的分攤義務仍以 mine 為準。 */
  funding: { mode: FundingMode; payers: FundingPayer[] } | null;
  /** 自己在這間房最近一次支付，只有本人拿得到。 */
  mine: {
    paymentId: string;
    mode?: FundingMode;
    /** stopping 仍須分攤至本局結束。 */
    status: "active" | "paused" | "stopping" | "ended";
    stopRequested?: boolean;
    /** credits：積分不夠下一則。limit：自己設的上限不夠下一則。 */
    pauseReason: "credits" | "limit" | null;
    endReason: string | null;
    creditLimit: number | null;
    /** 在這間房總共付了多少。null：現在不能說。 */
    spent: number | null;
    latestEndAt: string | null;
  } | null;
}
/** 只列計費端開放的共同支付方式。個人提問有自己的資格，不能在這裡選。 */
export function fundingModes(state: FundingState | null): FundingMode[] {
  if (!state?.available || state.ai.status === "off" || state.ai.status === "card_unavailable") return [];
  const modes = state.modes;
  if (modes === undefined) return ["host"];
  return Array.isArray(modes) ? [...new Set(modes.filter(mode => mode === "host" || mode === "split"))] : [];
}

export interface FundingSpending {
  total: number;
  payers: (FundingPayer & { charged: number })[];
  items: { memberId: string; kind: string; at: string; credits: number }[];
  nextCursor: string | null;
}

/** code 是計費伺服器的錯誤碼；連不上是 network。 */
export class FundingError extends Error {
  constructor(readonly code: string, readonly status = 0, readonly retryAfter = 0) { super(code); }
}
/** 斷線、逾時或服務異常時，付款可能已受理。 */
export const fundingRefused = (err: unknown): boolean => err instanceof FundingError && err.status >= 400 && err.status < 500 && err.status !== 408;
export const fundingCode = (err: unknown): string => err instanceof FundingError ? err.code : "";

async function call<T>(token: string, path: string, body?: unknown, key?: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${UPSTREAM_API}/open/v1/room-funding${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...authHeaders(token), ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(key ? { "Idempotency-Key": key } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch { throw new FundingError("network"); }
  const out = await res.json().catch(() => null) as Record<string, any> | null;
  if (res.ok && out) return out as T;
  throw new FundingError(typeof out?.error === "string" ? out.error : "network", res.status, Number(out?.retry_after ?? res.headers.get("Retry-After")) || 0);
}
const query = (params: Record<string, string>) => `?${new URLSearchParams(params)}`;

export const fetchFundingState = (token: string, roomId: string) => call<FundingState>(token, `/state${query({ roomId })}`);
export const fetchFundingSpending = (token: string, roomId: string, cursor = "") =>
  call<FundingSpending>(token, `/spending${query({ roomId, ...(cursor ? { cursor } : {}) })}`);
/** 加入、調整上限、恢復分攤與接手都走這裡。只送本人確認的一種方式。 */
export const startFunding = (token: string, input: FundingStart, key: string) =>
  call<FundingState>(token, "/start", { roomId: input.roomId, mode: input.mode ?? "host", termsVersion: fundingTerms(input), creditLimit: input.creditLimit }, key);
/** 停止支付以 paymentId 去重；連不上或計費暫時出錯時補送一次，不會停到別次支付。 */
export async function stopFunding(token: string, input: { roomId: string; paymentId: string }): Promise<FundingState> {
  try {
    return await call<FundingState>(token, "/stop", input);
  } catch (err) {
    if (!(err instanceof FundingError) || (err.status !== 0 && err.status < 500)) throw err;
    return call<FundingState>(token, "/stop", input);
  }
}

/** 本人提問（扣自己的積分）：回應原樣交給舞台去讀，它是一條串流。連不上就丟錯。 */
export const postRoomAsk = (token: string, path: "/ask" | "/ask/stop", roomId: string, body: Record<string, unknown>, signal: AbortSignal) =>
  fetch(`${UPSTREAM_API}/open/v1/room-ai${path}`, {
    method: "POST", signal, headers: { ...authHeaders(token), "Content-Type": "application/json", Accept: "text/event-stream, application/json" }, body: JSON.stringify({ ...body, roomId }),
  });
/** 舞台說本人提問問得怎樣。started：真的問了新的一次，會扣自己的積分；拿回舊答案什麼都不說。 */
export type RoomAskNotice = { kind: "started" } | { kind: "refused"; reason: "credits" | "busy" | "unavailable" | "network" } | { kind: "ended" };

/** 這台裝置上在哪些房間問過（最近 20 間）：說過一次由誰支付就不再說，成員面板也才給明細。 */
const ASKED_KEY = "hr.rooms.asked";
export function askedRooms(): string[] {
  try { const list: unknown = JSON.parse(localStorage.getItem(ASKED_KEY) ?? "[]"); return Array.isArray(list) ? list.filter((id) => typeof id === "string") : []; } catch { return []; }
}
export function rememberAsked(rooms: string[]) {
  try { localStorage.setItem(ASKED_KEY, JSON.stringify(rooms.slice(-20))); } catch { /* 存不了：重新整理後再說一次 */ }
}

/** 這間房沒有支付這回事：沒開放、卡片不支援、已經離開。畫面整個不出現。 */
export const FUNDING_GONE: ReadonlySet<string> = new Set(["room_funding_unavailable", "room_funding_unsupported"]);

export type FundingEvent =
  | { kind: "started"; payer: FundingPayer }
  /** 全付停止後本人仍須分攤，不能套用結束或花費的提示。 */
  | { kind: "splitRestored"; roomId: string; latestEndAt: string | null; reason?: never; spent?: never }
  /** 自己的支付停了；或停的時候還不能說花費，現在能說了。 */
  | { kind: "ended"; roomId: string; reason: string; spent: number | null }
  /** 停的時候還有一則在寫，寫完後數字多了。 */
  | { kind: "recounted"; spent: number };

export const FUNDING_WAIT_MS = 4_000;
const NOT_READY_TRIES = 5, NOT_READY_MS = 1_000, LAST_MS = 3_000, LAST_TRIES = 20, RETRY_MS = [3_000, 10_000, 30_000];

/**
 * 跟著房間把支付狀態留在手上：房間通知、重新連上、回到前景時重讀；晚回來的舊資料丟掉。
 * told 只說這一頁親眼看到的變化，重新整理後不會把舊事再說一次。
 */
export function useRoomFunding(deps: {
  link(): RoomFundingLink | null;
  identity?(): string | undefined;
  token(): Promise<string | null>;
  /** 計費伺服器還不認得這間房時，請主站補開局。 */
  reopen(): Promise<unknown>;
  told(event: FundingEvent): void;
  personal?(link: RoomFundingLink, ids: string[]): void;
}) {
  const state = shallowRef<FundingState | null>(null);
  /** 看著支付停下來的：這時才請人接著付。還沒有人付過的房間由卡片的等待室說；自己按停的不用再請他。 */
  const dropped = shallowRef(false);
  let run = 0, timer: ReturnType<typeof setTimeout> | undefined, notReady = 0, failures = 0, reopened = false;

  // 即使版次相同，重連前的資料也不能替這條連線確認本人資格。只等原來那間房，不替操作重送。
  const synced = shallowRef<RoomFundingLink | null>(null);
  const disposed = shallowRef(false);
  const current = () => !disposed.value && !!synced.value && deps.link() === synced.value;
  function waitFunding(ms = FUNDING_WAIT_MS): Promise<boolean> {
    if (current() || disposed.value) return Promise.resolve(current());
    const identity = deps.identity?.(), roomId = deps.link()?.roomId;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { unwatch(); reject(new FundingError("network")); }, ms);
      const unwatch = watch([synced, disposed, deps.link, () => deps.identity?.()], () => {
        const same = identity === deps.identity?.() && (!roomId || roomId === deps.link()?.roomId);
        if (!disposed.value && same && !current()) return;
        clearTimeout(timeout);
        unwatch();
        resolve(same && current());
      }, { flush: "sync" });
    });
  }

  function apply(next: FundingState) {
    const before = state.value;
    if (before && next.revision < before.revision) return;
    if (next.funding && next.funding.mode !== "host" && next.funding.mode !== "split") { state.value = null; return; }
    state.value = next;
    if (!before) return;
    // 分攤名單會隨付款能力變動，不把任何一位說成全付者。
    const payer = next.funding?.mode === "host" ? next.funding.payers[0] : undefined;
    const last = before.funding?.mode === "host" ? before.funding.payers[0] : undefined;
    const { mine } = next, was = before.mine;
    if (payer && payer.memberId !== last?.memberId) deps.told({ kind: "started", payer });

    const wasHost = was && was.status !== "ended" && (was.mode ?? before.funding?.mode) === "host";
    if (wasHost && mine?.mode === "split" && mine.status === "stopping") {
      deps.told({ kind: "splitRestored", roomId: room, latestEndAt: mine.latestEndAt });
    } else if (was && mine?.status === "ended" && mine.endReason !== "renewed" && mine.endReason !== "taken_over") {
      if (was.status !== "ended" || (was.spent === null && mine.spent !== null))
        deps.told({ kind: "ended", roomId: room, reason: mine.endReason ?? "", spent: mine.spent });
      else if (mine.paymentId === was.paymentId && mine.spent !== null && mine.spent !== was.spent)
        deps.told({ kind: "recounted", spent: mine.spent });
    }
    if (next.funding || !next.available || mine?.status === "stopping") dropped.value = false;
    else if (before.funding) dropped.value = !last?.isSelf || mine?.endReason === "time_limit";
  }

  async function refresh(): Promise<void> {
    const mine = ++run;
    const link = deps.link();
    const updatePersonal = (ids: string[]) => {
      if (mine === run && link && deps.link() === link) deps.personal?.(link, ids);
    };
    clearTimeout(timer);
    if (!room || document.hidden || link?.reconnecting) return;
    const again = (ms: number) => { timer = setTimeout(() => { void refresh(); }, ms); };
    try {
      const token = await deps.token();
      if (!token || mine !== run) { updatePersonal([]); return; }
      const next = await fetchFundingState(token, room);
      if (mine !== run) return;
      if (link && (next.revision < (state.value?.revision ?? 0) || next.revision < link.revision)) {
        if (notReady++ < NOT_READY_TRIES) again(NOT_READY_MS);
        return;
      }
      notReady = failures = 0;
      apply(next);
      updatePersonal(Array.isArray(next.personal) ? next.personal : []);
      synced.value = link;
      if (!deps.link()) { if (untold() && ++lastTries <= LAST_TRIES) again(LAST_MS); else leave(""); }
    } catch (err) {
      if (mine !== run) return;
      updatePersonal([]);
      const code = fundingCode(err);
      if (FUNDING_GONE.has(code)) { state.value = null; synced.value = link; }
      else if (code === "room_funding_not_ready") {
        if (++notReady > NOT_READY_TRIES) { state.value = null; return; }
        if (!reopened) { reopened = true; await deps.reopen().catch(() => {}); if (mine !== run) return; }
        again(NOT_READY_MS);
      } else if (failures < RETRY_MS.length) again(Math.max((err as FundingError).retryAfter * 1000 || 0, RETRY_MS[failures++]!));
    }
  }

  /** 正在看的房間。自己付過的那一間結束後多留一會兒：花了多少要在這一頁說完。先離開的人還不能知道，就不等。 */
  let room = "", lastTries = 0;
  const untold = () => { const m = state.value?.mine; return !!m && (m.status !== "ended" || (m.spent === null && !["left", "removed"].includes(m.endReason ?? ""))); };
  function leave(next: string) {
    room = next; lastTries = 0;
    state.value = null; dropped.value = false; reopened = false;
  }
  const stop = watch(deps.link, (at) => {
    if ((at?.roomId ?? "") !== room && (at || !untold())) leave(at?.roomId ?? "");
    notReady = failures = 0;
    void refresh();
  }, { immediate: true });
  const visible = () => { if (!document.hidden) { notReady = failures = 0; void refresh(); } };
  document.addEventListener("visibilitychange", visible);
  onScopeDispose(() => { disposed.value = true; stop(); run++; clearTimeout(timer); document.removeEventListener("visibilitychange", visible); });
  return { state, dropped, refresh, apply, waitFunding, current };
}
