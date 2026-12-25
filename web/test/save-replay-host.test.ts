/** 離頁補送接進網站的那一層：請求長什麼樣、什麼時候送、什麼不能交給卡片。 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sandboxOptions } from "../src/lib/stage-host";
import { clearStageStorage } from "../src/lib/stage-storage";

const PREFIX = "hearthroom.saves.unsent.";
const replay = (versions: Record<string, string>) => ({ replay: { owner: "aaaaaaaaaaaaaaaa", card: "card:7", versions } });
type Answer = { status?: number; body: unknown } | Promise<never> | Error;
let release: (() => void)[] = [];
const leave = () => window.dispatchEvent(new Event("pagehide"));
const kept = () => Object.keys(localStorage).filter((k) => k.startsWith(PREFIX));
const settle = () => new Promise((done) => setTimeout(done, 5));

beforeEach(() => {
  localStorage.clear();
  release = [];
  const held = new Set<string>();
  vi.stubGlobal("navigator", Object.create(navigator, { locks: { value: { request: async (name: string, a: any, b?: any) => {
    if (held.has(name)) throw new DOMException("aborted", "AbortError");
    held.add(name);
    release.push(() => held.delete(name));
    try { return await (b ?? a)(); } finally { held.delete(name); }
  } } } }));
});
afterEach(() => { vi.unstubAllGlobals(); });

function site(answers: Record<string, Answer[]>, who: { guest?: boolean; review?: boolean } = {}) {
  const calls: { call: string; body: any; keepalive: boolean }[] = [];
  vi.stubGlobal("fetch", vi.fn((url: string, init: RequestInit = {}) => {
    const call = `${init.method ?? "GET"} ${String(url).replace(/^.*\/me\/cards/, "")}`;
    calls.push({ call, body: init.body ? JSON.parse(String(init.body)) : null, keepalive: !!init.keepalive });
    const next = answers[call]?.shift();
    if (!next) return Promise.reject(new TypeError(`no answer for ${call}`));
    if (next instanceof Error) return Promise.reject(next);
    if (next instanceof Promise) return next;
    return Promise.resolve(new Response(JSON.stringify(next.body), { status: next.status ?? 200 }));
  }));
  const { saves, prefetch } = sandboxOptions("hearthroom.club", { accessToken: async () => "t" }, "arkolink", !!who.guest, !!who.review);
  return { calls, saves: saves as any, prefetch };
}
const never = () => new Promise<never>(() => {});

it("開關關著：送出去的請求跟以前一樣，什麼都不記，離開也不送", async () => {
  const s = site({ "GET /r1/saves": [{ body: { saves: { a: 1 } } }], "PUT /r1/saves/a": [never()], "DELETE /r1/saves/b": [{ body: {} }] });
  expect(await s.saves.versions.open("r1")).toEqual({ saves: { a: 1 }, versions: null });
  void s.saves.set("r1", "a", 2);
  await s.saves.remove("r1", "b");
  leave();
  expect(s.calls.slice(1).map((c) => [c.call, c.body, c.keepalive])).toEqual([["PUT /r1/saves/a", { value: 2 }, false], ["DELETE /r1/saves/b", null, false]]);
  expect(kept()).toEqual([]);
});

it("打開：寫入帶著自己的版本，離開時整包送一次；重開先補再交給卡片，預先讀好的舊存檔不算數，版本也不交出去", async () => {
  const s = site({ "GET /r1/saves": [{ body: { saves: { a: 1 }, ...replay({ a: "v1" }) } }], "PUT /r1/saves/a": [never()], "POST /r1/saves/replay": [never()] });
  expect(await s.saves.versions.open("r1")).toEqual({ saves: { a: 1 }, versions: null });
  void s.saves.set("r1", "a", 2);
  await settle();
  leave();
  const put = s.calls[1], pack = s.calls[2];
  expect(put.body).toEqual({ value: 2, rev: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  expect(pack).toEqual({ call: "POST /r1/saves/replay", body: { owner: "aaaaaaaaaaaaaaaa", items: [{ key: "a", accept: ["v1"], value: 2, rev: put.body.rev }] }, keepalive: true });
  expect(kept()).toHaveLength(1);

  release.forEach((done) => done()); // 頁面不見了
  const next = site({ "GET /r1/saves": [{ body: { saves: { a: 1 }, ...replay({ a: "v1" }) } }], "POST /r1/saves/replay": [{ body: { result: "stored", saves: { a: 2 }, versions: { a: put.body.rev } } }] });
  await next.prefetch("r1");
  expect(await next.saves.versions.open("r1")).toEqual({ saves: { a: 2 }, versions: null });
  expect(next.calls.map((c) => [c.call, c.keepalive])).toEqual([["GET /r1/saves", false], ["POST /r1/saves/replay", false]]);
  expect(next.calls[1].body).toEqual(pack.body);
  expect(kept()).toEqual([]);
});

it("有結果就清掉；失敗照樣告訴卡片", async () => {
  const s = site({ "GET /r1/saves": [{ body: { saves: {}, ...replay({}) } }], "PUT /r1/saves/a": [{ body: { ok: true } }, { status: 400, body: { error: "saves_full" } }] });
  await s.saves.load("r1");
  await s.saves.set("r1", "a", 1);
  await expect(s.saves.set("r1", "a", 2)).rejects.toMatchObject({ status: 400, code: "saves_full" });
  await settle();
  expect(kept()).toEqual([]);
});

it("附版本的寫入不記，同一格之前記的作廢；寫完的版本接得上下一筆", async () => {
  const s = site({ "GET /r1/saves": [{ body: { saves: { a: 1 }, versions: { a: "v1" }, ...replay({ a: "v1" }) } }], "PUT /r1/saves/a": [never(), never()], "POST /r1/saves/a/checked": [{ body: { ok: true, saves: { a: 3 }, versions: { a: "v3" } } }] });
  expect(await s.saves.versions.open("r1")).toEqual({ saves: { a: 1 }, versions: { a: "v1" } });
  void s.saves.set("r1", "a", 2);
  await settle();
  expect(kept()).toHaveLength(1);
  await s.saves.versions.write("r1", "a", { value: 3, rev: "r".repeat(20) }, ["v1"]);
  await settle();
  expect(kept()).toEqual([]);
  void s.saves.set("r1", "a", 4);
  expect(JSON.parse(localStorage.getItem(kept()[0])!).items[0].accept).toEqual(["v3"]);
});

it("登出：紀錄清掉，還在路上的寫入有結果時不會寫回來", async () => {
  let fail!: (e: Error) => void;
  const s = site({ "GET /r1/saves": [{ body: { saves: {}, ...replay({}) } }], "PUT /r1/saves/a": [new Promise<never>((_, no) => { fail = no; })], "PUT /r1/saves/b": [never()] });
  await s.saves.load("r1");
  const a = s.saves.set("r1", "a", 1);
  void s.saves.set("r1", "b", 1);
  await settle();
  await clearStageStorage(50);
  expect(kept()).toEqual([]);
  fail(new TypeError("Failed to fetch"));
  await expect(a).rejects.toThrow();
  await settle();
  leave();
  expect([kept(), s.calls.filter((c) => c.keepalive)]).toEqual([[], []]);
});

it("遊客與審核：不讀、不記、離開不送", async () => {
  for (const who of [{ guest: true }, { review: true }]) {
    const s = site({}, who);
    await s.saves.load("r1");
    await s.saves.set("r1", "a", 1);
    leave();
    expect([s.calls, kept()]).toEqual([[], []]);
  }
});
