/**
 * 多人房間由一個人付共同 AI 的積分：向計費伺服器讀寫（契約 docs：2026-12-25-mp-billing/host-pay-api.md）。
 *
 * 房間服務只通知「付款狀態變了」，內容由這裡用玩家自己的登入重讀。這些請求只能從平台面板發出：
 * 不經卡片的橋接，roomId 也不交給卡片。金額、上限、時間一律用伺服器給的，畫面不自己算。
 */
import { onScopeDispose, shallowRef, watch } from "vue";
import { authHeaders } from "./api";
import { UPSTREAM_API } from "./config";

/** 房間那一側給的：哪一間、上一間（只有「再來一局」開出來的才有）、付款狀態第幾版。每次重新連上都換一個新的物件。 */
export interface RoomFundingLink { roomId: string; previousRoomId: string | null; revision: number }

export type FundingAi = "ready" | "needs_payer" | "settling" | "waiting_payer" | "card_unavailable" | "off";
export interface FundingPayer { memberId: string; isSelf: boolean }
export interface FundingLimits { totalLimit: number; perCallLimit: number }
export interface FundingResult { charged: number; returned: number; expired: number; refunded: number }
export interface FundingConfirm {
  kind: "per_call" | "total";
  perCallLimit: { from: number; to: number };
  totalLimit: { from: number; to: number };
  expiresAt: string;
  termsHash: string;
}
export interface FundingState {
  revision: number;
  available: boolean;
  ai: { status: FundingAi };
  segment: { segmentId: string; mode: string; status: "active" | "closing"; payers: FundingPayer[] } | null;
  /** 只有付款的人自己拿得到。 */
  mine: {
    segmentId: string;
    status: "active" | "closing" | "settled";
    limits: { shared: FundingLimits };
    /** null：現在不能說。 */
    spent: number | null;
    latestEndAt: string | null;
    confirm: FundingConfirm | null;
    result: FundingResult | null;
  } | null;
}

export interface FundingExpiring { credits: number; earliestAt: string }
export interface FundingOption { kind: string; totalLimit: number; additional?: number; rounds: number | null; affordable: boolean; expiring: FundingExpiring | null }
export interface FundingQuote {
  status: "ready" | "waiting_settlement" | "over_available" | "insufficient";
  mode: string;
  termsHash: string;
  available: number;
  minTotalLimit: number;
  maxTotalLimit: number;
  perCallLimit: number;
  roundCredits: number | null;
  options: FundingOption[];
  defaultTotalLimit: number | null;
  selected: { totalLimit: number; rounds: number | null; expiring: FundingExpiring | null } | null;
  previousTotalLimit?: number | null;
  currentTotalLimit?: number;
  spendingShown?: "after_segment" | "each_call";
  maxDurationSeconds?: number;
  pollAfterMs: number | null;
  waitingFor?: "previous_room" | "this_room" | null;
}
export interface FundingSpending {
  segmentId: string;
  total: number;
  items: { kind: string; at: string; credits: number }[] | null;
  nextCursor: string | null;
}

/** code 是計費伺服器的錯誤碼；連不上是 network。 */
export class FundingError extends Error {
  constructor(readonly code: string, readonly status = 0, readonly detail: { quote?: FundingQuote; minTotalLimit?: number } = {}, readonly retryAfter = 0) { super(code); }
}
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
  throw new FundingError(typeof out?.error === "string" ? out.error : "network", res.status, out?.detail ?? {}, Number(out?.retry_after ?? res.headers.get("Retry-After")) || 0);
}
const query = (params: Record<string, string>) => `?${new URLSearchParams(params)}`;

export type QuoteInput = { roomId: string; totalLimit?: number } & ({ purpose: "start"; previousRoomId: string | null } | { purpose: "raise"; segmentId: string });
export const fetchFundingState = (token: string, roomId: string) => call<FundingState>(token, `/state${query({ roomId })}`);
export const fetchFundingQuote = (token: string, input: QuoteInput) => call<FundingQuote>(token, "/quote", input);
export const fetchFundingSpending = (token: string, roomId: string, segmentId: string, cursor = "") =>
  call<FundingSpending>(token, `/spending${query({ roomId, segmentId, ...(cursor ? { cursor } : {}) })}`);
export interface FundingAgreed extends FundingLimits { termsHash: string }
export const startFunding = (token: string, input: FundingAgreed & { roomId: string; previousRoomId: string | null; mode: string }, key: string) =>
  call<FundingState>(token, "/start", input, key);
export const raiseFunding = (token: string, input: FundingAgreed & { roomId: string; segmentId: string }) => call<FundingState>(token, "/limits", input);
export const stopFunding = (token: string, input: { roomId: string; segmentId: string }) => call<FundingState>(token, "/stop", input);

/** 這間房沒有付款這回事：沒開放、卡片不支援、已經離開。畫面整個不出現。 */
export const FUNDING_GONE: ReadonlySet<string> = new Set(["room_funding_unavailable", "room_funding_unsupported"]);

export type FundingEvent =
  | { kind: "started"; payer: FundingPayer; mine: FundingLimits | null }
  /** 自己付的那一段結清了。 */
  | { kind: "ended"; roomId: string; segmentId: string; result: FundingResult };

const NOT_READY_TRIES = 5, NOT_READY_MS = 1_000, SETTLE_MS = 3_000, SETTLE_TRIES = 20, RETRY_MS = [3_000, 10_000, 30_000];

/**
 * 跟著房間把付款狀態留在手上：房間通知、重新連上、回到前景時重讀；晚回來的舊資料丟掉。
 * told 只說這一頁親眼看到的變化，重新整理後不會把舊事再說一次。
 */
export function useRoomFunding(deps: {
  link(): RoomFundingLink | null;
  token(): Promise<string | null>;
  /** 計費伺服器還不認得這間房時，請主站補開局。 */
  reopen(): Promise<unknown>;
  told(event: FundingEvent): void;
}) {
  const state = shallowRef<FundingState | null>(null);
  /** 看著別人的付款停下來的：這時才請人接著付。還沒有人付過的房間由卡片的等待室說；自己停的不用再請他。 */
  const dropped = shallowRef(false);
  let run = 0, timer: ReturnType<typeof setTimeout> | undefined, notReady = 0, failures = 0, reopened = false;
  const seen = new Set<string>(), ended = new Set<string>();

  function apply(next: FundingState) {
    const before = state.value;
    if (before && next.revision < before.revision) return;
    state.value = next;
    const { segment, mine } = next;
    if (segment?.status === "active" && !seen.has(segment.segmentId)) {
      seen.add(segment.segmentId);
      if (before && segment.payers[0]) deps.told({ kind: "started", payer: segment.payers[0], mine: mine?.segmentId === segment.segmentId ? mine.limits.shared : null });
    }
    if (mine?.result && !ended.has(mine.segmentId)) {
      ended.add(mine.segmentId);
      if (before && seen.has(mine.segmentId)) deps.told({ kind: "ended", roomId: room, segmentId: mine.segmentId, result: mine.result });
    }
    if (segment?.status === "active" || !next.available) dropped.value = false;
    else if (before?.segment && !segment) dropped.value = !before.segment.payers[0]?.isSelf;
  }

  async function refresh(): Promise<void> {
    const mine = ++run;
    clearTimeout(timer);
    if (!room || document.hidden) return;
    const again = (ms: number) => { timer = setTimeout(() => { void refresh(); }, ms); };
    try {
      const token = await deps.token();
      if (!token) return;
      const next = await fetchFundingState(token, room);
      if (mine !== run) return;
      notReady = failures = 0;
      apply(next);
      if (!deps.link()) { if (owing() && ++settling <= SETTLE_TRIES) again(SETTLE_MS); else leave(""); }
    } catch (err) {
      if (mine !== run) return;
      const code = fundingCode(err);
      if (FUNDING_GONE.has(code)) state.value = null;
      else if (code === "room_funding_not_ready") {
        if (++notReady > NOT_READY_TRIES) { state.value = null; return; }
        if (!reopened) { reopened = true; await deps.reopen().catch(() => {}); if (mine !== run) return; }
        again(NOT_READY_MS);
      } else if (failures < RETRY_MS.length) again(Math.max((err as FundingError).retryAfter * 1000 || 0, RETRY_MS[failures++]!));
    }
  }

  /** 正在看的房間。自己付款的那一間結束後多留一會兒：結清要幾秒，花了多少要在這一頁說完。 */
  let room = "", settling = 0;
  const owing = () => { const m = state.value?.mine; return !!m && m.status !== "settled"; };
  function leave(next: string) {
    room = next; settling = 0;
    state.value = null; dropped.value = false; reopened = false; seen.clear(); ended.clear();
  }
  const stop = watch(deps.link, (at) => {
    if ((at?.roomId ?? "") !== room && (at || !owing())) leave(at?.roomId ?? "");
    notReady = failures = 0;
    void refresh();
  }, { immediate: true });
  const visible = () => { if (!document.hidden) { notReady = failures = 0; void refresh(); } };
  document.addEventListener("visibilitychange", visible);
  onScopeDispose(() => { stop(); run++; clearTimeout(timer); document.removeEventListener("visibilitychange", visible); });
  return { state, dropped, refresh, apply };
}
