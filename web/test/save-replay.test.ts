/** 離頁沒送完的存檔：頁面怎麼記、什麼時候送（docs：D-20261223-34）。伺服器的判斷在 test/save-replay.test.ts。 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearExpiredSaves, clearUnsentSaves, createSaveReplay, type Locks, type Replayed, type ReplayItem } from "../src/lib/save-replay";

const base = { owner: "aaaaaaaaaaaaaaaa", card: "card:7" };
class Disk {
  map = new Map<string, string>(); full = false;
  get length() { return this.map.size; }
  key(i: number) { return [...this.map.keys()][i] ?? null; }
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { if (this.full) throw new DOMException("full", "QuotaExceededError"); this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
  items = () => [...this.map.values()].map((v) => JSON.parse(v).items as ReplayItem[]);
}
/** 瀏覽器的鎖：同名的排隊；close 是分頁不見了，它的鎖全部放開。 */
function browserLocks() {
  const tails = new Map<string, Promise<unknown>>(), busy = new Set<string>();
  return () => {
    let close = () => {};
    const closed = new Promise<void>((done) => { close = done; });
    const request = ((name: string, a: unknown, b?: unknown) => {
      const options = (b ? a : {}) as { signal?: AbortSignal; ifAvailable?: boolean }, work = (b ?? a) as (lock?: unknown) => Promise<unknown>;
      if (options.ifAvailable && busy.has(name)) return work(null);
      const before = tails.get(name) ?? Promise.resolve();
      let given = false;
      const aborted = new Promise<never>((_, no) => options.signal?.addEventListener("abort", () => { if (!given) no(new DOMException("aborted", "AbortError")); }));
      const mine = before.then(() => { if (options.signal?.aborted) return; given = true; busy.add(name); return Promise.race([work({}), closed]).finally(() => busy.delete(name)); });
      tails.set(name, mine.catch(() => {}));
      return Promise.race([mine, aborted]);
    }) as unknown as Locks["request"];
    return { request, close };
  };
}
function browser() {
  const disk = new Disk(), locks = browserLocks();
  return {
    disk,
    tab(send: (items: ReplayItem[], keepalive: boolean) => Promise<Replayed> = async () => { throw new Error("offline"); }, o: { reread?: () => Promise<any>; locks?: null; later?: (work: () => void) => void } = {}) {
      const mine = locks(), dropped = vi.fn(), sent: { items: ReplayItem[]; keepalive: boolean }[] = [], owners: string[] = [], signals: AbortSignal[] = [];
      const replay = createSaveReplay({
        storage: disk, locks: o.locks === null ? null : mine, dropped, later: o.later ?? ((work) => work()),
        send: (_role, { owner, items }, how) => { sent.push({ items, keepalive: "keepalive" in how }); owners.push(owner); if ("signal" in how) signals.push(how.signal); return send(items, "keepalive" in how); },
        reread: o.reread ?? (async () => { throw new Error("offline"); }),
      });
      const open = (versions: Record<string, string> = {}, saves: Record<string, unknown> = {}, who = base) => replay.opened("r1", { saves, versions: null, replay: { ...who, versions } });
      return { replay, open, dropped, sent, owners, signals, close: mine.close };
    },
  };
}
const stored = (saves: Record<string, unknown>, versions: Record<string, string>): Replayed => ({ result: "stored", saves, versions });
const lost = new TypeError("Failed to fetch"), refused = Object.assign(new Error("saves_full"), { status: 400 });
afterEach(() => { vi.useRealTimers(); });

describe("記", () => {
  it("送出前先記，有結果就清掉；每一格只留最後一筆，更早的自己的版本都認得", async () => {
    const b = browser(), t = b.tab();
    await t.open({ a: "v0" });
    const one = t.replay.write("r1", "a", { value: 1 })!;
    expect(b.disk.items()).toEqual([[{ key: "a", accept: ["v0"], value: 1, rev: one.rev }]]);
    const two = t.replay.write("r1", "a", { value: 2 })!;
    const gone = t.replay.write("r1", "new", { remove: true })!;
    expect(gone.rev).toBeUndefined();
    expect(b.disk.items()).toEqual([[{ key: "a", accept: ["v0", one.rev], value: 2, rev: two.rev }, { key: "new", accept: [null], remove: true }]]);
    // 後送的先有結果：前一筆晚到會蓋回去，所以還留著，而且留的是內容，不是刪除
    two.done(); gone.done();
    expect(b.disk.items()).toEqual([[{ key: "a", accept: ["v0", one.rev], value: 2, rev: two.rev }]]);
    one.done();
    expect(b.disk.map.size).toBe(0);
  });

  it("下一筆接在寫成的那一版後面；不知道寫了沒的兩種都認，明白拒絕的不算", async () => {
    const b = browser(), t = b.tab();
    await t.open({ a: "v0" });
    const accept = () => { const w = t.replay.write("r1", "a", { value: 0 })!; const out = b.disk.items()[0][0].accept; return { w, out }; };
    const one = t.replay.write("r1", "a", { value: 1 })!; one.done(refused);
    let next = accept(); expect(next.out).toEqual(["v0"]);
    next.w.done(lost);
    const unsure = next.w.rev; next = accept(); expect(next.out).toEqual(["v0", unsure]);
    next.w.done();
    const sure = next.w.rev; next = accept(); expect(next.out).toEqual([sure]);
  });

  it("告訴卡片失敗的那一筆不補：退回還沒有結果的前一筆，也不認它之後的版本", async () => {
    const b = browser(), t = b.tab();
    await t.open({ a: "v0" });
    const one = t.replay.write("r1", "a", { value: 1 })!, two = t.replay.write("r1", "a", { value: 2 })!;
    two.done(lost);
    expect(b.disk.items()).toEqual([[{ key: "a", accept: ["v0"], value: 1, rev: one.rev }]]);
  });

  it("離開頁面時請求先被中斷、失敗比離頁通知早到：紀錄還在，離開的當下照樣送", async () => {
    const waiting: (() => void)[] = [];
    const b = browser(), t = b.tab(async () => stored({}, {}), { later: (work) => waiting.push(work) });
    await t.open({ a: "v0" });
    const one = t.replay.write("r1", "a", { value: 1 })!;
    one.done(lost);
    t.replay.leave();
    expect(t.sent).toEqual([{ items: [{ key: "a", accept: ["v0"], value: 1, rev: one.rev }], keepalive: true }]);
    expect(b.disk.map.size).toBe(1);
    // 頁面其實沒有走：過一會兒就算有結果，不再留著
    waiting.forEach((work) => work());
    expect(b.disk.map.size).toBe(0);
    t.replay.write("r1", "a", { value: 2 });
    expect(b.disk.items()[0][0].accept).toEqual(["v0", one.rev]);
  });

  it("網站有答覆的失敗當場算數", async () => {
    const b = browser(), t = b.tab(undefined, { later: () => {} });
    await t.open({ a: "v0" });
    t.replay.write("r1", "a", { value: 1 })!.done(refused);
    t.replay.write("r1", "b", { value: 1 })!.done(Object.assign(new Error("down"), { status: 503 }));
    expect(b.disk.map.size).toBe(0);
  });

  it("空格只有自己刪的才認得：寫成過之後不再認空格", async () => {
    const b = browser(), t = b.tab();
    await t.open();
    t.replay.write("r1", "a", { value: 1 })!.done();
    t.replay.write("r1", "a", { value: 2 });
    expect(b.disk.items()[0][0].accept).not.toContain(null);
  });

  it("卡片自己附了版本：同一格之前記的作廢，晚到的結果不會把它叫回來", async () => {
    const b = browser(), t = b.tab();
    await t.open({ a: "v0" });
    const one = t.replay.write("r1", "a", { value: 1 })!, other = t.replay.write("r1", "b", { value: 1 })!;
    t.replay.versioned("r1", "a");
    expect(b.disk.items()).toEqual([[{ key: "b", accept: [null], value: 1, rev: other.rev }]]);
    t.replay.versioned("r1", "a", "v9");
    one.done();
    t.replay.write("r1", "a", { value: 3 });
    expect(b.disk.items()[0].find((i) => i.key === "a")!.accept).toEqual(["v9"]);
  });

  it("瀏覽器放不下：整份不記，不留較舊的", async () => {
    const b = browser(), t = b.tab();
    await t.open();
    t.replay.write("r1", "a", { value: 1 });
    b.disk.full = true;
    t.replay.write("r1", "a", { value: 2 });
    expect(b.disk.map.size).toBe(0);
  });

  it("網站沒有附（開關關著）或瀏覽器沒有鎖：不記、不補，照以前的寫法", async () => {
    const b = browser(), off = b.tab(), old = b.tab(undefined, { locks: null });
    const read = { saves: { a: 1 }, versions: null };
    expect(await off.replay.opened("r1", read)).toEqual(read);
    expect(await old.open()).toEqual({ saves: {}, versions: null });
    for (const t of [off, old]) expect(t.replay.write("r1", "a", { value: 1 })).toBeNull();
    expect(b.disk.map.size).toBe(0);
  });
});

describe("補", () => {
  const left = async (b: ReturnType<typeof browser>, value: unknown = 1) => {
    const t = b.tab();
    await t.open({ a: "v0" });
    const { rev } = t.replay.write("r1", "a", { value })!;
    return { ...t, rev };
  };

  it("重開：交給卡片的是補完的存檔，版本不交出去；下一筆接在補完的版本後面", async () => {
    const b = browser(), gone = await left(b);
    gone.close();
    const t = b.tab(async () => stored({ a: 1 }, { a: gone.rev! }));
    expect(await t.open({ a: "v0" }, { a: 0 })).toEqual({ saves: { a: 1 }, versions: null });
    expect(t.sent).toEqual([{ items: [{ key: "a", accept: ["v0"], value: 1, rev: gone.rev }], keepalive: false }]);
    expect(b.disk.map.size).toBe(0);
    t.replay.write("r1", "a", { value: 2 });
    expect(b.disk.items()[0][0].accept).toEqual([gone.rev]);
  });

  it("那一頁還開著：不碰它的紀錄，也不會等很久", async () => {
    const b = browser(); await left(b);
    const t = b.tab(async () => stored({}, {}));
    const at = Date.now();
    expect(await t.open({ a: "v0" }, { a: 0 })).toEqual({ saves: { a: 0 }, versions: null });
    expect(Date.now() - at).toBeLessThan(2_000);
    expect([t.sent.length, b.disk.map.size]).toEqual([0, 1]);
  });

  it("重新整理時上一頁的鎖晚一點才放開：等得到", async () => {
    const b = browser(), gone = await left(b);
    setTimeout(gone.close, 300);
    const t = b.tab(async () => stored({ a: 1 }, { a: gone.rev! }));
    expect((await t.open({ a: "v0" })).saves).toEqual({ a: 1 });
  });

  it("兩個分頁同時打開：只補一次，兩邊拿到的都是補完的", async () => {
    const b = browser(), gone = await left(b);
    gone.close();
    const after = { saves: { a: 1 }, versions: { a: gone.rev! } };
    const make = () => b.tab(async () => stored(after.saves, after.versions), { reread: async () => after });
    const tabs = [make(), make()];
    const read = await Promise.all(tabs.map((t) => t.open({ a: "v0" }, { a: 0 })));
    expect(read.map((r) => r.saves)).toEqual([{ a: 1 }, { a: 1 }]);
    expect(tabs[0].sent.length + tabs[1].sent.length).toBe(1);
  });

  it("別處存過、放不下：丟掉紀錄，以網站的為準", async () => {
    for (const result of ["outdated", "full"] as const) {
      const b = browser(); (await left(b)).close();
      const t = b.tab(async () => ({ result, saves: { a: "theirs" }, versions: { a: "v5" } }));
      expect((await t.open({ a: "v0" }, { a: 0 })).saves).toEqual({ a: "theirs" });
      expect([b.disk.map.size, t.dropped.mock.calls.length]).toEqual([0, 0]);
    }
  });

  it("一直補不成：卡片照樣打得開，第三次丟掉並記一筆", async () => {
    const b = browser(); (await left(b)).close();
    for (const [kept, dropped] of [[1, 0], [1, 0], [0, 1], [0, 0]]) {
      const t = b.tab();
      expect((await t.open({ a: "v0" }, { a: 0 })).saves).toEqual({ a: 0 });
      expect([b.disk.map.size, t.dropped.mock.calls.length]).toEqual([kept, dropped]);
      t.close();
    }
  });

  it("補送沒有回應：最多等六秒；其實寫成了就用重讀到的", async () => {
    const b = browser(), gone = await left(b);
    gone.close();
    vi.useFakeTimers();
    const t = b.tab(() => new Promise(() => {}), { reread: async () => ({ saves: { a: 1 }, versions: { a: gone.rev } }) });
    const opening = t.open({ a: "v0" }, { a: 0 });
    await vi.advanceTimersByTimeAsync(6_100);
    expect((await opening).saves).toEqual({ a: 1 });
    // 時間到就中斷，不讓它在卡片打開之後才寫成
    expect(t.signals[0].aborted).toBe(true);
  });

  it("補送和重讀都沒有回應：一共最多九秒", async () => {
    const b = browser(); (await left(b)).close();
    vi.useFakeTimers();
    const t = b.tab(() => new Promise(() => {}), { reread: () => new Promise(() => {}) });
    const opening = t.open({ a: "v0" }, { a: 0 });
    await vi.advanceTimersByTimeAsync(9_100);
    expect((await opening).saves).toEqual({ a: 0 });
  });

  it("紀錄跟著帳號送；網站說登入的人換過了就丟掉，不再試", async () => {
    const b = browser(); (await left(b)).close();
    const t = b.tab(async () => { throw Object.assign(new Error("account_changed"), { status: 409 }); });
    expect((await t.open({ a: "v0" }, { a: 0 })).saves).toEqual({ a: 0 });
    expect([t.owners, b.disk.map.size, t.dropped.mock.calls.length]).toEqual([[base.owner], 0, 0]);
  });

  it("打開網站任何一頁：清掉過期和壞掉的，沒過期的留著", async () => {
    const b = browser(); (await left(b)).close();
    const [fresh] = [...b.disk.map.keys()];
    b.disk.map.set(fresh + "old", JSON.stringify({ ...JSON.parse(b.disk.map.get(fresh)!), at: Date.now() - 8 * 86_400_000 }));
    b.disk.map.set(fresh + "bad", "{");
    b.disk.map.set("unrelated", "1");
    clearExpiredSaves(b.disk);
    expect([...b.disk.map.keys()]).toEqual([fresh, "unrelated"]);
  });

  it("換帳號、超過七天、壞掉的紀錄都清掉；同一位玩家別張卡的留著", async () => {
    const b = browser(); (await left(b)).close();
    const other = b.tab(); await other.open({}, {}, { ...base, card: "card:8" });
    other.replay.write("r1", "z", { value: 1 }); other.close();
    const [mine, theirs] = [...b.disk.map.keys()];
    b.disk.map.set(theirs + "x", "{");
    b.disk.map.set(mine, JSON.stringify({ ...JSON.parse(b.disk.map.get(mine)!), at: Date.now() - 8 * 86_400_000 }));
    b.disk.map.set("unrelated", "1");
    const t = b.tab(async () => stored({}, {}));
    await t.open();
    expect([t.sent.length, [...b.disk.map.keys()]]).toEqual([0, [theirs, "unrelated"]]);
    await b.tab().open({}, {}, { ...base, owner: "bbbbbbbbbbbbbbbb" });
    expect([...b.disk.map.keys()]).toEqual(["unrelated"]);
  });

  it("登出：全部清掉，別的東西不動", async () => {
    const b = browser(); await left(b);
    b.disk.map.set("unrelated", "1");
    clearUnsentSaves(b.disk);
    expect([...b.disk.map.keys()]).toEqual(["unrelated"]);
  });
});

describe("留下不只一份、或補不成之後又往下玩", () => {
  /** 會核對版本的假網站；down 時補送送不到，重讀照常。 */
  const site = () => {
    const at: Record<string, { v: unknown; r: string }> = {};
    const all = (f: "v" | "r") => Object.fromEntries(Object.entries(at).map(([k, c]) => [k, c[f]]));
    const s = {
      down: false, put(key: string, v: unknown, r: string) { at[key] = { v, r }; },
      saves: () => all("v"), versions: () => all("r") as Record<string, string>,
      send: async (items: ReplayItem[]): Promise<Replayed> => {
        if (s.down) throw new Error("offline");
        const ok = items.every((i) => i.accept.includes(at[i.key]?.r ?? null) || at[i.key]?.r === (i as { rev?: string }).rev);
        if (ok) for (const i of items) if ("rev" in i) s.put(i.key, i.value, i.rev); else delete at[i.key];
        return { result: ok ? "stored" : "outdated", saves: s.saves(), versions: s.versions() };
      },
    };
    return s;
  };
  const start = () => {
    const b = browser(), net = site();
    let clock = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => ++clock);
    const page = async () => { const t = b.tab(net.send, { reread: async () => ({ saves: net.saves(), versions: net.versions() }) }); return { ...t, saves: (await t.open(net.versions(), net.saves())).saves }; };
    return { b, net, page };
  };
  afterEach(() => { vi.restoreAllMocks(); });

  it("補不成、又往下玩、又沒送完：補回後來的那一份", async () => {
    const { b, net, page } = start();
    net.put("day", 1, "v0");
    const one = await page(); one.replay.write("r1", "day", { value: 2 }); one.close();
    net.down = true;
    const two = await page(); expect(two.saves).toEqual({ day: 1 }); two.replay.write("r1", "day", { value: 3 }); two.close();
    net.down = false;
    expect((await page()).saves).toEqual({ day: 3 });
    expect(b.disk.map.size).toBe(0);
  });

  it("兩個分頁都沒送完就關：留較晚的那一份", async () => {
    const { net, page } = start();
    net.put("day", 1, "v0");
    const one = await page(), two = await page();
    one.replay.write("r1", "day", { value: "earlier" }); two.replay.write("r1", "day", { value: "later" });
    one.close(); two.close();
    expect((await page()).saves).toEqual({ day: "later" });
  });

  it("補不成之後，玩家從沒補到的進度往下存：之前那幾份作廢，不會再插進來", async () => {
    for (const how of ["plain", "versioned"] as const) {
      const { b, net, page } = start();
      net.put("bag", "old", "v0"); net.put("map", "old", "v1");
      const other = await page(), one = await page();
      other.replay.write("r1", "bag", { value: "other" }); other.close();
      one.replay.write("r1", "bag", { value: "one" }); one.close();
      net.down = true;
      const two = await page();
      expect(b.disk.map.size).toBe(2);
      if (how === "plain") { const w = two.replay.write("r1", "map", { value: "two" })!; net.put("map", "two", w.rev!); w.done(); }
      else { two.replay.versioned("r1", "map"); net.put("map", "two", "v2"); }
      expect([b.disk.map.size, two.dropped.mock.calls.length]).toEqual([0, 2]);
      two.close(); net.down = false;
      expect((await page()).saves).toEqual({ bag: "old", map: "two" });
    }
  });

  it("補送其實寫成了，但答覆和重讀都丟了，玩家又往下玩：留後來的那一份", async () => {
    const { b, net, page } = start();
    net.put("day", 1, "v0");
    const one = await page(); one.replay.write("r1", "day", { value: 2 }); one.close();
    const two = b.tab(async (items) => { await net.send(items); throw new Error("answer lost"); });
    expect((await two.open(net.versions(), net.saves())).saves).toEqual({ day: 1 });
    two.replay.write("r1", "day", { value: 3 }); two.close();
    expect((await page()).saves).toEqual({ day: 3 });
  });

  it("補不成、但沒有往下存：紀錄留著，下次補得回；還開著的那一頁的不丟", async () => {
    const { b, net, page } = start();
    net.put("bag", "old", "v0");
    const open = await page(), one = await page(); one.replay.write("r1", "bag", { value: "one" }); one.close();
    open.replay.write("r1", "map", { value: "still open" });
    net.down = true;
    const two = await page();
    expect(b.disk.map.size).toBe(2);
    two.close(); net.down = false;
    expect((await page()).saves.bag).toBe("one");
    expect(b.disk.map.size).toBe(1);
  });
});

describe("離開的當下", () => {
  it("還沒有結果的整包送一次，紀錄留著；沒有就不送", async () => {
    const b = browser(), t = b.tab(async () => stored({}, {}));
    await t.open({ a: "v0" });
    t.replay.leave();
    expect(t.sent).toEqual([]);
    const { rev } = t.replay.write("r1", "a", { value: 1 })!;
    t.replay.leave();
    expect(t.sent).toEqual([{ items: [{ key: "a", accept: ["v0"], value: 1, rev }], keepalive: true }]);
    expect(b.disk.map.size).toBe(1);
  });

  it("超過瀏覽器允許的大小就不送，留著下次補", async () => {
    const b = browser(), t = b.tab(async () => stored({}, {}));
    await t.open();
    t.replay.write("r1", "a", { value: "存".repeat(21_000) });
    t.replay.leave();
    expect([t.sent.length, b.disk.map.size]).toEqual([0, 1]);
  });
});
