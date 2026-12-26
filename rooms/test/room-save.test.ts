/**
 * 房間存檔（rooms worker 層）端到端測試：真的 Durable Object、真的 SQLite、真的 WebSocket 與簽章假計費。
 * 覆蓋：休眠／喚醒／30 天到期、計費暫掛時 sleepCount 不遺漏停付、一般房零新鍵、休眠拒續連、
 * 連續在線滿 24h 主動收線回 /enter、每 5h 續連滿 24h 強制重走 /enter、ended 旗標與 removedAccountKeys 同步。
 */
import { describe, expect, it } from "vitest";
import { evictDurableObject } from "cloudflare:test";
import { ROOM_EMPTY_MS } from "../../stage/src/common/room-engine";
import { harness, stubOf } from "./harness";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe("房間存檔（Durable Object ＋ 計費協定）", () => {
  it("保留房休眠停付、20 天後喚醒重置計時且 revision 遞增、滿 30 天無人自動到期", async () => {
    const h = harness(false, async () => ({ text: "ok" }), undefined, 30);
    const a = h.person("A"), b = h.person("B");
    const info = await a.sdk.room.create({ capacity: 4, keep: true });
    expect(info.keepDays).toBe(30);
    await b.sdk.room.join({ code: info.code });
    await h.settle();

    const roomId = (await stubOf(info.code).membership("account-1-A"))!.roomId;
    expect(h.billing!.startFunding(roomId, info.self)).toEqual({ ok: true });
    await h.settle();
    expect(a.sdk.room.ai.status()).toBe("ready");

    await a.sdk.room.data.set("progress", 42);
    await a.sdk.room.leave();
    await b.sdk.room.leave();
    await h.settle();

    // 休眠後強制驅逐 Durable Object，驗證跨重啟資料與狀態不流失
    await evictDurableObject(stubOf(info.code)).catch(() => {});

    // 全部離開後立刻休眠：計費收到 sleeping:true, sleepCount:1 並立即停付；休眠中拒絕開付
    expect(h.billing!.problems).toEqual([]);
    expect(h.billing!.stopReasons).toEqual([{ roomId, reason: "room_asleep", sleepCount: 1 }]);
    expect(h.billing!.startFunding(roomId, info.self)).toEqual({ ok: false, error: "room_funding_not_ready" });
    const sleepSent = h.billing!.sent.filter((s) => s.path === "members" && s.body.sleeping === true).at(-1)!;
    expect(sleepSent.body.sleepCount).toBe(1);

    // 睡 20 天仍在，B 回來喚醒且讀得到進度，revision 嚴格大於睡著那次
    await h.advance(20 * DAY);
    await b.sdk.room.join({ code: info.code });
    await h.settle();
    expect(b.sdk.room.data.get("progress")).toBe(42);
    const wakeSent = h.billing!.sent.filter((s) => s.path === "members" && s.body.sleeping === false).at(-1)!;
    expect(wakeSent.body.sleepCount).toBe(1);
    expect(wakeSent.body.revision).toBeGreaterThan(sleepSent.body.revision);

    // B 離開後滿 30 天無人 → 房間自動到期銷毀，對進入查詢明確回 ended: true
    await b.sdk.room.leave();
    await h.settle();
    await h.advance(30 * DAY + 1_000);
    const gone = await stubOf(info.code).enter(info.code, "1", { accountKey: "account-2-B", name: "B", avatarUrl: "" }, { join: { spectator: false } });
    expect(gone).toMatchObject({ ok: false, code: "ROOM_UNAVAILABLE", ended: true });
    expect(h.billing!.problems).toEqual([]);
  });

  it("計費暫掛時休眠名單被喚醒蓋掉，sleepCount 遞增仍能立刻停付不漏停", async () => {
    const h = harness(false, async () => ({ text: "ok" }), undefined, 30);
    const a = h.person("A");
    const info = await a.sdk.room.create({ capacity: 4, keep: true });
    await h.settle();

    const roomId = (await stubOf(info.code).membership("account-1-A"))!.roomId;
    expect(h.billing!.startFunding(roomId, info.self)).toEqual({ ok: true });
    await h.settle();

    // 模擬計費在休眠送出時 500 掛掉，讓 roster 留在表裡還沒送到
    let blockSleep = true;
    h.billing!.rig.reply = (sent) => (blockSleep && sent.path === "members" && sent.body.sleeping === true ? new Response("down", { status: 500 }) : null);
    await a.sdk.room.leave();
    await h.settle();
    expect(h.billing!.stopReasons).toEqual([]);

    // 計費恢復前 A 馬上回來（新名單 sleeping: false, sleepCount: 1 蓋過休眠那筆）
    blockSleep = false;
    await a.sdk.room.join({ code: info.code });
    await h.settle();

    // 計費收到 sleepCount: 1 > 0 → 即使 sleeping 已是 false，依然停掉先前支付
    expect(h.billing!.stopReasons).toEqual([{ roomId, reason: "room_asleep", sleepCount: 1 }]);
    expect(h.billing!.problems).toEqual([]);
  });

  it("未由主站注入 keepDays 時（即使卡片傳 keep: true）當作一般房，絕不送 sleeping／sleepCount", async () => {
    const h = harness(false, async () => ({ text: "ok" }), undefined, 0);
    const a = h.person("A");
    const info = await a.sdk.room.create({ capacity: 4, keep: true });
    expect(info.keepDays).toBeNull();
    await h.settle();

    for (const s of h.billing!.sent) {
      expect("sleeping" in s.body).toBe(false);
      expect("sleepCount" in s.body).toBe(false);
    }
    const asked = await stubOf(info.code).aiRoster();
    expect(asked?.keepDays).toBeUndefined();
    expect(h.billing!.problems).toEqual([]);
  });

  it("頁面一直開著超過 24 小時（無斷線）：鬧鐘主動收線並撤銷續連票，頁面自動重走 /enter 無縫接回", async () => {
    const h = harness(false, undefined, undefined, 30);
    const a = h.person("A");
    const info = await a.sdk.room.create({ capacity: 4, keep: true });
    await h.settle();
    const before = h.enterCalls();

    // 連續在線 24 小時＋1 秒 → 鬧鐘收線 1001 並清續連票 → 頁面自動退回 /enter
    await h.advance(24 * HOUR + 1_000);
    await h.settle();
    expect(h.enterCalls()).toBeGreaterThan(before);
    expect(a.sdk.room.connection()).toBe("online");

    // 重走 /enter 後仍能正常寫資料
    await a.sdk.room.data.set("day2", true);
    expect(a.sdk.room.data.get("day2")).toBe(true);
  });

  it("休眠後續連票被拒，重連必經 /enter；每 5 小時續連滿 24 小時仍強制重走 /enter", async () => {
    const h = harness(false, undefined, undefined, 30);
    const a = h.person("A");
    await a.sdk.room.create({ capacity: 4, keep: true });
    await h.settle();
    const baseEnters = h.enterCalls();

    // 切斷主站（只能靠 WS 續連票接回）：每 5 小時斷線立刻重連，重複 4 次（累積 20h）都能只靠續連票接回
    h.site("A", false);
    for (let i = 0; i < 4; i += 1) {
      await h.advance(5 * HOUR);
      a.disconnect();
      a.connect();
      await h.settle();
      expect(a.sdk.room.connection()).toBe("online");
    }
    expect(h.enterCalls()).toBe(baseEnters);

    // 再過 4 小時＋1 秒（距 /enter 超過 24h）→ 鬧鐘收線並廢止續連票；打開主站後必重走 /enter 才接得回
    h.site("A", true);
    await h.advance(4 * HOUR + 1_000);
    await h.settle();
    expect(h.enterCalls()).toBeGreaterThan(baseEnters);
    expect(a.sdk.room.connection()).toBe("online");
    const afterRefreshEnters = h.enterCalls();

    // 斷線超過 30 分鐘寬限 → 房間休眠 → 再連時續連票一律被拒，必重走 /enter 喚醒
    a.disconnect();
    await h.advance(ROOM_EMPTY_MS + 1_000);
    a.connect();
    await h.settle();
    expect(h.enterCalls()).toBeGreaterThan(afterRefreshEnters);
    expect(a.sdk.room.connection()).toBe("online");
  });

  it("被移出與上鎖陌生人回 ROOM_UNAVAILABLE 但不設 ended: true；/enter 成功同步 removedAccountKeys", async () => {
    const h = harness(false, undefined, undefined, 30);
    const a = h.person("A"), b = h.person("B"), c = h.person("C");
    const info = await a.sdk.room.create({ capacity: 4, keep: true });
    const bInfo = await b.sdk.room.join({ code: info.code });
    await c.sdk.room.join({ code: info.code });
    await h.settle();

    await a.sdk.room.update({ locked: true });
    await a.sdk.room.remove(bInfo.self);
    await h.settle();

    // 被移出的 B 呼叫 enter → ROOM_UNAVAILABLE 且沒有 ended: true
    const kicked = await stubOf(info.code).enter(info.code, "1", { accountKey: "account-2-B", name: "B", avatarUrl: "" }, { join: { spectator: false } });
    expect(kicked).toMatchObject({ ok: false, code: "ROOM_UNAVAILABLE" });
    expect("ended" in kicked && kicked.ended).toBeFalsy();

    // 陌生人 D 進上鎖房 → ROOM_UNAVAILABLE 且沒有 ended: true
    const locked = await stubOf(info.code).enter(info.code, "1", { accountKey: "account-9-D", name: "D", avatarUrl: "" }, { join: { spectator: false } });
    expect(locked).toMatchObject({ ok: false, code: "ROOM_UNAVAILABLE" });
    expect("ended" in locked && locked.ended).toBeFalsy();

    // C 重新 enter → 回傳 activeAccountKeys 與 removedAccountKeys
    const ok = await stubOf(info.code).enter(info.code, "1", { accountKey: "account-3-C", name: "C", avatarUrl: "" }, { join: { spectator: false } });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.keepDays).toBe(30);
      expect(ok.removedAccountKeys).toContain("account-2-B");
      expect(ok.activeAccountKeys).toContain("account-1-A");
      expect(ok.activeAccountKeys).toContain("account-3-C");
      expect(ok.activeAccountKeys).not.toContain("account-2-B");
    }
  });
});
