/**
 * 簽到頁的狀態推導：從 Harbor 面板算出畫面要畫什麼。純函式，不碰 DOM 與網路。
 * 規格：任務 2026-10-19-checkin-hearthroom-experience 的 ui.md §3–§7、§10；字的鍵照 copy.md。
 * 數字一律從面板與獎表來，這裡不寫死 7、14、28、04:00。
 */
import { stageDone, type Newcomer, type NewcomerStage, type RewardPlan, type RewardsPanel, type RewardTask } from "./rewards";
import { zonedToEpoch } from "./zoned-time";
import { XMAS_2026 } from "../../../shared/xmas-2026";

export type HeroState = "first" | "normal" | "day3" | "day7" | "two" | "done" | "brokenCard" | "brokenNoCard";

/** 斷簽時補得回來嗎：看伺服器算好的 repairableDays，不是手上有沒有卡（漏了兩天以上就補不回來）。 */
export const canRepair = (p: RewardsPanel): boolean => p.checkin.makeup.left > 0 && p.checkin.makeup.repairableDays.length > 0;

export function heroState(p: RewardsPanel): HeroState {
  const c = p.checkin;
  if (c.todayClaimed) return "done";
  if (c.fallback) return canRepair(p) ? "brokenCard" : "brokenNoCard";
  if (c.streak === 0) return "first";
  if (c.todayChests.length >= 2) return "two";
  if (c.todayChests[0] === "day3") return "day3";
  if (c.todayChests[0] === "day7") return "day7";
  return "normal";
}

/** 連續天數 chip：補得回來時照原本的天數；補不回來時顯示退回的天數，旁邊寫原本。 */
export function streakChip(p: RewardsPanel): { first: boolean; n: number; was: number | null } {
  const s = heroState(p);
  const f = p.checkin.fallback;
  if (s === "first") return { first: true, n: 0, was: null };
  if (s === "brokenNoCard" && f) return { first: false, n: f.checkpoint, was: f.from };
  if (s === "brokenCard" && f) return { first: false, n: f.from, was: null };
  return { first: false, n: p.checkin.streak, was: null };
}

export type NodeState = "done" | "today" | "todayDone" | "future" | "makeup" | "repairable";
export interface TrackNode { n: number; chest: string; better: boolean; state: NodeState }

const isBetter = (chest: string) => chest !== "daily";

/**
 * 七日軌道。漏簽的格不畫叉：補得回來就畫「可補簽」；補不回來時結果已定，
 * 直接畫今天簽到之後的新一輪（今天是第 1 格）。
 */
export function trackNodes(p: RewardsPanel): TrackNode[] {
  const c = p.checkin;
  const s = heroState(p);
  if (s === "brokenNoCard") {
    return c.track.map((t, i) => ({ n: i + 1, chest: t.chest, better: isBetter(t.chest), state: i === 0 ? "today" : "future" }));
  }
  const todayIndex = c.todayClaimed && c.streak > 0 ? (c.streak - 1) % c.track.length : -1;
  return c.track.map((t, i) => {
    let state: NodeState;
    if (i === todayIndex) state = "todayDone";
    else if (t.status === "claimed") state = "done";
    else if (t.status === "made_up") state = "makeup";
    else if (t.status === "missed") state = s === "brokenCard" ? "repairable" : "future";
    else if (t.status === "today") state = "today";
    else state = "future";
    return { n: i + 1, chest: t.chest, better: isBetter(t.chest), state };
  });
}

type PlanLike = Partial<Pick<RewardPlan, "checkin" | "tasks" | "timezone" | "dayStartHour">> | null | undefined;

const milestoneDays = (chest: string, plan: PlanLike): number | null => {
  const hit = plan?.checkin?.milestones?.find((m) => m.chest === chest);
  if (hit) return hit.at;
  const m = /^m(\d+)$/.exec(chest);
  return m ? Number(m[1]) : null;
};

export interface MilestoneView { today: boolean; day: number; cur: number; max: number; left: number; ratio: number }

/** 里程碑條：從上一個存檔點到下一個。當天的箱子含里程碑箱時一律寫「今天」，不看 inDays 的邊界值。 */
export function milestoneView(p: RewardsPanel, plan: PlanLike): MilestoneView | null {
  let next = p.checkin.nextMilestone;
  if (!next) return null;
  const cur = streakChip(p).n;
  // todayChests 是「今天簽到開的箱子」，簽完還留著（契約）：簽完就不再說「今天多開一個」，改指下一個里程碑
  const claimed = p.checkin.todayClaimed;
  const todayMilestone = claimed ? undefined : p.checkin.todayChests.map((ch) => milestoneDays(ch, plan)).find((d) => d != null);
  if (claimed && next.day <= cur) {
    const day = milestoneAfter(cur, plan);
    if (day != null) next = { ...next, day, inDays: day - cur };
  }
  const spacing = spacingOf(plan);
  const from = Math.max(0, next.day - spacing);
  const ratio = Math.min(1, Math.max(0, (cur - from) / (next.day - from || 1)));
  if (todayMilestone != null) return { today: true, day: todayMilestone, cur, max: todayMilestone, left: 0, ratio };
  // 漏簽、補得回來：還沒選之前畫面一律照原本的天數講（ui.md §3.6），伺服器的 inDays 可能是照退回後算的
  const left = heroState(p) === "brokenCard" ? Math.max(1, next.day - cur) : next.inDays;
  return { today: false, day: next.day, cur, max: next.day, left, ratio };
}

/** 連簽 cur 天之後的下一個里程碑：方案的里程碑天數每 milestoneCycle 天重來一次 */
function milestoneAfter(cur: number, plan: PlanLike): number | null {
  const at = (plan?.checkin?.milestones ?? []).map((m) => m.at);
  if (!at.length) return null;
  const cycle = plan?.checkin?.milestoneCycle ?? Math.max(...at);
  for (let k = 0; k * cycle <= cur + cycle; k++) {
    const day = at.map((a) => a + k * cycle).filter((d) => d > cur).sort((a, b) => a - b)[0];
    if (day != null) return day;
  }
  return null;
}

function spacingOf(plan: PlanLike): number {
  const at = (plan?.checkin?.milestones ?? []).map((m) => m.at).sort((a, b) => a - b);
  if (at.length >= 2) return at[1] - at[0];
  return at[0] ?? 14;
}

export interface CopyRef { key: string; params?: Record<string, string | number> }

const CHEST_KEY: Record<string, string> = {
  daily: "checkin.box.normal",
  day3: "checkin.box.day3",
  day7: "checkin.box.day7",
  daily_all: "checkin.box.dailyChest",
  weekly_active: "checkin.box.weeklyChat",
  weekly_share: "checkin.box.weeklyShare",
  newcomer: "checkin.box.newcomerGrand",
};

/** 聖誕大寶箱那天（at 用伺服器時間或開箱時間）：每日、第 3 天、第 7 天寶箱都換成聖誕大寶箱 */
const BIG_CHEST = { start: Date.parse(XMAS_2026.bigChest.start), end: Date.parse(XMAS_2026.bigChest.end) };
export const bigChestAt = (at?: string | null): boolean => {
  const ms = at ? Date.parse(at) : NaN;
  return ms >= BIG_CHEST.start && ms < BIG_CHEST.end;
};

export function chestTitle(chest: string, plan: PlanLike, at?: string | null, dailyChestCountsUnclaimed?: boolean): CopyRef {
  if (chest === "daily_all" && dailyChestCountsUnclaimed !== undefined) {
    return { key: dailyChestCountsUnclaimed ? "task.chest.dailyTitle" : CHEST_KEY.daily_all };
  }
  if (chest === "daily_all" && plan?.tasks?.dailyAll?.minCompleted) {
    const transition = plan.tasks.dailyTransition;
    if (!transition) return { key: "task.chest.dailyTitle" };
    if (at && plan.timezone && plan.dayStartHour != null) {
      const hour = String(plan.dayStartHour).padStart(2, "0");
      const cutoff = zonedToEpoch(`${transition.from}T${hour}:00`, plan.timezone);
      if (cutoff != null && Date.parse(at) >= cutoff) return { key: "task.chest.dailyTitle" };
    }
  }
  if ((chest === "daily" || chest === "day3" || chest === "day7") && bigChestAt(at)) return { key: "checkin.box.xmas" };
  if (CHEST_KEY[chest]) return { key: CHEST_KEY[chest] };
  const days = milestoneDays(chest, plan);
  if (days != null) return { key: "checkin.box.milestone", params: { days } };
  return { key: "checkin.box.normal" };
}

export const isMilestoneChest = (chest: string, plan: PlanLike): boolean => !CHEST_KEY[chest] && milestoneDays(chest, plan) != null;

export function pityView(n: number | undefined): { key: string; n: number } | null {
  if (n == null || n < 1) return null;
  return { key: n === 1 ? "checkin.pity.next" : "checkin.pity", n };
}

/** 倒數：以伺服器的現在為準，扣掉讀回面板之後在這台裝置上經過的時間。不靠裝置時鐘與時區。 */
export function countdown(serverNow: string, target: string, fetchedAt: number, now: number): { h: number; m: number; totalMs: number } {
  const ms = Math.max(0, new Date(target).getTime() - new Date(serverNow).getTime() - (now - fetchedAt));
  const totalMin = Math.ceil(ms / 60_000);
  return { h: Math.floor(totalMin / 60), m: totalMin % 60, totalMs: totalMin * 60_000 };
}

/** claimable：今天的目標做到了、還沒領（第 1–6 天要按「領取」才入帳；第 7 天是 grand，開大箱） */
export interface NewcomerView { day: number; done: number; left: number; todayDone: boolean; claimable: boolean; grand: boolean; finished: boolean }

/** Display completion includes reset fixture stages, without changing reward/grant status. */
export const newcomerStageDone = (p: RewardsPanel, s: NewcomerStage): boolean =>
  stageDone(s) || (p.testFixture === true && s.status === "not_granted" && s.stage <= (p.newcomer?.stage ?? 0));

export function newcomerView(p: RewardsPanel): NewcomerView | null {
  const n = p.newcomer;
  if (!n || !n.active) return null;
  const done = n.stages.filter((s) => newcomerStageDone(p, s)).length;
  const left = n.deadline ? Math.max(0, Math.ceil((new Date(n.deadline).getTime() - new Date(p.serverNow).getTime()) / 86_400_000)) : 0;
  const todayDone = n.today.status === "claimed";
  const total = n.stages.length || 7;
  const grand = !todayDone && done === total - 1;
  return { day: Math.min(total, todayDone ? done : done + 1), done, left, todayDone, claimable: !grand && n.today.status === "claimable", grand, finished: done >= total };
}

function newcomerStageAt(newcomer: Newcomer | null | undefined, day: number) {
  return newcomer?.today?.stage === day ? newcomer.today : newcomer?.stages.find(stage => stage.stage === day);
}

export function newcomerPlayGoal(newcomer: Newcomer | null | undefined, day: number): boolean {
  return newcomerStageAt(newcomer, day)?.goal === "daily_main_turns_per_work";
}

export function newcomerGoalCopy(newcomer: Newcomer | null | undefined, day: number) {
  const stage = newcomerStageAt(newcomer, day);
  return {
    key: stage?.goal === "daily_main_turns_per_work" ? "newcomer.goal.sameCard" : `newcomer.goal.${day}`,
    n: stage?.target ?? 1,
  };
}

export function newcomerSukiKey(newcomer: Newcomer | null | undefined, day: number): string {
  return newcomerPlayGoal(newcomer, day) ? "newcomer.suki.4.play" : `newcomer.suki.${day}`;
}

const dayKey = (ms: number, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);

/** 限時積分到期條：最早一批在今天或明天（使用者本地日曆）到期才出現，只講最早那批。 */
export function expiryNotice(
  expiring: { amount: number; expiresAt: string }[],
  now: number,
  timeZone: string = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
): { key: "credits.expiry.today" | "credits.expiry.tomorrow"; n: number; at: string } | null {
  const first = [...expiring].filter((e) => e.amount > 0).sort((a, b) => new Date(a.expiresAt).getTime() - new Date(b.expiresAt).getTime())[0];
  if (!first) return null;
  const at = new Date(first.expiresAt).getTime();
  const day = dayKey(at, timeZone);
  if (day === dayKey(now, timeZone)) return { key: "credits.expiry.today", n: first.amount, at: first.expiresAt };
  if (day === dayKey(now + 86_400_000, timeZone)) return { key: "credits.expiry.tomorrow", n: first.amount, at: first.expiresAt };
  return null;
}

export type TaskCta = "chat" | "tryNew" | "newChart" | "comment" | "rate" | "copyLink" | "reply";
export interface TaskView { title: string; progress: string; cta: string; action: TaskCta; chest: boolean }

const TASKS: Record<string, { title: string; progress: string; action: TaskCta }> = {
  turns: { title: "task.chat5.title", progress: "task.progress.turns", action: "chat" },
  new_work_turns: { title: "task.tryNew.title", progress: "task.progress.turns", action: "tryNew" },
  new_work_main_turns: { title: "task.tryNew.title", progress: "task.progress.turns", action: "tryNew" },
  new_chart_view: { title: "task.newChart.title", progress: "task.progress.visits", action: "newChart" },
  comment: { title: "task.comment.title", progress: "task.progress.items", action: "comment" },
  rating: { title: "task.rate.title", progress: "task.progress.ratings", action: "rate" },
  share_open: { title: "task.shareOpen.title", progress: "task.progress.people", action: "copyLink" },
  active_days: { title: "task.weeklyChat.title", progress: "task.progress.days", action: "chat" },
  daily_distinct_work_main_turns: { title: "task.dailyCards.title", progress: "task.progress.cards", action: "chat" },
  distinct_work_main_turns: { title: "task.weeklyCards.title", progress: "task.progress.cards", action: "chat" },
  author_replies: { title: "task.authorReply.title", progress: "task.progress.items", action: "reply" },
  share_open_distinct: { title: "task.weeklyShare.title", progress: "task.progress.people", action: "copyLink" },
};

/** 任務列的字與去處。伺服器說不適用的（例如沒發布過卡的人看到作者回覆）整列不出現。 */
export function taskView(task: RewardTask): TaskView | null {
  if (task.status === "unavailable") return null;
  const def = TASKS[task.type] ?? TASKS.turns;
  return { title: def.title, progress: def.progress, cta: `task.cta.${def.action}`, action: def.action, chest: !!task.reward.chest };
}

const REQ_PREFIX = "hr.rewards.req.";

/**
 * 領取的冪等鍵：送出前產生並暫存在這個分頁，回應到達或確定失敗後才清掉。
 * 重新整理後還留著的鍵，再送一次會拿回原本的結果，不會重複發放。
 */
export function requestIdFor(scope: string): string {
  try {
    const hit = sessionStorage.getItem(REQ_PREFIX + scope);
    if (hit) return hit;
  } catch { /* 私密模式等，照樣產生 */ }
  const id = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  try { sessionStorage.setItem(REQ_PREFIX + scope, id); } catch { /* ignore */ }
  return id;
}
export function clearRequestId(scope: string): void {
  try { sessionStorage.removeItem(REQ_PREFIX + scope); } catch { /* ignore */ }
}

