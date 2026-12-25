/** 檢舉與封鎖接上房間服務（房間服務是假的，路由與資料庫是真的）。 */
import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import worker from "../src/index";
import { recordMemberRoomParticipation } from "../src/room-reports";
import { bearer, identities, makeMember, resetDb, roomsGate } from "./helpers";

const CODE = "ABCDEFGHJK";
let alice: string, bob: string, carol: string, calls: unknown[][], evidence: unknown;
const ROOMS = {
  idFromName: (code: string) => `id-of-${code}`,
  get: (id: string) => ({
    evidence: async (...args: unknown[]) => { calls.push(["evidence", id, ...args]); return evidence; },
    accountOf: async (requester: string, member: string) => (requester === alice && member === "m_bob" ? bob : null),
    setMutes: async (...args: unknown[]) => { calls.push(["mutes", id, ...args]); },
  }),
};
const send = async (path: string, body: unknown, more: object = {}) => {
  const res = await worker.fetch(new Request(`https://c.test/v1${path}`, { method: "POST", headers: { ...bearer("alice"), "Content-Type": "application/json" }, body: JSON.stringify(body) }), { ...env, ROOMS, ...more } as never, { waitUntil() {}, passThroughOnException() {} } as never);
  return { status: res.status, body: await res.json() as Record<string, unknown> };
};
beforeEach(async () => {
  await resetDb(); await roomsGate("on");
  identities({ alice: 52001, bob: 52002, carol: 52003 });
  [alice, bob, carol] = [await makeMember(52001), await makeMember(52002), await makeMember(52003)];
  calls = [];
  const say = (seq: number, from: string, text: string) => ({ seq, at: 1000 + seq, from, lead: false, text });
  evidence = { ok: true, evidence: { target: bob, reporter: "m_alice", version: "v1", endedAt: null, people: [alice, bob, carol], messages: [say(1, "m_carol", "hi"), say(2, "m_bob", "rude"), say(3, "m_alice", "stop"), say(4, "m_dan", "?"), say(5, "m_carol", "!")] } };
  await recordMemberRoomParticipation(env.DB, { memberId: alice, roomCode: CODE, cardId: null, cardName: "Card", roomMemberId: "m_alice", nickname: "Alice", avatarUrl: "", now: Date.now() });
});
const report = (more: object = {}, over: object = {}) => send(`/rooms/${CODE}/reports`, { targetMemberId: "m_bob", anchorSeq: 2, reason: "abuse", operationId: crypto.randomUUID(), ...more }, over);

it("檢舉：證據由房間給，房內代號換成角色；查不到卡片就當限制級", async () => {
  expect((await report()).status).toBeLessThan(300);
  expect(calls).toEqual([["evidence", `id-of-${CODE}`, alice, "m_bob", 2]]);
  const saved = await env.DB.prepare("SELECT messages_json FROM room_report_evidence").first<{ messages_json: string }>();
  expect(JSON.parse(saved!.messages_json).messages.map((m: { speakerRole: string; text: string }) => [m.speakerRole, m.text])).toEqual([["other_1", "hi"], ["target", "rude"], ["reporter", "stop"], ["other_2", "?"], ["other_1", "!"]]);
  expect(saved!.messages_json).not.toMatch(/m_(alice|bob|carol|dan)/);
  expect(await env.DB.prepare("SELECT restricted FROM room_report_groups").first()).toEqual({ restricted: 1 });
});

it("檢舉：房間不認得就一律說不能檢舉；沒綁房間服務是暫時不能用", async () => {
  for (const code of ["ROOM_NOT_FOUND", "NOT_PARTICIPANT", "TARGET_NOT_FOUND"]) { evidence = { ok: false, code }; expect(await report()).toMatchObject({ status: 404, body: { error: "room_report_unavailable" } }); }
  expect((await report({}, { ROOMS: undefined })).status).toBe(503);
});

it("封鎖：用房內的代號封鎖，名單連同版次馬上送進房間", async () => {
  const made = await send("/me/blocks", { roomCode: CODE, targetMemberId: "m_bob", nickname: "Bob" });
  expect(made.status).toBeLessThan(300);
  expect(calls).toEqual([["mutes", `id-of-${CODE}`, alice, [bob], expect.any(Number)]]);
  expect(JSON.stringify(made.body)).not.toContain(bob);
  expect((await send("/me/blocks", { roomCode: CODE, targetMemberId: "m_none", nickname: "X" })).status).toBe(404);
});
