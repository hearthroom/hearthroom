import { describe, expect, it, vi } from "vitest";
import {
  createRoomTelemetryReporter,
  isForwardedRoomTelemetrySignal,
  type RoomTelemetrySignal,
} from "../src/room-telemetry";

describe("room-telemetry (Option B room-side throttled reporter)", () => {
  it("forwards only allowlisted runtime signals and ignores enter/next/text/unknown", () => {
    expect(isForwardedRoomTelemetrySignal("resume", "ok")).toBe(true);
    expect(isForwardedRoomTelemetrySignal("resume", "refused")).toBe(true);
    expect(isForwardedRoomTelemetrySignal("message", "room_unhealthy")).toBe(true);
    expect(isForwardedRoomTelemetrySignal("message", "room_message_failed")).toBe(true);
    expect(isForwardedRoomTelemetrySignal("lead", "paused")).toBe(true);

    // enter / next 由主站 room_entry 計數；text 不告警；未知值與原型鏈屬性名一律不送且不拋錯
    expect(isForwardedRoomTelemetrySignal("enter", "created")).toBe(false);
    expect(isForwardedRoomTelemetrySignal("next", "ok")).toBe(false);
    expect(isForwardedRoomTelemetrySignal("text", "words")).toBe(false);
    expect(isForwardedRoomTelemetrySignal("message", "anything_else")).toBe(false);
    expect(isForwardedRoomTelemetrySignal("toString", "ok")).toBe(false);
    expect(isForwardedRoomTelemetrySignal("constructor", "ok")).toBe(false);
    const rep = createRoomTelemetryReporter({ recordRoomSignals() { throw new Error("should not call"); } });
    expect(() => rep.record("toString" as never, "ok")).not.toThrow();
    expect(rep.record("constructor" as never, "ok")).toBe(false);
  });

  it("is a complete no-op when binding is absent (Wave 1 deploy order) or main site is older without method", () => {
    const noBinding = createRoomTelemetryReporter(undefined);
    expect(noBinding.record("message", "room_unhealthy")).toBe(false);
    expect(noBinding.record("resume", "refused")).toBe(false);

    const oldMainSite = createRoomTelemetryReporter({});
    expect(oldMainSite.record("message", "room_message_failed")).toBe(false);
    expect(oldMainSite.record("lead", "paused")).toBe(false);
  });

  it("swallows synchronous throws and asynchronous rejections without ever affecting the room", async () => {
    const waited: Promise<unknown>[] = [];
    const syncBroken = createRoomTelemetryReporter(
      {
        recordRoomSignals() {
          throw new Error("binding rpc unavailable");
        },
      },
      { waitUntil: (p) => waited.push(p) },
    );
    expect(() => syncBroken.record("message", "room_unhealthy")).not.toThrow();

    const asyncBroken = createRoomTelemetryReporter(
      {
        async recordRoomSignals() {
          throw new Error("main site 503");
        },
      },
      { waitUntil: (p) => waited.push(p) },
    );
    expect(asyncBroken.record("resume", "refused")).toBe(true);
    expect(waited.length).toBe(1);
    await expect(waited[0]).resolves.toBeUndefined();
  });

  it("throttles each (event, outcome) to at most 1 RPC per minute per room and accumulates counts without timers", () => {
    let clock = 1_700_000_000_000;
    const sent: RoomTelemetrySignal[][] = [];
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");

    try {
      const reporter = createRoomTelemetryReporter(
        {
          async recordRoomSignals(events) {
            sent.push(events);
          },
        },
        { throttleMs: 60_000, now: () => clock },
      );

      // t = 0: 第一筆立即送出；之後 59 秒內連發 50 次都不送，僅在記憶體累加
      expect(reporter.record("message", "room_message_failed")).toBe(true);
      for (let i = 0; i < 50; i += 1) {
        clock += 1_000;
        expect(reporter.record("message", "room_message_failed")).toBe(false);
      }
      expect(sent).toEqual([[{ event: "message", outcome: "room_message_failed", count: 1 }]]);
      expect(reporter.pendingCount("message", "room_message_failed")).toBe(50);

      // 不同 outcome（room_unhealthy）各自獨立計時，不因 room_message_failed 冷卻而被擋
      expect(reporter.record("message", "room_unhealthy")).toBe(true);
      expect(sent).toHaveLength(2);
      expect(sent[1]).toEqual([{ event: "message", outcome: "room_unhealthy", count: 1 }]);

      // 非白名單事件一律忽略
      expect(reporter.record("enter", "joined")).toBe(false);
      expect(reporter.record("text", "link")).toBe(false);
      expect(sent).toHaveLength(2);

      // 滿 60 秒後下一次同事件一併送出暫存 50 + 本次 1 = 51
      clock = 1_700_000_060_000;
      expect(reporter.record("message", "room_message_failed")).toBe(true);
      expect(sent).toHaveLength(3);
      expect(sent[2]).toEqual([{ event: "message", outcome: "room_message_failed", count: 51 }]);
      expect(reporter.pendingCount("message", "room_message_failed")).toBe(0);

      // 絕不排任何 timer（保證不叫醒休眠中的房間）
      expect(setTimeoutSpy).not.toHaveBeenCalled();
      expect(setIntervalSpy).not.toHaveBeenCalled();

      // 驗證送出欄位只含 event / outcome / count，無房間碼、帳號或文字
      for (const batch of sent) {
        for (const item of batch) {
          expect(Object.keys(item).sort()).toEqual(["count", "event", "outcome"]);
        }
      }
    } finally {
      setTimeoutSpy.mockRestore();
      setIntervalSpy.mockRestore();
    }
  });

  it("piggybacks another key's pending count only after that key's 60s window has elapsed", () => {
    let clock = 1_000_000;
    const sent: RoomTelemetrySignal[][] = [];
    const reporter = createRoomTelemetryReporter(
      { async recordRoomSignals(events) { sent.push(events); } },
      { throttleMs: 60_000, now: () => clock },
    );

    expect(reporter.record("resume", "ok")).toBe(true);
    clock += 10_000;
    expect(reporter.record("resume", "ok")).toBe(false);
    expect(reporter.record("resume", "ok")).toBe(false);
    expect(reporter.pendingCount("resume", "ok")).toBe(2);

    // t = 20s: lead:paused 尚未滿 resume:ok 的 60s，不應偷帶 resume:ok
    clock += 10_000;
    expect(reporter.record("lead", "paused")).toBe(true);
    expect(sent.at(-1)).toEqual([{ event: "lead", outcome: "paused", count: 1 }]);
    expect(reporter.pendingCount("resume", "ok")).toBe(2);

    // t = 65s: resume:ok 已滿 60s，此時 resume:refused 觸發會順便帶上 resume:ok 的 2 筆
    clock = 1_065_000;
    expect(reporter.record("resume", "refused")).toBe(true);
    expect(sent.at(-1)).toEqual([
      { event: "resume", outcome: "refused", count: 1 },
      { event: "resume", outcome: "ok", count: 2 },
    ]);
    expect(reporter.pendingCount("resume", "ok")).toBe(0);
  });
});
