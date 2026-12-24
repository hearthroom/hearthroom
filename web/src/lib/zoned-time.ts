/** 某個時刻在 tz 的牆上時間，拆成數字。 */
function wall(ms: number, tz: string) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(ms);
  const n = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return { y: n("year"), mo: n("month"), d: n("day"), h: n("hour"), mi: n("minute"), s: n("second") };
}
const offsetAt = (ms: number, tz: string) => {
  const w = wall(ms, tz);
  return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - Math.floor(ms / 1000) * 1000;
};

/** datetime-local 的值（YYYY-MM-DDTHH:mm）當成 tz 的牆上時間，換成 epoch 毫秒；格式不對回 null。 */
export function zonedToEpoch(local: string, tz: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!m) return null;
  const guess = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!);
  const first = guess - offsetAt(guess, tz);
  // 夏令時間切換附近，猜的那一刻跟結果的位移可能不同：用結果的位移再算一次
  return guess - offsetAt(first, tz);
}

/** epoch 毫秒在 tz 的牆上時間，給 datetime-local 用。 */
export function epochToZoned(ms: number, tz: string): string {
  const w = wall(ms, tz);
  const p = (v: number) => String(v).padStart(2, "0");
  return `${w.y}-${p(w.mo)}-${p(w.d)}T${p(w.h)}:${p(w.mi)}`;
}
