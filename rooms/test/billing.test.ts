/** 房間服務與計費伺服器之間：簽章、補送、對不上時怎麼辦、房間結束後怎麼收尾。 */
import { env, evictDurableObject, runDurableObjectAlarm, runInDurableObject, SELF } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { checkBody, signBody } from "../../shared/harbor-signature";
import roomsWorker from "../src/index";
import type { Env } from "../src/room";
import { notify, secrets, type Sent } from "./billing-fake";
import { harness, stubOf, wait } from "./harness";
import { outside } from "./worker";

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
    const attemptId = "11111111-1111-4111-a111-111111111111";
    const progress = { action: "progress", roomId, callId: "c", text: "a", attemptId, to: "everyone" };
    expect(await say(progress)).toEqual([200, { ended: true }]);
    for (const bad of [{ attemptId: undefined }, { attemptId: "bad" }, { to: undefined }, { to: [1] }]) expect(await say({ ...progress, ...bad })).toEqual([400, null]);
    for (const text of [undefined, 1, "x".repeat(65_537)]) expect(await say({ ...progress, text })).toEqual([400, null]);
    expect(await say({ action: "result", roomId, callId: "c", ai: { id: "x", source: "card" }, step: "1", retryId: null, to: "lead", status: "complete", content: "" })).toEqual([200, { ended: true }]);
    expect(await tables("DDDDDDDDDD")).toEqual([]);
  });

  it("寫到一半的字：在寫就轉給看得到的人，不存檔；寫完之後再來的說已經結束", async () => {
    let finish = (_: { text: string }) => {};
    const { rooms, people: [a, b], code } = await table(["A", "B"], () => new Promise((done) => { finish = done; }));
    const run = a.sdk.room.ai.run("dm", {}, { step: "1", to: "everyone" });
    await rooms.settle();
    const { callId, attemptId } = await runInDurableObject(stubOf(code), (_o, s) => JSON.parse(String(s.storage.sql.exec("SELECT json FROM calls").one().json)) as { callId: string; attemptId: string });
    const says = async (text: string) => (await notify({ action: "progress", roomId: idOf(code), callId, attemptId, to: "everyone", text })).json();
    const mismatch = { action: "result", roomId: idOf(code), callId, attemptId, ai: { id: "dm", source: "card" }, step: "1", retryId: null, to: "lead", status: "complete", content: "不一致" };
    expect(await (await notify(mismatch)).json()).toEqual({ stored: false });
    expect(await says("雨停")).toEqual({});
    await rooms.settle();
    expect(b.sdk.room.ai.running()[0].text).toBe("雨停");
    expect(await runInDurableObject(stubOf(code), (_o, s) => ["meta", "log", "calls"].flatMap((t) => s.storage.sql.exec(`SELECT json FROM ${t}`).toArray()).some((r) => String(r.json).includes("雨停")))).toBe(false);
    finish({ text: "雨停了" });
    await run;
    expect(await says("雨停了，")).toEqual({ ended: true });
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

  it("房主開下一間（next）時名單帶 roundEnded: true；多位分攤付款人通知與 preview 都正確", async () => {
    const { rooms, people: [a, b], code, billing } = await table();
    // 通知多位分攤付款人
    const aId = a.sdk.room.info()!.self;
    const bId = b.sdk.room.info()!.self;
    expect(await (await notify({ action: "funding", roomId: idOf(code), revision: 5, ai: { status: "ready" }, funding: { mode: "split", payers: [aId, bId] } })).json()).toEqual({});
    const preview = await stubOf(code).preview("acc-c");
    expect(preview?.funding).toEqual({ mode: "split", payers: [{ name: "A", avatarUrl: "" }, { name: "B", avatarUrl: "" }] });
    // 已離開的分攤者不應出現在進房前預覽（即使通知名單仍含他）
    b.sdk.room.leave();
    await rooms.settle();
    const previewAfterLeave = await stubOf(code).preview("acc-c");
    expect(previewAfterLeave?.funding).toEqual({ mode: "split", payers: [{ name: "A", avatarUrl: "" }] });
    // 房主開下一間 -> 送出 roundEnded: true
    const before = members(billing.sent).length;
    await a.sdk.room.next();
    await rooms.settle();
    const after = members(billing.sent).slice(before);
    expect(after.some((m) => m.roundEnded === true)).toBe(true);
    // 最後結房時省略 roundEnded 與 offlineSince（相容舊計費讀端且能收斂）
    const beforeEnd = members(billing.sent).length;
    await a.sdk.room.end();
    await rooms.settle();
    const endedMsg = members(billing.sent).slice(beforeEnd).at(-1)!;
    expect(endedMsg.ended).toBe(true);
    expect(endedMsg.roundEnded).toBeUndefined();
    expect(endedMsg.members.every((m) => m.offlineSince === undefined)).toBe(true);
    expect(billing.problems).toEqual([]);
  });

  it("保留房開下一間時，分攤結束、休眠次數和原始離線時間可同時送達", async () => {
    const rooms = harness(false, said, undefined, 30);
    const a = rooms.person("A"), b = rooms.person("B");
    const { code } = await a.sdk.room.create({ capacity: 4, keep: true });
    await b.sdk.room.join({ code });
    await rooms.settle();
    const bId = b.sdk.room.info()!.self;
    b.disconnect();
    await rooms.advance(60_000);
    await rooms.settle();
    const before = members(rooms.billing!.sent).at(-1)!;
    const offlineSince = before.members.find((m) => m.memberId === bId)?.offlineSince;
    expect(offlineSince).toEqual(expect.any(String));
    expect(before.roundEnded).toBeUndefined();
    await a.sdk.room.next();
    await rooms.settle();
    const after = members(rooms.billing!.sent).filter((m) => m.roomId === before.roomId).at(-1)!;
    expect(after).toMatchObject({ ended: false, roundEnded: true, sleeping: false, sleepCount: 0 });
    expect(after.revision).toBeGreaterThan(before.revision);
    expect(after.members.find((m) => m.memberId === bId)).toMatchObject({ status: "offline", offlineSince });
    expect(rooms.billing!.problems).toEqual([]);
  });

  it("成員斷線時名單晚到 11 分鐘：送出的 offlineSince 仍是原始斷線時間，重送不會刷新", async () => {
    const { rooms, people: [, b], billing } = await table();
    const bId = b.sdk.room.info()!.self;
    const disconnectAt = Date.now();
    billing.rig.reply = ({ path }) => (path === "members" ? down() : null);
    b.disconnect();
    await rooms.settle();
    // 模擬名單失敗並延遲 11 分鐘後才恢復
    await rooms.advance(11 * 60_000);
    billing.rig.reply = null;
    const before = members(billing.sent).length;
    await rooms.advance(60_000);
    await rooms.settle();
    const delivered = members(billing.sent).slice(before).at(-1)!;
    const mb = delivered.members.find((m) => m.memberId === bId)!;
    expect(mb.status).toBe("offline");
    expect(typeof mb.offlineSince).toBe("string");
    const parsed = Date.parse(mb.offlineSince!);
    expect(Number.isFinite(parsed)).toBe(true);
    // 離線起算點必須接近原始斷線時間，不可被 11 分鐘後的補送時間刷新
    expect(Math.abs(parsed - disconnectAt)).toBeLessThan(10_000);
    expect(Date.now() - parsed).toBeGreaterThanOrEqual(11 * 60_000);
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

  it.each(["call", "stop"] as const)("問的途中換了主控：舊主控者的 %s 不會帶著新的任期再送", async (kind) => {
    let write!: () => void;
    const { rooms, people: [a, b], billing } = await table(["A", "B"], () => new Promise((resolve) => { write = () => resolve({ text: "ok" }); }));
    const stop = new AbortController();
    const first = kind === "stop" ? a.sdk.room.ai.run("dm", {}, { step: "1", signal: stop.signal }).catch((e: { code: string }) => e.code) : null;
    await rooms.settle();
    let refuse!: () => void;
    const held = new Promise<void>((resolve) => { refuse = resolve; });
    billing.rig.reply = ({ path }) => (path === kind && billing.sent.filter((s) => s.path === kind).length === 1 ? held.then(() => Response.json({ error: "room_report_stale" }, { status: 409 })) : null);
    const run = kind === "stop" ? (stop.abort(), first) : a.sdk.room.ai.run("dm", {}, { step: "1" }).catch((e: { code: string }) => e.code);
    for (let i = 0; i < 400 && !billing.sent.some((s) => s.path === kind); i += 1) await wait(5);
    await a.sdk.room.lead.pass(b.sdk.room.info()!.self);
    refuse();
    expect(await run).toBe("NOT_ALLOWED");
    await rooms.settle();
    expect(b.sdk.room.lead.get().self).toBe(true);
    expect(billing.sent.filter((s) => s.path === kind)).toHaveLength(1);
    if (kind === "stop") { expect(b.sdk.room.ai.running()).toHaveLength(1); write(); await rooms.settle(); } else expect(billing.calls).toEqual([]);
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

describe("站方的開關", () => {
  const closed = async (run: Promise<unknown>) => { const e = await run.catch((x: unknown) => x) as { code: string; data: unknown }; return [e.code, e.data]; };
  const off = ["AI_UNAVAILABLE", { status: "off" }];
  const paths = (sent: Sent[]) => sent.filter((s) => s.path !== "members").map((s) => s.path);

  it("進行中關掉：正在寫的照寫完，新的叫不出去；全房看到 off，真人照玩；打開後不用重進，同一步再叫", async () => {
    let write!: () => void;
    const { rooms, code, people: [a, b], billing } = await table(["A", "B"], ({ step }) => (step === "1" ? new Promise((resolve) => { write = () => resolve({ text: "one" }); }) : { text: `said ${step}` }));
    const hostKey = await stubOf(code).aiHostKey();
    expect(hostKey).toBeTruthy();
    const asked: string[][] = [];
    let open = true;
    outside.gate = async (people) => { asked.push(people); return open; };
    const first = a.sdk.room.ai.run("dm", {}, { step: "1", to: "everyone" });
    await rooms.settle();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toEqual([hostKey]);
    open = false;
    expect(await closed(a.sdk.room.ai.run("dm", {}, { step: "2" }))).toEqual(off);
    await rooms.settle();
    expect([a, b].map((p) => p.sdk.room.ai.status())).toEqual(["off", "off"]);
    // 已經知道關著：不再送，也不靠頁面自己停
    expect(await closed(a.sdk.room.ai.run("dm", {}, { step: "2" }))).toEqual(off);
    expect(paths(billing.sent)).toEqual(["call"]);
    await b.sdk.room.send({ text: "still playing" });
    write();
    await rooms.settle();
    expect(await first).toMatchObject({ status: "complete", text: "one" });
    expect((await b.sdk.room.messages()).items.map((m) => m.text)).toEqual(["still playing", "one"]);
    open = true;
    await rooms.advance(21_000);
    await rooms.settle();
    expect([a, b].map((p) => p.sdk.room.ai.status())).toEqual(["ready", "ready"]);
    expect(await a.sdk.room.ai.run("dm", {}, { step: "2" })).toMatchObject({ status: "complete", text: "said 2" });
  });

  it("沒有人叫 AI 也會停：關掉後 25 秒內全房是 off；沒開 AI 的房間不問", async () => {
    const { rooms, people: [a, b] } = await table();
    await rooms.advance(120_000);
    await rooms.settle();
    outside.gate = async () => false;
    await rooms.advance(21_000);
    await rooms.settle();
    expect([a, b].map((p) => p.sdk.room.ai.status())).toEqual(["off", "off"]);
    let asked = 0;
    outside.gate = async () => { asked += 1; return true; };
    const plain = harness();
    const c = plain.person("C");
    await c.sdk.room.create({ capacity: 2 });
    await plain.settle();
    await plain.advance(61_000);
    await plain.settle();
    expect(asked).toBe(0);
  });

  /** 主站最近一次說「開」以後過了多久。 */
  const later = async (rooms: Awaited<ReturnType<typeof table>>["rooms"], ms: number) => { await rooms.advance(ms); await rooms.settle(); };

  it("問不到、答得不對、太久沒回、主站還沒有這個方法：最近沒確認過開著就當作關；5 秒後再問，好了就回來", async () => {
    const { rooms, people: [a], billing } = await table(["A"]);
    outside.gate = null;
    await later(rooms, 40_000);
    for (const gate of [() => Promise.reject(new Error("down")), async () => "yes", () => new Promise(() => {}), null] as Array<typeof outside.gate>) {
      outside.gate = async () => true;
      await later(rooms, 5_500);
      expect(a.sdk.room.ai.status()).toBe("ready");
      outside.gate = gate;
      vi.setSystemTime(Date.now() + 25_000);
      expect(await closed(a.sdk.room.ai.run("dm", {}, { step: "1" }))).toEqual(off);
      expect(a.sdk.room.ai.status()).toBe("off");
    }
    expect(paths(billing.sent)).toEqual([]);
  }, 30_000);

  it("主站慢了 7 秒：剛確認過開著就照開，全房看到的狀態一直沒變；晚到的「開」也算數", async () => {
    const { rooms, people: [a, b], billing } = await table();
    const seen: string[] = [];
    b.sdk.on("room:ai", (e) => { seen.push(e.status); });
    expect(await a.sdk.room.ai.run("dm", {}, { step: "1" })).toMatchObject({ status: "complete" });
    outside.gate = async () => { await wait(7_000); return true; };
    const started = performance.now();
    expect(await a.sdk.room.ai.run("dm", {}, { step: "2" })).toMatchObject({ status: "complete" });
    expect(performance.now() - started).toBeLessThan(2_900);
    await later(rooms, 15_000);
    await wait(6_000);
    await rooms.settle();
    // 上一次確認是 15 秒前的那一問；再過 15 秒，靠的是它
    outside.gate = () => new Promise(() => {});
    vi.setSystemTime(Date.now() + 15_000);
    expect(await a.sdk.room.ai.run("dm", {}, { step: "3" })).toMatchObject({ status: "complete" });
    expect(paths(billing.sent)).toEqual(["call", "call", "call"]);
    expect(seen).not.toContain("off");
  }, 40_000);

  it("主站完全不回：從最近一次確認算起 24 秒內照開，過了就停；沒有人叫也會停", async () => {
    const { rooms, people: [a, b], billing } = await table();
    expect(await a.sdk.room.ai.run("dm", {}, { step: "1" })).toMatchObject({ status: "complete" });
    outside.gate = () => new Promise(() => {});
    vi.setSystemTime(Date.now() + 23_000);
    expect(await a.sdk.room.ai.run("dm", {}, { step: "2" })).toMatchObject({ status: "complete" });
    vi.setSystemTime(Date.now() + 1_500);
    expect(await closed(a.sdk.room.ai.run("dm", {}, { step: "3" }))).toEqual(off);
    await rooms.settle();
    expect([a, b].map((p) => p.sdk.room.ai.status())).toEqual(["off", "off"]);
    expect(paths(billing.sent)).toEqual(["call", "call"]);
    outside.gate = async () => true;
    await later(rooms, 5_500);
    expect(b.sdk.room.ai.status()).toBe("ready");
    outside.gate = () => new Promise(() => {});
    await later(rooms, 21_000);
    await later(rooms, 6_000);
    await wait(7_000);
    await rooms.settle();
    expect(b.sdk.room.ai.status()).toBe("off");
  }, 60_000);

  it("慢的時候剛好被關掉：晚到的「關」一到就停；比它早問的「開」不能再打開", async () => {
    const { rooms, people: [a, b], billing } = await table();
    expect(await a.sdk.room.ai.run("dm", {}, { step: "1" })).toMatchObject({ status: "complete" });
    outside.gate = async () => { await wait(4_000); return true; };
    const early = a.sdk.room.ai.run("dm", {}, { step: "2" });
    await wait(500);
    vi.setSystemTime(Date.now() + 500);
    outside.gate = async () => { await wait(2_200); return false; };
    const late = a.sdk.room.ai.run("dm", {}, { step: "3" });
    // 那時都還不知道關了，剛確認過開著
    expect([await early, await late]).toMatchObject([{ status: "complete" }, { status: "complete" }]);
    await wait(1_500);
    await rooms.settle();
    expect([a, b].map((p) => p.sdk.room.ai.status())).toEqual(["off", "off"]);
    await wait(2_000);
    await rooms.settle();
    expect(b.sdk.room.ai.status()).toBe("off");
    // 已經說過關：主站再慢，也不靠先前的「開」
    outside.gate = () => new Promise(() => {});
    expect(await closed(a.sdk.room.ai.run("dm", {}, { step: "4" }))).toEqual(off);
    expect(paths(billing.sent)).toEqual(["call", "call", "call"]);
  }, 30_000);

  it("房間睡過去再醒，還記得剛確認過開著", async () => {
    const { rooms, people: [a], code, billing } = await table(["A"]);
    expect(await a.sdk.room.ai.run("dm", {}, { step: "1" })).toMatchObject({ status: "complete" });
    await rooms.settle();
    await evictDurableObject(stubOf(code)).catch(() => {});
    outside.gate = () => new Promise(() => {});
    vi.setSystemTime(Date.now() + 10_000);
    expect(await a.sdk.room.ai.run("dm", {}, { step: "2" })).toMatchObject({ status: "complete" });
    expect(paths(billing.sent)).toEqual(["call", "call"]);
  }, 20_000);

  it("關著的時候重新整理、房間睡醒，看到的還是 off；支付狀態變了也是", async () => {
    const { rooms, people: [a], code } = await table(["A"]);
    outside.gate = async () => false;
    await closed(a.sdk.room.ai.run("dm", {}, { step: "1" }));
    await rooms.settle();
    await evictDurableObject(stubOf(code)).catch(() => {});
    rooms.ai.setStatus(code, "needs_payer");
    await rooms.settle();
    expect(a.sdk.room.ai.status()).toBe("off");
    const again = a.reload();
    await again.sdk.room.join({ code });
    await rooms.settle();
    expect(again.sdk.room.ai.status()).toBe("off");
    outside.gate = async () => true;
    await rooms.advance(21_000);
    await rooms.settle();
    expect(again.sdk.room.ai.status()).toBe("needs_payer");
  });

  it("等開關的時候換了主控：舊主控者的呼叫不送", async () => {
    const { rooms, people: [a, b], billing } = await table();
    let asked = 0, answer: boolean | undefined;
    // 由房間自己等，才是它收到答案的樣子
    outside.gate = async () => { asked += 1; while (answer === undefined) await wait(5); return answer; };
    const run = a.sdk.room.ai.run("dm", {}, { step: "1" }).catch((e: { code: string }) => e.code);
    for (let i = 0; i < 400 && !asked; i += 1) await wait(5);
    await a.sdk.room.lead.pass(b.sdk.room.info()!.self);
    answer = true;
    expect(await run).toBe("NOT_ALLOWED");
    await rooms.settle();
    expect(paths(billing.sent)).toEqual([]);
  });

  it("分組開關一律以原開房者為準：原房主離開移交後仍查原房主；不存在的房 aiHostKey 回 null；關掉期間 preview 不顯示支付者", async () => {
    const { rooms, code, people: [a, b] } = await table(["A", "B"]);
    const hostKey = await stubOf(code).aiHostKey();
    expect(hostKey).toBeTruthy();
    expect(await stubOf("ZZZZZZZZZZ").aiHostKey()).toBe(null);
    expect(await tables("ZZZZZZZZZZ")).toEqual([]);

    // 站方開著且有支付者時，preview 帶支付者
    rooms.ai.setPayer(code, a);
    await rooms.settle();
    const beforePreview = await stubOf(code).preview("outsider-c");
    expect(beforePreview?.funding).toMatchObject({ mode: "host", payers: [{ name: "A" }] });

    // 站方關掉後，preview 不再顯示支付者；重開後恢復
    outside.gate = async () => false;
    await rooms.advance(21_000);
    await rooms.settle();
    expect((await stubOf(code).preview("outsider-c"))?.funding).toBe(null);
    outside.gate = async () => true;
    await rooms.advance(21_000);
    await rooms.settle();
    expect((await stubOf(code).preview("outsider-c"))?.funding).toMatchObject({ mode: "host", payers: [{ name: "A" }] });

    // 原房主 A 離開、房主移交給 B 後，開關詢問仍只送原開房者 A（不送 B）
    await a.sdk.room.leave();
    await rooms.settle();
    expect(b.sdk.room.info()!.host).toBe(b.sdk.room.info()!.self);
    expect(await stubOf(code).aiHostKey()).toBe(hostKey);
    const asked: string[][] = [];
    outside.gate = async (people) => { asked.push(people); return people.includes(hostKey!); };
    expect(await b.sdk.room.ai.run("dm", {}, { step: "after-leave" })).toMatchObject({ status: "complete" });
    expect(asked).toEqual([[hostKey]]);
  });

  it("原開房者帳號紀錄不存在時直接當關，不送空名單去問主站", async () => {
    const { rooms, code, people: [a, b] } = await table(["A", "B"]);
    await a.sdk.room.leave();
    await rooms.settle();
    // 模擬帳號刪除後原開房者 accountKey 清空，重建物件後再問開關
    const hostMemberId = a.sdk.room.info()?.self ?? (await runInDurableObject(stubOf(code), (o) => {
      const sql = (o as unknown as { ctx: DurableObjectState }).ctx.storage.sql;
      const meta = JSON.parse(sql.exec<{ json: string }>("SELECT json FROM meta").toArray()[0]!.json) as { creator?: string; host: string };
      return meta.creator ?? meta.host;
    }));
    await runInDurableObject(stubOf(code), (o) => {
      const sql = (o as unknown as { ctx: DurableObjectState }).ctx.storage.sql;
      const row = sql.exec<{ json: string }>("SELECT json FROM members WHERE id = ?", hostMemberId).toArray()[0]!;
      const member = JSON.parse(row.json) as { accountKey: string };
      member.accountKey = "";
      sql.exec("UPDATE members SET json = ? WHERE id = ?", JSON.stringify(member), hostMemberId);
    });
    await evictDurableObject(stubOf(code)).catch(() => {});
    expect(await stubOf(code).aiHostKey()).toBe(null);

    let gateCalls = 0;
    outside.gate = async () => { gateCalls += 1; return true; };
    expect(await closed(b.sdk.room.ai.run("dm", {}, { step: "after-delete" }))).toEqual(off);
    expect(gateCalls).toBe(0);
    expect(b.sdk.room.ai.status()).toBe("off");
  });
});

describe("停止回覆補送", () => {
  it("送不到計費時（503 或網路失敗）以同一 callId 補送一次；第一次已停掉但回應遺失時補送不會重複生效也不影響別次呼叫", async () => {
    const finish = new Map<string, () => void>();
    const { rooms, people: [a], billing } = await table(["A"], ({ step, instance, signal }) => new Promise((resolve) => {
      const k = `${step}:${instance}`;
      signal.addEventListener("abort", () => resolve({ text: "" }));
      finish.set(k, () => resolve({ text: `done ${k}` }));
    }));
    // 1. 第一次 stop 回 503，補送一次成功停掉
    const stop1 = new AbortController();
    const run1 = a.sdk.room.ai.run("seat", {}, { step: "1", instance: "p1", signal: stop1.signal });
    await rooms.settle();
    let failed503 = false;
    billing.rig.reply = ({ path }) => (path === "stop" && !failed503 ? (failed503 = true, down()) : null);
    stop1.abort();
    await rooms.settle();
    expect(await run1).toMatchObject({ status: "stopped" });
    const stops1 = billing.sent.filter((s) => s.path === "stop");
    expect(stops1).toHaveLength(2);
    expect(stops1[0].body.callId).toBe(stops1[1].body.callId);

    // 2. 同時開兩筆呼叫（p2、p3），停止 p2 時第一次網路失敗（模擬已送達計費但回應掉了），補送同一 callId 成功且不影響 p3
    const stop2 = new AbortController();
    const run2 = a.sdk.room.ai.run("seat", {}, { step: "2", instance: "p2", signal: stop2.signal });
    const run3 = a.sdk.room.ai.run("seat", {}, { step: "2", instance: "p3" });
    await rooms.settle();
    let droppedOnce = false;
    let firstStoppedOnServer = 0;
    billing.rig.reply = async ({ path, body }) => {
      if (path !== "stop" || droppedOnce) return null;
      droppedOnce = true;
      // 模擬請求其實已送達並中止，再把回應丟掉
      const pass = billing.rig.reply;
      billing.rig.reply = null;
      try {
        const raw = JSON.stringify(body);
        const res = await outside.billing!("https://billing.test/open/v1/hosting/rooms/stop", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Harbor-Signature": await signBody(secrets.BILLING_SECRET, raw, Date.now()) },
          body: raw,
        });
        if (res.status === 200) firstStoppedOnServer += 1;
      } finally {
        billing.rig.reply = pass;
      }
      throw new TypeError("offline");
    };
    const beforeStops = billing.sent.filter((s) => s.path === "stop").length;
    stop2.abort();
    await rooms.settle();
    expect(await run2).toMatchObject({ status: "stopped" });
    expect(firstStoppedOnServer).toBe(1);
    const stops2 = billing.sent.filter((s) => s.path === "stop").slice(beforeStops);
    // 外層兩次（第一次丟錯、第二次補送成功），另加模擬內層送達一次
    expect(stops2.length).toBeGreaterThanOrEqual(2);
    expect(new Set(stops2.map((s) => s.body.callId)).size).toBe(1);
    // p3 還在跑，沒有被連帶停掉，之後正常寫完
    expect(a.sdk.room.ai.running().map((r) => r.instance)).toEqual(["p3"]);
    finish.get("2:p3")?.();
    await rooms.settle();
    expect(await run3).toMatchObject({ status: "complete", text: "done 2:p3" });
    expect(billing.problems).toEqual([]);
  });

  it("連兩次 503 只補送一次並記 stop_failed；404 不補送；補送前換了主控不帶新任期再送", async () => {
    const finishAll: Array<() => void> = [];
    const { rooms, people: [a, b], code, billing } = await table(["A", "B"], ({ signal }) => new Promise((resolve) => {
      signal.addEventListener("abort", () => resolve({ text: "" }));
      finishAll.push(() => resolve({ text: "ok" }));
    }));
    const points: unknown[] = [];
    await runInDurableObject(stubOf(code), (o) => {
      (o as unknown as { env: Env }).env = {
        ...(env as unknown as Env),
        ROOM_EVENTS: { writeDataPoint: (p: { blobs: unknown[] }) => { points.push(p.blobs); } } as never,
      };
    });

    // 1. 持續 503：最多送兩次，只記一次 stop_failed
    const stop1 = new AbortController();
    void a.sdk.room.ai.run("seat", {}, { step: "1", instance: "p1", signal: stop1.signal }).catch(() => {});
    await rooms.settle();
    billing.rig.reply = ({ path }) => (path === "stop" ? down() : null);
    stop1.abort();
    await rooms.settle();
    expect(billing.sent.filter((s) => s.path === "stop")).toHaveLength(2);
    expect(points.filter((p) => JSON.stringify(p) === JSON.stringify(["ai", "stop_failed"]))).toHaveLength(1);

    // 2. 404 不補送
    const before404 = billing.sent.filter((s) => s.path === "stop").length;
    const stop2 = new AbortController();
    void a.sdk.room.ai.run("seat", {}, { step: "2", instance: "p2", signal: stop2.signal }).catch(() => {});
    await rooms.settle();
    billing.rig.reply = ({ path }) => (path === "stop" ? Response.json({ error: "room_call_not_found" }, { status: 404 }) : null);
    stop2.abort();
    await rooms.settle();
    expect(billing.sent.filter((s) => s.path === "stop").slice(before404)).toHaveLength(1);

    // 3. 第一次 503 在途換了主控：不得帶新任期補送
    const beforePass = billing.sent.filter((s) => s.path === "stop").length;
    const stop3 = new AbortController();
    const run3 = a.sdk.room.ai.run("seat", {}, { step: "3", instance: "p3", signal: stop3.signal }).catch((e: { code: string }) => e.code);
    await rooms.settle();
    let release503!: () => void;
    const held = new Promise<void>((resolve) => { release503 = resolve; });
    billing.rig.reply = ({ path }) => (path === "stop" ? held.then(() => down()) : null);
    stop3.abort();
    for (let i = 0; i < 400 && billing.sent.filter((s) => s.path === "stop").length === beforePass; i += 1) await wait(5);
    await a.sdk.room.lead.pass(b.sdk.room.info()!.self);
    release503();
    expect(await run3).toBe("NOT_ALLOWED");
    await rooms.settle();
    expect(billing.sent.filter((s) => s.path === "stop").slice(beforePass)).toHaveLength(1);
    expect(b.sdk.room.ai.running().some((r) => r.instance === "p3")).toBe(true);
    billing.rig.reply = null;
    for (const done of finishAll) done();
    await rooms.settle();
  });
});

describe("計費回報大小限制", () => {
  const MAX = 2 * 1024 * 1024;
  const chunked = (chunkSize: number, totalChunks: number) => {
    let pulled = 0;
    let canceled = false;
    const chunk = new Uint8Array(chunkSize).fill(0x61);
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled >= totalChunks) { controller.close(); return; }
        pulled += 1;
        controller.enqueue(chunk);
      },
      cancel() { canceled = true; },
    }, { highWaterMark: 0 });
    return { stream, stats: () => ({ pulled, canceled }) };
  };

  it("邊讀邊限制大小：無 Content-Length 串流、偽造小 Content-Length、超大 Content-Length 超過 2 MB 一律 413、提早中止、記 billing/too_large、不叫醒房間；剛好 2 MB 不回 413", async () => {
    const points: Array<{ indexes?: string[]; blobs?: unknown[]; doubles?: number[] }> = [];
    let roomWoken = 0;
    const mockEnv: Env = {
      ...(env as unknown as Env),
      ROOMS: {
        idFromName: () => { roomWoken += 1; throw new Error("should not wake room"); },
        idFromString: () => { roomWoken += 1; throw new Error("should not wake room"); },
        get: () => { roomWoken += 1; throw new Error("should not wake room"); },
      } as unknown as Env["ROOMS"],
      ROOM_EVENTS: { writeDataPoint: (p: { indexes?: string[]; blobs?: unknown[]; doubles?: number[] }) => { points.push(p); } } as unknown as Env["ROOM_EVENTS"],
    };

    // 1. 無 Content-Length 串流（總計 20 × 256 KB = 5 MB）：超過 2 MB 立刻 413 並提早停止讀取
    const noLen = chunked(256 * 1024, 20);
    const res1 = await roomsWorker.fetch(new Request("https://rooms.test/billing", { method: "POST", body: noLen.stream, duplex: "half" } as RequestInit) as never, mockEnv);
    expect(res1.status).toBe(413);
    expect(noLen.stats().pulled).toBeLessThan(20);
    expect(noLen.stats().canceled).toBe(true);

    // 2. 偽造小 Content-Length 但實際串流超過 2 MB：同樣邊讀邊擋 413
    const spoofed = chunked(256 * 1024, 20);
    const res2 = await roomsWorker.fetch(new Request("https://rooms.test/billing", { method: "POST", headers: { "Content-Length": "100" }, body: spoofed.stream, duplex: "half" } as RequestInit) as never, mockEnv);
    expect(res2.status).toBe(413);
    expect(spoofed.stats().pulled).toBeLessThan(20);
    expect(spoofed.stats().canceled).toBe(true);

    // 3. 超大 Content-Length：直接 413、不拉串流且照樣記數
    const declaredBig = chunked(1024, 4);
    const res3 = await roomsWorker.fetch(new Request("https://rooms.test/billing", { method: "POST", headers: { "Content-Length": String(MAX + 1) }, body: declaredBig.stream, duplex: "half" } as RequestInit) as never, mockEnv);
    expect(res3.status).toBe(413);
    expect(declaredBig.stats().pulled).toBe(0);

    // 4. 三次都記錄 billing/too_large，且完全未叫醒任何房間 DO
    expect(points).toEqual([
      { indexes: ["billing"], blobs: ["billing", "too_large"], doubles: [1] },
      { indexes: ["billing"], blobs: ["billing", "too_large"], doubles: [1] },
      { indexes: ["billing"], blobs: ["billing", "too_large"], doubles: [1] },
    ]);
    expect(roomWoken).toBe(0);

    // 5. 剛好 2 MB 邊界：不回 413（進到簽章驗證回 401）
    const exact = chunked(256 * 1024, 8);
    const resExact = await roomsWorker.fetch(new Request("https://rooms.test/billing", { method: "POST", body: exact.stream, duplex: "half" } as RequestInit) as never, mockEnv);
    expect(resExact.status).toBe(401);
    expect(points).toHaveLength(3);

    // 6. 經真實 Worker 入口（SELF.fetch）送無 Content-Length 超大串流也回 413
    const liveOver = chunked(256 * 1024, 12);
    const liveRes = await SELF.fetch("https://rooms.test/billing", { method: "POST", body: liveOver.stream, duplex: "half" } as RequestInit);
    expect(liveRes.status).toBe(413);
  });
});

describe("旁觀者送重來", () => {
  const fail = async (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string; data?: unknown }) => (e.data ? [e.code, e.data] : e.code));

  it("非支付旁觀者點擊送重來只能用完 2 次免確認重來，第 3 次擋 LIMIT_REACHED (retries)", async () => {
    const rooms = harness(false, said);
    const a = rooms.person("A"), s = rooms.person("S");
    const { code } = await a.sdk.room.create({ capacity: 2, spectators: 2 });
    await s.sdk.room.join({ code, spectator: true });
    await rooms.settle();
    expect(s.sdk.room.members().find((m) => m.id === s.sdk.room.info()!.self)?.spectator).toBe(true);
    rooms.ai.setPayer(code, a);
    await rooms.settle();

    await a.sdk.room.ai.run("dm", {}, { step: "1" });
    const redo = { context: "dm", step: "1" };
    for (let i = 0; i < 2; i += 1) {
      const { seq } = await s.tap(() => s.sdk.room.send({ redo }));
      await rooms.settle();
      expect(await a.sdk.room.ai.run("dm", {}, { step: "1", retry: seq! })).toMatchObject({ status: "complete", reused: false });
    }
    const { seq: third } = await s.tap(() => s.sdk.room.send({ redo }));
    await rooms.settle();
    expect(await fail(a.sdk.room.ai.run("dm", {}, { step: "1", retry: third! }))).toEqual(["LIMIT_REACHED", { reason: "retries" }]);
    expect(rooms.ai.calls).toHaveLength(3);
    expect(rooms.billing!.problems).toEqual([]);
  });

  it("本人就是支付人的旁觀者：未點擊送重來回 UNAUTHORIZED；點擊送重來算本人確認，不受 2 次限制", async () => {
    const rooms = harness(false, said);
    const a = rooms.person("A"), s = rooms.person("S");
    const { code } = await a.sdk.room.create({ capacity: 2, spectators: 2 });
    await s.sdk.room.join({ code, spectator: true });
    await rooms.settle();
    expect(s.sdk.room.members().find((m) => m.id === s.sdk.room.info()!.self)?.spectator).toBe(true);
    rooms.ai.setPayer(code, s);
    await rooms.settle();

    await a.sdk.room.ai.run("dm", {}, { step: "1" });
    const redo = { context: "dm", step: "1" };
    expect(await fail(s.sdk.room.send({ redo }))).toBe("UNAUTHORIZED");
    for (let i = 0; i < 4; i += 1) {
      const { seq } = await s.tap(() => s.sdk.room.send({ redo }));
      await rooms.settle();
      expect(await a.sdk.room.ai.run("dm", {}, { step: "1", retry: seq! })).toMatchObject({ status: "complete", reused: false });
      expect(await a.sdk.room.ai.run("dm", {}, { step: "1", retry: seq! })).toMatchObject({ status: "complete", reused: true });
    }
    expect(rooms.ai.calls.map((c) => c.by)).toEqual(["A", "S", "S", "S", "S"]);
    expect(rooms.billing!.problems).toEqual([]);
  });
});
