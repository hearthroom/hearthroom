/** 房間服務與計費伺服器之間：簽章、補送、對不上時怎麼辦、房間結束後怎麼收尾。 */
import { env, evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { checkBody, signBody } from "../../shared/harbor-signature";
import type { Env } from "../src/room";
import { notify, type Sent } from "./billing-fake";
import { harness, stubOf, wait } from "./harness";

const idOf = (code: string) => (env as unknown as Env).ROOMS.idFromName(code).toString();
const tables = (code: string) => runInDurableObject(stubOf(code), (_o, state) => state.storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\' ORDER BY name").toArray().map((r) => r.name));
const waiting = (code: string) => runInDurableObject(stubOf(code), (_o, state) => state.storage.sql.exec("SELECT 1 FROM roster").toArray().length);
const said = async ({ step }: { step: string }) => ({ text: `said ${step}` });
const table = async (names = ["A", "B"], ai: Parameters<typeof harness>[1] = said) => {
  const rooms = harness(false, ai);
  const people = names.map((n) => rooms.person(n));
  const { code } = await people[0].sdk.room.create({ capacity: 6 });
  for (const p of people.slice(1)) await p.sdk.room.join({ code });
  await rooms.settle();
  return { rooms, people, code, billing: rooms.billing! };
};
const members = (sent: Sent[]) => sent.filter((s) => s.path === "members").map((s) => s.body);
const down = () => new Response(null, { status: 503 });

describe("計費伺服器送來的", () => {
  it("簽章：改過的、過期的、用別把密鑰的都不收；換密鑰時舊的還收", async () => {
    const now = Date.now();
    const raw = '{"action":"hold"}';
    const good = await signBody("new", raw, now);
    expect(good).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    expect(await Promise.all([
      checkBody("new", good, raw, now), checkBody("new,old", await signBody("old", raw, now), raw, now), checkBody("new", good, raw, now + 299_000),
      checkBody("new", good, `${raw} `, now), checkBody("new", good, raw, now + 302_000), checkBody("other", good, raw, now), checkBody(undefined, good, raw, now), checkBody("", good, raw, now), checkBody("new", null, raw, now),
    ])).toEqual([true, true, true, false, false, false, false, false, false]);
  });

  it("門口：沒簽好的 401、編號不對的 400；不認得的種類照收；沒有這間房時各回各的，也不留資料", async () => {
    const roomId = idOf("DDDDDDDDDD");
    const say = async (body: Record<string, unknown>, header?: string) => { const r = await notify(body, header); return [r.status, r.status === 200 ? await r.json() : null]; };
    expect(await say({ action: "hold", roomId, callId: "c" }, "t=1,v1=00")).toEqual([401, null]);
    expect(await say({ action: "hold", roomId: "nope", callId: "c" })).toEqual([400, null]);
    expect(await say({ action: "hold", roomId })).toEqual([400, null]);
    expect(await say({ action: "later", roomId })).toEqual([200, {}]);
    expect(await say({ action: "funding", roomId, revision: 1, ai: { status: "ready" }, funding: null })).toEqual([200, {}]);
    expect(await say({ action: "hold", roomId, callId: "c", bytes: 1 })).toEqual([200, { held: false }]);
    expect(await say({ action: "result", roomId, callId: "c", ai: { id: "x", source: "card" }, step: "1", retryId: null, to: "lead", status: "complete", content: "" })).toEqual([200, { ended: true }]);
    expect(await tables("DDDDDDDDDD")).toEqual([]);
  });

  it("結果先存好才回；同一份重送只存一次", async () => {
    const { rooms, people: [a], code } = await table();
    const result = { action: "result", roomId: idOf(code), callId: "late", ai: { id: "dm", source: "card" }, step: "9", retryId: null, to: "everyone", status: "complete", reasonCode: "", content: "hello", toolResult: null };
    for (let i = 0; i < 2; i += 1) expect(await (await notify(result)).json()).toEqual({ stored: true });
    await evictDurableObject(stubOf(code)).catch(() => {});
    await rooms.settle();
    expect((await a.sdk.room.messages()).items.map((m) => [m.from, m.text])).toEqual([[null, "hello"]]);
  });
});

describe("送給計費伺服器的", () => {
  it("名單帶整份與帳號編號；帳號編號不會出現在給頁面的任何東西裡", async () => {
    const { rooms, people: [a, b], code, billing } = await table();
    const last = members(billing.sent).at(-1)!;
    expect(last).toMatchObject({ action: "members", roomId: idOf(code), leaderTerm: 1, ended: false, members: [{ accountNumId: 10_001, status: "present" }, { accountNumId: 10_002, status: "present" }] });
    expect(JSON.stringify([a.sdk.room.info(), a.sdk.room.members(), b.sdk.room.members()])).not.toMatch(/1000[12]|accountNumId/);
    expect(JSON.stringify(await runInDurableObject(stubOf(code), (_o, s) => ["meta", "members", "log"].flatMap((t) => s.storage.sql.exec(`SELECT json FROM ${t}`).toArray())))).not.toMatch(/accountNumId/);
    await a.sdk.room.ai.run("dm", { day: 1 }, { step: "1" });
    expect(billing.sent.filter((s) => s.path === "call").map(({ body }) => [body.by, body.retryId, "byConfirmed" in body, body.ai])).toEqual([[10_001, undefined, false, { id: "dm", source: "card" }]]);
    await rooms.settle();
    expect(billing.problems).toEqual([]);
  });

  it("名單沒送成就留著，房間睡過也一樣，由鬧鐘補送；送到就清掉", async () => {
    const { rooms, people: [, b], code, billing } = await table();
    billing.rig.reply = ({ path }) => (path === "members" ? down() : null);
    b.sdk.room.leave();
    await rooms.settle();
    expect(await waiting(code)).toBe(1);
    await evictDurableObject(stubOf(code)).catch(() => {});
    billing.rig.reply = null;
    const before = members(billing.sent).length;
    await rooms.advance(31_000);
    await rooms.settle();
    const again = members(billing.sent).slice(before);
    expect(again.at(-1)!.members.map((m) => m.status)).toContain("left");
    expect(await waiting(code)).toBe(0);
    expect(billing.problems).toEqual([]);
  });

  it("名單太舊被整個拒絕：換新的版次再送一次，卡片感覺不到", async () => {
    const { rooms, people: [a], billing } = await table();
    let refused = 0;
    billing.rig.reply = ({ path }) => (path === "call" && !refused++ ? Response.json({ error: "room_report_stale" }, { status: 409 }) : null);
    expect(await a.sdk.room.ai.run("dm", {}, { step: "1" })).toMatchObject({ status: "complete" });
    const [first, second] = billing.sent.filter((s) => s.path === "call").map((s) => s.body.revision);
    expect(second).toBeGreaterThan(first);
    await rooms.settle();
  });

  it("連不到、或回 503：NETWORK，不算數；同一步再叫就好", async () => {
    const { rooms, people: [a], billing } = await table();
    for (const reply of [down, () => Promise.reject(new TypeError("offline"))]) {
      billing.rig.reply = ({ path }) => (path === "call" ? reply() : null);
      await expect(a.sdk.room.ai.run("dm", {}, { step: "1" })).rejects.toMatchObject({ code: "NETWORK" });
    }
    billing.rig.reply = null;
    expect(await a.sdk.room.ai.run("dm", {}, { step: "1" })).toMatchObject({ status: "complete", reused: false });
    expect(billing.calls).toHaveLength(1);
    await rooms.settle();
  });

  it("計費伺服器回得很慢時，房間照常說話", async () => {
    const { rooms, people: [a, b], billing } = await table();
    let release!: () => void;
    const held = new Promise<null>((resolve) => { release = () => resolve(null); });
    billing.rig.reply = ({ path }) => (path === "call" ? held : null);
    const run = a.sdk.room.ai.run("dm", {}, { step: "1" });
    await b.sdk.room.send({ text: "still here", keep: true });
    for (let i = 0; i < 200 && !a.sdk.room.connection; i += 1) await wait(5);
    expect((await a.sdk.room.messages()).items.map((m) => m.text)).toEqual(["still here"]);
    release();
    expect(await run).toMatchObject({ status: "complete" });
    await rooms.settle();
  });

  it("太頻繁的拒絕換成還要等多久；秒、毫秒、日期都看得懂", async () => {
    const { rooms, people: [a], billing } = await table();
    for (const at of [(now: number) => now + 5_000, (now: number) => Math.floor(now / 1000) + 5, (now: number) => new Date(now + 5_000).toISOString()]) {
      billing.rig.reply = ({ path }) => (path === "call" ? Response.json({ error: "room_call_refused", reason: "too_often", retryAt: at(Date.now()) }, { status: 409 }) : null);
      const e = await a.sdk.room.ai.run("dm", {}, { step: "1" }).catch((x: unknown) => x) as { code: string; data: { retryAfterMs: number } };
      expect(e.code).toBe("RATE_LIMITED");
      expect(e.data.retryAfterMs).toBeGreaterThan(3_900);
      expect(e.data.retryAfterMs).toBeLessThanOrEqual(5_000);
    }
    await rooms.settle();
  });
});

describe("房間結束", () => {
  it("最後一份名單帶 ended；送到後沒有別的要留就全刪", async () => {
    const { rooms, people: [a], code, billing } = await table();
    await a.sdk.room.ai.run("dm", {}, { step: "1", to: "lead" });
    billing.rig.reply = ({ path }) => (path === "members" ? down() : null);
    await a.sdk.room.end();
    await rooms.settle();
    expect(members(billing.sent).at(-1)).toMatchObject({ ended: true, members: [{ accountNumId: 10_001 }, { accountNumId: 10_002 }] });
    // 只剩補送要的與說過的文字；帳號、呼叫紀錄當場就刪
    expect(await tables(code)).toEqual(["log", "roster", "trace"]);
    billing.rig.reply = null;
    await rooms.advance(31_000);
    await rooms.settle();
    expect(members(billing.sent).at(-1)!.ended).toBe(true);
    expect(await tables(code)).toEqual(["log", "trace"]);
  });

  it("沒說過話的房間：名單送到就什麼都不留", async () => {
    const { rooms, people: [a], code } = await table(["A"]);
    await a.sdk.room.end();
    await rooms.settle();
    expect(await tables(code)).toEqual([]);
  });

  it("一直送不到：保留期滿就放棄，記一筆看得到的計數", async () => {
    const { rooms, people: [a], code, billing } = await table(["A"]);
    const points: unknown[] = [];
    billing.rig.reply = down;
    await a.sdk.room.end();
    await rooms.settle();
    await runInDurableObject(stubOf(code), (o) => { (o as unknown as { env: Env }).env = { ...(env as unknown as Env), ROOM_EVENTS: { writeDataPoint: (p: { blobs: unknown[] }) => { points.push(p.blobs); } } as never }; });
    vi.setSystemTime(Date.now() + 25 * 3_600_000);
    await runDurableObjectAlarm(stubOf(code));
    expect(points).toContainEqual(["roster", "abandoned"]);
    expect(await tables(code)).toEqual([]);
  });
});

it("房間共同 AI 之前就開著的房間：醒來照常，也能補開 AI", async () => {
  const { rooms, people: [a], code } = await table();
  await runInDurableObject(stubOf(code), (_o, s) => { for (const t of ["calls", "accounts", "roster", "pay"]) s.storage.sql.exec(`DROP TABLE ${t}`); });
  await evictDurableObject(stubOf(code)).catch(() => {});
  await a.sdk.room.send({ text: "hi", keep: true });
  await rooms.settle();
  expect((await a.sdk.room.messages()).items.map((m) => m.text)).toEqual(["hi"]);
  // 帳號編號要等房主下一次進房才知道
  expect(await stubOf(code).aiRoster()).toBe(null);
  a.reload();
  await a.window().sdk.room.join({ code });
  await rooms.settle();
  expect(await stubOf(code).aiRoster()).toMatchObject({ host: 10_001, roster: { roomId: idOf(code), members: [{ accountNumId: 10_001 }] } });
});

describe("誰在支付", () => {
  const last = (rooms: ReturnType<typeof harness>, name: string) => rooms.pays.filter((p) => p.name === name).at(-1);
  it("狀態一變就通知每一頁，只帶房間編號與版次；晚到的人、睡過之後重連的也拿得到最新的，舊的通知不算", async () => {
    const { rooms, people: [a, b], code } = await table();
    const roomId = idOf(code);
    const say = async (revision: number, funding: unknown) => { expect((await notify({ action: "funding", roomId, revision, ai: { status: "ready" }, funding })).status).toBe(200); await rooms.settle(); };
    const me = a.sdk.room.info()!.self;
    await say(50, { mode: "host", payers: [me] });
    expect(["A", "B"].map((n) => last(rooms, n))).toEqual(["A", "B"].map((name) => ({ name, t: "pay", roomId, revision: 50 })));
    const before = rooms.pays.length;
    await say(49, null);
    expect(rooms.pays).toHaveLength(before);
    await evictDurableObject(stubOf(code)).catch(() => {});
    const c = rooms.person("C");
    await c.sdk.room.join({ code });
    await rooms.settle();
    expect(last(rooms, "C")).toEqual({ name: "C", t: "pay", roomId, revision: 50 });
    // 卡片看得到的東西裡沒有房間編號
    expect(JSON.stringify([a, b, c].map((p) => [p.sdk.room.info(), p.sdk.room.members(), p.sdk.room.ai.status()]))).not.toContain(roomId);
  });

  it("邀請頁說得出誰在支付：只有名字與頭像；沒人付、付的人走了就沒有", async () => {
    const { rooms, people: [a, b], code } = await table();
    const outsider = rooms.person("C");
    const say = async (revision: number, funding: unknown) => { await notify({ action: "funding", roomId: idOf(code), revision, ai: { status: "ready" }, funding }); await rooms.settle(); };
    const seen = async () => (await outsider.preview(code) as unknown as { funding: unknown }).funding;
    expect(a.sdk.room.info()).not.toBe(null);
    await say(60, { mode: "host", payers: [b.sdk.room.info()!.self] });
    expect(await seen()).toEqual({ mode: "host", payers: [{ name: "B", avatarUrl: expect.any(String) }] });
    await say(61, null);
    expect(await seen()).toBe(null);
  });
});

it("沒接計費伺服器：沒有名單可開局，也什麼都不送", async () => {
  const { rooms, people: [a, b], code, billing } = await table();
  await runInDurableObject(stubOf(code), (o) => { (o as unknown as { env: Env }).env = { ...(env as unknown as Env), BILLING_URL: undefined }; });
  const before = billing.sent.length;
  expect(await stubOf(code).aiRoster()).toBe(null);
  b.sdk.room.leave();
  await rooms.settle();
  expect(billing.sent.length).toBe(before);
  expect(a.sdk.room.members()).toHaveLength(1);
});

it("再來一局：房主的帳號編號跟著過去，新的房間也開得了局", async () => {
  const { rooms, people: [a], billing } = await table();
  await a.sdk.room.next();
  await rooms.settle();
  const last = members(billing.sent).filter((m) => !m.ended).at(-1)!;
  expect(last.members).toContainEqual(expect.objectContaining({ accountNumId: 10_001, status: "present" }));
  expect(await a.sdk.room.ai.run("dm", {}, { step: "1" })).toMatchObject({ status: "complete", reused: false });
  await rooms.settle();
  expect(billing.problems).toEqual([]);
});
