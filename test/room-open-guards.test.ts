/**
 * 聯機開放前雙守門（② 卡片須宣告支援房間；③ 擴充須對新玩家開放 ownerState === "visible"）整合測試。
 * 涵蓋：
 * - ② 公開／不公開卡無 roomFunding 拒開房；宣告 modes（含 host/split）或只宣告 personal 皆放行；作者測試房放行；
 *      舊房間連結指向無宣告卡時 /invite 回 kind:"unsupported"、/enter 與 /card 均拒且不進單人。
 * - ③ 房主啟用已隱藏（hidden／hidden_by_owner）或退回（returned）的舊訂戶擴充時拒開房並點名 blockedExtensions（Provider 與 D1 備援皆驗）；
 *      局中才隱藏／退回走既有 410＋60s withdraw 下架規則；單人玩家續用隱藏／退回擴充完全不受影響；
 *      ① 公開卡帶 visible＋approved 擴充照常開房、進房、讀卡。
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { createRoomEntryRoutes, type RoomStub } from "../src/room-entry";
import { roomCards } from "../src/room-cards";
import { reviewActiveRooms } from "../src/room-sweep";
import {
  captureRoomCardVersion,
  checkRoomJoinCardEligibility,
  evaluateRoomExtensionsPolicy,
  setRoomMembershipGateway,
} from "../src/room-version";
import { restoreWorkshopUpstream, workshopUpstream } from "../src/workshop-gateway";
import { HttpError, type Env } from "../src/types";
import { Hono } from "hono";
import { getCard, upsertCard } from "../src/cards";
import { DEFAULT_PROVIDER } from "../src/providers";
import { bearer, identities, makeMember, resetDb, restoreUpstream, role, roomsGate } from "./helpers";

const ORIGIN = "https://open.harbor.example";
const CODE = "GUARDAAA22";
const ROOM_ID = `id-of-${CODE}`;
const SOURCE_ID = "019a0000-0000-7000-8000-000000000101";
const PINNED_ID = "019a0000-0000-7000-8000-000000000102";
const WORK_ID = "019a0000-0000-7000-8000-000000000103";
const WS_VIS_ID = "019a0000-0000-7000-8000-000000000201";
const WS_HID_ID = "019a0000-0000-7000-8000-000000000202";
const WS_RET_ID = "019a0000-0000-7000-8000-000000000203";

interface MockEnvOpts {
  roomSupported?: boolean;
  roomFunding?: Record<string, unknown> | null;
  workshops?: Array<{
    workshopId: string;
    name: string;
    ownerState: "visible" | "hidden" | "returned";
    moderationState?: "approved" | "revoked";
    rating?: "G" | "R";
  }>;
  cardStatus?: "approved" | "unlisted" | "private";
  hostingKey?: string | null;
  roleDetailHeadersSeen?: Array<string | null>;
}

let alice = "";
let bob = "";
const activeSnapshots = new Map<string, string>();
function fakeR2(): R2Bucket {
  return {
    head: async (key: string) => (activeSnapshots.has(key) ? { key, size: activeSnapshots.get(key)!.length } : null),
    put: async (key: string, val: ArrayBuffer | Uint8Array | string) => {
      const text = typeof val === "string" ? val : new TextDecoder().decode(val instanceof ArrayBuffer ? new Uint8Array(val) : val);
      activeSnapshots.set(key, text);
      return { key };
    },
    get: async (key: string) => {
      const text = activeSnapshots.get(key);
      if (text === undefined) return null;
      return { json: async () => JSON.parse(text), text: async () => text };
    },
    delete: async (key: string) => { activeSnapshots.delete(key); },
  } as unknown as R2Bucket;
}

function makeEnv(opts: MockEnvOpts = {}): Env {
  return {
    ...env,
    ROOM_SNAPSHOTS: fakeR2(),
    ROOMS_ORIGIN: "wss://rooms.{site}",
    ROOM_AVATAR_SECRET: "sec",
    ROOM_ENTRY_LIMIT: undefined,
    HOSTING_SERVICE_KEY: opts.hostingKey === null ? undefined : (opts.hostingKey ?? "hk_test"),
    ARKOLINK_API_BASE: ORIGIN,
  } as unknown as Env;
}

function mockProvider(opts: MockEnvOpts = {}) {
  const wsList = opts.workshops ?? [];
  const origFetch = globalThis.fetch;
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    if (url.pathname === "/open/v1/hosting/work-access/batch") {
      const body = JSON.parse(String(init?.body ?? "{}")) as { items: Array<{ sourceRoleId: string; workId: string; targetRoleId: string }> };
      const access = opts.cardStatus === "private" ? "private" : opts.cardStatus === "unlisted" ? "unlisted" : "public";
      return Response.json({
        items: body.items.map((it) => ({
          ...it,
          managed: true,
          access,
          restriction: "none",
          epoch: 1,
          shareRoleId: it.targetRoleId,
          approvedRoleId: PINNED_ID,
          targetReadable: true,
          listed: access === "public",
          requiresReview: false,
          sourceLive: true,
        })),
      });
    }
    if (url.pathname === "/open/v1/role/detail") {
      opts.roleDetailHeadersSeen?.push(new Headers(init?.headers).get("Authorization"));
      const detail: Record<string, unknown> = {
        characterRoleId: url.searchParams.get("roleId") ?? PINNED_ID,
        roleName: "測試卡",
        roleWelcome: "Hello",
      };
      if (opts.roomSupported !== undefined) detail.roomSupported = opts.roomSupported;
      if (opts.roomFunding) detail.roomFunding = opts.roomFunding;
      return Response.json(detail);
    }
    if (url.pathname === "/open/v1/role/author-asset/serve") {
      return Response.json({
        rules: [],
        mountTrigger: "",
        mountLayer: "",
        pageMode: "sandbox",
        openingPage: "<html><body>game</body></html>",
        openingMode: "page",
        status: "approved",
        version: 1,
        workshopHash: wsList.length ? `wh_${wsList.map((w) => w.workshopId).join("_")}` : "",
      });
    }
    if (url.pathname === "/open/v1/workshop/selection") {
      return Response.json({
        revision: 1,
        defaultItems: [],
        items: wsList.map((w) => ({
          workshopId: w.workshopId,
          name: w.name,
          enabled: true,
          availability: "open",
          kinds: ["lorebook"],
          version: 1,
        })),
      });
    }
    if (url.pathname === "/open/v1/workshop/dlc") {
      return Response.json({ items: [] });
    }
    if (url.pathname === "/open/v1/hosting/workshop/state") {
      const hasBearer = Boolean(new Headers(init?.headers).get("Authorization"));
      return Response.json({
        allowNew: true,
        items: wsList.map((w) => ({
          workshopId: w.workshopId,
          publishedReleaseId: `rel_${w.workshopId}`,
          version: 1,
          moderationState: w.moderationState ?? "approved",
          ownerState: w.ownerState,
          kinds: ["lorebook"],
          publication: { releaseId: `rel_${w.workshopId}`, contentHash: `ch_${w.workshopId}`, version: 1 },
          sealed: { name: w.name, rating: w.rating ?? "G" },
          ...(hasBearer ? { viewerJoined: true, viewerAccessible: true } : {}),
        })),
      });
    }
    return origFetch(input as RequestInfo, init);
  });
  return spy;
}

let seededCardId = "";
async function seedCard(status: "approved" | "unlisted" | "private" = "approved") {
  const now = Date.now();
  await upsertCard(
    env.DB,
    role({ roleId: SOURCE_ID, authorNumId: 71001, name: "狼人殺單人" }),
    now - 1000,
    { status: status === "private" ? "pending" : status },
  );
  const card = (await getCard(env.DB, SOURCE_ID))!;
  seededCardId = String(card.id);
  if (status === "approved") {
    await env.DB.prepare("UPDATE cards SET approved_hosted_role_id = ?, approved_version_id = 'ver-1' WHERE id = ?")
      .bind(PINNED_ID, card.id)
      .run();
    await env.DB.prepare(
      `INSERT INTO hosting_versions(version_id, work_id, member_id, operation_id, source_role_id, provider, hosted_revision_id, card_id, public_role, state, created_at)
       VALUES ('ver-1', ?, ?, 'op-1', ?, ?, ?, ?, '{}', 'approved', 1)`,
    ).bind(WORK_ID, alice, SOURCE_ID, DEFAULT_PROVIDER, PINNED_ID, card.id).run();
  }
  await env.DB.prepare("INSERT INTO works VALUES (?, ?, ?, ?, ?)").bind(WORK_ID, alice, DEFAULT_PROVIDER, SOURCE_ID, now - 1000).run();
  await env.DB.prepare(
    `INSERT INTO managed_work_access(work_id, provider, source_role_id, access, epoch, restriction, approved_role_id)
     VALUES (?, ?, ?, ?, 1, 'none', ?)`,
  ).bind(WORK_ID, DEFAULT_PROVIDER, SOURCE_ID, status === "approved" ? "public" : status, status === "approved" ? PINNED_ID : null).run();
}

async function seedWorkshopRow(w: {
  id: string;
  name: string;
  ownerState: "visible" | "hidden_by_owner" | "returned";
  moderationState?: string;
  authorNumId?: number;
}) {
  const now = Date.now();
  const authorNum = w.authorNumId ?? 71002;
  const authorMember = authorNum === 71001 ? alice : bob;
  await env.DB.prepare(
    `INSERT INTO workshops (id, card_id, provider, work_id, source_role_id, author_num_id, author_member_id, name, summary, readme, cover_url, kinds, rating, rating_descriptors, version_no, approved_release_id, content_hash, resident_chars, lore_count, rule_count, opening_count, install_count, moderation_state, owner_state, owner_action_generation, protected_join_cutoff_seq, appeal_state, first_published_at, published_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 's', 'r', '', '["lorebook"]', 'G', '[]', 1, ?, 'ch', 100, 1, 0, 0, 10, ?, ?, 2, 100, NULL, ?, ?, ?, ?)`,
  ).bind(w.id, Number(seededCardId), DEFAULT_PROVIDER, WORK_ID, SOURCE_ID, authorNum, authorMember, w.name, `rel_${w.id}`, w.moderationState ?? "approved", w.ownerState, now - 5000, now - 5000, now - 5000, now - 1000).run();
}

beforeEach(async () => {
  activeSnapshots.clear();
  await resetDb();
  await roomsGate("on");
  identities({ alice: 71001, bob: 71002 });
  alice = await makeMember(71001);
  bob = await makeMember(71002);
  setRoomMembershipGateway(null);
});
afterEach(() => {
  vi.restoreAllMocks();
  restoreUpstream();
  setRoomMembershipGateway(null);
});

describe("② 卡片須宣告支援房間（roomSupported 與舊版 modes 回退）", () => {
  it("只認計費端 roomSupported（false 即使殘留 modes 也擋；缺欄才回退 modes 非空且不認單獨 personal）；公開讀取維持匿名；作者測試房放行", async () => {
    await seedCard("approved");
    const testEnv = makeEnv();

    // 1. 缺欄且沒有 modes（如 106851）→ 拒開房 403 room_card_not_supported，且讀取角色詳情保持匿名
    const anonHeaders: Array<string | null> = [];
    mockProvider({ roomFunding: null, roleDetailHeadersSeen: anonHeaders });
    await expect(captureRoomCardVersion(testEnv, {
      roomId: "rid_no_decl_01",
      cardRef: seededCardId,
      viewerAllowAdult: true,
      hostAuthorization: "Bearer host",
    })).rejects.toMatchObject({ status: 403, message: "room_card_not_supported" });
    expect(anonHeaders).toEqual([null]);
    vi.restoreAllMocks();

    // 2. 新伺服器 roomSupported: false 即使殘留 roomFunding.modes 也一律拒開房
    mockProvider({ roomSupported: false, roomFunding: { modes: ["host"] } });
    await expect(captureRoomCardVersion(testEnv, {
      roomId: "rid_false_with_modes",
      cardRef: seededCardId,
      viewerAllowAdult: true,
      hostAuthorization: "Bearer host",
    })).rejects.toMatchObject({ status: 403, message: "room_card_not_supported" });
    vi.restoreAllMocks();

    // 3. 舊伺服器缺 roomSupported 且只有 roomFunding.personal（無 modes）→ 拒開房
    mockProvider({ roomFunding: { personal: ["advisor"] } });
    await expect(captureRoomCardVersion(testEnv, {
      roomId: "rid_missing_only_personal",
      cardRef: seededCardId,
      viewerAllowAdult: true,
      hostAuthorization: "Bearer host",
    })).rejects.toMatchObject({ status: 403, message: "room_card_not_supported" });
    vi.restoreAllMocks();

    // 4. 新伺服器 roomSupported: true（即使只有 personal AI 或無 roomFunding，且維持匿名讀取）→ 放行，hostPay 為 false
    const anonHeadersTrue: Array<string | null> = [];
    mockProvider({ roomSupported: true, roomFunding: null, roleDetailHeadersSeen: anonHeadersTrue });
    const okBool = await captureRoomCardVersion(testEnv, {
      roomId: "rid_bool_true_01",
      cardRef: seededCardId,
      viewerAllowAdult: true,
      hostAuthorization: "Bearer host",
    });
    expect(String(okBool.cardId)).toBe(seededCardId);
    expect(okBool.hostPay).toBe(false);
    expect(anonHeadersTrue).toEqual([null]);
    vi.restoreAllMocks();

    mockProvider({ roomSupported: true, roomFunding: { personal: ["advisor"] } });
    const okBoolPersonal = await captureRoomCardVersion(testEnv, {
      roomId: "rid_bool_personal_01",
      cardRef: seededCardId,
      viewerAllowAdult: true,
      hostAuthorization: "Bearer host",
    });
    expect(String(okBoolPersonal.cardId)).toBe(seededCardId);
    expect(okBoolPersonal.hostPay).toBe(false);
    vi.restoreAllMocks();

    // 5. 舊伺服器缺 roomSupported 時回退檢查 roomFunding.modes 非空 → 放行
    mockProvider({ roomFunding: { modes: ["host", "split"] } });
    const okLegacyModes = await captureRoomCardVersion(testEnv, {
      roomId: "rid_modes_01",
      cardRef: seededCardId,
      viewerAllowAdult: true,
      hostAuthorization: "Bearer host",
    });
    expect(String(okLegacyModes.cardId)).toBe(seededCardId);
    expect(okLegacyModes.hostPay).toBe(true);
    vi.restoreAllMocks();

    // 6. 作者私人測試房（author_only）即使沒有宣告也放行作者開發試跑
    await resetDb();
    await roomsGate("on");
    identities({ alice: 71001, bob: 71002 });
    alice = await makeMember(71001);
    await seedCard("private");
    mockProvider({ cardStatus: "private", roomSupported: false, roomFunding: null });
    const okAuthor = await captureRoomCardVersion(testEnv, {
      roomId: "rid_author_01",
      cardRef: seededCardId,
      viewerAllowAdult: true,
      viewerMemberId: alice,
      viewerExternalId: 71001,
      viewerProvider: DEFAULT_PROVIDER,
      hostAuthorization: "Bearer author",
    });
    expect(okAuthor.accessMode).toBe("author_only");
  });

  it("舊房間連結指向無宣告的公開卡：可預覽時 /invite 回 unsupported、/enter 與 /card 拒 403；不可預覽時維持一致回應", async () => {
    await seedCard("approved");
    const testEnv = makeEnv();
    mockProvider({ roomFunding: null });

    // 模擬升級前已留下的舊房間快照（沒有 roomSupported 與 roomFunding）
    const now = Date.now();
    const snapKey = "room-snapshots/legacy-no-room.json";
    await testEnv.ROOM_SNAPSHOTS!.put(snapKey, JSON.stringify({
      schema: 2,
      cardId: Number(seededCardId),
      provider: DEFAULT_PROVIDER,
      sourceRoleId: SOURCE_ID,
      pinnedRoleId: PINNED_ID,
      isUnlisted: false,
      accessMode: "public",
      roleDetail: { characterRoleId: PINNED_ID, roleName: "狼人殺單人" },
      authorAsset: { rules: [], workshopHash: "" },
      extensions: [],
      workshopOpenings: [],
      workshopDlc: { items: [], canChange: false },
    }));
    await env.DB.batch([
      env.DB.prepare("INSERT INTO room_card_snapshots (snapshot_hash, r2_key, byte_size, created_at, last_referenced_at) VALUES ('h_legacy', ?, 200, ?, ?)").bind(snapKey, now, now),
      env.DB.prepare("INSERT INTO room_card_versions (room_id, card_id, provider, source_role_id, pinned_role_id, is_unlisted, version_token, snapshot_hash, extensions_json, created_at, expires_at, ended_at, keep_days, last_active_at) VALUES (?, ?, ?, ?, ?, 0, ?, 'h_legacy', '[]', ?, ?, NULL, 0, ?)").bind(ROOM_ID, Number(seededCardId), DEFAULT_PROVIDER, SOURCE_ID, PINNED_ID, PINNED_ID, now, now + 86_400_000, now),
    ]);

    let canPreview = true;
    const stub: Partial<RoomStub> = {
      membership: async () => ({ roomId: ROOM_ID, memberId: "m_bob", version: PINNED_ID, from: null }),
      preview: async () => (canPreview ? { version: PINNED_ID, host: { name: "A", avatarUrl: "" }, people: [{ name: "A", avatarUrl: "" }], capacity: 4, full: false, spectatable: true } : null),
      enter: async () => ({ ok: true, ticket: "t", page: 1 }),
    };
    const app = new Hono<{ Bindings: Env }>();
    app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message, ...e.extra }, e.status) : c.json({ error: "internal" }, 500 as never)));
    app.route("/", createRoomEntryRoutes({
      rooms: () => ({ idFromName: () => ({ toString: () => ROOM_ID }), idFromString: () => ({ toString: () => ROOM_ID }), get: () => stub as RoomStub }),
      cards: roomCards(() => "zh-Hant"),
      newCode: () => CODE,
    }));

    // 不可預覽（上鎖／被移出）時，/invite 與 /enter 都維持一致的 unavailable／ROOM_UNAVAILABLE，不洩露卡片宣告狀態
    canPreview = false;
    const lockedInv = await app.request(`https://c.test/v1/rooms/${CODE}/invite`, { headers: bearer("bob") }, testEnv);
    expect(lockedInv.status).toBe(200);
    expect(await lockedInv.json()).toEqual({ kind: "unavailable" });
    const lockedEnt = await app.request(`https://c.test/v1/rooms/${CODE}/enter`, {
      method: "POST",
      headers: { ...bearer("bob"), "Content-Type": "application/json" },
      body: JSON.stringify({}),
    }, testEnv);
    expect(lockedEnt.status).toBe(404);
    expect(await lockedEnt.json()).toEqual({ error: "ROOM_UNAVAILABLE" });

    // 可預覽時，邀請頁回 kind: "unsupported"（不露卡名與加入鈕）
    canPreview = true;
    const inv = await app.request(`https://c.test/v1/rooms/${CODE}/invite`, { headers: bearer("bob") }, testEnv);
    expect(inv.status).toBe(200);
    expect(await inv.json()).toEqual({ kind: "unsupported" });

    // 直接打 /enter 拒 403 room_card_not_supported
    const ent = await app.request(`https://c.test/v1/rooms/${CODE}/enter`, {
      method: "POST",
      headers: { ...bearer("bob"), "Content-Type": "application/json" },
      body: JSON.stringify({}),
    }, testEnv);
    expect(ent.status).toBe(403);
    expect(await ent.json()).toMatchObject({ error: "NOT_ALLOWED", reason: "room_card_not_supported" });

    // 直接打 /v1/rooms/:code/card 拒 403 room_card_not_supported
    setRoomMembershipGateway({ membership: async () => ({ roomId: ROOM_ID, version: PINNED_ID }) });
    const cardRes = await worker.fetch(new Request(`https://c.test/v1/rooms/${CODE}/card`, { headers: bearer("bob") }), testEnv as never, { waitUntil() {}, passThroughOnException() {} } as never);
    expect(cardRes.status).toBe(403);
    expect(await cardRes.json()).toMatchObject({ error: "room_card_not_supported" });
  });

  it("讀不到鎖定快照（缺綁定、R2 暫時失敗、缺檔）一律 fail-closed 並回可重試 503 NETWORK，不得進房或產生可加入預覽", async () => {
    await seedCard("approved");
    const testEnv = makeEnv();
    mockProvider({ roomSupported: true });
    const now = Date.now();
    const snapKey = "room-snapshots/missing-or-failing.json";
    await env.DB.batch([
      env.DB.prepare("INSERT INTO room_card_snapshots (snapshot_hash, r2_key, byte_size, created_at, last_referenced_at) VALUES ('h_fail', ?, 200, ?, ?)").bind(snapKey, now, now),
      env.DB.prepare("INSERT INTO room_card_versions (room_id, card_id, provider, source_role_id, pinned_role_id, is_unlisted, version_token, snapshot_hash, extensions_json, created_at, expires_at, ended_at, keep_days, last_active_at) VALUES (?, ?, ?, ?, ?, 0, ?, 'h_fail', '[]', ?, ?, NULL, 0, ?)").bind(ROOM_ID, Number(seededCardId), DEFAULT_PROVIDER, SOURCE_ID, PINNED_ID, PINNED_ID, now, now + 86_400_000, now),
    ]);

    let enterCalled = 0;
    const stub: Partial<RoomStub> = {
      membership: async () => null,
      preview: async () => ({ version: PINNED_ID, host: { name: "A", avatarUrl: "" }, people: [{ name: "A", avatarUrl: "" }], capacity: 4, full: false, spectatable: true }),
      enter: async () => { enterCalled++; return { ok: true, ticket: "t", page: 1 }; },
    };
    const app = new Hono<{ Bindings: Env }>();
    app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message, ...e.extra }, e.status) : c.json({ error: "internal" }, 500 as never)));
    app.route("/", createRoomEntryRoutes({
      rooms: () => ({ idFromName: () => ({ toString: () => ROOM_ID }), idFromString: () => ({ toString: () => ROOM_ID }), get: () => stub as RoomStub }),
      cards: roomCards(() => "zh-Hant"),
      newCode: () => CODE,
    }));

    const cases: Array<{ label: string; envOverride: Env }> = [
      { label: "缺綁定 ROOM_SNAPSHOTS", envOverride: { ...testEnv, ROOM_SNAPSHOTS: undefined } as unknown as Env },
      {
        label: "R2 暫時讀失敗",
        envOverride: {
          ...testEnv,
          ROOM_SNAPSHOTS: { get: async () => { throw new Error("r2_transient_io"); } },
        } as unknown as Env,
      },
      { label: "R2 缺檔（null）", envOverride: testEnv },
    ];

    for (const { label, envOverride } of cases) {
      const inv = await app.request(`https://c.test/v1/rooms/${CODE}/invite`, { headers: bearer("bob") }, envOverride);
      expect(inv.status, `${label} /invite status`).toBe(503);
      expect(await inv.json(), `${label} /invite body`).toMatchObject({ error: "NETWORK", reason: "room_snapshot_unavailable" });

      const ent = await app.request(`https://c.test/v1/rooms/${CODE}/enter`, {
        method: "POST",
        headers: { ...bearer("bob"), "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }, envOverride);
      expect(ent.status, `${label} /enter status`).toBe(503);
      expect(await ent.json(), `${label} /enter body`).toMatchObject({ error: "NETWORK", reason: "room_snapshot_unavailable" });
    }
    expect(enterCalled).toBe(0);
  });
});

describe("③ 擴充須對新玩家開放（ownerState visible）且單人不變", () => {
  it("房主啟用 hidden 或 returned 擴充時拒開房並點名該擴充（Provider 與 D1 備援皆擋）；visible 照常開房", async () => {
    await seedCard("approved");
    const testEnv = makeEnv();

    // 1. Provider 回 hidden → 410 room_extension_safety_disabled 並點名「隱藏人物包」
    mockProvider({
      roomFunding: { modes: ["host"] },
      workshops: [
        { workshopId: WS_VIS_ID, name: "公開擴充", ownerState: "visible" },
        { workshopId: WS_HID_ID, name: "隱藏人物包", ownerState: "hidden" },
      ],
    });
    await expect(captureRoomCardVersion(testEnv, {
      roomId: "rid_hid_01",
      cardRef: seededCardId,
      viewerAllowAdult: true,
      hostAuthorization: "Bearer host",
    })).rejects.toMatchObject({
      status: 410,
      message: "room_extension_safety_disabled",
      extra: {
        blockedExtensions: [{ id: WS_HID_ID, name: "隱藏人物包", reason: "extension_unavailable" }],
      },
    });
    vi.restoreAllMocks();

    // 2. Provider 回 returned → 同樣拒開房並點名「已退回擴充」
    mockProvider({
      roomFunding: { modes: ["host"] },
      workshops: [{ workshopId: WS_RET_ID, name: "已退回擴充", ownerState: "returned" }],
    });
    await expect(captureRoomCardVersion(testEnv, {
      roomId: "rid_ret_01",
      cardRef: seededCardId,
      viewerAllowAdult: true,
      hostAuthorization: "Bearer host",
    })).rejects.toMatchObject({
      status: 410,
      message: "room_extension_safety_disabled",
      extra: {
        blockedExtensions: [{ id: WS_RET_ID, name: "已退回擴充", reason: "extension_unavailable" }],
      },
    });
    vi.restoreAllMocks();

    // 3. D1 備援查詢（無 hostingKey）同樣檢查 owner_state = 'visible'
    await seedWorkshopRow({ id: WS_HID_ID, name: "D1隱藏擴充", ownerState: "hidden_by_owner" });
    await env.DB.prepare("DELETE FROM managed_work_access").run();
    const envNoKey = makeEnv({ hostingKey: null });
    mockProvider({
      roomFunding: { modes: ["host"] },
      workshops: [{ workshopId: WS_HID_ID, name: "D1隱藏擴充", ownerState: "hidden" }],
    });
    await expect(captureRoomCardVersion(envNoKey, {
      roomId: "rid_d1_hid_01",
      cardRef: seededCardId,
      viewerAllowAdult: true,
      hostAuthorization: "Bearer host",
    })).rejects.toMatchObject({
      status: 410,
      message: "room_extension_safety_disabled",
      extra: {
        blockedExtensions: [{ id: WS_HID_ID, name: "D1隱藏擴充", reason: "extension_unavailable" }],
      },
    });
    vi.restoreAllMocks();

    // 4. ① S1 保留：公開卡帶 visible＋approved 擴充照常開房成功
    await resetDb();
    await roomsGate("on");
    identities({ alice: 71001, bob: 71002 });
    alice = await makeMember(71001);
    bob = await makeMember(71002);
    await seedCard("approved");
    mockProvider({
      roomFunding: { modes: ["host"] },
      workshops: [{ workshopId: WS_VIS_ID, name: "公開擴充", ownerState: "visible" }],
    });
    const ok = await captureRoomCardVersion(testEnv, {
      roomId: "rid_vis_01",
      cardRef: seededCardId,
      viewerAllowAdult: true,
      hostAuthorization: "Bearer host",
    });
    expect(ok.extensions).toEqual([{ id: WS_VIS_ID, name: "公開擴充" }]);
  });

  it("局中擴充被隱藏／退回：照既有擴充下架規則（新人 410 拒進、已進房走 withdraw 60s 倒數、巡查觸發 withdraw）", async () => {
    await seedCard("approved");
    const testEnv = makeEnv();
    mockProvider({
      roomFunding: { modes: ["host"] },
      workshops: [{ workshopId: WS_VIS_ID, name: "原本公開擴充", ownerState: "visible" }],
    });
    await captureRoomCardVersion(testEnv, {
      roomId: ROOM_ID,
      cardRef: seededCardId,
      viewerAllowAdult: true,
      hostAuthorization: "Bearer host",
    });
    vi.restoreAllMocks();

    // 局中卡主將該擴充設為隱藏
    mockProvider({
      roomFunding: { modes: ["host"] },
      workshops: [{ workshopId: WS_VIS_ID, name: "原本公開擴充", ownerState: "hidden" }],
    });
    const roomRow = await env.DB.prepare("SELECT * FROM room_card_versions WHERE room_id = ?").bind(ROOM_ID).first<any>();
    const extDecision = await evaluateRoomExtensionsPolicy(testEnv, roomRow, { allowAdult: true, countryRegion: null }, { cardAccess: "public" });
    expect(extDecision).toMatchObject({ allowed: false, status: 410, error: "room_extension_safety_disabled" });

    // 新人進房立刻 410 拒絕
    const joinCheck = await checkRoomJoinCardEligibility(testEnv, ROOM_ID, { allowAdult: true, countryRegion: null }, Date.now(), "join_new");
    expect(joinCheck).toMatchObject({ ok: false, status: 410, error: "room_extension_safety_disabled" });

    // 既有成員讀取走 closingForMember → 呼叫 withdraw() 進入 60s 倒數
    const withdrawnIds: string[] = [];
    setRoomMembershipGateway({
      membership: async () => ({ roomId: ROOM_ID, version: roomRow.version_token }),
      withdraw: async (_env, rid) => { withdrawnIds.push(rid); return true; },
    });
    const memberCheck = await checkRoomJoinCardEligibility(testEnv, ROOM_ID, { allowAdult: true, countryRegion: null }, Date.now(), "member_read");
    expect(memberCheck.ok).toBe(true);
    expect(withdrawnIds).toEqual([ROOM_ID]);

    // 5 分鐘巡查同樣偵測並呼叫 withdraw()
    const sweepCalls: string[] = [];
    const sweepEnv = {
      ...testEnv,
      ROOMS: {
        idFromName: () => ({ toString: () => ROOM_ID }),
        idFromString: (id: string) => ({ toString: () => id }),
        get: (id: { toString(): string }) => ({
          withdraw: async () => { sweepCalls.push(id.toString()); return true; },
          expel: async () => true,
          textRules: async () => true,
        }),
      },
    } as unknown as Env;
    await env.DB.prepare("UPDATE room_card_versions SET created_at = ? WHERE room_id = ?").bind(Date.now() - 120_000, ROOM_ID).run();
    await reviewActiveRooms(sweepEnv, Date.now());
    expect(sweepCalls).toEqual([ROOM_ID]);
  });

  it("單人玩家使用已隱藏／退回的舊訂戶擴充完全不受影響", async () => {
    await seedCard("approved");
    const now = Date.now();
    await env.DB.prepare(
      "INSERT INTO workshop_policies (provider, work_id, card_id, allow_new, consent_version, revision, reopen_generation, updated_at) VALUES (?, ?, ?, 1, 2, 0, 0, ?)",
    ).bind(DEFAULT_PROVIDER, WORK_ID, Number(seededCardId), now).run();
    await seedWorkshopRow({ id: WS_HID_ID, name: "單人舊訂戶隱藏擴充", ownerState: "hidden_by_owner", authorNumId: 71001 });
    const testEnv = makeEnv();
    mockProvider({
      roomFunding: { modes: ["host"] },
      workshops: [{ workshopId: WS_HID_ID, name: "單人舊訂戶隱藏擴充", ownerState: "hidden" }],
    });

    const prevState = workshopUpstream.state;
    restoreWorkshopUpstream();
    try {
      // 單人舊訂戶查詳情（帶登入 Bearer，Provider 回 viewerAccessible: true）照常 200 可見可用（availability: "open"）
      const detailRes = await worker.fetch(
        new Request(`https://c.test/v1/workshops/${WS_HID_ID}`, { headers: bearer("bob") }),
        testEnv as never,
        { waitUntil() {}, passThroughOnException() {} } as never,
      );
      expect(detailRes.status).toBe(200);
      const detailBody = await detailRes.json<{ id: string; name: string; availability: string }>();
      expect(detailBody).toMatchObject({ id: WS_HID_ID, name: "單人舊訂戶隱藏擴充", availability: "open" });

      // 同一個隱藏擴充用在開房時仍被擋下（證明只有房間收緊，單人不變）
      await expect(
        captureRoomCardVersion(testEnv, {
          roomId: "rid_solo_ok_room_blocked",
          cardRef: seededCardId,
          hostAuthorization: "Bearer bob",
          viewerAllowAdult: true,
        }),
      ).rejects.toMatchObject({
        status: 410,
        message: "room_extension_safety_disabled",
      });
    } finally {
      workshopUpstream.state = prevState;
    }
  });
});
