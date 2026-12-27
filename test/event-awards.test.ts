import { describe, expect, it } from "vitest";
import { XMAS_2026 } from "../shared/xmas-2026";
import { awardDigest, buildAwardList, MAX_PAYOUT, splitPayout, type AwardCandidate } from "../src/event-awards";
import { classifyPayout } from "../src/event-award-payments";
import { RANK_DURATION } from "../src/rank-settlement";

// 名單的純函式：名次、遞補、金額、拆筆與摘要。
const E = "xmas-2026", PICK = XMAS_2026.pick;
const c = (id: number, heat: number, over: Partial<AwardCandidate> = {}): AwardCandidate => ({ id, heat, talkNum: 0, registeredAt: 1, accountNo: id * 10, ...over });
const list = (cards: AwardCandidate[], excluded: number[] = [], eligible = cards.map((x) => x.id)) => buildAwardList(E, cards, new Set(excluded), new Set(eligible), PICK);
const twelve = Array.from({ length: 12 }, (_, i) => c(i + 1, 1000 - i));

it("keeps the heat window inside the week board cache and settles after the last entrant finishes", () => {
  expect(PICK.heatDays * 86_400_000).toBe(RANK_DURATION.week);
  expect(Date.parse(PICK.settle)).toBeGreaterThanOrEqual(Date.parse(PICK.publish.end) + RANK_DURATION.week);
});

describe("standings", () => {
  it("L1 breaks ties by talks, then later publication, then larger card number", () => {
    const rows = list([c(1, 5), c(2, 5, { talkNum: 1 }), c(3, 5, { registeredAt: 2 }), c(4, 5)]);
    expect(rows.map((r) => r.id)).toEqual([2, 3, 4, 1]);
  });

  it("L2 moves the next card up when one is excluded, and restoring it brings back the same list", async () => {
    const before = list(twelve), without = list(twelve, [2]);
    expect(without.find((r) => r.id === 3)!.rank).toBe(2);
    expect(without.find((r) => r.id === 11)!.rank).toBe(10);
    expect(without.some((r) => r.id === 2)).toBe(false);
    expect(await awardDigest(without)).not.toBe(await awardDigest(before));
    expect(await awardDigest(list(twelve, []))).toBe(await awardDigest(before));
  });

  it("L3 gives a card without heat the entry reward only, and an ineligible card nothing", () => {
    const rows = list([c(1, 0), c(2, 9), c(3, 0, { unscored: true })], [], [1, 3]);
    expect(rows.map((r) => [r.id, r.rank, r.credits])).toEqual([[1, null, 15_000], [3, null, 15_000]]);
  });

  it("L5 keeps the digest when only heat or talks move without changing a rank", async () => {
    const moved = twelve.map((x) => ({ ...x, heat: x.heat + 7, talkNum: 3 }));
    expect(await awardDigest(list(moved))).toBe(await awardDigest(list(twelve)));
  });
});

describe("amounts", () => {
  it("L6 pays each rank its own amount plus the entry reward, 3,800,000 for the ranks in total", () => {
    const rows = list(twelve);
    expect(rows.map((r) => r.credits - PICK.entryCredits)).toEqual([1_500_000, 750_000, 500_000, ...Array(7).fill(150_000), 0, 0]);
    expect(rows.reduce((n, r) => n + r.credits, 0)).toBe(3_800_000 + 12 * 15_000);
    expect(rows[0]!.parts).toEqual([
      { key: "pick-xmas-2026-1-1", prize: "rank", part: 1, parts: 2, amount: 750_000 },
      { key: "pick-xmas-2026-1-2", prize: "rank", part: 2, parts: 2, amount: 750_000 },
      { key: "entry-xmas-2026-1", prize: "entry", part: 1, parts: 1, amount: 15_000 },
    ]);
    expect(rows[1]!.parts[0]!.key).toBe("pick-xmas-2026-2");
    const parts = rows.flatMap((r) => r.parts);
    expect(new Set(parts.map((p) => p.key)).size).toBe(parts.length);
    // 上游的付款編號只收這些字元，最長 128。
    expect(parts.every((p) => /^[A-Za-z0-9_-]{1,128}$/.test(p.key) && p.amount <= MAX_PAYOUT)).toBe(true);
  });

  it("L4 splits evenly above the ceiling and refuses an amount that cannot add up", () => {
    expect(splitPayout(1_000_000)).toEqual([1_000_000]);
    expect(splitPayout(1_500_000)).toEqual([750_000, 750_000]);
    expect(() => splitPayout(1_000_001)).toThrow("event_award_split_invalid");
    expect(() => splitPayout(0)).toThrow("event_award_split_invalid");
    expect(() => buildAwardList(E, [c(1, 1)], new Set(), new Set([1]), { rankCredits: [2_000_002], entryCredits: 1 })).toThrow("event_award_split_invalid");
  });
});

describe("payout answers", () => {
  const row = { id: "entry-xmas-2026-1", account_no: 7, amount: 15_000 };
  const ok = { key: row.id, accountNo: 7, amount: 15_000, poolKey: "default", usageScope: "agent_only", expiresAt: null };
  it("accepts only a receipt with the promised terms", () => {
    expect(classifyPayout(row, 200, ok)).toEqual({ status: "paid" });
    for (const wrong of [{ usageScope: "all" }, { expiresAt: "2027-02-01T00:00:00Z" }, { amount: 1 }, { accountNo: 8 }, { key: "x" }, { poolKey: "leaderboard" }, { usageScope: undefined }])
      expect(classifyPayout(row, 200, { ...ok, ...wrong })).toMatchObject({ status: "manual", reason: "terms_mismatch", next: "stop" });
  });
  it.each([
    [409, "pool_usage_mismatch", "pending", "usage_mismatch", "stop"],
    [409, "payout_over_limit", "pending", "over_limit", "go"],
    [409, "pool_disabled", "pending", "pool_disabled", "stop"],
    [409, "pool_not_configured", "pending", "pool_not_configured", "stop"],
    [409, "pool_insufficient", "pending", "pool_insufficient", "stop"],
    [409, "idempotency_conflict", "manual", "key_conflict", "go"],
    [404, "account_not_found", "manual", "account_not_found", "go"],
    [401, "unauthorized", "pending", "unauthorized", "stop"],
    [403, "forbidden", "pending", "unauthorized", "stop"],
    [400, "invalid_request", "manual", "rejected", "stop"],
    [409, "something_new", "manual", "rejected", "stop"],
    [503, "temporarily_unavailable", "pending", "unavailable", "go"],
    [429, "rate_limited", "pending", "unavailable", "go"],
  ])("%i %s → %s", (status, error, state, reason, next) => {
    expect(classifyPayout(row, status, { error })).toMatchObject({ status: state, reason, next });
  });
  it("treats an unreadable success as unknown", () => expect(classifyPayout(row, 200, null)).toMatchObject({ status: "pending", reason: "unavailable" }));
});
