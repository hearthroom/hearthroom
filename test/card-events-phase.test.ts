import { describe, expect, it } from "vitest";
import { DAY_MS, eventPhase, releaseSchedule } from "../shared/card-events";

const T = Date.parse("2027-01-04T12:00:00Z");
const contest = { entryMode: "signup", state: "open", signupFrom: T, signupUntil: T + 7 * DAY_MS, contentUntil: T + 10 * DAY_MS,
  windowFrom: null, windowUntil: null, scoreDays: 28, releases: releaseSchedule(T + 11 * DAY_MS, 7, 4) } as const;

describe("card event phases", () => {
  it("four weekly groups start 7 days apart", () =>
    expect(releaseSchedule(T, 7, 4)).toEqual([T, T + 7 * DAY_MS, T + 14 * DAY_MS, T + 21 * DAY_MS]));
  it.each([[-1, "upcoming"], [0, "signup"], [7 * DAY_MS, "closed"], [10 * DAY_MS, "locked"], [11 * DAY_MS, "running"],
    [(11 + 21 + 28) * DAY_MS - 1, "running"], [(11 + 21 + 28) * DAY_MS, "ended"]])("at +%i ms the phase is %s", (at, phase) =>
    expect(eventPhase(contest, T + at)).toBe(phase));
  it("a window event runs until its last card has scored", () => {
    const xmas = { ...contest, entryMode: "window", releases: [], windowFrom: T, windowUntil: T + 11 * DAY_MS, scoreDays: 7 } as const;
    expect(eventPhase(xmas, T + 18 * DAY_MS - 1)).toBe("running");
    expect(eventPhase(xmas, T + 18 * DAY_MS)).toBe("ended");
  });
  it("draft and cancelled win over the clock", () => {
    expect(eventPhase({ ...contest, state: "draft" }, T)).toBe("draft");
    expect(eventPhase({ ...contest, state: "cancelled" }, T)).toBe("cancelled");
  });
  it("settled counts as ended", () => expect(eventPhase({ ...contest, state: "settled" }, T)).toBe("ended"));
});
