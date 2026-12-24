import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  enqueueRewardEvent, flushChartVisit, flushRewardEvents, rewardTransport, type RewardEvent,
} from "../src/reward-events";
import { resetDb } from "./helpers";

const now = Date.parse("2026-12-21T20:00:00Z");
const minute = 60_000;
const visit: RewardEvent = {
  eventId: "new_chart_view:20001:2026-12-22", type: "new_chart_view", accountNo: 20001,
  occurredAt: new Date(now).toISOString(), attrs: {},
};
const creds = () => ({ ...env, ARKOLINK_REWARDS_CLIENT_ID: "cid", ARKOLINK_REWARDS_CLIENT_SECRET: "sec" });
const row = () => env.DB.prepare("SELECT sent_at, attempts, next_at FROM reward_event_outbox WHERE event_id=?")
  .bind(visit.eventId).first();

beforeEach(async () => {
  await resetDb();
  vi.spyOn(rewardTransport, "token").mockResolvedValue("fake");
  vi.spyOn(rewardTransport, "send").mockImplementation(async (_env, _token, events) => ({
    ok: true, status: 200, results: events.map(({ eventId }) => ({ eventId, status: "accepted" })),
  }));
  await enqueueRewardEvent(env.DB, visit, now);
});
afterEach(() => { vi.restoreAllMocks(); });

it("積壓超過一批時直接送出本人的逛榜事件，不取走其他事件也不清理過期列", async () => {
  await env.DB.prepare(`WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<102)
    INSERT INTO reward_event_outbox (event_id,type,body,created_at,next_at)
    SELECT 'share_open:'||n, 'share_open', json_object('eventId','share_open:'||n,'type','share_open','attrs',json('{}')),
      CASE WHEN n=1 THEN ? ELSE ?-n END, ? FROM ids`).bind(now - 48 * 3_600_000, now, now).run();
  await flushChartVisit(creds(), now, visit.eventId);
  expect(vi.mocked(rewardTransport.send).mock.calls.map(call => call[2].map(e => e.eventId))).toEqual([[visit.eventId]]);
  expect(await row()).toMatchObject({ sent_at: now, attempts: 1 });
  expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM reward_event_outbox
    WHERE type='share_open' AND next_at=? AND attempts=0 AND sent_at IS NULL`).bind(now).first("n")).toBe(102);
});

it.each(["visit", "batch"])("%s 送出途中，同時重訪和背景補送都不重取，送達後也不再報", async (first) => {
  const direct = () => flushChartVisit(creds(), now, visit.eventId);
  const batch = () => flushRewardEvents(creds(), now);
  vi.mocked(rewardTransport.send).mockImplementationOnce(async () => {
    await Promise.all([direct(), batch()]);
    return { ok: true, status: 200, results: [{ eventId: visit.eventId, status: "accepted" }] };
  });
  await (first === "visit" ? direct() : batch());
  await flushChartVisit(creds(), now + 2 * minute, visit.eventId);
  expect(rewardTransport.send).toHaveBeenCalledTimes(1);
  expect(await row()).toMatchObject({ sent_at: now, attempts: 1 });
});

it.each([
  ["缺少 results", undefined, "accepted"],
  ["results 為空", [], "duplicate"],
  ["只有其他事件的回執", [{ eventId: "another-event", status: "accepted" }], "accepted"],
] as const)("%s 時保留逛榜事件及退避，收到本筆回執後停止補送", async (_kind, results, receipt) => {
  const legacy: RewardEvent = { eventId: "share_open:legacy", type: "share_open", refCode: "ABCD1234", occurredAt: visit.occurredAt, attrs: {} };
  await enqueueRewardEvent(env.DB, legacy, now);
  vi.mocked(rewardTransport.send)
    .mockResolvedValueOnce({ ok: true, status: 200, results: results && [...results] })
    .mockResolvedValueOnce({ ok: true, status: 200, results: [{ eventId: visit.eventId, status: receipt }] });

  expect(await flushRewardEvents(creds(), now)).toMatchObject({ sent: 1, retry: 1, rejected: 0 });
  expect(await row()).toMatchObject({ sent_at: null, attempts: 1, next_at: now + minute });
  await flushChartVisit(creds(), now + minute - 1, visit.eventId);
  expect(rewardTransport.send).toHaveBeenCalledTimes(1);

  expect(await flushChartVisit(creds(), now + minute, visit.eventId)).toMatchObject({ sent: 1, retry: 0 });
  expect(await row()).toMatchObject({ sent_at: now + minute, attempts: 2 });
  await flushRewardEvents(creds(), now + 3 * minute);
  expect(rewardTransport.send).toHaveBeenCalledTimes(2);
  expect(vi.mocked(rewardTransport.send).mock.calls[1][2]).toEqual([visit]);
});

it("換日拒收和限流按退避時間重訪，沿用首次瀏覽內容，排程仍可接手", async () => {
  vi.mocked(rewardTransport.send)
    .mockResolvedValueOnce({ ok: true, status: 200, results: [{ eventId: visit.eventId, status: "rejected_stale" }] })
    .mockResolvedValueOnce({ ok: false, status: 429 })
    .mockResolvedValueOnce({ ok: true, status: 200, results: [{ eventId: visit.eventId, status: "duplicate" }] });
  await flushChartVisit(creds(), now, visit.eventId);
  expect(await row()).toMatchObject({ sent_at: null, attempts: 1, next_at: now + minute });
  await flushChartVisit(creds(), now + minute - 1, visit.eventId);
  expect(rewardTransport.send).toHaveBeenCalledTimes(1);
  await flushChartVisit(creds(), now + minute, visit.eventId);
  expect(await row()).toMatchObject({ sent_at: null, attempts: 2, next_at: now + 3 * minute });
  await flushRewardEvents(creds(), now + 3 * minute);
  expect(await row()).toMatchObject({ sent_at: now + 3 * minute, attempts: 3 });
  expect(vi.mocked(rewardTransport.send).mock.calls.map(call => call[2])).toEqual([[visit], [visit], [visit]]);
});

it("批次保留多筆逛榜與其他事件的原先順序，只重試被暫拒的那筆", async () => {
  const share: RewardEvent = { eventId: "share_open:abc", type: "share_open", refCode: "ABCD1234", occurredAt: visit.occurredAt, attrs: {} };
  const other = { ...visit, accountNo: 20002, eventId: "new_chart_view:20002:2026-12-22" };
  await enqueueRewardEvent(env.DB, share, now + 1);
  await enqueueRewardEvent(env.DB, other, now + 2);
  vi.mocked(rewardTransport.send).mockImplementationOnce(async (_env, _token, events) => ({
    ok: true, status: 200,
    results: events.map(({ eventId }) => ({ eventId, status: eventId === other.eventId ? "rejected_invalid" : "accepted" })),
  }));
  expect(await flushRewardEvents(creds(), now + 2)).toMatchObject({ sent: 2, retry: 1 });
  await flushChartVisit(creds(), now + 2 + minute, other.eventId);
  expect(vi.mocked(rewardTransport.send).mock.calls.map(call => call[2])).toEqual([[visit, share, other], [other]]);
});

it("租約逾時可由背景接手，先前請求較晚回來的拒收不能刪掉新的待重試狀態", async () => {
  const later = now + 2 * minute;
  vi.mocked(rewardTransport.send)
    .mockImplementationOnce(async () => {
      await flushRewardEvents(creds(), later);
      return { ok: false, status: 400 };
    })
    .mockResolvedValueOnce({ ok: false, status: 503 });
  const result = await flushChartVisit(creds(), now, visit.eventId);
  expect(rewardTransport.send).toHaveBeenCalledTimes(2);
  expect(await row()).toMatchObject({ sent_at: null, attempts: 1, next_at: later + minute });
  expect(result.rejected).toBe(0);
});

it("未設憑證不預占，憑證就緒後立即可取", async () => {
  await flushChartVisit(env, now, visit.eventId);
  expect(await row()).toMatchObject({ sent_at: null, attempts: 0, next_at: now });
  expect(rewardTransport.token).not.toHaveBeenCalled();
  await flushChartVisit(creds(), now, visit.eventId);
  expect(await row()).toMatchObject({ sent_at: now, attempts: 1 });
});
