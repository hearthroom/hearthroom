import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/lib/api";
import { createBoardStream } from "../src/lib/board-stream";
import type { CardPage, CommunityCard } from "../src/lib/types";

const card = (id: string) => ({ id, name: id }) as CommunityCard;
const page = (ids: string[], offset = 0, hasNext = false, nextCursor?: string): CardPage => ({
  items: ids.map(card), total: null, offset, limit: 2, hasNext, nextCursor, sort: "day", adult: false,
});
const invalidCursor = () => new ApiError(400, "Localized message", "invalid_cursor");

afterEach(() => vi.restoreAllMocks());

describe("continuous board stream", () => {
  it("finishes every day page before hot; preserves filters and deduplicates both segments", async () => {
    const read = vi.fn().mockResolvedValueOnce(page(["a", "b"], 0, true, "day2"))
      .mockResolvedValueOnce(page(["b", "c"], 2))
      .mockResolvedValueOnce(page(["a", "b"], 0, true, "hot2"))
      .mockResolvedValueOnce(page(["c", "d"], 2));
    const stream = createBoardStream(read);
    stream.reset({ sort: "day", zone: "en", lang: "en", tag: ["story"], rating: "PG12" });
    await stream.next();
    expect(stream.state.first?.items.map(c => c.id)).toEqual(["a", "b"]);
    expect(stream.state.dayEnded).toBe(false);
    await stream.next();
    expect(read.mock.calls.map(([q]) => q.sort)).toEqual(["day", "day", "hot", "hot"]);
    expect(read.mock.calls[1][0]).toMatchObject({ cursor: "day2", offset: 2, rating: "PG12", tag: ["story"] });
    expect(read.mock.calls[2][0]).toMatchObject({ sort: "hot", offset: 0, zone: "en", lang: "en", rating: "PG12", tag: ["story"] });
    expect(read.mock.calls[2][0].cursor).toBeUndefined();
    expect(stream.state.first?.items.map(c => c.id)).toEqual(["a", "b", "c"]);
    expect(stream.state.hot?.items.map(c => c.id)).toEqual(["d"]);
    expect(stream.state.done).toBe(true);
  });

  it("loads every default ranking segment in order with independent cursors and cross-segment deduplication", async () => {
    const read = vi.fn().mockResolvedValueOnce(page(["a", "b"], 0, true, "day2"))
      .mockResolvedValueOnce(page(["c"], 2))
      .mockResolvedValueOnce(page(["a", "d"], 0, true, "week2"))
      .mockResolvedValueOnce(page(["d", "e"], 2))
      .mockResolvedValueOnce(page(["b", "f"]))
      .mockResolvedValueOnce(page(["g"]));
    const stream = createBoardStream(read);
    stream.reset({ sort: "day", zone: "en", tag: ["story"], rating: "PG12" }, true);
    for (let i = 0; i < 5 && !stream.state.done; i++) await stream.next();
    expect(read.mock.calls.map(([q]) => q.sort)).toEqual(["day", "day", "week", "week", "month", "hot"]);
    expect(read.mock.calls[2][0]).toMatchObject({ offset: 0, cursor: undefined, zone: "en", tag: ["story"], rating: "PG12" });
    expect(read.mock.calls[3][0]).toMatchObject({ offset: 2, cursor: "week2" });
    expect(read.mock.calls[4][0]).toMatchObject({ offset: 0, cursor: undefined });
    expect(stream.state.first?.items.map(c => c.id)).toEqual(["a", "b", "c"]);
    expect(stream.state.week?.items.map(c => c.id)).toEqual(["d", "e"]);
    expect(stream.state.month?.items.map(c => c.id)).toEqual(["f"]);
    expect(stream.state.hot?.items.map(c => c.id)).toEqual(["g"]);
    expect(stream.state.done).toBe(true);
  });

  // 遊戲專區常見：日榜是空的。後面幾榜的第一頁要一起發，不能一段等一段（12/17 owner：一個一個出來挺慢）
  it("asks for the remaining first pages together once a default segment comes back empty", async () => {
    const pending = new Map<string, (p: CardPage) => void>();
    const read = vi.fn((q: { sort?: string; offset?: number }) => new Promise<CardPage>(resolve => pending.set(`${q.sort}@${q.offset}`, resolve)));
    const stream = createBoardStream(read);
    stream.reset({ sort: "day", zone: "zh" }, true);
    const loading = stream.next();
    await vi.waitFor(() => expect(pending.has("day@0")).toBe(true));
    pending.get("day@0")!(page([]));
    await vi.waitFor(() => expect([...pending.keys()]).toEqual(["day@0", "week@0", "month@0", "hot@0"]));
    pending.get("hot@0")!(page(["h"]));
    pending.get("month@0")!(page([]));
    pending.get("week@0")!(page([]));
    await loading;
    expect(read).toHaveBeenCalledTimes(4);
    expect(stream.state.hot?.items.map(c => c.id)).toEqual(["h"]);
    expect(stream.state.done).toBe(true);
  });

  it("does not ask ahead while the daily segment has cards", async () => {
    const pending = new Map<string, (p: CardPage) => void>();
    const read = vi.fn((q: { sort?: string; offset?: number }) => new Promise<CardPage>(resolve => pending.set(`${q.sort}@${q.offset}`, resolve)));
    const stream = createBoardStream(read);
    stream.reset({ sort: "day", zone: "zh" }, true);
    void stream.next();
    await vi.waitFor(() => expect(pending.has("day@0")).toBe(true));
    pending.get("day@0")!(page(["a"]));
    await vi.waitFor(() => expect(pending.has("week@0")).toBe(true));
    await new Promise(r => setTimeout(r, 0));
    expect([...pending.keys()]).toEqual(["day@0", "week@0"]);
  });

  it("drops a first page asked ahead for an older query", async () => {
    let releaseWeek!: (p: CardPage) => void;
    const read = vi.fn((q: { sort?: string; zone?: string }) => q.zone === "zh" && q.sort === "day" ? Promise.resolve(page([]))
      : q.zone === "zh" && q.sort === "week" ? new Promise<CardPage>(r => { releaseWeek = r; })
      : q.zone === "zh" ? new Promise<CardPage>(() => {})
      : Promise.resolve(page([q.sort === "day" ? "fresh" : "x"])));
    const stream = createBoardStream(read);
    stream.reset({ sort: "day", zone: "zh" }, true);
    void stream.next();
    await vi.waitFor(() => expect(releaseWeek).toBeTypeOf("function"));
    stream.reset({ sort: "day", zone: "en" }, true);
    await stream.next();
    releaseWeek(page(["stale"]));
    await Promise.resolve();
    expect(stream.state.first?.items.map(c => c.id)).toEqual(["fresh"]);
    expect(stream.state.week?.items.map(c => c.id)).toEqual(["x"]);
  });

  it("restores a default week cursor and continues monthly then hot without replaying completed segments", async () => {
    const read = vi.fn().mockResolvedValueOnce(page(["a"]))
      .mockResolvedValueOnce(page(["b"], 0, true, "week2"))
      .mockResolvedValueOnce(page(["c"], 2))
      .mockResolvedValueOnce(page(["d"]))
      .mockResolvedValueOnce(page(["e"]));
    const stream = createBoardStream(read); stream.reset({ sort: "day" }, true); await stream.next();
    const saved = stream.snapshot();
    expect(saved.phase).toBe("week");
    stream.reset({ sort: "hot" }); stream.restore({ sort: "day" }, saved, true);
    await stream.next();
    expect(read.mock.calls.map(([q]) => q.sort)).toEqual(["day", "week", "week", "month", "hot"]);
    expect(read.mock.calls[2][0]).toMatchObject({ offset: 2, cursor: "week2" });
    expect(stream.state.week?.items.map(c => c.id)).toEqual(["b", "c"]);
    expect(stream.state.hot?.items.map(c => c.id)).toEqual(["e"]);
  });

  it("finishes empty and duplicate-only ranking segments without mistaking a duplicate page for the segment end", async () => {
    const read = vi.fn().mockResolvedValueOnce(page(["a"]))
      .mockResolvedValueOnce(page(["a"], 0, true, "next"))
      .mockResolvedValueOnce(page(["a"], 2))
      .mockResolvedValueOnce(page([]))
      .mockResolvedValueOnce(page(["b"]));
    const stream = createBoardStream(read); stream.reset({ sort: "day" }, true); await stream.next();
    expect(read.mock.calls.map(([q]) => q.sort)).toEqual(["day", "week", "week", "month", "hot"]);
    expect(stream.state.week?.items).toEqual([]);
    expect(stream.state.month?.items).toEqual([]);
    expect(stream.state.hot?.items.map(c => c.id)).toEqual(["b"]);
    expect(stream.state.done).toBe(true);
  });

  it("keeps a week with cards and explicit hot or new pure, including an empty hot or new", async () => {
    for (const sort of ["hot", "new"] as const) {
      const read = vi.fn().mockResolvedValue(page([]));
      const stream = createBoardStream(read);
      stream.reset({ sort }); await stream.next();
      expect(read).toHaveBeenCalledTimes(1);
      expect(stream.state.dayEnded).toBe(false);
      expect(stream.state.done).toBe(true);
    }
    const read = vi.fn().mockResolvedValue(page(["w"]));
    const stream = createBoardStream(read);
    stream.reset({ sort: "week" }); await stream.next();
    expect(read).toHaveBeenCalledTimes(1);
    expect(stream.state.done).toBe(true);
  });

  // owner 12/17：手動選的週榜、月榜一張都沒有時不能空著，接最熱
  it.each(["week", "month"] as const)("continues an empty chosen %s board with hot", async sort => {
    const read = vi.fn().mockResolvedValueOnce(page([])).mockResolvedValueOnce(page(["h"]));
    const stream = createBoardStream(read);
    stream.reset({ sort }); await stream.next();
    expect(read.mock.calls.map(([q]) => q.sort)).toEqual([sort, "hot"]);
    expect(stream.state.hot?.items.map(c => c.id)).toEqual(["h"]);
    expect(stream.state.done).toBe(true);
  });

  it("retains cards on append failure and retries the same cursor once, without parallel reads", async () => {
    let resolve!: (p: CardPage) => void;
    const read = vi.fn().mockResolvedValueOnce(page(["a"], 0, true, "next"))
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementationOnce(() => new Promise<CardPage>(r => { resolve = r; }));
    const stream = createBoardStream(read); stream.reset({ sort: "hot" });
    await stream.next(); await stream.next();
    expect(stream.state.error).toBe("offline");
    expect(stream.state.first?.items.map(c => c.id)).toEqual(["a"]);
    const pending = stream.next(); await stream.next();
    expect(read).toHaveBeenCalledTimes(3);
    expect(read.mock.calls[2][0]).toEqual(read.mock.calls[1][0]);
    resolve(page(["b"], 2)); await pending;
    expect(stream.state.first?.items.map(c => c.id)).toEqual(["a", "b"]);
  });

  it("reports a nonadvancing cursor as a retryable error instead of calling forever", async () => {
    const read = vi.fn().mockResolvedValueOnce(page(["a"], 0, true, "same"))
      .mockResolvedValueOnce(page(["a"], 2, true, "same"));
    const stream = createBoardStream(read); stream.reset({ sort: "hot" });
    await stream.next(); await stream.next();
    expect(read).toHaveBeenCalledTimes(2);
    expect(stream.state.error).toBeTruthy();
    expect(stream.state.done).toBe(false);
    expect(stream.state.first?.items.map(c => c.id)).toEqual(["a"]);
  });

  it("automatically rebuilds an expired week cursor without replaying day or duplicating cards", async () => {
    const read = vi.fn().mockResolvedValueOnce(page(["a"]))
      .mockResolvedValueOnce(page(["b", "c"], 0, true, "expired"))
      .mockRejectedValueOnce(invalidCursor())
      .mockResolvedValueOnce(page(["b", "c"], 0, true, "fresh"))
      .mockResolvedValueOnce(page(["c", "d"], 2, true, "week3"));
    const stream = createBoardStream(read);
    stream.reset({ sort: "day", zone: "en", tag: ["story"], rating: "PG12" }, true);
    await stream.next();
    await stream.next();
    expect(read.mock.calls.map(([q]) => [q.sort, q.offset, q.cursor])).toEqual([
      ["day", 0, undefined], ["week", 0, undefined], ["week", 2, "expired"],
      ["week", 0, undefined], ["week", 2, "fresh"],
    ]);
    expect(read.mock.calls[3][0]).toMatchObject({ zone: "en", tag: ["story"], rating: "PG12" });
    expect(stream.state.first?.items.map(c => c.id)).toEqual(["a"]);
    expect(stream.state.week?.items.map(c => c.id)).toEqual(["b", "c", "d"]);
    expect(stream.state.error).toBe("");
  });

  it("lets the user retry the replay when its first page fails", async () => {
    const read = vi.fn().mockResolvedValueOnce(page(["a", "b"], 0, true, "expired"))
      .mockRejectedValueOnce(invalidCursor())
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(page(["a", "b"], 0, true, "fresh"))
      .mockResolvedValueOnce(page(["c"], 2));
    const stream = createBoardStream(read);
    stream.reset({ sort: "hot" });
    await stream.next();
    await stream.next();
    expect(stream.state.error).toBe("offline");
    expect(stream.state.first?.items.map(c => c.id)).toEqual(["a", "b"]);
    await stream.next();
    expect(read.mock.calls.map(([q]) => [q.offset, q.cursor])).toEqual([
      [0, undefined], [2, "expired"], [0, undefined], [0, undefined], [2, "fresh"],
    ]);
    expect(stream.state.error).toBe("");
    expect(stream.state.first?.items.map(c => c.id)).toEqual(["a", "b", "c"]);
  });

  it("checks cursor age on foreground return, preserves it across restore and shares the in-flight refresh", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(100);
    const read = vi.fn().mockResolvedValueOnce(page(["a", "b"], 0, true, "old"))
      .mockResolvedValueOnce(page(["a", "b"], 0, true, "fresh"))
      .mockResolvedValueOnce(page(["c"], 2));
    let active = true;
    const stream = createBoardStream(read, () => active);
    stream.reset({ sort: "hot" });
    await stream.next();
    const saved = stream.snapshot();
    now.mockReturnValue(100 + 54 * 60_000);
    stream.restore({ sort: "hot" }, saved);
    await stream.refreshIfStale();
    now.mockReturnValue(100 + 55 * 60_000);
    active = false;
    await stream.refreshIfStale();
    expect(read).toHaveBeenCalledTimes(1);

    active = true;
    await Promise.all([stream.refreshIfStale(), stream.refreshIfStale(), stream.next()]);
    expect(read.mock.calls.map(([q]) => [q.offset, q.cursor])).toEqual([[0, undefined], [0, undefined]]);
    expect(stream.state.first?.items.map(c => c.id)).toEqual(["a", "b"]);
    expect(stream.state.error).toBe("");
    await stream.next();
    expect(read.mock.calls.at(-1)?.[0].cursor).toBe("fresh");
    expect(stream.state.first?.items.map(c => c.id)).toEqual(["a", "b", "c"]);
  });

  it("ignores a previous viewer response after reset", async () => {
    let resolve!: (p: CardPage) => void;
    const read = vi.fn().mockImplementationOnce(() => new Promise<CardPage>(r => { resolve = r; }))
      .mockResolvedValueOnce(page(["safe"]));
    const stream = createBoardStream(read); stream.reset({ sort: "hot" });
    const stale = stream.next(); stream.reset({ sort: "new" }); await stream.next();
    resolve(page(["private"])); await stale;
    expect(stream.state.first?.items.map(c => c.id)).toEqual(["safe"]);
    expect(stream.state.loading).toBe(false);
  });

  it("restores loaded segments and cursors without reordering or refetching them", async () => {
    const read = vi.fn().mockResolvedValueOnce(page(["a"]))
      .mockResolvedValueOnce(page(["a", "b"], 0, true, "next"))
      .mockResolvedValueOnce(page(["b", "c"], 2));
    const stream = createBoardStream(read); stream.reset({ sort: "day" }); await stream.next();
    const saved = stream.snapshot(); stream.reset({ sort: "week" });
    stream.restore({ sort: "day" }, saved);
    expect(read).toHaveBeenCalledTimes(2);
    await stream.next();
    expect(read.mock.calls[2][0]).toMatchObject({ sort: "hot", cursor: "next", offset: 2 });
    expect(stream.state.hot?.items.map(c => c.id)).toEqual(["b", "c"]);
  });

  it("pauses duplicate-only continuation while the document is inactive", async () => {
    let active = true;
    const read = vi.fn().mockResolvedValueOnce(page(["a"]))
      .mockImplementationOnce(async () => { active = false; return page(["a"], 0, true, "hot2"); })
      .mockResolvedValueOnce(page(["b"], 2));
    const stream = createBoardStream(read, () => active); stream.reset({ sort: "day" });
    await stream.next(); expect(read).toHaveBeenCalledTimes(2);
    active = true; await stream.next();
    expect(stream.state.hot?.items.map(c => c.id)).toEqual(["b"]);
  });
});
