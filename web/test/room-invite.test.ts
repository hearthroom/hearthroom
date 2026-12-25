/** 邀請頁接上主站的房間入口：網址、送出的內容、錯誤碼；統計收不到邀請碼。 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { gaPage } from "../src/lib/ga4-payload";
import { roomInviteSource, type RoomPass } from "../src/lib/room-invite";
import { roomErrorCode } from "../src/lib/rooms";

const pass: RoomPass = { code: "K7WM2QHX4T", roleId: "role-7", ticket: "t", page: 1, version: "v", url: "wss://rooms.test/r/K7WM2QHX4T" };
const answer = (status: number, body: unknown) => vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
afterEach(() => { vi.unstubAllGlobals(); });

describe("邀請頁的資料來源", () => {
  it("讀邀請；進得去才換頁", async () => {
    const go = vi.fn(async () => {});
    const source = roomInviteSource({ token: async () => "tok", go });
    let fetched = answer(200, { kind: "adult" });
    vi.stubGlobal("fetch", fetched);
    expect(await source.load("K7WM2QHX4T", "tok")).toEqual({ kind: "adult" });
    expect(fetched.mock.calls[0][0]).toMatch(/\/v1\/rooms\/K7WM2QHX4T\/invite$/);
    vi.stubGlobal("fetch", fetched = answer(200, pass));
    await source.enter("K7WM2QHX4T", { spectator: true });
    expect([fetched.mock.calls[0][0], fetched.mock.calls[0][1].method, fetched.mock.calls[0][1].body]).toEqual([expect.stringMatching(/\/v1\/rooms\/K7WM2QHX4T\/enter$/), "POST", JSON.stringify({ spectator: true })]);
    expect(go).toHaveBeenCalledWith(pass);
  });

  it("進不去：錯誤碼原樣交給頁面，不換頁；登入過期也不送請求", async () => {
    const go = vi.fn(async () => {});
    for (const code of ["ROOM_FULL", "ROOM_UNAVAILABLE", "NOT_ALLOWED"]) {
      vi.stubGlobal("fetch", answer(409, { error: code }));
      const err = await roomInviteSource({ token: async () => "tok", go }).enter("K7WM2QHX4T", { spectator: false }).catch((e: unknown) => e);
      expect(roomErrorCode(err)).toBe(code);
    }
    const fetched = answer(200, pass);
    vi.stubGlobal("fetch", fetched);
    await expect(roomInviteSource({ token: async () => null, go }).enter("K7WM2QHX4T", { spectator: false })).rejects.toThrow();
    expect([fetched.mock.calls.length, go.mock.calls.length]).toEqual([0, 0]);
  });

  it("統計只知道是房間頁，沒有邀請碼", () => {
    for (const at of ["https://sukisuki.ai/r/K7WM2QHX4T", "https://sukisuki.ai/en/r/K7WM2QHX4T"]) {
      expect(gaPage(at, at)).toMatchObject({ page_type: "room" });
      expect(JSON.stringify(gaPage(at, at))).not.toContain("K7WM2QHX4T");
    }
  });
});
