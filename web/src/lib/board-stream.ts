import { reactive } from "vue";
import { ApiError, type BoardQuery } from "./api";
import type { CardPage, CommunityCard } from "./types";

export interface BoardStreamSnapshot {
  first: CardPage | null;
  hot: CardPage | null;
  week: CardPage | null;
  month: CardPage | null;
  last: CardPage | null;
  phase: "first" | "week" | "month" | "hot";
  dayEnded: boolean;
  done: boolean;
  error: string;
  cursors: string[];
  cursorReceivedAt: number | null;
}

/**
 * 選中的榜讀完之後接著列的段落：預設的日榜→週榜→月榜→最熱；手動選的日、週、月榜或有篩選時直接接最熱。
 * 首頁榜單與遊戲專區共用。
 * 只列有卡的榜：中間空掉的週榜、月榜不畫（owner 12/17）。每段前面一句說明「上一段」怎麼了，
 * 畫在分隔線上方、屬於上一段：上一段有卡就是「已全部顯示」；選中的榜一張都沒有就是「目前沒有符合條件的…」。
 * 還在讀、還沒有卡的榜也不畫，等待由尾端的骨架表示。
 */
export function boardContinuations(feed: BoardStreamSnapshot, cascade: boolean, selected: string | undefined = "day") {
  if (!feed.dayEnded) return [];
  const order: Array<"week" | "month" | "hot"> = cascade ? ["week", "month", "hot"] : ["hot"];
  const current = order.indexOf(feed.phase as "week" | "month" | "hot");
  const parts: Array<{ sort: "week" | "month" | "hot"; endKey: string; items: CommunityCard[] }> = [];
  const chosen = selected === "week" ? "week" : selected === "month" ? "month" : "daily";
  let previous: "daily" | "week" | "month" = chosen;
  let previousHasCards = !!feed.first?.items.length;
  for (const sort of order.slice(0, current + 1)) {
    const items = feed[sort]?.items ?? [];
    if (!items.length) continue;
    parts.push({ sort, endKey: previousHasCards ? `home.${previous}End` : `home.${chosen}None`, items });
    if (sort !== "hot") previous = sort;
    previousHasCards = true;
  }
  return parts;
}

/**
 * 有上榜時間窗的榜。日榜讀完一律接最熱；手動選的週榜、月榜有卡就只看那一榜，
 * 一張都沒有才接最熱——空的榜不能讓畫面空著（owner 12/17）。
 */
const WINDOWED = new Set(["day", "week", "month"]);
const CURSOR_REFRESH_AGE_MS = 55 * 60_000;
const empty = (): BoardStreamSnapshot => ({ first: null, hot: null, week: null, month: null, last: null, phase: "first", dayEnded: false, done: false, error: "", cursors: [], cursorReceivedAt: null });
/** One request at a time. The last server page owns pagination; deduped cards never set the offset. */
export function createBoardStream(read: (query: BoardQuery & { rating?: string }) => Promise<CardPage>, active = () => true) {
  const state = reactive({ ...empty(), loading: false, refreshing: false });
  let query: BoardQuery & { rating?: string } = {};
  let generation = 0;
  let defaultFeed = false;
  /** 某一榜回來是空的：後面幾榜的第一頁已經一起發出去，輪到時直接拿（只屬於這一次 reset） */
  let ahead = new Map<BoardStreamSnapshot["phase"], Promise<CardPage>>();
  function reset(next: typeof query, cascade = false) {
    defaultFeed = cascade && next.sort === "day";
    generation++;
    ahead = new Map();
    query = { ...next };
    Object.assign(state, empty(), { loading: false, refreshing: false });
  }
  function restore(next: typeof query, saved: BoardStreamSnapshot, cascade = false) {
    reset(next, cascade);
    Object.assign(state, structuredClone(saved));
  }
  function snapshot(): BoardStreamSnapshot {
    // Vue proxies cannot be structuredClone'd. Card objects contain only JSON data.
    return JSON.parse(JSON.stringify({ ...state, loading: undefined, refreshing: undefined }));
  }
  function invalidate() {
    generation++;
    state.loading = state.refreshing = false;
  }
  function restartPhase() {
    state.last = null;
    state.cursors = [];
    state.cursorReceivedAt = null;
    if (state.phase === "first") query.cursor = undefined;
  }
  function cursorIsStale() {
    return !!state.last?.nextCursor && state.cursorReceivedAt !== null &&
      Date.now() - state.cursorReceivedAt >= CURSOR_REFRESH_AGE_MS;
  }
  /**
   * 預設榜單裡某一榜整段是空的（遊戲專區常見：日榜沒有新卡），後面的榜很可能也要一路接下去。
   * 一段等一段要好幾次往返，所以把剩下幾榜的第一頁一起發；有卡的榜不先發，免得首頁多打請求。
   */
  function askAhead(finished: BoardStreamSnapshot["phase"]) {
    if (!defaultFeed || (state[finished]?.items.length ?? 0) > 0) return;
    const order: Array<"week" | "month" | "hot"> = ["week", "month", "hot"];
    for (const phase of order.slice(order.indexOf(state.phase as "week" | "month" | "hot"))) {
      if (ahead.has(phase)) continue;
      const pending = read({ ...query, sort: phase, offset: 0, cursor: undefined });
      // 輪到時才報錯；沒輪到（換了查詢）就丟掉
      pending.catch(() => {});
      ahead.set(phase, pending);
    }
  }
  function accept(result: CardPage) {
    const target = state.phase;
    const seen = new Set([state.first, state.week, state.month, state.hot].flatMap(part => part?.items ?? []).map(c => c.id));
    const fresh: CommunityCard[] = [];
    for (const card of result.items) if (!seen.has(card.id)) { seen.add(card.id); fresh.push(card); }
    state[target] = { ...result, offset: state[target]?.offset ?? result.offset, items: [...(state[target]?.items ?? []), ...fresh] };
    state.last = result;
    state.cursorReceivedAt = result.hasNext && result.nextCursor ? Date.now() : null;
    if (result.hasNext) {
      if (result.nextCursor) state.cursors.push(result.nextCursor);
    } else if ((state.phase === "first" && (query.sort === "day" || (WINDOWED.has(query.sort ?? "") && !state.first?.items.length))) ||
      (defaultFeed && (state.phase === "week" || state.phase === "month"))) {
      if (state.phase === "first") state.dayEnded = true;
      state.phase = defaultFeed ? state.phase === "first" ? "week" : state.phase === "week" ? "month" : "hot" : "hot";
      state.last = null;
      state.cursors = [];
      askAhead(target);
    } else state.done = true;
    return fresh.length;
  }
  /** HTML first paint uses exactly the same transition rules as an HTTP page. */
  function seed(result: CardPage) { accept(result); }
  function refreshIfStale() {
    const last = state.last;
    if (last && cursorIsStale()) return load(last.offset);
  }
  async function load(refreshThrough?: number) {
    if (state.loading || state.done || !active()) return;
    const id = generation;
    const refreshing = refreshThrough !== undefined;
    state.loading = true;
    state.refreshing = refreshing;
    let restarted = refreshing || (!!state.error && cursorIsStale());
    if (restarted) restartPhase();
    if (!refreshing) state.error = "";
    try {
      let reads = 0;
      do {
        const last = state.last;
        const offset = last ? last.offset + last.limit : state.phase !== "first" ? 0 : query.offset ?? 0;
        const cursor = last ? last.nextCursor : state.phase !== "first" ? undefined : query.cursor;
        let result: CardPage;
        try {
          const early = !last && !refreshing && state.phase !== "first" ? ahead.get(state.phase) : undefined;
          if (early) ahead.delete(state.phase);
          result = await (early ?? read({ ...query, sort: state.phase === "first" ? query.sort : state.phase, offset, cursor }));
        } catch (err) {
          if (id !== generation) return;
          if (!cursor || !(err instanceof ApiError) || err.status !== 400 || err.code !== "invalid_cursor") throw err;
          // Replay from the start of this phase: visible rank can differ from the raw offset.
          restartPhase();
          if (restarted) throw err;
          restarted = true;
          continue;
        }
        if (id !== generation) return;
        // A repeated cursor or offset would otherwise request duplicate-only pages forever.
        if ((last && result.offset < offset) || (result.hasNext && (!Number.isFinite(result.limit) || result.limit <= 0 || (result.nextCursor && state.cursors.includes(result.nextCursor))))) {
          throw new Error("pagination_stalled");
        }
        const previousPhase = state.phase;
        const added = accept(result);
        state.error = "";
        if (state.done || (refreshing
          ? previousPhase !== state.phase || result.offset >= refreshThrough
          : added && previousPhase === state.phase)) break;
        // Duplicate-only pages may span many cursors. Yield regularly and recheck visibility.
        if (++reads % 3 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      } while (id === generation && active());
    } catch (err) {
      if (id === generation && !refreshing) state.error = err instanceof Error ? err.message : "load_failed";
    } finally {
      if (id === generation) state.loading = state.refreshing = false;
    }
  }
  return { state, reset, restore, snapshot, seed, next: () => load(), refreshIfStale, invalidate };
}
