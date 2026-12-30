/**
 * 同一局一次只在一個視窗玩：登記視窗、存檔核對、還開著的舊頁面。
 */
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/types";
import { bearer, envWithAssets, identities, resetDb } from "./helpers";

beforeEach(async () => {
  await resetDb();
  identities({ "a-token": 10001, "b-token": 20002 });
});

const CARD = "https://c.test/v1/me/cards/role-1";
const conv = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
type Body = { error?: string; saves?: Record<string, unknown>; versions?: Record<string, string>; ok?: boolean };

let mode = "on";
let extra: Record<string, unknown> = {};
beforeEach(() => { mode = "on"; extra = {}; });
async function call(method: string, path: string, body?: unknown, token = "a-token") {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`${CARD}${path}`, { method, headers: { "Content-Type": "application/json", ...bearer(token) }, body: body === undefined ? undefined : JSON.stringify(body) }) as never,
    { ...envWithAssets(), PLAY_WINDOWS: mode, ...extra } as Env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return { status: res.status, body: (await res.json()) as Body };
}
const start = (window: string, number: number, conversationId = conv, token = "a-token") => call("POST", "/window", { conversationId, window, number }, token);
const save = (key: string, value: unknown, from: Record<string, unknown> = {}) => call("POST", "/saves", { key, value, conversationId: conv, ...from });
const saves = async (token = "a-token") => (await call("GET", "/saves", undefined, token)).body.saves;
const replaced = { status: 409, body: { error: "play_window_replaced" } };

describe("登記視窗", () => {
  it("一次拿到整份存檔；重送同一號照樣讀到最新的；號碼比較小的不收", async () => {
    await save("hp", 3);
    expect(await start(A, 1)).toMatchObject({ status: 200, body: { saves: { hp: 3 } } });
    await save("hp", 4, { window: A });
    expect(await start(A, 1)).toMatchObject({ status: 200, body: { saves: { hp: 4 } } });
    expect(await start(B, 2)).toMatchObject({ status: 200, body: { saves: { hp: 4 } } });
    expect(await start(A, 1)).toMatchObject(replaced);
    // 同一號、不同視窗：不是重送
    expect(await start(A, 2)).toMatchObject(replaced);
    expect(await save("hp", 5, { window: B })).toMatchObject({ status: 200 });
  });

  it("每個會員、每段對話各自一份；參數不對就拒絕", async () => {
    await start(A, 5);
    expect(await start(B, 1, other)).toMatchObject({ status: 200 });
    expect(await start(B, 1, conv, "b-token")).toMatchObject({ status: 200 });
    expect(await save("hp", 1, { window: A })).toMatchObject({ status: 200 });
    expect(await start("tab", 1)).toMatchObject({ status: 400, body: { error: "window_invalid" } });
    for (const number of [0, 1.5, Date.now() + 3_600_000]) expect(await start(B, number)).toMatchObject({ status: 400, body: { error: "window_invalid" } });
    expect(await call("POST", "/window", { window: A, number: 1 })).toMatchObject({ status: 400, body: { error: "conversation_invalid" } });
    expect((await call("POST", "/window", { conversationId: conv, window: A, number: 1 }, "nobody")).status).toBe(401);
  });
});

describe("存檔核對視窗", () => {
  it("被接手的視窗、沒說視窗的，寫入與刪除都拒絕，而且什麼都沒改", async () => {
    await start(A, 1);
    await save("hp", 3, { window: A });
    await start(B, 2);
    for (const from of [{ window: A }, {}]) {
      expect(await save("hp", 99, from)).toMatchObject(replaced);
      expect(await save("fresh", 1, from)).toMatchObject(replaced);
      expect(await call("POST", "/saves", { key: "hp", remove: true, conversationId: conv, ...from })).toMatchObject(replaced);
    }
    expect(await saves()).toEqual({ hp: 3 });
    expect(await call("POST", "/saves", { key: "hp", remove: true, conversationId: conv, window: B })).toMatchObject({ status: 200 });
    expect(await saves()).toEqual({});
  });

  it("同一個視窗：晚到的舊值不蓋掉新值，也不讓刪掉的復活；重送同一筆沒關係；換視窗重新數", async () => {
    await start(A, 1);
    const at = (seq: number) => ({ window: A, seq });
    await save("hp", "new", at(2));
    expect(await save("hp", "old", at(1))).toMatchObject({ status: 200 });
    expect(await save("hp", "new", at(2))).toMatchObject({ status: 200 });
    // 每個 key 分開數
    await save("scene", "forest", at(1));
    expect(await saves()).toEqual({ hp: "new", scene: "forest" });
    await call("POST", "/saves", { key: "scene", remove: true, conversationId: conv, ...at(4) });
    await save("scene", "late", at(3));
    expect(await saves()).toEqual({ hp: "new" });
    await start(B, 2);
    expect(await save("hp", "b", { window: B, seq: 1 })).toMatchObject({ status: 200 });
    expect(await saves()).toEqual({ hp: "b" });
  });

  it("沒接手過的對話、還沒有對話時照舊；一定要說是哪一段", async () => {
    await start(A, 1);
    expect(await save("hp", 1, { conversationId: other })).toMatchObject({ status: 200 });
    expect(await save("hp", 2, { conversationId: null })).toMatchObject({ status: 200 });
    expect(await save("hp", 3, { conversationId: undefined })).toMatchObject({ status: 400, body: { error: "conversation_invalid" } });
    expect(await saves()).toEqual({ hp: 2 });
  });

  it("還開著的舊頁面：接手過的存檔不收，別的會員與別張卡照舊", async () => {
    expect((await call("PUT", "/saves/hp", { value: 1 })).status).toBe(200);
    await start(A, 1);
    expect(await call("PUT", "/saves/hp", { value: 9 })).toMatchObject(replaced);
    expect(await call("DELETE", "/saves/hp")).toMatchObject(replaced);
    expect(await saves()).toEqual({ hp: 1 });
    expect((await call("PUT", "/saves/hp", { value: 9 }, "b-token")).status).toBe(200);
  });

  it("還原資料庫後視窗是空的：誰都不能寫，重新接手就恢復", async () => {
    await start(A, 1);
    await env.DB.prepare("UPDATE play_windows SET window = NULL, number = 1000").run();
    expect(await save("hp", 1, { window: A })).toMatchObject(replaced);
    expect(await save("hp", 1)).toMatchObject(replaced);
    expect(await start(A, 2)).toMatchObject(replaced);
    expect(await start(A, 1001)).toMatchObject({ status: 200 });
    expect(await save("hp", 1, { window: A })).toMatchObject({ status: 200 });
  });

  it("空間滿了仍說是滿了，不說成被接手；開關關著時誰都能寫", async () => {
    await start(A, 1);
    for (let i = 0; i < 10; i++) await save(`k${i}`, i, { window: A });
    expect(await save("k10", 1, { window: A })).toMatchObject({ status: 400, body: { error: "saves_full" } });
    expect(await save("k0", "x".repeat(1024 * 1024 - 5), { window: A })).toMatchObject({ status: 400, body: { error: "saves_full" } });
    mode = "off";
    expect(await save("k0", "any", { window: B, seq: 1 })).toMatchObject({ status: 200 });
    expect((await call("PUT", "/saves/k1", { value: "old page" })).status).toBe(200);
  });
});

describe("附條件的存檔也核對視窗", () => {
  const rev = (n: number) => `page-made-version-${n}`;
  const checked = (key: string, ifVersion: string | null, change: Record<string, unknown>, from: Record<string, unknown> = {}) =>
    call("POST", `/saves/${key}/checked`, { ifVersion, ...change, conversationId: conv, ...from });
  const seqs = async () => JSON.parse((await env.DB.prepare("SELECT seqs FROM play_windows").first<{ seqs: string }>())!.seqs);

  it("版本對了但視窗被接手：寫入與刪除都拒絕，什麼都沒改；說不出對話的也一樣", async () => {
    await start(A, 1);
    expect(await checked("hp", null, { value: 3, rev: rev(1) }, { window: A, seq: 1 })).toMatchObject({ status: 200, body: { ok: true, versions: { hp: rev(1) } } });
    await start(B, 2);
    for (const from of [{ window: A, seq: 2 }, {}, { conversationId: undefined }]) {
      expect(await checked("hp", rev(1), { value: 99, rev: rev(2) }, from)).toMatchObject(replaced);
      expect(await checked("hp", rev(1), { remove: true }, from)).toMatchObject(replaced);
      expect(await checked("fresh", null, { value: 1, rev: rev(3) }, from)).toMatchObject(replaced);
    }
    expect(await saves()).toEqual({ hp: 3 });
    expect(await seqs()).toEqual({});
    // 接手前就寫成的那一筆，回應沒收到再送一次：確實寫成了
    expect(await checked("hp", null, { value: 3, rev: rev(1) }, { window: A, seq: 1 })).toMatchObject({ status: 200 });
    expect(await checked("hp", rev(1), { remove: true }, { window: B, seq: 1 })).toMatchObject({ status: 200, body: { saves: {} } });
    expect(await seqs()).toEqual({ hp: 1 });
  });

  it("寫成的才算第幾筆：較早送出、晚到的不蓋掉它；沒寫成的不會害較早那筆被丟掉", async () => {
    await start(A, 1);
    await checked("hp", null, { value: "new", rev: rev(1) }, { window: A, seq: 2 });
    expect(await save("hp", "late", { window: A, seq: 1 })).toMatchObject({ status: 200 });
    expect(await saves()).toEqual({ hp: "new" });
    expect(await checked("hp", rev(9), { value: "refused", rev: rev(2) }, { window: A, seq: 4 })).toMatchObject({ status: 409, body: { error: "outdated" } });
    expect(await checked("hp", rev(9), { remove: true }, { window: A, seq: 5 })).toMatchObject({ status: 409, body: { error: "outdated" } });
    await save("hp", "earlier", { window: A, seq: 3, rev: rev(3) });
    expect(await saves()).toEqual({ hp: "earlier" });
    // 刪除之後，較早送出的附條件寫入不會讓它復活，也不說成空間滿了
    await call("POST", "/saves", { key: "hp", remove: true, conversationId: conv, window: A, seq: 6 });
    expect(await checked("hp", null, { value: "back", rev: rev(4) }, { window: A, seq: 5 })).toMatchObject({ status: 409, body: { error: "outdated", saves: {} } });
  });

  it("沒接手過的對話只看版本；空間滿了仍說滿了；開關關著時不看視窗", async () => {
    await start(A, 1);
    expect(await checked("k0", null, { value: 1, rev: rev(1) }, { conversationId: other })).toMatchObject({ status: 200 });
    for (let i = 1; i < 10; i++) await save(`k${i}`, i, { window: A });
    expect(await checked("k10", null, { value: 1, rev: rev(2) }, { window: A, seq: 1 })).toMatchObject({ status: 400, body: { error: "saves_full" } });
    expect(await checked("k0", rev(1), { value: 1, rev: rev(2) }, { conversationId: "有空白 的" })).toMatchObject({ status: 400, body: { error: "conversation_invalid" } });
    mode = "off";
    expect(await checked("k0", rev(1), { value: 2, rev: rev(2) }, { window: B, seq: 1 })).toMatchObject({ status: 200 });
  });

  it("登記時照進頁讀取的規則附上版本；沒附條件的寫入收頁面的版本，刪除不佔寫入次數", async () => {
    extra = { CARD_SAVE_VERSIONS: "off" };
    expect((await start(A, 1)).body).toEqual({ saves: {} });
    extra = { CARD_SAVE_VERSIONS: "on" };
    expect((await start(A, 1)).body).toEqual({ saves: {}, versions: {} });
    await save("hp", 1, { window: A, seq: 1, rev: rev(1) });
    expect((await start(A, 1)).body).toEqual({ saves: { hp: 1 }, versions: { hp: rev(1) } });
    expect(await save("hp", 1, { window: A, seq: 2, rev: "short" })).toMatchObject({ status: 400, body: { error: "version_invalid" } });
    extra = { CARD_SAVE_MEMBER_LIMIT: { limit: async () => ({ success: false }) } };
    expect((await save("hp", 2, { window: A, seq: 2 })).status).toBe(429);
    expect((await call("POST", "/saves", { key: "hp", remove: true, conversationId: conv, window: A, seq: 2 })).status).toBe(200);
  });
});
