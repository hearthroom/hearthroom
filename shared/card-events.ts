/** 卡片賽事／活動的預設值與階段判斷；Worker 與前端共用，階段只由時鐘與狀態決定。 */
export const DAY_MS = 86_400_000;
export const EVENT_DEFAULTS = { perAuthor: 1, groups: 4, intervalDays: 7, scoreDays: 28, reviewGapMs: 4 * 60 * 60 * 1000 } as const;
/** 名單一頁幾張；前端「載入更多」照這個數往後推。 */
export const EVENT_PAGE_SIZE = 24;

export type EventKind = "contest" | "activity";
export type EntryMode = "signup" | "window";
export type EventState = "draft" | "open" | "cancelled" | "settled";
export type EventPhase = "draft" | "upcoming" | "signup" | "closed" | "locked" | "running" | "ended" | "cancelled";
export type EventTimes = {
  entryMode: EntryMode; state: EventState;
  signupFrom: number | null; signupUntil: number | null; contentUntil: number | null; contentResumeAt?: number | null;
  windowFrom: number | null; windowUntil: number | null;
  scoreDays: number;
  /** 各組放出時間，由早到晚。 */
  releases: readonly number[];
};

/** 每組間隔 intervalDays 天，第一組在 first。 */
export function releaseSchedule(first: number, intervalDays: number, groups: number): number[] {
  return Array.from({ length: groups }, (_, i) => first + i * intervalDays * DAY_MS);
}

/** 每個邊界都是「到點即進入下一階段」；settled 視為 ended。 */
export function eventPhase(e: EventTimes, now: number): EventPhase {
  if (e.state === "draft") return "draft";
  if (e.state === "cancelled") return "cancelled";
  if (e.state === "settled") return "ended";
  const scoring = e.scoreDays * DAY_MS;
  if (e.entryMode === "window") {
    const from = e.windowFrom ?? Infinity, until = e.windowUntil ?? Infinity;
    return now < from ? "upcoming" : now < until + scoring ? "running" : "ended";
  }
  const first = e.releases[0] ?? Infinity, last = e.releases.at(-1) ?? Infinity;
  if (now < (e.signupFrom ?? Infinity)) return "upcoming";
  if (now < (e.signupUntil ?? Infinity)) return "signup";
  if (now < first) return now >= (e.contentUntil ?? first) && now < (e.contentResumeAt ?? Infinity) ? "locked" : "closed";
  return now < last + scoring ? "running" : "ended";
}

/** 開賽與鎖稿是兩個獨立的時間點，開賽後仍可能接受原卡更新。 */
export function eventContentLocked(phase: EventPhase, contentUntil: number | null, now: number, resumeAt?: number | null): boolean {
  if (phase === "cancelled" || phase === "draft" || now >= (resumeAt ?? Infinity)) return false;
  if (resumeAt != null) return contentUntil !== null && now >= contentUntil;
  return phase === "locked" || phase === "ended" || (phase === "running" && now >= (contentUntil ?? 0));
}

/** now 之後最近一次「階段或已放出的組」會變的時刻；不會再變就是 null。前端到點重讀，不自己算階段。 */
export function nextBoundary(e: EventTimes, now: number): number | null {
  const scoring = e.scoreDays * DAY_MS, last = e.releases.at(-1);
  const at = e.entryMode === "window"
    ? [e.windowFrom, e.windowUntil === null ? null : e.windowUntil + scoring]
    : [e.signupFrom, e.signupUntil, e.contentUntil, e.contentResumeAt ?? null, ...e.releases, last === undefined ? null : last + scoring];
  return at.reduce<number | null>((min, t) => (t !== null && t > now && (min === null || t < min) ? t : min), null);
}
