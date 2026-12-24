/**
 * 簽到與任務的狀態：簽到頁、「我的」頁入口卡、首頁 chip、帳號選單的點都讀同一份面板。
 * 面板只在需要時讀（進簽到頁、回到分頁、登入後一次；首頁的新手卡與桌寵進頁與切回分頁時讀過久就重讀），不輪詢。
 */
import { defineStore } from "pinia";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import {
  checkin as postCheckin, claimNewcomer as postNewcomer, claimTask as postTask, fetchPanel, fetchPlan, forgetCurrentPlan, isRewardsUnauthorized, makeup as postMakeup,
  RewardsError, withRewardsToken, type CheckinResponse, type ClaimResult, type RewardPlan, type RewardsPanel, type RewardTask,
} from "./rewards";
import { clearRequestId, countdown, requestIdFor } from "./checkin";
import { ApiError, fetchBoard, type BoardQuery } from "./api";
import { communityRequest } from "./community";
import { useSession } from "./session";
import { track } from "./track";
import { refreshPassProgress } from "./pass";

const CLAIMED_KEY = "hr.checkin.claimedUntil";
/**
 * 這個瀏覽器上次看到的簽到狀態，給首頁在面板讀回前用：手機上的簽到提示要不要先把位置留好。
 * 記的是「這個帳號簽到到什麼時候」（下次重置的時刻）；沒記錄、記的是別的帳號或已經過了，就當今天還沒簽。
 */
export function checkinLikelyPending(accountNumId: number | null, now = Date.now()): boolean {
  if (accountNumId === null) return false;
  try {
    const saved = JSON.parse(localStorage.getItem(CLAIMED_KEY) ?? "null") as { a?: number; until?: number } | null;
    return !(saved?.a === accountNumId && typeof saved.until === "number" && saved.until > now);
  } catch { return true; }
}

export const useCheckin = defineStore("checkin", () => {
  const session = useSession();
  const panel = shallowRef<RewardsPanel | null>(null);
  const plan = shallowRef<RewardPlan | null>(null);
  /** 讀回面板那一刻的本機時間：倒數用伺服器時間加上之後經過的時間 */
  const fetchedAt = ref(0);
  const loading = ref(false);
  const error = ref<RewardsError | Error | null>(null);
  /** 這個帳號的應用沒有開獎勵（rewards_disabled）：入口全部不出現 */
  const disabled = ref(false);
  let generation = 0;
  watch(() => session.me?.accountNumId, reset, { flush: "sync" });
  // 記下這個帳號簽到到什麼時候（獎勵沒開就當一天內都不用提示）；下次進首頁先照這個留位置
  watch([panel, disabled], ([p, off]) => {
    const a = session.me?.accountNumId;
    if (!a || (!p && !off)) return;
    const until = off ? Date.now() + 86_400_000 : p?.checkin?.todayClaimed ? Date.parse(p.nextResetAt) || 0 : 0;
    try { localStorage.setItem(CLAIMED_KEY, JSON.stringify({ a, until })); } catch { /* 存不了就每次照「還沒簽」留位置 */ }
  });
  let inflight: Promise<void> | null = null;

  async function runAuthed<T>(fn: (tok: string) => Promise<T>): Promise<T> {
    const epoch = generation;
    try {
      return await withRewardsToken((rejected) => session.accessToken(rejected), fn);
    } catch (e) {
      if (isRewardsUnauthorized(e) && (epoch === generation || (session.authExpired && epoch + 1 === generation && !inflight))) {
        panel.value = null;
        error.value = e as RewardsError;
      }
      throw e;
    }
  }

  function noteUnauthorized(e: unknown) {
    if (isRewardsUnauthorized(e)) {
      panel.value = null;
      error.value = e as RewardsError;
    }
  }

  async function ensurePlan(version?: number): Promise<RewardPlan> {
    if (plan.value && (version == null || plan.value.version === version)) return plan.value;
    if (version != null && plan.value && plan.value.version !== version) forgetCurrentPlan();
    const epoch = generation;
    const result = await fetchPlan();
    if (epoch === generation) plan.value = result;
    return result;
  }

  function load(): Promise<void> {
    if (inflight) return inflight;
    const epoch = generation;
    loading.value = true;
    inflight = (async () => {
      try {
        const p = await runAuthed(fetchPanel);
        if (epoch !== generation) return;
        panel.value = p;
        fetchedAt.value = Date.now();
        error.value = null;
        disabled.value = false;
        await ensurePlan(p.planVersion).catch(() => undefined);
      } catch (e) {
        if (epoch !== generation) {
          if (isRewardsUnauthorized(e) && session.authExpired && epoch + 1 === generation && !inflight) error.value = e as Error;
          return;
        }
        if (e instanceof RewardsError && e.code === "rewards_disabled") disabled.value = true;
        if (isRewardsUnauthorized(e)) panel.value = null;
        error.value = e as Error;
      } finally {
        if (epoch === generation) { loading.value = false; inflight = null; }
      }
    })();
    return inflight;
  }

  /**
   * 讀過的面板放超過 maxAgeMs 才重讀；還沒讀過、獎勵沒開就不動（第一次讀由帳號選單負責）。
   * 首頁用：玩家在卡片頁分享、留言之後點回首頁，新手卡要看得到「已完成・領取」，不能停在進站時那一份。
   */
  function refresh(maxAgeMs = 15_000): Promise<void> {
    if (!panel.value || disabled.value) return Promise.resolve();
    if (inflight) return inflight;
    if (Date.now() - fetchedAt.value < maxAgeMs) return Promise.resolve();
    return load();
  }
  /** 剛做了一件可能完成目標的事（產生分享連結）：下次 refresh 不管多久以前讀的都重讀 */
  function markStale() { fetchedAt.value = 0; }

  // 點榜、直接進站、從卡片返回共用一次上報。以面板的營業日與換日時間為準，換帳號則換 generation。
  let chartPending: { key: string; visible: () => boolean; posting: boolean } | null = null;
  let chartSent = "";
  let chartQueued = false;
  async function recordNewChartView(query: BoardQuery, proof: string | undefined, visible: () => boolean): Promise<void> {
    if (!session.me || disabled.value || query.sort !== "new" || !visible()) return;
    const epoch = generation;
    const expired = () => !panel.value || !fetchedAt.value ||
      countdown(panel.value.serverNow, panel.value.nextResetAt, fetchedAt.value, Date.now()).totalMs === 0;
    if (inflight || expired() || error.value || chartQueued) await load();
    if (epoch !== generation || !panel.value || expired() || error.value) return;
    chartQueued = false;
    const day = panel.value.businessDay;
    const eligible = () => epoch === generation && visible() && !expired() && panel.value?.businessDay === day &&
      panel.value.tasks.daily.some((t) => t.id === "rotation" && t.type === "new_chart_view" && t.status === "locked");
    if (!eligible()) return;
    const key = epoch + ":" + day;
    // 送出後等回應；舊頁面若還在補讀就已卸載，不能擋住再度進榜的那一頁。
    if (chartSent === key || (chartPending?.key === key && (chartPending.posting || chartPending.visible()))) return;
    const pending = { key, visible, posting: false };
    chartPending = pending;
    const active = () => chartPending === pending && eligible();
    try {
      // 第一次讀榜可能早於登入，返回頁面時也可能已經換日。沿用面板的伺服器時間，避免裝置時鐘誤差。
      const fresh = () => {
        if (!proof || !panel.value) return false;
        const match = /^(\d{4}-\d{2}-\d{2})\.(\d{13})\.[0-9a-f]{64}$/.exec(proof);
        const now = Date.parse(panel.value.serverNow) + (Date.now() - fetchedAt.value);
        return match?.[1] === day && now - Number(match[2]) < 5 * 60_000;
      };
      let reloaded = false;
      const result = await withRewardsToken(
        (rejected) => epoch === generation ? session.accessToken(rejected) : Promise.resolve(null),
        async (token) => {
          const send = () => {
            pending.posting = true;
            return communityRequest<{ ok: boolean; queued?: boolean }>(
              "/rewards/new-chart-view", token, "POST", { proof }, AbortSignal.timeout(15_000));
          };
          if (!active()) return null;
          if (fresh()) {
            try { return await send(); }
            catch (e) {
              if (!(e instanceof ApiError && e.status === 403 && e.code === "invalid_chart_proof")) throw e;
              pending.posting = false;
            }
          }
          // 伺服器才能確認憑據屬於目前帳號。每次上報最多補讀一次，限流與其他錯誤留到下次再試。
          if (reloaded || !active()) return null;
          reloaded = true;
          proof = (await fetchBoard(query, token)).newChartProof;
          return active() && fresh() ? send() : null;
        },
      );
      if (!result?.ok || epoch !== generation) return;
      // 排隊中的事件可能稍後才計入，重返時先讀面板再決定需不需要重試。
      if (result.queued) chartQueued = true;
      else chartSent = key;
      // 如果已經按返回，簽到頁進行中的讀取可能還沒包含這次逛榜，等它結束再讀。
      if (inflight) await inflight;
      if (epoch === generation) await load();
    } catch {
      // 榜單照常使用，重返或切回前景可重試。
    } finally {
      if (chartPending === pending) chartPending = null;
    }
  }

  /**
   * 簽到：冪等鍵以業務日為範圍，重新整理或網路斷掉後再按一次會拿回同一個結果。
   * 回應到了才清掉鍵；失敗時留著，重試用同一個。
   */
  async function checkin(): Promise<CheckinResponse & { elsewhere: boolean }> {
    const member = session.me?.accountNumId;
    const scope = `checkin:${panel.value?.businessDay ?? "today"}`;
    const reqId = requestIdFor(scope);
    try {
      const res = await runAuthed((tok) => postCheckin(tok, reqId));
      refreshPassProgress(session, member);
      clearRequestId(scope);
      if (!res.replayed) track("checkin_claim", { detail: "daily" });
      // replayed：同一個 requestId 之前已經成功（自己斷線後重送），結果照樣播
      return { ...res, elsewhere: false };
    } catch (e) {
      // 今天已經用別的 requestId 簽過（另一台裝置、另一個分頁）：伺服器附上當時的結果，舞台直接講，不轉滾輪
      if (e instanceof RewardsError && e.code === "already_claimed") {
        refreshPassProgress(session, member);
        clearRequestId(scope);
        return { claims: e.claims, streak: panel.value?.checkin.streak ?? 0, replayed: true, elsewhere: true, periodPlan: e.periodPlan };
      }
      throw e;
    }
  }

  async function makeup(day: string): Promise<CheckinResponse> {
    const member = session.me?.accountNumId;
    const scope = `makeup:${day}`;
    const reqId = requestIdFor(scope);
    try {
      const res = await runAuthed((tok) => postMakeup(tok, reqId, day));
      refreshPassProgress(session, member);
      clearRequestId(scope);
      if (!res.replayed) track("checkin_claim", { detail: "daily" });
      return res;
    } catch (e) {
      // 那一天已經補過（例如上一次逾時了其實有成功）：伺服器附上原結果，當成功
      if (e instanceof RewardsError && e.code === "already_claimed") {
        refreshPassProgress(session, member);
        clearRequestId(scope);
        return { claims: e.claims, streak: panel.value?.checkin.streak ?? 0, replayed: true };
      }
      throw e;
    }
  }

  async function claimTask(task: RewardTask): Promise<ClaimResult> {
    const member = session.me?.accountNumId;
    const earnsPassStar = task.id === "chat5" || task.id === "chat15" || task.id === "rotation";
    const scope = `task:${task.id}:${task.period}`;
    const reqId = requestIdFor(scope);
    try {
      const { claim } = await runAuthed((tok) => postTask(tok, task.id, task.period, reqId));
      if (earnsPassStar) refreshPassProgress(session, member);
      clearRequestId(scope);
      if (!claim.duplicate) track("checkin_claim", { detail: "task" });
      return claim;
    } catch (e) {
      // 已經領過：伺服器附上原結果，當成功
      if (e instanceof RewardsError && e.code === "already_claimed" && e.claims[0]) {
        if (earnsPassStar) refreshPassProgress(session, member);
        clearRequestId(scope);
        return e.claims[0];
      }
      throw e;
    }
  }

  async function claimNewcomer(): Promise<ClaimResult> {
    const scope = `newcomer:${panel.value?.businessDay ?? "today"}`;
    const reqId = requestIdFor(scope);
    try {
      const { claim } = await runAuthed((tok) => postNewcomer(tok, reqId));
      clearRequestId(scope);
      if (!claim.duplicate) track("checkin_claim", { detail: "newcomer" });
      return claim;
    } catch (e) {
      if (e instanceof RewardsError && e.code === "already_claimed" && e.claims[0]) { clearRequestId(scope); return e.claims[0]; }
      throw e;
    }
  }

  const claimableTasks = computed(() => {
    const t = panel.value?.tasks;
    if (!t) return 0;
    return [...t.daily, ...t.weekly, ...(t.dailyAll ? [t.dailyAll] : [])].filter((x) => x.status === "claimable").length;
  });
  /** 今天還沒簽：帳號選單的點、「我的」頁與首頁 chip 用 */
  const canCheckIn = computed(() => !!panel.value && !panel.value.checkin.todayClaimed);

  function reset() { generation++; inflight = null; loading.value = false; panel.value = null; plan.value = null; error.value = null; disabled.value = false; }

  /** 領完（開箱舞台關掉、任務領好）：面板與頁首的餘額一起重讀。領的當下不讀，餘額才不會比滾輪先揭曉 */
  async function settle(): Promise<void> {
    await Promise.all([load(), session.refreshWallet?.()]);
  }

  return { panel, plan, fetchedAt, loading, error, disabled, load, refresh, markStale, recordNewChartView, settle, ensurePlan, checkin, makeup, claimTask, claimNewcomer, noteUnauthorized, claimableTasks, canCheckIn, reset };
});

/** 首頁上讀面板的元件用：掛上時與切回這個分頁時，面板讀過久就重讀（簽到頁另有自己的重讀） */
export function useCheckinFreshOnShow(): void {
  const store = useCheckin();
  const onVisible = () => { if (document.visibilityState === "visible") void store.refresh(); };
  onMounted(() => { void store.refresh(); document.addEventListener("visibilitychange", onVisible); });
  onBeforeUnmount(() => document.removeEventListener("visibilitychange", onVisible));
}
