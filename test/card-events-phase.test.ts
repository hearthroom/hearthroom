import { describe, expect, it } from "vitest";
import { DAY_MS, eventPhase, nextBoundary, releaseSchedule } from "../shared/card-events";

const T = Date.parse("2027-01-04T12:00:00Z");
const contest = { entryMode: "signup", state: "open", signupFrom: T, signupUntil: T + 7 * DAY_MS, contentUntil: T + 10 * DAY_MS,
  windowFrom: null, windowUntil: null, scoreDays: 28, releases: releaseSchedule(T + 11 * DAY_MS, 7, 4) } as const;

describe("card event phases", () => {
  it("four weekly groups start 7 days apart", () =>
    expect(releaseSchedule(T, 7, 4)).toEqual([T, T + 7 * DAY_MS, T + 14 * DAY_MS, T + 21 * DAY_MS]));
  it.each([[-1, "upcoming"], [0, "signup"], [7 * DAY_MS, "closed"], [10 * DAY_MS, "locked"], [11 * DAY_MS, "running"],
    [(11 + 21 + 28) * DAY_MS - 1, "running"], [(11 + 21 + 28) * DAY_MS, "ended"]])("at +%i ms the phase is %s", (at, phase) =>
    expect(eventPhase(contest, T + at)).toBe(phase));
  it("can open the board before content locks without delaying the event", () => {
    const start = contest.releases[0]!, contentUntil = start + 6 * DAY_MS;
    const live = { ...contest, contentUntil };
    expect(eventPhase(live, start - 1)).toBe("closed");
    expect(eventPhase(live, start)).toBe("running");
    expect(nextBoundary(live, start)).toBe(contentUntil);
    expect(eventPhase(live, contentUntil)).toBe("running");
  });
  it("a window event runs until its last card has scored", () => {
    const xmas = { ...contest, entryMode: "window", releases: [], windowFrom: T, windowUntil: T + 11 * DAY_MS, scoreDays: 7 } as const;
    expect(eventPhase(xmas, T + 18 * DAY_MS - 1)).toBe("running");
    expect(eventPhase(xmas, T + 18 * DAY_MS)).toBe("ended");
  });
  it("draft and cancelled win over the clock", () => {
    expect(eventPhase({ ...contest, state: "draft" }, T)).toBe("draft");
    expect(eventPhase({ ...contest, state: "cancelled" }, T)).toBe("cancelled");
  });
  it("the next boundary is every moment the phase or the released groups change, then nothing", () => {
    const at: number[] = [];
    for (let now = T - 1; ; ) { const next = nextBoundary(contest, now); if (next === null) break; at.push((next - T) / DAY_MS); now = next; }
    expect(at).toEqual([0, 7, 10, 11, 18, 25, 32, 60]);
    const xmas = { ...contest, entryMode: "window", signupFrom: null, signupUntil: null, contentUntil: null, releases: [], windowFrom: T, windowUntil: T + 11 * DAY_MS, scoreDays: 7 } as const;
    expect([T - 1, T, T + 18 * DAY_MS].map((now) => nextBoundary(xmas, now))).toEqual([T, T + 18 * DAY_MS, null]);
  });
  it("settled counts as ended", () => expect(eventPhase({ ...contest, state: "settled" }, T)).toBe("ended"));
});
