/**
 * 房間叫 AI 時實際送出的請求，跟計費伺服器共用的那份樣本一樣（計費那邊的測試 TestRoomServiceRequestsAsSent 直接送它）。
 * 任一邊改格式，兩邊都要換成同一份再跑一次。樣本由這裡的真房間說了算，不是手寫的。
 */
import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { signBody } from "../../shared/harbor-signature";
import type { Env } from "../src/room";
import { fakeBilling, secrets, type Sent } from "./billing-fake";
import { harness, wait } from "./harness";
import samples from "./samples/room-requests.json";
import { outside } from "./worker";

const line = { line: "hi" };
const sampleRoom = (env as unknown as Env).ROOMS.idFromName("SAMPLESAMP").toString();

it("真的房間送出去的，跟共用樣本逐欄相同", async () => {
  const rooms = harness(false, async () => ({ text: "ok" }));
  const a = rooms.person("A"), b = rooms.person("B");
  const { code } = await a.sdk.room.create({ capacity: 6 });
  await b.sdk.room.join({ code });
  await rooms.settle();
  const two = b.sdk.room.info()!.self;
  const { ai } = a.sdk.room;
  await rooms.advance(3_000);

  await ai.run("seat_1", {}, { step: "day1" });
  await ai.run("seat_1", {}, { step: "day1" });
  await ai.run("seat_1", line, { step: "day1", instance: "p1", to: "everyone" });
  await ai.run("seat_1", line, { step: "day1", instance: "p2", to: [two] });
  const { seq } = await b.tap(() => b.sdk.room.send({ redo: { context: "seat_1", step: "day1" } }));
  await rooms.settle();
  await ai.run("seat_1", {}, { step: "day1", retry: seq! });
  await ai.run("seat_1", {}, { step: "day1", retry: "again" });
  await ai.run("seat_1", line, { step: " night 1 ", instance: "p3", to: "lead", worldbooks: ["rules_book"], label: "Wolf", messages: [{ role: "user", content: "Who do you pick?" }] });
  a.hide(true); b.hide(true);
  await rooms.settle(); await rooms.advance(600_000);
  await expect(ai.run("seat_1", line, { step: "day2" })).rejects.toMatchObject({ code: "PAUSED" });
  a.hide(false); await a.tap();
  await rooms.settle();
  await ai.run("seat_1", line, { step: "day2" });
  await rooms.settle();

  // 每次跑都不一樣的只有這些：房間與成員的編號、名單版次、那則訊息是第幾則
  const names = new Map([[a.sdk.room.info()!.self, "m_lead"], [two, "m_two"]]);
  const plain = ({ path, body }: Sent) => JSON.parse(JSON.stringify({ path, body: { ...body, roomId: "room", revision: 1, ...(body.retryId === `m${seq}` ? { retryId: "m42" } : {}) } }), (_k, v) => (typeof v === "string" ? names.get(v) ?? v : v)) as { path: string; body: unknown };
  const real = rooms.billing!.sent.filter((s) => s.path === "call").map(plain);
  expect(real).toEqual(samples.map(({ path, body }) => ({ path, body })));
  expect(rooms.billing!.problems).toEqual([]);
});

it("假的計費伺服器對每一則樣本的回答，跟樣本寫的一樣", async () => {
  const billing = fakeBilling(async () => ({ text: "ok" }));
  try {
    const { roomId: _r, action: _a, ...first } = samples[0].body;
    billing.open({ roomId: sampleRoom, revision: 1, leaderTerm: 1, ended: false, members: first.members });
    const ids: unknown[] = [];
    for (const { name, path, body, expect: want } of samples as Array<{ name: string; path: string; body: object; expect: { status: number; reason?: string; sameCallAs?: number } }>) {
      const raw = JSON.stringify({ ...body, roomId: sampleRoom });
      const reply = await outside.billing!(`https://billing.test/open/v1/hosting/rooms/${path}`, { method: "POST", headers: { "Harbor-Signature": await signBody(secrets.BILLING_SECRET, raw, Date.now()) }, body: raw });
      const got = await reply.json<Record<string, unknown>>();
      ids.push(got.callId);
      expect([name, reply.status, got.reason]).toEqual([name, want.status, want.reason]);
      expect(ids.indexOf(got.callId), name).toBe(want.sameCallAs ?? ids.length - 1);
      while (billing.busy()) await wait(1);
    }
    expect(billing.problems).toEqual([]);
  } finally { billing.stop(); }
});
