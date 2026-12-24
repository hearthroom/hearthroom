import { afterEach, describe, expect, it, vi } from "vitest";
import { sandboxOptions } from "../src/lib/stage-host";

const site = (...answers: Array<{ status?: number; body: unknown }>) => {
  const calls: Array<{ url: string; method: string; body: unknown; keepalive: boolean }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url: String(url).replace(/^.*\/me\/cards/, ""), method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : null, keepalive: !!init.keepalive });
    const { status = 200, body } = answers.shift()!;
    return new Response(JSON.stringify(body), { status });
  }));
  const saves = sandboxOptions("hearthroom.club", { accessToken: async () => "t" }, "arkolink");
  return { calls, options: saves, versions: (saves.saves as { versions?: any }).versions };
};
afterEach(() => vi.unstubAllGlobals());
const latest = { saves: { a: 1 }, versions: { a: "v1" } };

describe("附版本的存檔", () => {
  it("開卡讀一次：網站給版本就一起交出去，沒給就是 null", async () => {
    const on = site({ body: latest });
    await on.options.prefetch("r1");
    expect(await on.versions.open("r1")).toEqual(latest);
    expect(on.calls).toEqual([{ url: "/r1/saves", method: "GET", body: null, keepalive: false }]);
    const off = site({ body: { saves: { a: 1 } } }, { body: latest });
    expect(await off.versions.open("r1")).toEqual({ saves: { a: 1 }, versions: null });
    expect(await off.options.saves.load("r1")).toEqual({ a: 1 });
  });

  it("結果不明時重讀，走一定最新的那條", async () => {
    const s = site({ body: latest });
    expect(await s.versions.fresh("r1")).toEqual(latest);
    expect(s.calls[0].url).toBe("/r1/saves?fresh=1");
    await expect(site({ body: { saves: {} } }).versions.fresh("r1")).rejects.toThrow();
  });

  it("附條件寫入與刪除；存成、被改過、滿了都帶回整份存檔", async () => {
    const s = site({ body: { ok: true, ...latest } }, { status: 409, body: { error: "outdated", ...latest } }, { status: 400, body: { error: "saves_full", ...latest } }, { body: { ok: true, saves: {}, versions: {} } });
    const change = { value: { hp: 1 }, rev: "r".repeat(20) };
    expect(await s.versions.write("r1", "a", change, ["v0"], { keepalive: true })).toEqual({ result: "ok", ...latest });
    expect(await s.versions.write("r1", "a", change, ["v0", "v1"])).toEqual({ result: "outdated", ...latest });
    expect(await s.versions.write("r1", "a", change, [null])).toEqual({ result: "full", ...latest });
    expect(await s.versions.write("r1", "a", { remove: true }, ["v1"])).toEqual({ result: "ok", saves: {}, versions: {} });
    expect(s.calls).toEqual([
      { url: "/r1/saves/a/checked", method: "POST", body: { ...change, ifVersion: "v0" }, keepalive: true },
      { url: "/r1/saves/a/checked", method: "POST", body: { ...change, ifVersion: ["v0", "v1"] }, keepalive: false },
      { url: "/r1/saves/a/checked", method: "POST", body: { ...change, ifVersion: null }, keepalive: false },
      { url: "/r1/saves/a/checked", method: "POST", body: { remove: true, ifVersion: "v1" }, keepalive: false },
    ]);
  });

  it("其他拒絕照丟，看得到狀態碼與錯誤碼", async () => {
    const s = site({ status: 404, body: { error: "not_found" } }, { status: 429, body: { error: "rate_limited" } }, { status: 400, body: { error: "value_too_large" } });
    const write = () => s.versions.write("r1", "a", { value: 1, rev: "r".repeat(20) }, [null]);
    await expect(write()).rejects.toMatchObject({ status: 404 });
    await expect(write()).rejects.toMatchObject({ status: 429, code: "rate_limited" });
    await expect(write()).rejects.toMatchObject({ status: 400, code: "value_too_large" });
  });

  it("遊客與審核沒有這項能力", () => {
    for (const [guest, review] of [[true, false], [false, true]]) expect("versions" in sandboxOptions("hearthroom.club", { accessToken: async () => "t" }, "arkolink", guest, review).saves).toBe(false);
  });
});
