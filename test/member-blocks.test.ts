import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import {
  DEFAULT_MEMBER_BLOCK_LIMIT,
  isMutuallyBlocked,
  listBlockedIds,
  MEMBER_BLOCK_LIMIT_SETTING_KEY,
  purgeMemberMultiplayerData,
  readBlockLimit,
  type RoomBlockSyncBridge,
} from "../src/member-blocks";
import { opsMetrics } from "../src/ops-metrics";
import { bearer, identities, makeMember, resetDb, restoreUpstream, roomsGate } from "./helpers";

const origin = "https://c.test";

const call = (path: string, init: { method?: string; token?: string; body?: unknown; bridge?: RoomBlockSyncBridge } = {}) => {
  const req = new Request(origin + path, {
    method: init.method ?? "GET",
    headers: {
      ...(init.token ? bearer(init.token) : {}),
      ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  if (init.bridge) {
    return worker.fetch(req, { ...env, roomBlockSyncBridge: init.bridge } as typeof env, {
      waitUntil() {},
      passThroughOnException() {},
    } as unknown as ExecutionContext);
  }
  return SELF.fetch(req);
};

async function handleOf(memberId: string): Promise<string> {
  const row = await env.DB.prepare("SELECT handle FROM members WHERE id = ?").bind(memberId).first<{ handle: string }>();
  if (!row) throw new Error(`missing member ${memberId}`);
  return row.handle;
}

beforeEach(async () => {
  await resetDb();
  await roomsGate("on");
  identities({ alice: 51001, bob: 51002, carol: 51003, dave: 51004, eve: 51005 });
});

afterEach(restoreUpstream);

describe("member blocks API & D1 semantics (Phase 1)", () => {
  it("requires auth, enforces private no-store, blocks/unblocks by handle without leaking internal IDs or notifying target", async () => {
    expect((await call("/v1/me/blocks")).status).toBe(401);

    const aliceId = await makeMember(51001);
    const bobId = await makeMember(51002);
    const aliceHandle = await handleOf(aliceId);
    const bobHandle = await handleOf(bobId);

    // Self-block refused
    const selfRes = await call("/v1/me/blocks", { method: "POST", token: "alice", body: { handle: aliceHandle } });
    expect(selfRes.status).toBe(400);
    expect(selfRes.headers.get("Cache-Control")).toBe("private, no-store");

    // Block bob (profile blocks NEVER return blockId so profile <-> room paths cannot correlate!)
    const first = await call("/v1/me/blocks", { method: "POST", token: "alice", body: { handle: bobHandle } });
    expect(first.status).toBe(201);
    const firstBody = await first.json() as { blocked: boolean; alreadyBlocked: boolean; blockId?: string; handle: string };
    expect(firstBody).toEqual({ blocked: true, alreadyBlocked: false, handle: bobHandle });
    expect(firstBody.blockId).toBeUndefined();

    // Idempotent repeat block -> 200 alreadyBlocked: true (still no blockId)
    const repeat = await call("/v1/me/blocks", { method: "POST", token: "alice", body: { handle: bobHandle } });
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toEqual({ blocked: true, alreadyBlocked: true, handle: bobHandle });

    // List returns ONLY public handle/displayName/avatarUrl/createdAt — NEVER internal member UUID
    const listRes = await call("/v1/me/blocks", { token: "alice" });
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get("Cache-Control")).toBe("private, no-store");
    const listText = await listRes.text();
    expect(listText).not.toContain(bobId);
    expect(listText).not.toContain(aliceId);
    const listData = JSON.parse(listText) as { items: Array<{ handle: string }>; total: number; limit: number; hasNext: boolean };
    expect(listData.items.map((x) => x.handle)).toEqual([bobHandle]);
    expect(listData.total).toBe(1);
    expect(listData.limit).toBe(DEFAULT_MEMBER_BLOCK_LIMIT);
    expect(listData.hasNext).toBe(false);

    // Blocked user NEVER receives any notification, and their own list stays empty
    const bobNotifs = await env.DB.prepare("SELECT COUNT(*) AS n FROM community_notifications WHERE member_id = ?").bind(bobId).first<{ n: number }>();
    expect(bobNotifs?.n).toBe(0);
    const bobList = await (await call("/v1/me/blocks", { token: "bob" })).json() as { items: unknown[]; total: number };
    expect(bobList.items).toEqual([]);
    expect(bobList.total).toBe(0);

    // Bidirectional helper sees the block from both sides (matchmaking & room checks)
    expect(await isMutuallyBlocked(env.DB, aliceId, bobId)).toBe(true);
    expect(await isMutuallyBlocked(env.DB, bobId, aliceId)).toBe(true);
    expect(await listBlockedIds(env.DB, aliceId)).toEqual([bobId]);

    // Unblock
    const unblocked = await call(`/v1/me/blocks/${bobHandle}`, { method: "DELETE", token: "alice" });
    expect(unblocked.status).toBe(200);
    expect(await unblocked.json()).toEqual({ blocked: false, handle: bobHandle });
    expect(await isMutuallyBlocked(env.DB, aliceId, bobId)).toBe(false);
    expect(await listBlockedIds(env.DB, aliceId)).toEqual([]);

    // Metrics recorded with low-cardinality labels only
    const metrics = await opsMetrics(env.DB);
    expect(metrics).toContain('hearthroom_member_blocks_total{operation="block",outcome="success"} 2');
    expect(metrics).toContain('hearthroom_member_blocks_total{operation="unblock",outcome="success"} 1');
    expect(metrics).toContain('hearthroom_member_blocks_total{operation="list",outcome="success"} 2');
  });

  it("enforces configurable cap atomically (default 500, overridden via community_settings)", async () => {
    expect(await readBlockLimit(env.DB)).toBe(DEFAULT_MEMBER_BLOCK_LIMIT);
    await env.DB.prepare("INSERT INTO community_settings(key, value, updated_by, updated_at) VALUES (?, '2', 'admin', 1)")
      .bind(MEMBER_BLOCK_LIMIT_SETTING_KEY).run();
    expect(await readBlockLimit(env.DB)).toBe(2);

    await makeMember(51001);
    const bobHandle = await handleOf(await makeMember(51002));
    const carolHandle = await handleOf(await makeMember(51003));
    const daveHandle = await handleOf(await makeMember(51004));

    expect((await call("/v1/me/blocks", { method: "POST", token: "alice", body: { handle: bobHandle } })).status).toBe(201);
    expect((await call("/v1/me/blocks", { method: "POST", token: "alice", body: { handle: carolHandle } })).status).toBe(201);

    // 3rd block exceeds cap=2 -> 409 block_limit_reached
    const over = await call("/v1/me/blocks", { method: "POST", token: "alice", body: { handle: daveHandle } });
    expect(over.status).toBe(409);
    expect(await over.text()).toContain("block_limit_reached");

    // Re-blocking existing target while at cap still succeeds idempotently (200)
    const idem = await call("/v1/me/blocks", { method: "POST", token: "alice", body: { handle: bobHandle } });
    expect(idem.status).toBe(200);

    // Removing one frees capacity for dave
    expect((await call(`/v1/me/blocks/${bobHandle}`, { method: "DELETE", token: "alice" })).status).toBe(200);
    expect((await call("/v1/me/blocks", { method: "POST", token: "alice", body: { handle: daveHandle } })).status).toBe(201);

    const metrics = await opsMetrics(env.DB);
    expect(metrics).toContain('hearthroom_member_blocks_total{operation="block",outcome="limit_reached"} 1');
  });

  it("blocks and unblocks by room-local targetMemberId via RoomBlockSyncBridge without leaking internal IDs, reports roomSynced + failure metric, and uses monotonic revisions against concurrent stale overwrite", async () => {
    const aliceId = await makeMember(51001);
    const bobId = await makeMember(51002);
    const carolId = await makeMember(51003);
    const bobHandle = await handleOf(bobId);

    const pushed: Array<{ roomCode: string; accountKey: string; mutes: string[]; revision: number }> = [];
    let appliedRev = 0;
    let appliedMutes: string[] = [];
    const bridge: RoomBlockSyncBridge = {
      async resolveMemberAccount(roomCode, requesterAccountKey, targetMemberId) {
        if (roomCode !== "ROOMAB2345" || requesterAccountKey !== aliceId) return null;
        if (targetMemberId === "m_bob") return bobId;
        if (targetMemberId === "m_carol") return carolId;
        return null;
      },
      async setMutes(roomCode, accountKey, mutes, revision) {
        pushed.push({ roomCode, accountKey, mutes, revision });
        // Simulate Room DO revision fence: ignore stale revisions arriving out of order!
        if (revision >= appliedRev) {
          appliedRev = revision;
          appliedMutes = [...mutes];
        }
      },
    };

    // Room-member block resolves server-to-server, pushes live setMutes with revision=1, returns roomSynced: true
    const res = await call("/v1/me/blocks", {
      method: "POST",
      token: "alice",
      body: { roomCode: "roomab2345", targetMemberId: "m_bob" },
      bridge,
    });
    expect(res.status).toBe(201);
    const bodyText = await res.text();
    expect(bodyText).not.toContain(bobId);
    expect(bodyText).not.toContain(bobHandle);
    const bodyJson = JSON.parse(bodyText) as { blocked: boolean; alreadyBlocked: boolean; blockId: string; handle?: string; roomSynced: boolean };
    expect(bodyJson).toMatchObject({ blocked: true, alreadyBlocked: false, roomSynced: true });
    expect(bodyJson.handle).toBeUndefined();
    expect(typeof bodyJson.blockId).toBe("string");
    expect(pushed[0]).toEqual({ roomCode: "ROOMAB2345", accountKey: aliceId, mutes: [bobId], revision: 1 });

    // Concurrent/subsequent block of Carol gets revision=2; out-of-order replay of revision=1 cannot overwrite [bob, carol]!
    const res2 = await call("/v1/me/blocks", {
      method: "POST",
      token: "alice",
      body: { roomCode: "ROOMAB2345", targetMemberId: "m_carol" },
      bridge,
    });
    expect(res2.status).toBe(201);
    expect(pushed[1].revision).toBe(2);
    expect(new Set(appliedMutes)).toEqual(new Set([bobId, carolId]));
    // Simulate delayed network delivery of older revision=1 -> ignored by revision fence!
    await bridge.setMutes("ROOMAB2345", aliceId, [bobId], 1);
    expect(new Set(appliedMutes)).toEqual(new Set([bobId, carolId]));

    // If DO setMutes fails, block still succeeds in D1, response reports roomSynced: false, and error metric increments!
    const flakyBridge: RoomBlockSyncBridge = {
      async resolveMemberAccount() { return bobId; },
      async setMutes() { throw new Error("DO timeout"); },
    };
    const flakyRes = await call(`/v1/me/blocks/id/${bodyJson.blockId}?roomCode=ROOMAB2345`, {
      method: "DELETE",
      token: "alice",
      bridge: flakyBridge,
    });
    expect(flakyRes.status).toBe(200);
    expect(await flakyRes.json()).toEqual({ blocked: false, blockId: bodyJson.blockId, roomSynced: false });
    const metrics = await opsMetrics(env.DB);
    expect(metrics).toContain('hearthroom_member_blocks_total{operation="room_sync",outcome="success"} 2');
    expect(metrics).toContain('hearthroom_member_blocks_total{operation="room_sync",outcome="error"} 1');

    // Unknown room member / non-participant requester -> 404
    const miss = await call("/v1/me/blocks", {
      method: "POST",
      token: "carol",
      body: { roomCode: "ROOMAB2345", targetMemberId: "m_bob" },
      bridge,
    });
    expect(miss.status).toBe(404);
  });

  it("listBlockedIds ALWAYS uses hard cap 1000 so lowering memberBlockLimit never silently drops earlier blocks", async () => {
    const aliceId = await makeMember(51001);
    const bobId = await makeMember(51002);
    const carolId = await makeMember(51003);
    const daveId = await makeMember(51004);
    const bobHandle = await handleOf(bobId);
    const carolHandle = await handleOf(carolId);
    const daveHandle = await handleOf(daveId);

    // Block 2 people while limit is default 500
    expect((await call("/v1/me/blocks", { method: "POST", token: "alice", body: { handle: bobHandle } })).status).toBe(201);
    expect((await call("/v1/me/blocks", { method: "POST", token: "alice", body: { handle: carolHandle } })).status).toBe(201);

    // Ops lowers memberBlockLimit to 1: adding a 3rd MUST fail with 409,
    // but listBlockedIds MUST still return ALL 2 existing blocked IDs!
    await env.DB.prepare("INSERT OR REPLACE INTO community_settings(key, value, updated_by, updated_at) VALUES (?, '1', 'admin', 1)")
      .bind(MEMBER_BLOCK_LIMIT_SETTING_KEY).run();
    expect((await call("/v1/me/blocks", { method: "POST", token: "alice", body: { handle: daveHandle } })).status).toBe(409);
    expect(new Set(await listBlockedIds(env.DB, aliceId))).toEqual(new Set([bobId, carolId]));
  });

  it("cleans up blocks, room_mutes, and reporter PII cleanly on account deletion while keeping open cases", async () => {
    const aliceId = await makeMember(51001);
    const bobId = await makeMember(51002);
    const carolId = await makeMember(51003);

    await env.DB.batch([
      env.DB.prepare("INSERT INTO member_blocks (blocker_member_id, blocked_member_id, created_at) VALUES (?, ?, 10)").bind(aliceId, bobId),
      env.DB.prepare("INSERT INTO member_blocks (blocker_member_id, blocked_member_id, created_at) VALUES (?, ?, 11)").bind(carolId, aliceId),
      env.DB.prepare("INSERT INTO room_mutes(member_id, duration, until, reason, by_member_id, created_at) VALUES (?, '1d', 99999, 'abuse', 'mod1', 12)").bind(aliceId),
      env.DB.prepare("INSERT INTO room_mute_history(id, member_id, duration, until, reason, by_member_id, group_id, created_at) VALUES ('mh1', ?, '1d', 99999, 'abuse', 'mod1', NULL, 12)").bind(aliceId),
      env.DB.prepare("INSERT INTO room_report_groups(id, room_code, target_member_id, created_at, due_at) VALUES ('g-open', 'ROOM111111', ?, 10, 100)").bind(bobId),
      env.DB.prepare("INSERT INTO room_report_groups(id, room_code, target_member_id, created_at, due_at, closed_at, result) VALUES ('g-closed', 'ROOM222222', ?, 10, 100, 50, 'dismissed')").bind(bobId),
      env.DB.prepare("INSERT INTO room_reports(id, group_id, room_code, reporter_member_id, reporter_code, target_member_id, target_room_member_id, reason, note, operation_id, created_at, due_at) VALUES ('r-open', 'g-open', 'ROOM111111', ?, 'code1', ?, 'm_bob', 'abuse', 'active note', 'op-open-00000001', 10, 100)").bind(aliceId, bobId),
      env.DB.prepare("INSERT INTO room_reports(id, group_id, room_code, reporter_member_id, reporter_code, target_member_id, target_room_member_id, reason, note, operation_id, created_at, due_at, closed_at) VALUES ('r-closed', 'g-closed', 'ROOM222222', ?, 'code2', ?, 'm_bob', 'spam', 'old note', 'op-closed-000001', 10, 100, 50)").bind(aliceId, bobId),
    ]);

    await purgeMemberMultiplayerData(env.DB, aliceId);
    // Both directions of member_blocks + room_mutes wiped
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM member_blocks WHERE blocker_member_id=? OR blocked_member_id=?").bind(aliceId, aliceId).first<{ n: number }>())?.n).toBe(0);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM room_mutes WHERE member_id=?").bind(aliceId).first<{ n: number }>())?.n).toBe(0);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM room_mute_history WHERE member_id=?").bind(aliceId).first<{ n: number }>())?.n).toBe(0);

    // Open report stays for moderation (reporter anonymized); closed report clears note too
    const openRow = await env.DB.prepare("SELECT reporter_member_id, reporter_code, note FROM room_reports WHERE id='r-open'").first<{ reporter_member_id: string | null; reporter_code: string; note: string }>();
    expect(openRow).toEqual({ reporter_member_id: null, reporter_code: "deleted", note: "active note" });
    const closedRow = await env.DB.prepare("SELECT reporter_member_id, reporter_code, note FROM room_reports WHERE id='r-closed'").first<{ reporter_member_id: string | null; reporter_code: string; note: string }>();
    expect(closedRow).toEqual({ reporter_member_id: null, reporter_code: "deleted", note: "" });

    // Also verify FK ON DELETE CASCADE when deleting members directly
    await env.DB.prepare("INSERT INTO member_blocks (blocker_member_id, blocked_member_id, created_at) VALUES (?, ?, 20)").bind(bobId, carolId).run();
    await env.DB.prepare("INSERT INTO room_mutes(member_id, duration, until, reason, by_member_id, created_at) VALUES (?, '7d', 99999, 'abuse', 'mod1', 21)").bind(bobId).run();
    await env.DB.prepare("INSERT INTO room_mute_history(id, member_id, duration, until, reason, by_member_id, group_id, created_at) VALUES ('mh2', ?, '7d', 99999, 'abuse', 'mod1', NULL, 21)").bind(bobId).run();
    await env.DB.prepare("DELETE FROM members WHERE id = ?").bind(bobId).run();
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM member_blocks WHERE blocker_member_id=? OR blocked_member_id=?").bind(bobId, bobId).first<{ n: number }>())?.n).toBe(0);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM room_mutes WHERE member_id=?").bind(bobId).first<{ n: number }>())?.n).toBe(0);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM room_mute_history WHERE member_id=?").bind(bobId).first<{ n: number }>())?.n).toBe(0);
  });

  it("uses indexed SEARCH (zero full table SCAN) on all hot member_blocks D1 queries", async () => {
    const queries = [
      ["listBlockedIds", "EXPLAIN QUERY PLAN SELECT blocked_member_id FROM member_blocks WHERE blocker_member_id = ? ORDER BY created_at DESC LIMIT ?", ["m1", 500], true],
      ["listBlocksPage", "EXPLAIN QUERY PLAN SELECT m.handle, b.created_at FROM member_blocks b JOIN members m ON m.id = b.blocked_member_id WHERE b.blocker_member_id = ? ORDER BY b.created_at DESC, b.blocked_member_id ASC, b.source ASC LIMIT ? OFFSET ?", ["m1", 51, 0], true],
      ["bidirectionalCheck", "EXPLAIN QUERY PLAN SELECT 1 FROM member_blocks WHERE blocker_member_id = ?1 AND blocked_member_id = ?2 UNION ALL SELECT 1 FROM member_blocks WHERE blocker_member_id = ?2 AND blocked_member_id = ?1 LIMIT 1", ["m1", "m2"], true],
      ["reverseLookup", "EXPLAIN QUERY PLAN SELECT blocker_member_id FROM member_blocks WHERE blocked_member_id = ? LIMIT 50", ["m1"], true],
    ] as const;

    for (const [name, sql, binds, requireCovering] of queries) {
      const { results } = await env.DB.prepare(sql).bind(...binds).all<{ detail: string }>();
      const plan = results.map((r) => r.detail).join(" | ");
      expect(plan, `${name} must use index SEARCH, got: ${plan}`).toContain("SEARCH");
      expect(plan, `${name} must NOT full-table SCAN member_blocks, got: ${plan}`).not.toMatch(/\bSCAN\s+member_blocks\b/);
      if (requireCovering) {
        expect(plan, `${name} must use COVERING INDEX with zero TEMP B-TREE, got: ${plan}`).toContain("COVERING INDEX");
        expect(plan, `${name} must NOT use TEMP B-TREE, got: ${plan}`).not.toContain("TEMP B-TREE");
      }
    }
  });

  it("validates strict JSON types, body size limit with private no-store, bridge errors, malformed settings, fenced targets, and test-account isolation", async () => {
    const aliceId = await makeMember(51001);
    const bobId = await makeMember(51002);
    const bobHandle = await handleOf(bobId);

    // 1. Strict type validation & mutual exclusivity of handle vs targetMemberId
    for (const badBody of [
      { roomCode: "ROOMAB2345", targetMemberId: null },
      { roomCode: "ROOMAB2345", targetMemberId: 12345 },
      { roomCode: "ROOMAB2345", targetMemberId: true },
      { handle: [bobHandle] },
      { handle: 12345678 },
      { handle: bobHandle, roomCode: "ROOMAB2345", targetMemberId: "m_bob" },
    ]) {
      expect((await call("/v1/me/blocks", { method: "POST", token: "alice", body: badBody })).status).toBe(400);
    }

    // 2. Oversized body (> 4KB) returns 413 JSON with Cache-Control: private, no-store
    const bigRes = await call("/v1/me/blocks", {
      method: "POST",
      token: "alice",
      body: { handle: bobHandle, pad: "x".repeat(5000) },
    });
    expect(bigRes.status).toBe(413);
    expect(bigRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await bigRes.json()).toEqual({ error: "payload_too_large" });

    // 3. Room bridge network error maps cleanly to 503 room_service_unavailable
    const brokenBridge: RoomBlockSyncBridge = {
      async resolveMemberAccount() { throw new Error("do unreachable"); },
      async setMutes() { throw new Error("do unreachable"); },
    };
    const bridgeErr = await call("/v1/me/blocks", {
      method: "POST",
      token: "alice",
      body: { roomCode: "ROOMAB2345", targetMemberId: "m_bob" },
      bridge: brokenBridge,
    });
    expect(bridgeErr.status).toBe(503);

    // 4. Malformed / boolean memberBlockLimit safely falls back to 500
    for (const rawVal of ["true", "[5]", "{bad-json"]) {
      await env.DB.prepare("INSERT OR REPLACE INTO community_settings(key, value, updated_by, updated_at) VALUES (?, ?, 'admin', 1)")
        .bind(MEMBER_BLOCK_LIMIT_SETTING_KEY, rawVal).run();
      expect(await readBlockLimit(env.DB)).toBe(DEFAULT_MEMBER_BLOCK_LIMIT);
    }

    // 5. Fenced target: existing block CAN still be unblocked, new block returns 404
    expect((await call("/v1/me/blocks", { method: "POST", token: "alice", body: { handle: bobHandle } })).status).toBe(201);
    await env.DB.prepare("INSERT INTO legacy_account_fence(public_no, member_id, handle, request_id, created_at) VALUES (279, ?, ?, 'req-fence-1', 100)")
      .bind(bobId, bobHandle).run();
    const unblocked = await call(`/v1/me/blocks/${bobHandle}`, { method: "DELETE", token: "alice" });
    expect(unblocked.status).toBe(200);
    const listAfter = await (await call("/v1/me/blocks", { token: "alice" })).json() as { total: number };
    expect(listAfter.total).toBe(0);
    expect((await call("/v1/me/blocks", { method: "POST", token: "alice", body: { handle: bobHandle } })).status).toBe(404);
    await expect(env.DB.prepare("INSERT INTO member_blocks (blocker_member_id, blocked_member_id, created_at) VALUES (?, ?, 99)").bind(aliceId, bobId).run())
      .rejects.toThrow(/legacy_account_retired/);

    // 6. Test-account isolation: test <-> test allowed for QA; normal <-> test strictly blocked at both API and DB trigger!
    const qa1Id = "qa-block-test-1";
    const qa1Handle = "qablocka";
    const qa2Id = "qa-block-test-2";
    const qa2Handle = "qablockb";
    await env.DB.batch([
      env.DB.prepare("INSERT INTO members(id, handle, created_at, account_class, test_generation) VALUES (?, ?, 1, 'test', 1)").bind(qa1Id, qa1Handle),
      env.DB.prepare("INSERT INTO members(id, handle, created_at, account_class, test_generation) VALUES (?, ?, 1, 'test', 1)").bind(qa2Id, qa2Handle),
      env.DB.prepare("INSERT INTO member_identities(provider, external_id, member_id, linked_at) VALUES ('arkolink', '88001', ?, 1)").bind(qa1Id),
      env.DB.prepare("INSERT INTO member_identities(provider, external_id, member_id, linked_at) VALUES ('arkolink', '88002', ?, 1)").bind(qa2Id),
    ]);
    // Normal -> test rejected (404, never leaks test account existence)
    expect((await call("/v1/me/blocks", { method: "POST", token: "alice", body: { handle: qa1Handle } })).status).toBe(404);
    // DB trigger blocks cross-class in both directions
    await expect(env.DB.prepare("INSERT INTO member_blocks (blocker_member_id, blocked_member_id, created_at) VALUES (?, ?, 99)").bind(aliceId, qa1Id).run())
      .rejects.toThrow(/test_account_operation_not_allowed/);
    await expect(env.DB.prepare("INSERT INTO member_blocks (blocker_member_id, blocked_member_id, created_at) VALUES (?, ?, 99)").bind(qa1Id, aliceId).run())
      .rejects.toThrow(/test_account_operation_not_allowed/);
    // Test <-> test allowed end-to-end (DB trigger + service)!
    const { blockMemberByHandle, unblockMemberByHandle } = await import("../src/member-blocks");
    const qaBlock = await blockMemberByHandle(env.DB, { blockerMemberId: qa1Id, handle: qa2Handle, now: 100 });
    expect(qaBlock).toMatchObject({ blocked: true, alreadyBlocked: false, handle: qa2Handle });
    await expect(blockMemberByHandle(env.DB, { blockerMemberId: qa1Id, handle: await handleOf(aliceId), now: 101 }))
      .rejects.toThrow(/test_account_operation_not_allowed/);
    const qaUnblock = await unblockMemberByHandle(env.DB, { blockerMemberId: qa1Id, handle: qa2Handle });
    expect(qaUnblock).toEqual({ blocked: false, handle: qa2Handle });
  });
});
