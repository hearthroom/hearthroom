/**
 * Verifies that when the `rooms` feature gate is OFF (or `group` without the caller),
 * existing room members within their reportable retention window (`report_until > now`)
 * can still submit reports and read the required reporting endpoints (`/v1/me/recent-rooms`,
 * `/v1/me/room-reports`), while:
 * - Room entry/open/invite/next/card/ai and blocks remain closed (404, 0 DO calls);
 * - Non-members, cross-room callers, unauthenticated callers, and expired members receive 404
 *   with 0 DO calls and zero room-existence oracle.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import { recordMemberRoomParticipation } from "../src/room-reports";
import { bearer, identities, makeMember, resetDb, restoreUpstream, roomsGate } from "./helpers";

const ROOM_A = "ROOMGATE01";
const ROOM_B = "ROOMGATE02";
const ROOM_EXPIRED = "ROOMEXP003";
const ROOM_MISSING = "ROOMNONE99";

let alice = "";
let bob = "";
let carol = "";
let doCalls: unknown[][] = [];
let evidenceResponse: unknown = null;

const ROOMS = {
  idFromName: (code: string) => {
    doCalls.push(["idFromName", code]);
    return `id-of-${code}`;
  },
  idFromString: (id: string) => id,
  get: (id: string) => ({
    evidence: async (...args: unknown[]) => {
      doCalls.push(["evidence", id, ...args]);
      return evidenceResponse;
    },
    accountOf: async (...args: unknown[]) => {
      doCalls.push(["accountOf", id, ...args]);
      return null;
    },
    setMutes: async (...args: unknown[]) => {
      doCalls.push(["setMutes", id, ...args]);
    },
    membership: async (...args: unknown[]) => {
      doCalls.push(["membership", id, ...args]);
      return null;
    },
    preview: async (...args: unknown[]) => {
      doCalls.push(["preview", id, ...args]);
      return null;
    },
    enter: async (...args: unknown[]) => {
      doCalls.push(["enter", id, ...args]);
      return { ok: false, code: "ROOM_UNAVAILABLE" };
    },
    next: async (...args: unknown[]) => {
      doCalls.push(["next", id, ...args]);
      return { ok: false, code: "ROOM_UNAVAILABLE" };
    },
  }),
};

async function req(
  path: string,
  opts: { method?: string; token?: string | null; body?: unknown; rawBody?: string } = {},
) {
  const method = opts.method ?? (opts.body !== undefined || opts.rawBody !== undefined ? "POST" : "GET");
  const headers: Record<string, string> = {};
  if (opts.token) Object.assign(headers, bearer(opts.token));
  if (opts.body !== undefined || opts.rawBody !== undefined) headers["Content-Type"] = "application/json";
  const res = await worker.fetch(
    new Request(`https://c.test${path}`, {
      method,
      headers,
      body: opts.rawBody !== undefined ? opts.rawBody : (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
    }),
    { ...env, ROOMS, ROOMS_ORIGIN: "wss://rooms.test" } as never,
    { waitUntil() {}, passThroughOnException() {} } as never,
  );
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = null;
  }
  return { status: res.status, text, json, headers: res.headers };
}

beforeEach(async () => {
  await resetDb();
  await roomsGate("on");
  identities({ alice: 58001, bob: 58002, carol: 58003 });
  [alice, bob, carol] = [await makeMember(58001), await makeMember(58002), await makeMember(58003)];
  doCalls = [];
  const say = (seq: number, from: string, text: string) => ({ seq, at: 1000 + seq, from, lead: false, text });
  evidenceResponse = {
    ok: true,
    evidence: {
      target: bob,
      reporter: "m_alice",
      version: "v1",
      endedAt: null,
      people: [alice, bob],
      messages: [say(1, "m_alice", "hi"), say(2, "m_bob", "abusive message")],
    },
  };
});

afterEach(restoreUpstream);

describe("rooms gate OFF: reporting carve-out & permission boundary", () => {
  it("allows existing members within report_until to report before and after gate OFF (in-room & off-room), while keeping open/enter/ticket/blocks closed", async () => {
    const now = Date.now();
    await recordMemberRoomParticipation(env.DB, {
      memberId: alice, roomCode: ROOM_A, cardId: null, cardName: "狼人殺",
      roomMemberId: "m_alice", nickname: "Alice", avatarUrl: "", now, reportUntil: now + 3_600_000,
    });
    await recordMemberRoomParticipation(env.DB, {
      memberId: bob, roomCode: ROOM_A, cardId: null, cardName: "狼人殺",
      roomMemberId: "m_bob", nickname: "Bob", avatarUrl: "", now, reportUntil: now + 3_600_000,
    });

    // 1. Before gate OFF: reporting & reads work normally.
    const before = await req(`/v1/rooms/${ROOM_A}/reports`, {
      token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 2, reason: "abuse", operationId: crypto.randomUUID() },
    });
    expect(before.status).toBe(201);
    expect(before.json?.stored).toBe(true);

    // 2. Flip rooms gate OFF!
    await roomsGate("off");
    doCalls = [];

    // /v1/me/features MUST still omit rooms so UI does not advertise room creation.
    const feats = await req("/v1/me/features", { token: "alice" });
    expect(feats.status).toBe(200);
    expect(feats.json?.rooms).toBeUndefined();

    // Reads needed for reporting stay accessible for Alice (active member within report_until).
    const recent = await req("/v1/me/recent-rooms", { token: "alice" });
    expect(recent.status).toBe(200);
    expect(recent.headers.get("Cache-Control")).toBe("private, no-store");
    const recentItems = (recent.json?.items ?? []) as Array<{ roomCode: string; peers: Array<{ reportTarget: string }> }>;
    expect(recentItems).toHaveLength(1);
    expect(recentItems[0].roomCode).toBe(ROOM_A);
    const bobToken = recentItems[0].peers[0]?.reportTarget;
    expect(bobToken).toMatch(/^rpt_/);

    const receipts = await req("/v1/me/room-reports", { token: "alice" });
    expect(receipts.status).toBe(200);
    expect(receipts.headers.get("Cache-Control")).toBe("private, no-store");
    expect((receipts.json?.items as unknown[]).length).toBe(1);

    // In-room report (targetMemberId) & off-room report (reportTarget, lowercase room code) both succeed while gate is OFF!
    const afterInRoom = await req(`/v1/rooms/${ROOM_A}/reports`, {
      token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 2, reason: "spam", operationId: crypto.randomUUID() },
    });
    expect(afterInRoom.status).toBe(201);
    expect(afterInRoom.json?.appended).toBe(true);

    const afterOffRoom = await req(`/v1/rooms/${ROOM_A.toLowerCase()}/reports`, {
      token: "alice",
      body: { reportTarget: bobToken, anchorSeq: 2, reason: "other", note: "gate-off follow-up", operationId: crypto.randomUUID() },
    });
    expect(afterOffRoom.status).toBe(201);
    expect(afterOffRoom.json?.appended).toBe(true);

    // Non-reporting room routes MUST stay 404 even for Alice, with ZERO DO calls!
    doCalls = [];
    const closedRoutes: Array<[string, string, unknown?]> = [
      ["/v1/rooms", "POST", { card: "7", options: {} }],
      [`/v1/rooms/${ROOM_A}/invite`, "GET"],
      [`/v1/rooms/${ROOM_A}/enter`, "POST", {}],
      [`/v1/rooms/${ROOM_A}/next`, "POST", {}],
      [`/v1/rooms/${ROOM_A}/card`, "GET"],
      [`/v1/rooms/${ROOM_A}/ai`, "POST", {}],
      ["/v1/me/blocks", "GET"],
      ["/v1/me/blocks", "POST", { roomCode: ROOM_A, targetMemberId: "m_bob", nickname: "Bob" }],
      [`/v1/rooms/${ROOM_A}/reports`, "GET"],
      [`/v1/rooms/${ROOM_A}/reports`, "DELETE"],
      [`/v1/rooms/${ROOM_A}/reports/extra`, "POST", {}],
      ["/v1/me/recent-rooms", "POST", {}],
    ];
    for (const [path, method, body] of closedRoutes) {
      const r = await req(path, { method, token: "alice", body });
      expect(r.status, `${method} ${path}`).toBe(404);
    }
    expect(doCalls).toEqual([]);
  });

  it("returns 404 with zero DO calls and zero existence oracle for unauthenticated, non-member, and cross-room callers when gate is OFF", async () => {
    const now = Date.now();
    await recordMemberRoomParticipation(env.DB, {
      memberId: alice, roomCode: ROOM_A, cardId: null, cardName: "狼人殺",
      roomMemberId: "m_alice", nickname: "Alice", avatarUrl: "", now, reportUntil: now + 3_600_000,
    });
    await recordMemberRoomParticipation(env.DB, {
      memberId: bob, roomCode: ROOM_B, cardId: null, cardName: "狼人殺",
      roomMemberId: "m_bob", nickname: "Bob", avatarUrl: "", now, reportUntil: now + 3_600_000,
    });
    await roomsGate("off");
    doCalls = [];

    // 1. Unauthenticated callers get 404 (NEVER 401!) on all 3 paths.
    for (const [path, method, body] of [
      [`/v1/rooms/${ROOM_A}/reports`, "POST", { targetMemberId: "m_bob", reason: "abuse", operationId: crypto.randomUUID() }],
      ["/v1/me/recent-rooms", "GET", undefined],
      ["/v1/me/room-reports", "GET", undefined],
    ] as const) {
      const r = await req(path, { method, token: null, body });
      expect(r.status, `unauth ${method} ${path}`).toBe(404);
    }

    // Invalid token also fails closed to 404 (NEVER 401!).
    const badAuth = await req(`/v1/rooms/${ROOM_A}/reports`, {
      token: "unknown-invalid-token",
      body: { targetMemberId: "m_bob", reason: "abuse", operationId: crypto.randomUUID() },
    });
    expect(badAuth.status).toBe(404);

    // 2. Non-member Carol gets identical 404 for real ROOM_A vs nonexistent ROOM_MISSING
    //    even with malformed JSON, invalid reason, or >8KB body (zero oracle!).
    const carolReal = await req(`/v1/rooms/${ROOM_A}/reports`, {
      token: "carol",
      body: { targetMemberId: "m_bob", reason: "abuse", operationId: crypto.randomUUID() },
    });
    const carolMissing = await req(`/v1/rooms/${ROOM_MISSING}/reports`, {
      token: "carol",
      body: { targetMemberId: "m_bob", reason: "abuse", operationId: crypto.randomUUID() },
    });
    const carolMalformed = await req(`/v1/rooms/${ROOM_A}/reports`, {
      token: "carol",
      rawBody: "{not-json",
    });
    const carolOversize = await req(`/v1/rooms/${ROOM_A}/reports`, {
      token: "carol",
      rawBody: JSON.stringify({ note: "x".repeat(10_000) }),
    });
    expect(carolReal.status).toBe(404);
    expect(carolMissing.status).toBe(404);
    expect(carolMalformed.status).toBe(404);
    expect(carolOversize.status).toBe(404);
    expect(carolReal.text).toBe(carolMissing.text);
    expect((await req("/v1/me/recent-rooms", { token: "carol" })).status).toBe(404);
    expect((await req("/v1/me/room-reports", { token: "carol" })).status).toBe(404);

    // 3. Cross-room: Alice IS a member of ROOM_A, NOT ROOM_B -> reporting ROOM_B returns 404 (identical to ROOM_MISSING).
    const crossRoom = await req(`/v1/rooms/${ROOM_B}/reports`, {
      token: "alice",
      body: { targetMemberId: "m_bob", reason: "abuse", operationId: crypto.randomUUID() },
    });
    expect(crossRoom.status).toBe(404);
    expect(crossRoom.text).toBe(carolMissing.text);

    // ZERO Room DO calls across every denied probe!
    expect(doCalls).toEqual([]);
  });

  it("denies expired rooms (report_until <= now) with 404 and zero DO calls while still allowing another active room", async () => {
    const now = Date.now();
    await recordMemberRoomParticipation(env.DB, {
      memberId: alice, roomCode: ROOM_EXPIRED, cardId: null, cardName: "過期房",
      roomMemberId: "m_alice", nickname: "Alice", avatarUrl: "", now: now - 72 * 3_600_000,
      reportUntil: now - 1_000,
    });
    await roomsGate("off");
    doCalls = [];

    // All rooms expired -> all 3 reporting endpoints return 404 with 0 DO calls.
    expect((await req(`/v1/rooms/${ROOM_EXPIRED}/reports`, {
      token: "alice",
      body: { targetMemberId: "m_bob", reason: "abuse", operationId: crypto.randomUUID() },
    })).status).toBe(404);
    expect((await req("/v1/me/recent-rooms", { token: "alice" })).status).toBe(404);
    expect((await req("/v1/me/room-reports", { token: "alice" })).status).toBe(404);
    expect(doCalls).toEqual([]);

    // Add an active room for Alice: ROOM_EXPIRED MUST still return 404 (0 DO calls),
    // ROOM_A succeeds, and /v1/me/recent-rooms lists ONLY ROOM_A.
    await recordMemberRoomParticipation(env.DB, {
      memberId: alice, roomCode: ROOM_A, cardId: null, cardName: "進行中",
      roomMemberId: "m_alice", nickname: "Alice", avatarUrl: "", now, reportUntil: now + 3_600_000,
    });
    expect((await req(`/v1/rooms/${ROOM_EXPIRED}/reports`, {
      token: "alice",
      body: { targetMemberId: "m_bob", reason: "abuse", operationId: crypto.randomUUID() },
    })).status).toBe(404);
    expect(doCalls).toEqual([]);

    const recent = await req("/v1/me/recent-rooms", { token: "alice" });
    expect(recent.status).toBe(200);
    expect((recent.json?.items as Array<{ roomCode: string }>).map((x) => x.roomCode)).toEqual([ROOM_A]);

    const ok = await req(`/v1/rooms/${ROOM_A}/reports`, {
      token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 2, reason: "abuse", operationId: crypto.randomUUID() },
    });
    expect(ok.status).toBe(201);

    // If DO itself says RETENTION_EXPIRED while D1 fallback hasn't expired yet -> clean 404 room_report_unavailable.
    evidenceResponse = { ok: false, code: "RETENTION_EXPIRED" };
    const doExpired = await req(`/v1/rooms/${ROOM_A}/reports`, {
      token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 2, reason: "spam", operationId: crypto.randomUUID() },
    });
    expect(doExpired.status).toBe(404);
    expect(doExpired.json?.error).toBe("room_report_unavailable");
  });

  it("allows reporters with past reports to keep reading ONLY their own results even after all rooms expire, while keeping recent-rooms/submit 404 and isolating other users", async () => {
    const now = Date.now();
    await recordMemberRoomParticipation(env.DB, {
      memberId: alice, roomCode: ROOM_EXPIRED, cardId: null, cardName: "已結束房",
      roomMemberId: "m_alice", nickname: "Alice", avatarUrl: "", now, reportUntil: now + 3_600_000,
    });
    // Alice submits a report while gate is ON; reviewer later closes it with upheld + mute_1d + internal note.
    const submitted = await req(`/v1/rooms/${ROOM_EXPIRED}/reports`, {
      token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 2, reason: "abuse", operationId: crypto.randomUUID() },
    });
    expect(submitted.status).toBe(201);
    const groupId = String(submitted.json!.groupId);
    await env.DB.prepare(
      "UPDATE room_report_groups SET closed_at = ?1, result = 'upheld', disposition = 'room_mute_1d', internal_note = 'secret-note' WHERE id = ?2",
    ).bind(now + 1000, groupId).run();

    // Expire Alice's room AND flip rooms gate OFF.
    await env.DB.prepare("UPDATE member_recent_rooms SET report_until = ?1 WHERE member_id = ?2 AND room_code = ?3")
      .bind(now - 1_000, alice, ROOM_EXPIRED).run();
    await roomsGate("off");
    doCalls = [];

    // 1. Alice can still read her own report receipt (status & result only; NO evidence text, NO punishment details!).
    const aliceReceipts = await req("/v1/me/room-reports", { token: "alice" });
    expect(aliceReceipts.status).toBe(200);
    expect(aliceReceipts.headers.get("Cache-Control")).toBe("private, no-store");
    const items = (aliceReceipts.json?.items ?? []) as Array<Record<string, unknown>>;
    expect(items).toHaveLength(1);
    expect(items[0]).toEqual({
      id: submitted.json!.id,
      groupId,
      shortCode: submitted.json!.shortCode,
      cardName: "已結束房",
      reason: "abuse",
      createdAt: expect.any(Number),
      closedAt: now + 1000,
      result: "upheld",
    });
    expect(aliceReceipts.text).not.toContain("abusive message");
    expect(aliceReceipts.text).not.toContain("room_mute_1d");
    expect(aliceReceipts.text).not.toContain("secret-note");

    // 2. recent-rooms and report submission STAY 404 (not relaxed!) with 0 DO calls.
    expect((await req("/v1/me/recent-rooms", { token: "alice" })).status).toBe(404);
    expect((await req(`/v1/rooms/${ROOM_EXPIRED}/reports`, {
      token: "alice",
      body: { targetMemberId: "m_bob", reason: "abuse", operationId: crypto.randomUUID() },
    })).status).toBe(404);
    expect(doCalls).toEqual([]);

    // 3. Other users NEVER see Alice's report: Carol (no rooms, no reports) gets 404;
    //    Bob (has an active room of his own) gets 200 with empty items (0 of Alice's reports).
    expect((await req("/v1/me/room-reports", { token: "carol" })).status).toBe(404);
    await recordMemberRoomParticipation(env.DB, {
      memberId: bob, roomCode: ROOM_B, cardId: null, cardName: "別房",
      roomMemberId: "m_bob", nickname: "Bob", avatarUrl: "", now, reportUntil: now + 3_600_000,
    });
    const bobReceipts = await req("/v1/me/room-reports", { token: "bob" });
    expect(bobReceipts.status).toBe(200);
    expect(bobReceipts.json?.items).toEqual([]);
    expect(bobReceipts.text).not.toContain(String(submitted.json!.id));

    // 4. Once Alice's report record is cleaned up (and all rooms expired), /v1/me/room-reports returns 404 again.
    await env.DB.prepare("DELETE FROM room_reports WHERE reporter_member_id = ?").bind(alice).run();
    expect((await req("/v1/me/room-reports", { token: "alice" })).status).toBe(404);
  });

  it("allows a member removed from rooms test group to finish reporting within report_until, and uses indexed queries (no full scan)", async () => {
    const now = Date.now();
    await recordMemberRoomParticipation(env.DB, {
      memberId: alice, roomCode: ROOM_A, cardId: null, cardName: "測試房",
      roomMemberId: "m_alice", nickname: "Alice", avatarUrl: "", now, reportUntil: now + 3_600_000,
    });
    // Switch gate to `group` containing ONLY bob (alice is no longer in the test group).
    await roomsGate("group", 58002);

    expect((await req(`/v1/rooms/${ROOM_A}/enter`, { token: "alice", body: {} })).status).toBe(404);
    expect((await req(`/v1/rooms/${ROOM_A}/reports`, {
      token: "alice",
      body: { targetMemberId: "m_bob", anchorSeq: 2, reason: "abuse", operationId: crypto.randomUUID() },
    })).status).toBe(201);

    // Verify EXPLAIN QUERY PLAN for all gate-off queries uses indexes (no SCAN).
    const plan1 = (await env.DB.prepare(
      "EXPLAIN QUERY PLAN SELECT 1 FROM member_recent_rooms WHERE member_id = ?1 AND room_code = ?2 AND report_until > ?3",
    ).bind(alice, ROOM_A, now).all<{ detail: string }>()).results.map((r) => r.detail).join(" | ");
    const plan2 = (await env.DB.prepare(
      "EXPLAIN QUERY PLAN SELECT 1 FROM member_recent_rooms WHERE member_id = ?1 AND report_until > ?2 LIMIT 1",
    ).bind(alice, now).all<{ detail: string }>()).results.map((r) => r.detail).join(" | ");
    const plan3 = (await env.DB.prepare(
      `EXPLAIN QUERY PLAN SELECT 1 WHERE
        EXISTS (SELECT 1 FROM member_recent_rooms WHERE member_id = ?1 AND report_until > ?2)
        OR EXISTS (SELECT 1 FROM room_reports WHERE reporter_member_id = ?1)`,
    ).bind(alice, now).all<{ detail: string }>()).results.map((r) => r.detail).join(" | ");
    expect(plan1).toMatch(/SEARCH member_recent_rooms USING/i);
    expect(plan1).not.toMatch(/\bSCAN\b/i);
    expect(plan2).toMatch(/SEARCH member_recent_rooms USING/i);
    expect(plan2).not.toMatch(/\bSCAN\b/i);
    expect(plan3).toMatch(/SEARCH member_recent_rooms USING/i);
    expect(plan3).toMatch(/SEARCH room_reports USING.*room_reports_mine/i);
    expect(plan3).not.toMatch(/\bSCAN (?!CONSTANT ROW\b)/i);
  });
});
