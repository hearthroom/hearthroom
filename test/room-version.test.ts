import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getCard, upsertCard } from "../src/cards";
import { opsMetrics } from "../src/ops-metrics";
import { reviewActiveRooms, ROOM_REVIEW_SQL } from "../src/room-sweep";
import {
  captureRoomCardVersion,
  checkRoomJoinCardEligibility,
  evaluateRoomCardPolicy,
  listActiveRoomIdsByCard,
  readActiveRoomCardVersion,
  releaseRoomCardVersion,
  roomAiOpening,
  roomApiProxyBase,
  roomDeclaresAi,
  ROOM_SNAPSHOT_MAX_BYTES,
  setRoomMembershipGateway,
  sweepExpiredRoomCardVersions,
} from "../src/room-version";
import { bindRoomMembership, roomCards } from "../src/room-cards";
import { ADULT_CONSENT_VERSION } from "../shared/adult-consent";
import type { Env } from "../src/types";
import { identities, resetDb, role, roomsGate } from "./helpers";

const T = 15_000;
const originalFetch = globalThis.fetch;

type MockR2Entry = { body: Uint8Array; httpMetadata?: Record<string, string> };

function createMockR2() {
  const store = new Map<string, MockR2Entry>();
  const gets: string[] = [];
  const puts: string[] = [];
  const deletes: string[] = [];
  const bucket = {
    async head(key: string) {
      const e = store.get(key);
      return e ? { key, size: e.body.byteLength } : null;
    },
    async get(key: string) {
      gets.push(key);
      const e = store.get(key);
      if (!e) return null;
      return {
        key,
        size: e.body.byteLength,
        async text() {
          return new TextDecoder().decode(e.body);
        },
        async json<TValue = unknown>() {
          return JSON.parse(new TextDecoder().decode(e.body)) as TValue;
        },
        async arrayBuffer() {
          return e.body.slice().buffer;
        },
      };
    },
    async put(key: string, value: string | ArrayBuffer | ArrayBufferView, opts?: { httpMetadata?: Record<string, string> }) {
      const bytes = typeof value === "string"
        ? new TextEncoder().encode(value)
        : value instanceof ArrayBuffer
          ? new Uint8Array(value)
          : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      store.set(key, { body: bytes.slice(), httpMetadata: opts?.httpMetadata });
      puts.push(key);
      return { key, size: bytes.byteLength };
    },
    async delete(keys: string | string[]) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        store.delete(k);
        deletes.push(k);
      }
    },
  } as unknown as R2Bucket;
  return { bucket, store, gets, puts, deletes };
}

interface MockWorkshopSpec {
  workshopId: string;
  releaseId: string;
  version: number;
  name: string;
  rating: "G" | "R";
  kinds: string[];
  contentHash: string;
  moderationState: "approved" | "revoked" | "deleted";
  ownerState: "visible" | "hidden";
  ruleReplace: string;
  mountSnippet: string;
  openingWelcome?: string;
  openingAlternates?: string[];
}

interface MockProviderState {
  access: "public" | "unlisted" | "private";
  restriction: "none" | "delisted" | "suspended";
  requiresReview?: boolean;
  sourceLive?: boolean;
  /** 模擬計費伺服器尚未上線 sourceLive 欄位的舊版回應 */
  omitSourceLive?: boolean;
  epoch: number;
  approvedRoleId: string | null;
  approvedSet: Set<string>;
  details: Map<string, Record<string, unknown>>;
  /** 當 roleId 屬於作者私人／草稿卡時，只有帶對應 Authorization 才放行 role/detail，否則回 403 */
  privateDetailAuth?: Map<string, string>;
  baseAssets: Map<string, Record<string, unknown>>;
  openings: Map<string, string>;
  workshopAllowNew: boolean;
  workshops: Map<string, MockWorkshopSpec>;
  defaults?: string[];
  offForNew?: string[];
  current?: { id: string; enabled: string[]; trial?: boolean; mismatch?: boolean };
  /** 每個帳號 token 各自啟用的擴充順序（如 "Bearer alice" -> [ws1, ws2, ...]） */
  selectionsByAuth: Map<string, string[]>;
  /** 驗證用：模擬上游誤回房主個人欄位時，快照白名單仍須濾掉 */
  injectExtraPersonalOnServe?: boolean;
  /** 模擬 /open/v1/workshop/dlc 行為（404=DLC_CONTROL 關著、500/network=故障） */
  dlcResponseMode?: "ok" | "404" | "500" | "network_error";
  /** 模擬 /open/v1/workshop/selection 故障（404 也不得默默當沒擴充開房） */
  selectionResponseMode?: "ok" | "404" | "500";
}

async function sha256Text(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function installProviderMock(sourceRoleId: string, workId: string, state: MockProviderState) {
  const calls: { url: string; method: string; auth: string | null; hostingKey: string | null }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/open/v1/")) return originalFetch(input, init);
    calls.push({
      url: req.url,
      method: req.method,
      auth: req.headers.get("Authorization"),
      hostingKey: req.headers.get("X-Hosting-Key"),
    });

    if (url.pathname === "/open/v1/hosting/work-access/batch") {
      const body = (await req.json()) as { items: { sourceRoleId: string; workId?: string; targetRoleId?: string }[] };
      const items = body.items.map((item) => {
        const target = item.targetRoleId || item.sourceRoleId;
        // 真實 Provider 若把公開封存版編號誤填到 sourceRoleId，sourceLive 會是 false；mock 比照守門
        const wrongSourceId = item.sourceRoleId !== sourceRoleId && state.approvedSet.has(item.sourceRoleId);
        const sourceLive = wrongSourceId ? false : (state.sourceLive ?? true);
        const readable = sourceLive && state.restriction !== "suspended" && state.access !== "private" && (
          state.access === "unlisted"
            ? target === sourceRoleId
            : state.approvedSet.has(target)
        );
        return {
          sourceRoleId: item.sourceRoleId,
          workId: item.workId ?? workId,
          managed: true,
          access: state.access,
          epoch: state.epoch,
          restriction: state.restriction,
          ...(state.requiresReview !== undefined ? { requiresReview: state.requiresReview } : {}),
          ...(state.omitSourceLive ? {} : { sourceLive }),
          shareRoleId: state.access === "unlisted" ? sourceRoleId : (state.approvedRoleId ?? ""),
          approvedRoleId: state.approvedRoleId ?? "",
          targetRoleId: target,
          targetReadable: readable,
          listed: readable && state.access === "public" && state.restriction === "none",
        };
      });
      return new Response(JSON.stringify({ items }), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    if (url.pathname === "/open/v1/hosting/workshop/state") {
      const requestedRole = url.searchParams.get("sourceRoleId") || url.searchParams.get("roleId") || "";
      // 比照真實 Provider resolve_card.go ＋ work_access.go:229-232：
      // 匿名帶角色編號時，只有「不公開卡的原稿」或「公開卡的已核准封存版」才放行；
      // 公開卡帶原稿編號、私人卡帶任何編號、停權或下架，都會回 404 workshop_not_found。
      // 不帶角色編號走 workshopIds 分支時（policy_owner.go:558），AllowNew 預設為 false。
      if (requestedRole) {
        const sourceLive = state.sourceLive ?? true;
        const roleReadable = sourceLive
          && state.restriction !== "suspended"
          && state.access !== "private"
          && (
            (requestedRole === sourceRoleId && state.access === "unlisted")
            || (requestedRole !== sourceRoleId && state.approvedSet.has(requestedRole))
          );
        if (!roleReadable) {
          return new Response(JSON.stringify({ error: "workshop_not_found" }), { status: 404, headers: { "Content-Type": "application/json" } });
        }
      }
      const requestedIds = (url.searchParams.get("workshopIds") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      const list = (requestedIds.length ? requestedIds : [...state.workshops.keys()])
        .map((id) => state.workshops.get(id))
        .filter((w): w is MockWorkshopSpec => Boolean(w));
      return new Response(JSON.stringify({
        allowNew: requestedRole ? state.workshopAllowNew : false,
        items: list.map((w) => ({
          workshopId: w.workshopId,
          publishedReleaseId: w.moderationState === "deleted" ? null : w.releaseId,
          version: w.version,
          moderationState: w.moderationState,
          ownerState: w.ownerState,
          kinds: w.kinds,
          publication: { releaseId: w.releaseId, contentHash: w.contentHash, version: w.version },
          sealed: {
            name: w.name,
            rating: w.rating,
            opening: w.openingWelcome
              ? {
                mode: "greeting",
                welcome: w.openingWelcome,
                alternates: w.openingAlternates ?? [],
                prologue: ["準備進入房間"],
              }
              : undefined,
          },
        })),
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    if (url.pathname === "/open/v1/workshop/selection") {
      if (state.selectionResponseMode === "404") {
        return new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: { "Content-Type": "application/json" } });
      }
      if (state.selectionResponseMode === "500") {
        return new Response(JSON.stringify({ error: "internal" }), { status: 500, headers: { "Content-Type": "application/json" } });
      }
      const auth = req.headers.get("Authorization") ?? "";
      const activeIds = [...(state.defaults ?? []), ...(state.selectionsByAuth.get(auth) ?? []), ...(state.offForNew ?? [])];
      const items = activeIds
        .map((id) => state.workshops.get(id))
        .filter((w): w is MockWorkshopSpec => Boolean(w))
        .map((w) => ({
          workshopId: w.workshopId,
          kind: "dlc",
          enabled: !state.offForNew?.includes(w.workshopId),
          name: w.name,
          coverUrl: "",
          kinds: w.kinds,
          residentChars: 100,
          availability: w.moderationState === "approved" ? "open" : "removed",
          version: w.version,
        }));
      return new Response(JSON.stringify({ revision: 1, items: items.slice(state.defaults?.length ?? 0), defaultItems: items.slice(0, state.defaults?.length ?? 0) }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (url.pathname === "/open/v1/workshop/dlc") {
      if (state.dlcResponseMode === "network_error") {
        throw new TypeError("simulated network timeout");
      }
      if (state.dlcResponseMode === "404") {
        return new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: { "Content-Type": "application/json" } });
      }
      if (state.dlcResponseMode === "500") {
        return new Response(JSON.stringify({ error: "internal" }), { status: 500, headers: { "Content-Type": "application/json" } });
      }
      const auth = req.headers.get("Authorization") ?? "";
      const activeIds = new Set(state.selectionsByAuth.get(auth) ?? []);
      const items = [...state.workshops.values()]
        .filter((w) => w.moderationState === "approved")
        .map((w) => ({
          workshopId: w.workshopId,
          name: w.name,
          summary: `summary-${w.name}`,
          coverUrl: "",
          rating: w.rating,
          version: w.version,
          kinds: w.kinds,
          residentChars: 100,
          enabled: activeIds.has(w.workshopId),
          enabledForNew: activeIds.has(w.workshopId),
          defaultAttached: false,
          needsConfirmation: w.rating === "R",
        }));
      return new Response(JSON.stringify({ items, canChange: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (url.pathname === "/open/v1/role/detail") {
      const rid = url.searchParams.get("roleId") ?? "";
      const requiredAuth = state.privateDetailAuth?.get(rid);
      if (requiredAuth && req.headers.get("Authorization") !== requiredAuth) {
        return new Response(JSON.stringify({ error: "forbidden" }), { status: 403 });
      }
      const detail = state.details.get(rid);
      if (!detail) return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
      return new Response(JSON.stringify(detail), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    const current = state.current;
    const scoped = current && url.searchParams.get("conversationId") === current.id && req.headers.get("Authorization") === "Bearer alice";
    if (url.pathname === "/open/v1/workshop/conversation") {
      if (!scoped) return new Response(null, { status: 404 });
      return Response.json({
        manifestHash: current.mismatch ? "changed" : current.enabled.length ? "active" : "",
        trial: current.trial, workshopClosed: false,
        items: [...new Set([...(state.defaults ?? []), ...current.enabled])].map(workshopId => ({
          workshopId, status: current.enabled.includes(workshopId) ? "resident" : "disabled",
        })),
      });
    }

    if (url.pathname === "/open/v1/role/author-asset/serve") {
      const rid = url.searchParams.get("roleId") ?? "";
      const baseAsset = state.baseAssets.get(rid);
      if (!baseAsset) return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
      const auth = req.headers.get("Authorization") ?? "";
      const activeIds = (scoped ? current.enabled : state.selectionsByAuth.get(auth) ?? [])
        .map((id) => state.workshops.get(id))
        .filter((w): w is MockWorkshopSpec => Boolean(w && w.moderationState === "approved"));
      const baseRules = Array.isArray(baseAsset.rules) ? [...baseAsset.rules] : [];
      const extRules = activeIds.map((w) => ({
        id: `ws:${w.workshopId}:r1`,
        name: w.name,
        find: "BASE",
        replace: w.ruleReplace,
        enabled: true,
      }));
      const mountTrigger = [
        typeof baseAsset.mountTrigger === "string" ? baseAsset.mountTrigger : "",
        ...activeIds.map((w) => w.mountSnippet),
      ].filter(Boolean).join("|");
      const workshopHash = scoped ? (activeIds.length ? "active" : "") : activeIds.length
        ? `wshash:${activeIds.map((w) => `${w.workshopId}@${w.releaseId}`).join("+")}`
        : "";
      const body: Record<string, unknown> = {
        ...baseAsset,
        rules: [...baseRules, ...extRules],
        mountTrigger,
        workshopHash,
        ...(state.injectExtraPersonalOnServe
          ? { hostNickname: "SECRET_HOST_NICK", personalSettings: { theme: "host-only" } }
          : {}),
      };
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    if (url.pathname === "/open/v1/role/author-asset/opening") {
      const rid = url.searchParams.get("roleId") ?? "";
      const html = state.openings.get(rid);
      if (!html) return new Response("not found", { status: 404 });
      return new Response(html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
    }

    return new Response(JSON.stringify({ error: "unhandled_mock_path", path: url.pathname }), { status: 404 });
  }) as typeof fetch;
  return { calls };
}

describe("multiplayer room card version & host extension snapshot", () => {
  let mockR2: ReturnType<typeof createMockR2>;
  let mockAvatars: ReturnType<typeof createMockR2>;
  let aliceId: string;
  let bobId: string;
  let carolId: string;
  let strangerId: string;
  let authorId: string;
  const roomSeats = new Map<string, { roomId: string; version: string; members: Set<string> }>();

  function makeEnv(extra: Partial<Env> = {}): Env {
    return {
      ...env,
      AVATARS: mockAvatars.bucket,
      ROOM_SNAPSHOTS: mockR2.bucket,
      ARKOLINK_API_BASE: "https://api.arkolink.com",
      ARKOLINK_OPEN_API_PERCENT: "100",
      ARKOLINK_EDGE_SECRET: "test-edge-secret",
      HOSTING_SERVICE_KEY: "test-hosting-key",
      CARD_ASSET_CREDENTIAL_SECRET: "test-asset-secret",
      ...extra,
    } as Env;
  }

  async function seedMember(handle: string, numId: number, opts: { allowAdult?: boolean; countryRegion?: string } = {}) {
    const id = crypto.randomUUID();
    const now = Date.now();
    const adult = opts.allowAdult !== false;
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO members (id, handle, display_name, show_nsfw, age_verified_at, adult_consent_version, country_region, created_at)
         VALUES (?1, ?2, ?2, ?3, ?4, ?5, ?6, ?7)`,
      ).bind(id, handle, adult ? 1 : 0, adult ? now : null, adult ? ADULT_CONSENT_VERSION : null, opts.countryRegion ?? "TW", now),
      env.DB.prepare(
        `INSERT INTO member_identities (provider, external_id, member_id, linked_at)
         VALUES ('arkolink', ?1, ?2, ?3)`,
      ).bind(String(numId), id, now),
    ]);
    return id;
  }

  async function callWorker(path: string, opts: { method?: string; token?: string; env?: Env; body?: string } = {}) {
    const headers = new Headers({ "CF-Connecting-IP": "203.0.113.10" });
    if (opts.token) {
      headers.set("Authorization", `Bearer ${opts.token}`);
    }
    if (opts.body) headers.set("Content-Type", "application/json");
    const req = new Request(`https://sukisuki.ai${path}`, {
      method: opts.method ?? "GET",
      headers,
      ...(opts.body ? { body: opts.body } : {}),
    });
    const workerModule = await import("../src/index");
    const ctx = createExecutionContext();
    const res = await workerModule.default.fetch(req, opts.env ?? makeEnv(), ctx);
    await waitOnExecutionContext(ctx);
    return res;
  }

  async function seedManagedCard(opts: {
    access?: "public" | "unlisted" | "private";
    rating?: "G" | "R";
    v1RoleId?: string;
  } = {}) {
    const sourceRoleId = crypto.randomUUID();
    const v1RoleId = opts.v1RoleId ?? (opts.access === "unlisted" ? sourceRoleId : crypto.randomUUID());
    const workId = crypto.randomUUID();
    const access = opts.access ?? "public";
    await upsertCard(
      env.DB,
      role({ roleId: sourceRoleId, authorNumId: 11, name: "Wolf v1" }),
      Date.now(),
      { status: access === "unlisted" ? "unlisted" : "approved" },
    );
    const card = (await getCard(env.DB, sourceRoleId))!;
    if (opts.rating) {
      await env.DB.prepare("UPDATE cards SET rating = ? WHERE id = ?").bind(opts.rating, card.id).run();
    }
    if (access === "public") {
      await env.DB.prepare("UPDATE cards SET approved_hosted_role_id = ?, approved_version_id = 'ver-1' WHERE id = ?")
        .bind(v1RoleId, card.id)
        .run();
      await env.DB.prepare(
        `INSERT INTO hosting_versions(version_id, work_id, member_id, operation_id, source_role_id, provider, hosted_revision_id, card_id, public_role, state, created_at)
         VALUES ('ver-1', ?, ?, 'op-1', ?, 'arkolink', ?, ?, '{}', 'approved', 1)`,
      )
        .bind(workId, authorId, sourceRoleId, v1RoleId, card.id)
        .run();
    }
    await env.DB.prepare("INSERT INTO works VALUES (?, ?, 'arkolink', ?, ?)").bind(workId, authorId, sourceRoleId, Date.now()).run();
    await env.DB.prepare(
      `INSERT INTO managed_work_access(work_id, provider, source_role_id, access, epoch, restriction, approved_role_id)
       VALUES (?, 'arkolink', ?, ?, 1, 'none', ?)`,
    )
      .bind(workId, sourceRoleId, access, access === "public" ? v1RoleId : null)
      .run();

    const state: MockProviderState = {
      access,
      restriction: "none",
      epoch: 1,
      approvedRoleId: access === "public" ? v1RoleId : null,
      approvedSet: new Set(access === "public" ? [v1RoleId] : []),
      details: new Map([
        [v1RoleId, {
          characterRoleId: v1RoleId,
          roleName: "Wolf v1",
          roleWelcome: "Welcome to v1",
          roleDetailDesc: "SECRET_AUTHOR_PROMPT",
          jailbreak: "SECRET_JAILBREAK",
          roomFunding: { modes: ["host"] },
        }],
      ]),
      baseAssets: new Map([
        [v1RoleId, {
          rules: [{ id: "r1", name: "v1-rule", find: "a", replace: "b", enabled: true }],
          mountTrigger: "v1-script",
          mountLayer: "over",
          pageMode: "sandbox",
          cardFormat: "sandbox",
          sharedState: { version: 1 },
          openingPage: "",
          openingPageBytes: 24,
          openingPageUrl: `/open/v1/role/author-asset/opening?roleId=${v1RoleId}`,
          openingMode: "page",
          status: "passed",
          version: 1,
          rejectReason: "",
          variants: {},
          workshopHash: "",
        }],
      ]),
      openings: new Map([[v1RoleId, "<html><body>v1 opening</body></html>"]]),
      workshopAllowNew: true,
      workshops: new Map(),
      selectionsByAuth: new Map(),
    };
    return { card, sourceRoleId, v1RoleId, workId, state };
  }

  async function seedWorkshopsInDb(cardId: number, workId: string, sourceRoleId: string, specs: MockWorkshopSpec[]) {
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO workshop_policies (provider, work_id, card_id, allow_new, revision, reopen_generation, updated_at)
       VALUES ('arkolink', ?1, ?2, 1, 1, 0, ?3)
       ON CONFLICT(provider, work_id) DO UPDATE SET allow_new = 1, updated_at = excluded.updated_at`,
    ).bind(workId, cardId, now).run();
    for (const w of specs) {
      await env.DB.prepare(
        `INSERT INTO workshops (id, card_id, provider, work_id, source_role_id, author_num_id, name, kinds, rating, version_no, approved_release_id, content_hash, rule_count, moderation_state, owner_state, created_at, updated_at)
         VALUES (?1, ?2, 'arkolink', ?3, ?4, 11, ?5, ?6, ?7, ?8, ?9, ?10, 1, ?11, 'visible', ?12, ?12)`,
      ).bind(
        w.workshopId,
        cardId,
        workId,
        sourceRoleId,
        w.name,
        JSON.stringify(w.kinds),
        w.rating,
        w.version,
        w.moderationState === "deleted" ? null : w.releaseId,
        w.contentHash,
        w.moderationState,
        now,
      ).run();
    }
  }

  beforeEach(async () => {
    await resetDb();
    await roomsGate("on");
    mockR2 = createMockR2();
    mockAvatars = createMockR2();
    roomSeats.clear();

    authorId = await seedMember("author", 11, { allowAdult: true });
    aliceId = await seedMember("alice", 21, { allowAdult: true });
    bobId = await seedMember("bob", 22, { allowAdult: true });
    carolId = await seedMember("carol", 23, { allowAdult: true });
    strangerId = await seedMember("stranger", 24, { allowAdult: true });
    identities({ author: 11, alice: 21, bob: 22, carol: 23, stranger: 24 });

    setRoomMembershipGateway({
      async membership(_env, roomCode, accountKey) {
        const entry = roomSeats.get(roomCode);
        if (!entry || !entry.members.has(accountKey)) return null;
        return { roomId: entry.roomId, version: entry.version, from: null };
      },
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setRoomMembershipGateway(null);
  });

  it("exports roomApiProxyBase helper with strict room code validation", () => {
    expect(roomApiProxyBase("RM23AAAA22")).toBe("/arkolink-api/rooms/RM23AAAA22");
    expect(roomApiProxyBase(" rm23aaaa22 ")).toBe("/arkolink-api/rooms/RM23AAAA22");
    expect(roomApiProxyBase("bad")).toBeNull();
    expect(roomApiProxyBase("O1IL234567")).toBeNull();
    expect(roomApiProxyBase("../etc/pwd")).toBeNull();
  }, T);

  it("開房時沒有開場網頁：作者之後才加的，這間房讀不到", async () => {
    const { card, sourceRoleId, v1RoleId, workId, state } = await seedManagedCard();
    const base = state.baseAssets.get(v1RoleId) as Record<string, unknown>;
    for (const key of ["openingPage", "openingPageBytes", "openingPageUrl", "openingMode"]) delete base[key];
    state.openings.clear();
    installProviderMock(sourceRoleId, workId, state);
    const e = makeEnv(), now = Date.now();
    const { versionToken } = await captureRoomCardVersion(e, { roomId: "rid_no_opening", cardRef: String(card.id), viewerAllowAdult: true, viewerCountryRegion: "TW", expectedVersion: v1RoleId, now });
    roomSeats.set("NPENAAAA22", { roomId: "rid_no_opening", version: versionToken, members: new Set([aliceId]) });
    state.openings.set(v1RoleId, "<html>added later</html>");
    const res = await callWorker(`/arkolink-api/rooms/NPENAAAA22/open/v1/role/author-asset/opening?roleId=${v1RoleId}`, { token: "alice", env: e });
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("added later");
  }, T);

  it("純本人提問的卡開局與補開都依鎖定版，不要求房主支付", async () => {
    const { card, sourceRoleId, v1RoleId, workId, state } = await seedManagedCard();
    const detail = state.details.get(v1RoleId)!;
    detail.roomSupported = true;
    detail.roomFunding = { personal: ["advisor"] };
    installProviderMock(sourceRoleId, workId, state);
    const e = makeEnv(), now = Date.now();
    const roomId = "rid_personal";
    const made = await captureRoomCardVersion(e, { roomId, cardRef: String(card.id), viewerAllowAdult: true, expectedVersion: v1RoleId, now });
    expect(made).toMatchObject({ hostPay: false, roomSupported: true });
    const saved = new TextDecoder().decode([...mockR2.store.values()][0].body);
    expect(JSON.parse(saved).roleDetail.roomFunding?.personal).toBeUndefined();
    detail.roomFunding = { modes: ["host"] };
    expect(await roomAiOpening(e, (await readActiveRoomCardVersion(env.DB, roomId, now))!)).toMatchObject({ hostPay: false, roomSupported: true });
  }, T);

  it("keeps an open room on v1 after author publishes v2; latecomer & reload stay v1; next room gets v2", async () => {
    const { card, sourceRoleId, v1RoleId, workId, state } = await seedManagedCard();
    installProviderMock(sourceRoleId, workId, state);
    const e = makeEnv();
    const now = Date.now();

    const r1 = await captureRoomCardVersion(e, {
      roomId: "rid_room_0001",
      cardRef: String(card.id),
      viewerAllowAdult: true,
      viewerCountryRegion: "TW",
      expectedVersion: v1RoleId,
      now,
    });
    expect(r1.pinnedRoleId).toBe(v1RoleId);
    expect(r1.versionToken).toBe(v1RoleId);
    expect(r1.versionToken.length).toBeLessThanOrEqual(64);
    expect(r1.extensions).toEqual([]);
    expect(r1.reused).toBe(false);
    expect(mockR2.puts).toHaveLength(1);

    const v2RoleId = crypto.randomUUID();
    state.approvedRoleId = v2RoleId;
    state.approvedSet.add(v2RoleId);
    state.epoch = 2;
    state.details.set(v2RoleId, { characterRoleId: v2RoleId, roleName: "Wolf v2", roleWelcome: "Welcome to v2", roomFunding: { modes: ["personal"] } });
    state.baseAssets.set(v2RoleId, {
      rules: [{ id: "r2", name: "v2-rule", find: "x", replace: "y", enabled: true }],
      mountTrigger: "v2-script",
      mountLayer: "over",
      pageMode: "sandbox",
      cardFormat: "sandbox",
      openingPageUrl: `/open/v1/role/author-asset/opening?roleId=${v2RoleId}`,
      openingMode: "page",
      version: 2,
      workshopHash: "",
    });
    state.openings.set(v2RoleId, "<html><body>v2 opening</body></html>");
    await env.DB.batch([
      env.DB.prepare("UPDATE managed_work_access SET approved_role_id = ?, epoch = 2 WHERE work_id = ?").bind(v2RoleId, workId),
      env.DB.prepare("UPDATE cards SET approved_hosted_role_id = ?, approved_version_id = 'ver-2' WHERE id = ?").bind(v2RoleId, card.id),
      env.DB.prepare(
        `INSERT INTO hosting_versions(version_id, work_id, member_id, operation_id, source_role_id, provider, hosted_revision_id, card_id, public_role, state, created_at)
         VALUES ('ver-2', ?, ?, 'op-2', ?, 'arkolink', ?, ?, '{}', 'approved', 2)`,
      ).bind(workId, authorId, sourceRoleId, v2RoleId, card.id),
    ]);

    roomSeats.set("RM23AAAA22", { roomId: "rid_room_0001", version: r1.versionToken, members: new Set([aliceId, bobId]) });

    const bobCardRes = await callWorker("/v1/rooms/RM23AAAA22/card", { token: "bob", env: e });
    expect(bobCardRes.status).toBe(200);
    const bobCard = await bobCardRes.json() as Record<string, unknown>;
    expect(bobCard.roleId).toBe(v1RoleId);
    expect(bobCard.version).toBe(v1RoleId);
    expect(bobCard.extensions).toEqual([]);
    expect((bobCard.roleDetail as Record<string, unknown>).roleName).toBe("Wolf v1");
    expect((bobCard.roleDetail as Record<string, unknown>).roleDetailDesc).toBeUndefined();
    // 房間共同 AI 的宣告跟著鎖住的那一版走：存快照時、房裡的人讀卡片時、補開局時都在；新的一版沒有就沒有
    expect((bobCard.roleDetail as Record<string, unknown>).roomFunding).toEqual({ modes: ["host"] });
    expect([r1.hostPay, await roomDeclaresAi(e, (await readActiveRoomCardVersion(env.DB, "rid_room_0001", now))!)]).toEqual([true, true]);

    const bobAssetRes = await callWorker(`/arkolink-api/rooms/RM23AAAA22/open/v1/role/author-asset/serve?roleId=${v1RoleId}`, { token: "bob", env: e });
    expect(bobAssetRes.status).toBe(200);
    expect(await bobAssetRes.json()).toMatchObject({ mountTrigger: "v1-script", version: 1 });

    const bobOpeningRes = await callWorker(`/arkolink-api/rooms/RM23AAAA22/open/v1/role/author-asset/opening?roleId=${v1RoleId}`, { token: "bob", env: e });
    expect(bobOpeningRes.status).toBe(200);
    expect(await bobOpeningRes.text()).toBe("<html><body>v1 opening</body></html>");

    // Stale host page gets 409 VERSION_MISMATCH
    await expect(
      captureRoomCardVersion(e, {
        roomId: "rid_room_0002",
        cardRef: String(card.id),
        viewerAllowAdult: true,
        expectedVersion: v1RoleId,
        now: now + 1000,
      }),
    ).rejects.toMatchObject({ status: 409, message: "VERSION_MISMATCH", extra: { version: v2RoleId } });

    // Refreshed host opens next room -> v2
    const r2 = await captureRoomCardVersion(e, {
      roomId: "rid_room_0003",
      cardRef: String(card.id),
      viewerAllowAdult: true,
      previousRoom: (await readActiveRoomCardVersion(env.DB, "rid_room_0001", now))!,
      expectedVersion: v2RoleId,
      now: now + 2000,
    });
    expect(r2.pinnedRoleId).toBe(v2RoleId);
    expect(r2.versionToken).toBe(v2RoleId);
    expect(r2.hostPay).toBe(false);
    roomSeats.set("RM23BBBB33", { roomId: "rid_room_0003", version: r2.versionToken, members: new Set([aliceId]) });
    const nextAssetRes = await callWorker(`/arkolink-api/rooms/RM23BBBB33/open/v1/role/author-asset/serve?roleId=${v2RoleId}`, { token: "alice", env: e });
    expect(nextAssetRes.status).toBe(200);
    expect(await nextAssetRes.json()).toMatchObject({ mountTrigger: "v2-script", version: 2 });
  }, T);

  it("無擴充卡即使已經有對話，仍直接鎖公開版，不讀對話擴充", async () => {
    const { card, sourceRoleId, v1RoleId, workId, state } = await seedManagedCard();
    const { calls } = installProviderMock(sourceRoleId, workId, state);
    const plain = await captureRoomCardVersion(makeEnv(), {
      roomId: "rid_plain_01", cardRef: String(card.id), hostAuthorization: "Bearer alice",
      viewerAllowAdult: true, conversationId: crypto.randomUUID(), expectedWorkshopHash: "",
    });
    expect(plain.versionToken).toBe(v1RoleId);
    expect(calls.some(call => new URL(call.url).searchParams.has("conversationId"))).toBe(false);
  }, T);

  async function defaultPacks() {
    const { card, sourceRoleId, workId, state, v1RoleId } = await seedManagedCard();
    const packs = Array.from({ length: 8 }, (_, i): MockWorkshopSpec => ({
      workshopId: crypto.randomUUID(), releaseId: crypto.randomUUID(), version: 1,
      name: `包${i}`, rating: "G", kinds: ["display"], contentHash: `content-${i}`,
      moderationState: "approved", ownerState: "visible", ruleReplace: "x".repeat(48000),
      mountSnippet: `layer${i}`, openingWelcome: "", openingAlternates: [],
    }));
    for (const pack of packs) state.workshops.set(pack.workshopId, pack);
    await seedWorkshopsInDb(Number(card.id), workId, sourceRoleId, packs);
    const defaults = packs.map(p => p.workshopId);
    const id = crypto.randomUUID();
    const current: NonNullable<MockProviderState["current"]> = { id, enabled: defaults };
    const ready = { ...state, current, defaults };
    installProviderMock(sourceRoleId, workId, ready);
    const e = makeEnv();
    const input = { roomId: "rid_defaults_001", cardRef: String(card.id), hostAuthorization: "Bearer alice",
      viewerAllowAdult: true, viewerCountryRegion: "TW", conversationId: id, expectedWorkshopHash: "active" };
    return { e, input, state: ready, packs, card, workId, v1RoleId, id };
  }

  it("再來一局沿用上一間的實際組合，少一包、換版或卡片更新都不開殘缺房", async () => {
    const { e, input, state, packs, v1RoleId, card, workId } = await defaultPacks();
    state.current.enabled = state.defaults.slice(1);
    const original = await captureRoomCardVersion(e, input);
    state.current.enabled = state.defaults;
    const rooms = {
      idFromName: (code: string) => code === "EXT7AAAA22" ? input.roomId : "next_" + code,
      get: () => ({
        next: async (_p: unknown, _o: unknown, opening: { code: string } | null) => ({ ok: true, code: opening?.code ?? null }),
      }),
    };
    const next = () => callWorker("/v1/rooms/EXT7AAAA22/next", { token: "alice", method: "POST", body: "{}",
      env: { ...e, ROOMS: rooms, ROOMS_ORIGIN: "wss://rooms.test" } as unknown as Env });
    const made = await next();
    expect(made.status).toBe(200);
    const { code } = await made.json() as { code: string };
    const row = (await readActiveRoomCardVersion(env.DB, "next_" + code))!;
    roomSeats.set(code, { roomId: row.room_id, version: row.version_token, members: new Set([aliceId, bobId]) });
    const asset = await callWorker(`/arkolink-api/rooms/${code}/open/v1/role/author-asset/serve?roleId=${v1RoleId}`, { token: "bob", env: e });
    expect(asset.status).toBe(200);
    expect(await asset.json()).toMatchObject({ workshopHash: "active", mountTrigger: "v1-script|layer1|layer2|layer3|layer4|layer5|layer6|layer7" });
    expect(row.version_token).toBe(original.versionToken);
    const mismatch = async () => {
      const res = await next();
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ error: "VERSION_MISMATCH" });
    };
    const old = packs[2];
    state.workshops.delete(old.workshopId);
    await mismatch();
    state.workshops.set(old.workshopId, { ...old, releaseId: crypto.randomUUID() });
    await mismatch();
    state.workshops.set(old.workshopId, { ...old, ownerState: "hidden" });
    await mismatch();
    state.workshops.set(old.workshopId, old);
    const updated = crypto.randomUUID();
    state.epoch = 2;
    state.approvedRoleId = updated;
    state.approvedSet.add(updated);
    state.details.set(updated, { characterRoleId: updated, roomFunding: { modes: ["host"] } });
    state.baseAssets.set(updated, { version: 2, mountTrigger: "v2-script" });
    await env.DB.batch([
      env.DB.prepare("UPDATE managed_work_access SET approved_role_id = ?, epoch = 2 WHERE work_id = ?").bind(updated, workId),
      env.DB.prepare("UPDATE cards SET approved_hosted_role_id = ? WHERE id = ?").bind(updated, card.id),
    ]);
    await mismatch();
  }, T);

  it("再來一局保留全數停用，不把新房主的個人安裝套入房間", async () => {
    const { e, input, state, v1RoleId } = await defaultPacks();
    state.current.enabled = [];
    await captureRoomCardVersion(e, { ...input, expectedWorkshopHash: "" });
    state.selectionsByAuth.set("Bearer bob", state.defaults);
    const previousRoom = (await readActiveRoomCardVersion(env.DB, input.roomId))!;
    const next = await captureRoomCardVersion(e, {
      previousRoom, roomId: "rid_disabled_next", cardRef: input.cardRef, hostAuthorization: "Bearer bob", viewerAllowAdult: true,
    });
    expect(next.pinnedExtensions).toEqual([]);
    expect(next.versionToken).toBe(v1RoleId);
    expect(next.workshopHash).toBe("");
  }, T);

  it("對話自動加入八包，朋友讀到相同畫面，停用一包只影響新房且不外傳對話", async () => {
    const { e, input, state, v1RoleId, id } = await defaultPacks();
    const eight = await captureRoomCardVersion(e, input);
    expect(eight.pinnedExtensions).toHaveLength(8);
    roomSeats.set("EXT8AAAA22", { roomId: input.roomId, version: eight.versionToken, members: new Set([aliceId, bobId]) });
    state.current.enabled = state.defaults.slice(1);
    const seven = await captureRoomCardVersion(e, { ...input, roomId: "rid_defaults_002" });
    expect(seven.pinnedExtensions.map(p => p.workshopId)).toEqual(state.current.enabled);
    const asset = `/arkolink-api/rooms/EXT8AAAA22/open/v1/role/author-asset/serve?roleId=${v1RoleId}`;
    const friend = await callWorker(asset, { token: "bob", env: e });
    expect(friend.status).toBe(200);
    expect(await friend.json()).toMatchObject({ workshopHash: "active", mountTrigger: "v1-script|layer0|layer1|layer2|layer3|layer4|layer5|layer6|layer7" });
    expect((await callWorker(asset, { token: "stranger", env: e })).status).not.toBe(200);
    for (const stored of mockR2.store.values()) expect(new TextDecoder().decode(stored.body)).not.toContain(id);
    const reject = (over = {}) => expect(captureRoomCardVersion(e, { ...input, roomId: "rid_defaults_bad", ...over })).rejects.toMatchObject({ status: 409 });
    await reject({ expectedWorkshopHash: "old" });
    await reject({ conversationId: crypto.randomUUID() });
    state.current.mismatch = true;
    await reject();
    state.current.mismatch = false;
    state.current.trial = true;
    await reject();
    state.current.trial = false;
    state.current.enabled = [crypto.randomUUID()];
    await reject();

    // 在此對話開啟，但新對話保持關閉的個人安裝。其餘預設包均已停用。
    state.offForNew = state.defaults.slice(0, 1);
    state.defaults = [];
    state.current.enabled = state.offForNew;
    const one = await captureRoomCardVersion(e, { ...input, roomId: "rid_defaults_003" });
    expect(one.pinnedExtensions.map(p => p.workshopId)).toEqual(state.offForNew);
    const plain = await captureRoomCardVersion(e, { ...input, roomId: "rid_defaults_004", conversationId: undefined, expectedWorkshopHash: "" });
    expect(plain.pinnedExtensions).toHaveLength(0);
    expect(plain.versionToken).toBe(v1RoleId);
  }, T);

  it("snapshots host's 5 enabled extensions; friends with 0 or different extensions receive byte-identical hashes and keep single-player settings untouched", async () => {
    const { card, sourceRoleId, v1RoleId, workId, state } = await seedManagedCard();
    const specs: MockWorkshopSpec[] = [1, 2, 3, 4, 5, 6, 7].map((n) => ({
      workshopId: `00000000-0000-4000-8000-00000000000${n}`,
      releaseId: `10000000-0000-4000-8000-00000000000${n}`,
      version: n,
      name: `角色包${n}`,
      rating: "G",
      kinds: ["lore", "display", "opening"],
      contentHash: `hash-ext-${n}`,
      moderationState: "approved",
      ownerState: "visible",
      ruleReplace: `EXT_${n}_UI`,
      mountSnippet: `mount_ext_${n}`,
      openingWelcome: `歡迎 {{user}} 進入擴充 ${n}`,
      openingAlternates: [`備選 {{user}} 擴充 ${n}`],
    }));
    for (const s of specs) state.workshops.set(s.workshopId, s);
    await seedWorkshopsInDb(Number(card.id), workId, sourceRoleId, specs);

    // Host Alice enables 5 extensions (#1..#5); Friend Bob enables 0; Friend Carol enables 2 DIFFERENT ones (#6, #7).
    state.selectionsByAuth.set("Bearer alice", specs.slice(0, 5).map((s) => s.workshopId));
    state.selectionsByAuth.set("Bearer bob", []);
    state.selectionsByAuth.set("Bearer carol", specs.slice(5, 7).map((s) => s.workshopId));
    // Simulate upstream accidentally adding host personal keys on serve to verify allowlist strips them (Boundary ③)
    state.injectExtraPersonalOnServe = true;

    const { calls } = installProviderMock(sourceRoleId, workId, state);
    const e = makeEnv();
    const now = Date.now();

    // Host opens room
    const r1 = await captureRoomCardVersion(e, {
      roomId: "rid_ext5_0001",
      cardRef: String(card.id),
      hostAuthorization: "Bearer alice",
      viewerAllowAdult: true,
      viewerCountryRegion: "TW",
      now,
    });
    expect(r1.pinnedExtensions).toHaveLength(5);
    expect(r1.pinnedExtensions[0]).toMatchObject({
      workshopId: specs[0].workshopId,
      releaseId: specs[0].releaseId,
      version: 1,
      contentHash: "hash-ext-1",
    });
    expect(r1.versionToken.startsWith("snap:")).toBe(true);
    expect(r1.versionToken.length).toBeLessThanOrEqual(64);
    expect(r1.workshopHash).toContain(specs[0].workshopId);

    // Verify Boundary ③: role/detail fetched WITHOUT Authorization, and R2 snapshot has ZERO host personal fields or expanded {{user}}
    const detailCall = calls.find((c) => new URL(c.url).pathname === "/open/v1/role/detail");
    expect(detailCall?.auth).toBeNull();
    const rawSnapshotText = new TextDecoder().decode([...mockR2.store.values()][0].body);
    expect(rawSnapshotText).not.toContain("SECRET_HOST_NICK");
    expect(rawSnapshotText).not.toContain("personalSettings");
    expect(rawSnapshotText).not.toContain("SECRET_AUTHOR_PROMPT");
    expect(rawSnapshotText).toContain("歡迎 {{user}} 進入擴充 1");

    // Extension author publishes v2 of ext #1 while room is open -> existing room continues serving its pinned v1 snapshot
    specs[0].releaseId = "20000000-0000-4000-8000-000000000001";
    specs[0].version = 2;
    specs[0].ruleReplace = "EXT_1_V2_NEW";

    roomSeats.set("EXT5AAAA22", {
      roomId: "rid_ext5_0001",
      version: r1.versionToken,
      members: new Set([aliceId, bobId, carolId]),
    });

    // Alice (5 ext), Bob (0 ext), Carol (2 different ext) ALL get byte-identical SHA-256 hashes from room proxy!
    const aliceServe = await (await callWorker(`/arkolink-api/rooms/EXT5AAAA22/open/v1/role/author-asset/serve?roleId=${v1RoleId}`, { token: "alice", env: e })).text();
    const bobServe = await (await callWorker(`/arkolink-api/rooms/EXT5AAAA22/open/v1/role/author-asset/serve?roleId=${v1RoleId}`, { token: "bob", env: e })).text();
    const carolServe = await (await callWorker(`/arkolink-api/rooms/EXT5AAAA22/open/v1/role/author-asset/serve?roleId=${v1RoleId}`, { token: "carol", env: e })).text();

    const [hAlice, hBob, hCarol] = await Promise.all([sha256Text(aliceServe), sha256Text(bobServe), sha256Text(carolServe)]);
    expect(hBob).toBe(hAlice);
    expect(hCarol).toBe(hAlice);

    const parsedAsset = JSON.parse(bobServe) as { mountTrigger: string; workshopHash: string; rules: { replace: string }[] };
    expect(parsedAsset.workshopHash).toBe(r1.workshopHash);
    expect(parsedAsset.mountTrigger).toContain("mount_ext_1");
    expect(parsedAsset.mountTrigger).toContain("mount_ext_5");
    expect(parsedAsset.mountTrigger).not.toContain("mount_ext_6");
    expect(parsedAsset.rules.some((r) => r.replace === "EXT_1_UI")).toBe(true);
    expect(parsedAsset.rules.some((r) => r.replace === "EXT_1_V2_NEW")).toBe(false);

    // Openings & DLC inside the room match host's 5 extensions; writes are locked so personal settings cannot be mutated
    const bobOpenings = await (await callWorker("/arkolink-api/rooms/EXT5AAAA22/open/v1/workshop/openings", { token: "bob", env: e })).json() as { items: { openingId: string; greeting: string }[] };
    expect(bobOpenings.items).toHaveLength(10); // 5 extensions * (welcome + alt-1)
    expect(bobOpenings.items[0]).toMatchObject({ openingId: "welcome", greeting: "歡迎 {{user}} 進入擴充 1" });

    const carolDlc = await (await callWorker("/arkolink-api/rooms/EXT5AAAA22/open/v1/workshop/dlc", { token: "carol", env: e })).json() as { items: { workshopId: string; enabled: boolean }[]; canChange: boolean };
    expect(carolDlc.canChange).toBe(false);
    // Only the 5 host-enabled extensions appear in room DLC (un-enabled #6, #7 are stripped to prevent metadata leak)
    expect(carolDlc.items.map((i) => i.workshopId)).toEqual(specs.slice(0, 5).map((s) => s.workshopId));
    expect(carolDlc.items.every((i) => i.enabled)).toBe(true);

    // Path normalization bypass attempts (duplicate slashes, dot segments, double encoding) are all blocked without forwarding upstream
    calls.length = 0;
    for (const [bypass, expectedStatus] of [
      ["/arkolink-api/rooms/EXT5AAAA22/open/v1//workshop/dlc", 404],
      ["/arkolink-api/rooms/EXT5AAAA22/open/v1/%2e/workshop/selection/save", 403],
      ["/arkolink-api/rooms/EXT5AAAA22/open/v1/%252e/workshop/dlc", 404],
      [`/arkolink-api/rooms/EXT5AAAA22/open/v1/role//author-asset/serve?roleId=${crypto.randomUUID()}`, 404],
    ] as const) {
      const res = await callWorker(bypass, { token: "carol", method: bypass.includes("role") ? "GET" : "POST", env: e });
      expect(res.status, bypass).toBe(expectedStatus);
    }
    expect(calls.filter((c) => new URL(c.url).pathname.startsWith("/open/v1/workshop/selection") || new URL(c.url).pathname.startsWith("/open/v1/workshop/dlc") || new URL(c.url).pathname.startsWith("/open/v1/role/"))).toHaveLength(0);

    expect((await callWorker("/arkolink-api/rooms/EXT5AAAA22/open/v1/workshop/dlc", { token: "carol", method: "POST", env: e })).status).toBe(403);
    expect((await callWorker("/arkolink-api/rooms/EXT5AAAA22/open/v1/workshop/selection/save", { token: "carol", method: "POST", env: e })).status).toBe(403);

    // Carol leaves the room and plays single-player -> Carol's own 2 extensions (#6, #7) are 100% unchanged!
    const carolSoloServe = await (await callWorker(`/arkolink-api/open/v1/role/author-asset/serve?roleId=${v1RoleId}`, { token: "carol", env: e })).json() as { mountTrigger: string };
    expect(carolSoloServe.mountTrigger).toContain("mount_ext_6");
    expect(carolSoloServe.mountTrigger).toContain("mount_ext_7");
    expect(carolSoloServe.mountTrigger).not.toContain("mount_ext_1");

    // Boundary ④: Host changes to 2 extensions (#1, #2) and starts next() room -> next room snapshots current host's 2 extensions
    state.selectionsByAuth.set("Bearer alice", specs.slice(0, 2).map((s) => s.workshopId));
    const rNext = await captureRoomCardVersion(e, {
      roomId: "rid_ext2_0002",
      cardRef: String(card.id),
      hostAuthorization: "Bearer alice",
      viewerAllowAdult: true,
      viewerCountryRegion: "TW",
      now: now + 5_000,
    });
    expect(rNext.pinnedExtensions).toHaveLength(2);
    expect(rNext.snapshotHash).not.toBe(r1.snapshotHash);

    // DLC control OFF (/workshop/dlc 404): room still opens with full extensions and bumps low-cardinality dlc_list/not_found metric
    state.dlcResponseMode = "404";
    const rDlcOff = await captureRoomCardVersion(e, {
      roomId: "rid_ext_dlc_off_1",
      cardRef: String(card.id),
      viewerAllowAdult: true,
      viewerCountryRegion: "TW",
      hostAuthorization: "Bearer alice",
      now: now + 6_000,
    });
    expect(rDlcOff.pinnedExtensions).toHaveLength(2);
    const mAfter404 = await opsMetrics(env.DB);
    expect(mAfter404).toContain('hearthroom_room_card_version_total{operation="dlc_list",outcome="not_found"} 1');

    // DLC control OFF on a card with 0 extensions: room opens cleanly without incrementing dlc_list/not_found
    state.selectionsByAuth.set("Bearer empty_host", []);
    const rDlcOffEmpty = await captureRoomCardVersion(e, {
      roomId: "rid_ext_dlc_off_empty",
      cardRef: String(card.id),
      viewerAllowAdult: true,
      viewerCountryRegion: "TW",
      hostAuthorization: "Bearer empty_host",
      now: now + 7_000,
    });
    expect(rDlcOffEmpty.pinnedExtensions).toHaveLength(0);
    const mAfterEmpty404 = await opsMetrics(env.DB);
    expect(mAfterEmpty404).toContain('hearthroom_room_card_version_total{operation="dlc_list",outcome="not_found"} 1');

    // /workshop/dlc 500 or network timeout: fails room open with 503 and bumps dlc_list/error
    state.dlcResponseMode = "500";
    await expect(
      captureRoomCardVersion(e, {
        roomId: "rid_ext_dlc_500",
        cardRef: String(card.id),
        viewerAllowAdult: true,
        viewerCountryRegion: "TW",
        hostAuthorization: "Bearer alice",
        now: now + 8_000,
      }),
    ).rejects.toMatchObject({ status: 503, message: "room_snapshot_unavailable" });
    state.dlcResponseMode = "network_error";
    await expect(
      captureRoomCardVersion(e, {
        roomId: "rid_ext_dlc_net",
        cardRef: String(card.id),
        viewerAllowAdult: true,
        viewerCountryRegion: "TW",
        hostAuthorization: "Bearer alice",
        now: now + 9_000,
      }),
    ).rejects.toMatchObject({ status: 503, message: "room_snapshot_unavailable" });
    const mAfterErr = await opsMetrics(env.DB);
    expect(mAfterErr).toContain('hearthroom_room_card_version_total{operation="dlc_list",outcome="error"} 2');
    state.dlcResponseMode = "ok";

    // /workshop/selection 404 must NEVER silently open without host extensions
    state.selectionResponseMode = "404";
    await expect(
      captureRoomCardVersion(e, {
        roomId: "rid_ext_sel_404",
        cardRef: String(card.id),
        viewerAllowAdult: true,
        viewerCountryRegion: "TW",
        hostAuthorization: "Bearer alice",
        now: now + 10_000,
      }),
    ).rejects.toMatchObject({ status: 503, message: "room_snapshot_unavailable" });
    state.selectionResponseMode = "ok";
  }, T);

  it("enforces Boundary ① (per-extension rating & region check naming unusable extension) and Boundary ② (safety revocation blocks whole room)", async () => {
    const { card, sourceRoleId, v1RoleId, workId, state } = await seedManagedCard({ rating: "G" });
    const safeExt: MockWorkshopSpec = {
      workshopId: "00000000-0000-4000-8000-000000000011",
      releaseId: "10000000-0000-4000-8000-000000000011",
      version: 1,
      name: "晴空介面",
      rating: "G",
      kinds: ["display"],
      contentHash: "hash-safe",
      moderationState: "approved",
      ownerState: "visible",
      ruleReplace: "SAFE",
      mountSnippet: "safe_mount",
    };
    const adultExt: MockWorkshopSpec = {
      workshopId: "00000000-0000-4000-8000-000000000012",
      releaseId: "10000000-0000-4000-8000-000000000012",
      version: 1,
      name: "暗影人物包",
      rating: "R",
      kinds: ["lore", "display"],
      contentHash: "hash-adult",
      moderationState: "approved",
      ownerState: "visible",
      ruleReplace: "ADULT",
      mountSnippet: "adult_mount",
    };
    state.workshops.set(safeExt.workshopId, safeExt);
    state.workshops.set(adultExt.workshopId, adultExt);
    await seedWorkshopsInDb(Number(card.id), workId, sourceRoleId, [safeExt, adultExt]);
    state.selectionsByAuth.set("Bearer alice", [safeExt.workshopId, adultExt.workshopId]);

    installProviderMock(sourceRoleId, workId, state);
    const e = makeEnv();
    const now = Date.now();

    const r1 = await captureRoomCardVersion(e, {
      roomId: "rid_ext_gate1",
      cardRef: String(card.id),
      hostAuthorization: "Bearer alice",
      viewerAllowAdult: true,
      viewerCountryRegion: "TW",
      now,
    });
    roomSeats.set("GATEAAAA22", { roomId: "rid_ext_gate1", version: r1.versionToken, members: new Set([aliceId, bobId]) });

    // Boundary ①a: Joiner without adult enabled -> blocked with exact extension name and adult_content reason
    const bobNoAdult = await checkRoomJoinCardEligibility(e, "rid_ext_gate1", { allowAdult: false, countryRegion: "TW" }, now + 1000);
    expect(bobNoAdult).toEqual({
      ok: false,
      status: 403,
      error: "extension_unusable",
      card: expect.objectContaining({ source_role_id: expect.any(String) }),
      extensions: [
        { id: safeExt.workshopId, name: "晴空介面", usable: true },
        { id: adultExt.workshopId, name: "暗影人物包", usable: false, reason: "adult_content" },
      ],
      blockedExtensions: [{ id: adultExt.workshopId, name: "暗影人物包", reason: "adult_content" }],
    });

    // Boundary ①b: Joiner in CN region -> blocked with region_unavailable naming 暗影人物包
    const cnJoiner = await checkRoomJoinCardEligibility(e, "rid_ext_gate1", { allowAdult: true, countryRegion: "CN" }, now + 1000);
    expect(cnJoiner).toMatchObject({
      ok: false,
      status: 403,
      error: "extension_unusable",
      blockedExtensions: [{ id: adultExt.workshopId, name: "暗影人物包", reason: "region_unavailable" }],
    });

    // 邀請頁那一層：擴充的分級跟卡片一樣處理，擴充的名字與卡片都不往外帶
    const cards = roomCards(() => "zh-Hant");
    const asked = (viewer: { allowAdult: boolean; countryRegion: string }) => cards.check({ env: e } as never, "rid_ext_gate1", { ...viewer, authorization: "" }, true);
    expect(await asked({ allowAdult: false, countryRegion: "TW" })).toEqual({ ok: false, reason: "adult" });
    expect(await asked({ allowAdult: true, countryRegion: "CN" })).toEqual({ ok: false, reason: "region" });

    // Eligible joiner (TW + adult enabled) -> allowed with full extensions list
    const twJoiner = await checkRoomJoinCardEligibility(e, "rid_ext_gate1", { allowAdult: true, countryRegion: "TW" }, now + 1000);
    expect(twJoiner).toMatchObject({
      ok: true,
      extensions: [
        { id: safeExt.workshopId, name: "晴空介面", usable: true },
        { id: adultExt.workshopId, name: "暗影人物包", usable: true },
      ],
    });

    // Private card + pinned extensions: existing member STILL reads 200 (not 503), while canStartNext=false & newcomers rejected 403!
    state.access = "private";
    state.epoch = 2;
    await env.DB.prepare("UPDATE managed_work_access SET access = 'private', epoch = 2 WHERE work_id = ?").bind(workId).run();
    const privateMemberRes = await callWorker(`/arkolink-api/rooms/GATEAAAA22/open/v1/role/author-asset/serve?roleId=${v1RoleId}`, { token: "alice", env: e });
    expect(privateMemberRes.status).toBe(200);
    const privPolicy = await evaluateRoomCardPolicy(e, {
      card_id: Number(card.id), provider: "arkolink", source_role_id: sourceRoleId, pinned_role_id: v1RoleId, is_unlisted: 0,
    }, "member_read");
    expect(privPolicy).toMatchObject({ allowed: true, access: "private", canStartNext: false });
    state.access = "public";
    state.epoch = 3;
    await env.DB.prepare("UPDATE managed_work_access SET access = 'public', epoch = 3 WHERE work_id = ?").bind(workId).run();

    // Member who later turns off adult switch also gets 403 naming 暗影人物包 on room read
    await env.DB.prepare("UPDATE members SET show_nsfw = 0 WHERE id = ?").bind(bobId).run();
    const bobReadRes = await callWorker(`/arkolink-api/rooms/GATEAAAA22/open/v1/role/author-asset/serve?roleId=${v1RoleId}`, { token: "bob", env: e });
    expect(bobReadRes.status).toBe(403);
    expect(await bobReadRes.json()).toMatchObject({
      error: "extension_unusable",
      blockedExtensions: [{ id: adultExt.workshopId, name: "暗影人物包", reason: "adult_content" }],
    });
    await env.DB.prepare("UPDATE members SET show_nsfw = 1 WHERE id = ?").bind(bobId).run();

    // Member in CN region reading room with R-rated extension also gets 403 region_unavailable naming 暗影人物包
    await env.DB.prepare("UPDATE members SET country_region = 'CN' WHERE id = ?").bind(bobId).run();
    const bobCnReadRes = await callWorker(`/arkolink-api/rooms/GATEAAAA22/open/v1/role/author-asset/serve?roleId=${v1RoleId}`, { token: "bob", env: e });
    expect(bobCnReadRes.status).toBe(403);
    expect(await bobCnReadRes.json()).toMatchObject({
      error: "extension_unusable",
      blockedExtensions: [{ id: adultExt.workshopId, name: "暗影人物包", reason: "region_unavailable" }],
    });
    await env.DB.prepare("UPDATE members SET country_region = 'TW' WHERE id = ?").bind(bobId).run();

    // Boundary ②: Extension revoked for safety -> ENTIRE room (both host Alice & friend Bob) immediately denied 410 despite R2 snapshot!
    adultExt.moderationState = "revoked";
    await env.DB.prepare("UPDATE workshops SET moderation_state = 'revoked' WHERE id = ?").bind(adultExt.workshopId).run();
    expect(mockR2.store.size).toBe(1);

    for (const tok of ["alice", "bob"]) {
      const res = await callWorker(`/arkolink-api/rooms/GATEAAAA22/open/v1/role/author-asset/serve?roleId=${v1RoleId}`, { token: tok, env: e });
      expect(res.status, tok).toBe(410);
      expect(await res.json()).toMatchObject({
        error: "room_extension_safety_disabled",
        blockedExtensions: [{ id: adultExt.workshopId, name: "暗影人物包", reason: "extension_unavailable" }],
      });
    }

    // Restore extension, then close card's workshop policy -> also blocks whole room 410
    adultExt.moderationState = "approved";
    state.workshopAllowNew = false;
    await env.DB.prepare("UPDATE workshops SET moderation_state = 'approved' WHERE id = ?").bind(adultExt.workshopId).run();
    await env.DB.prepare("UPDATE workshop_policies SET allow_new = 0 WHERE card_id = ?").bind(card.id).run();
    const closedRes = await callWorker("/v1/rooms/GATEAAAA22/card", { token: "alice", env: e });
    expect(closedRes.status).toBe(410);
    expect(await closedRes.json()).toMatchObject({ error: "room_extension_safety_disabled" });
  }, T);

  it("有連結的未送審卡：非作者可以開房與加入，預覽名單及下架限制仍生效", async () => {
    const { card, sourceRoleId, workId, state } = await seedManagedCard({ access: "unlisted" });
    state.details.set(sourceRoleId, { ...state.details.get(sourceRoleId), revisionHash: "saved-v1" });
    installProviderMock(sourceRoleId, workId, state);
    const entered = new Set<string>();
    const room = {
      membership: async () => null,
      preview: async () => ({ host: { name: "Alice" }, people: [], capacity: 6, full: false }),
      enter: async (_code: string, _version: string, person: { accountKey: string }) => {
        entered.add(person.accountKey);
        return { ok: true, ticket: "t", page: 1 };
      },
    };
    const e = makeEnv({ ROOMS_ORIGIN: "wss://rooms.test", ROOMS: {
      idFromName: (code: string) => "id_of_" + code, get: () => room,
    } as never });
    const post = (token: string, path = "") => callWorker("/v1/rooms" + path, {
      env: e, method: "POST", token, body: JSON.stringify(path ? {} : { card: String(card.id), options: {} }),
    });
    await roomsGate("group");
    await env.DB.prepare("INSERT INTO test_group_members VALUES ('rooms-preview', ?, 0), ('rooms-preview', ?, 0)").bind(aliceId, bobId).run();
    expect((await post("carol")).status).toBe(404);
    const opened = await post("alice");
    expect(opened.status).toBe(200);
    const { code } = await opened.json() as { code: string };
    const enter = "/" + code + "/enter";
    expect((await post("carol", enter)).status).toBe(404);
    expect((await post("bob", enter)).status).toBe(200);
    expect(entered).toEqual(new Set([aliceId, bobId]));
    state.details.set(sourceRoleId, { revisionHash: "edited-v2" });
    const row = (await readActiveRoomCardVersion(env.DB, "id_of_" + code))!;
    expect(await roomAiOpening(e, row)).toMatchObject({ workId, versionId: sourceRoleId, expectedRevisionHash: "saved-v1" });
    await roomsGate("on");
    expect((await post("carol", enter)).status).toBe(200);
    await env.DB.prepare("UPDATE cards SET provider_public_blocked = 1 WHERE id = ?").bind(card.id).run();
    for (const who of ["alice", "author"]) expect((await post(who)).status).toBe(403);
  });

  it("snapshots unlisted cards so latecomers & reloads keep the original version even after in-place edits", async () => {
    const { card, sourceRoleId, workId, state } = await seedManagedCard({ access: "unlisted" });
    installProviderMock(sourceRoleId, workId, state);
    const e = makeEnv();
    const now = Date.now();

    const r1 = await captureRoomCardVersion(e, {
      roomId: "rid_unlisted1",
      cardRef: String(card.id),
      viewerAllowAdult: true,
      expectedAssetVersion: 1,
      now,
    });
    expect(r1.isUnlisted).toBe(true);
    expect(r1.versionToken.startsWith("snap:")).toBe(true);
    expect(r1.versionToken.length).toBeLessThanOrEqual(64);

    state.details.set(sourceRoleId, { characterRoleId: sourceRoleId, roleName: "Wolf Unlisted v2", roomFunding: { modes: ["host"] } });
    state.baseAssets.set(sourceRoleId, {
      rules: [],
      mountTrigger: "unlisted-v2-script",
      pageMode: "sandbox",
      version: 2,
      workshopHash: "",
    });

    roomSeats.set("UN23STED22", { roomId: "rid_unlisted1", version: r1.versionToken, members: new Set([aliceId, bobId]) });
    const bobAsset = await callWorker(`/arkolink-api/rooms/UN23STED22/open/v1/role/author-asset/serve?roleId=${sourceRoleId}`, { token: "bob", env: e });
    expect(bobAsset.status).toBe(200);
    expect(await bobAsset.json()).toMatchObject({ mountTrigger: "v1-script", version: 1 });

    // CN region rejected with region_unavailable on unlisted cards (both capture and join)
    await expect(
      captureRoomCardVersion(e, {
        roomId: "rid_unlisted_cn",
        cardRef: String(card.id),
        viewerAllowAdult: true,
        viewerCountryRegion: "CN",
        now: now + 1_000,
      }),
    ).rejects.toMatchObject({ status: 403, message: "region_unavailable" });
    expect(
      await checkRoomJoinCardEligibility(e, "rid_unlisted1", { allowAdult: true, countryRegion: "CN" }, now + 1_000),
    ).toEqual({ ok: false, status: 403, error: "region_unavailable" });

    await expect(
      captureRoomCardVersion(e, {
        roomId: "rid_unlisted2",
        cardRef: String(card.id),
        viewerAllowAdult: true,
        expectedAssetVersion: 1,
        now: now + 1_000,
      }),
    ).rejects.toMatchObject({ status: 409, message: "VERSION_MISMATCH" });
  }, T);

  it("rejects non-members, unauthenticated callers, kicked members, and roleId/version tampering", async () => {
    const { card, sourceRoleId, v1RoleId, workId, state } = await seedManagedCard();
    installProviderMock(sourceRoleId, workId, state);
    const e = makeEnv();
    const now = Date.now();

    const r1 = await captureRoomCardVersion(e, { roomId: "rid_guard_001", cardRef: String(card.id), viewerAllowAdult: true, now });
    roomSeats.set("GUARDAAA22", { roomId: "rid_guard_001", version: r1.versionToken, members: new Set([aliceId, bobId]) });

    expect((await callWorker("/v1/rooms/GUARDAAA22/card", { env: e })).status).toBe(401);
    expect((await callWorker(`/arkolink-api/rooms/GUARDAAA22/open/v1/role/author-asset/serve?roleId=${v1RoleId}`, { env: e })).status).toBe(401);

    for (const path of [
      "/v1/rooms/GUARDAAA22/card",
      `/v1/rooms/GUARDAAA22/card?version=${v1RoleId}`,
      `/arkolink-api/rooms/GUARDAAA22/open/v1/role/detail?roleId=${v1RoleId}`,
      `/arkolink-api/rooms/GUARDAAA22/open/v1/role/author-asset/serve?roleId=${v1RoleId}`,
      `/arkolink-api/rooms/GUARDAAA22/open/v1/role/author%2Dasset/serve?roleId=${v1RoleId}`,
    ]) {
      const res = await callWorker(path, { token: "stranger", env: e });
      expect(res.status, path).toBe(404);
      expect(await res.json()).toEqual({ error: "room_unavailable" });
    }

    expect((await callWorker(`/arkolink-api/rooms/GUARDAAA22/open/v1/role/author-asset/serve?roleId=${v1RoleId}`, { token: "bob", env: e })).status).toBe(200);

    // Bob kicked -> immediately denied
    roomSeats.get("GUARDAAA22")!.members.delete(bobId);
    expect((await callWorker("/v1/rooms/GUARDAAA22/card", { token: "bob", env: e })).status).toBe(404);
    expect((await callWorker(`/arkolink-api/rooms/GUARDAAA22/open/v1/role/author-asset/serve?roleId=${v1RoleId}`, { token: "bob", env: e })).status).toBe(404);

    // Tampering rejected
    expect((await callWorker(`/v1/rooms/GUARDAAA22/card?version=${crypto.randomUUID()}`, { token: "alice", env: e })).status).toBe(403);
    expect((await callWorker(`/arkolink-api/rooms/GUARDAAA22/open/v1/role/detail?roleId=${crypto.randomUUID()}`, { token: "alice", env: e })).status).toBe(403);
    expect((await callWorker(`/arkolink-api/rooms/GUARDAAA22/open/v1/role/author-asset/serve?roleId=${crypto.randomUUID()}`, { token: "alice", env: e })).status).toBe(403);
    expect((await callWorker(`/arkolink-api/rooms/GUARDAAA22/open/v1/role/author-asset?roleId=${v1RoleId}`, { token: "alice", env: e })).status).toBe(403);
  }, T);

  it("enforces batch1-host.md unusable-version matrix: suspended/blocked/revoked denied despite snapshot; delisted allowed; private allows existing members only", async () => {
    const { card, sourceRoleId, v1RoleId, workId, state } = await seedManagedCard();
    installProviderMock(sourceRoleId, workId, state);
    const e = makeEnv();
    const now = Date.now();

    const r1 = await captureRoomCardVersion(e, { roomId: "rid_policy_01", cardRef: String(card.id), viewerAllowAdult: true, now });
    roomSeats.set("P23CYAAA22", { roomId: "rid_policy_01", version: r1.versionToken, members: new Set([aliceId]) });

    state.restriction = "delisted";
    state.epoch = 2;
    await env.DB.prepare("UPDATE managed_work_access SET restriction = 'delisted', epoch = 2 WHERE work_id = ?").bind(workId).run();
    expect((await callWorker(`/arkolink-api/rooms/P23CYAAA22/open/v1/role/author-asset/serve?roleId=${v1RoleId}`, { token: "alice", env: e })).status).toBe(200);
    expect((await checkRoomJoinCardEligibility(e, "rid_policy_01", { allowAdult: true, countryRegion: "TW" }, now + 1_000)).ok).toBe(true);

    state.access = "private";
    state.restriction = "none";
    state.epoch = 3;
    await env.DB.prepare("UPDATE managed_work_access SET access = 'private', restriction = 'none', epoch = 3 WHERE work_id = ?").bind(workId).run();

    const memberPrivateRes = await callWorker(`/arkolink-api/rooms/P23CYAAA22/open/v1/role/author-asset/serve?roleId=${v1RoleId}`, { token: "alice", env: e });
    expect(memberPrivateRes.status).toBe(200);
    expect(await memberPrivateRes.json()).toMatchObject({ mountTrigger: "v1-script" });
    expect(await checkRoomJoinCardEligibility(e, "rid_policy_01", { allowAdult: true, countryRegion: "TW" }, now + 2_000)).toEqual({
      ok: false, status: 403, error: "card_private_unavailable",
    });
    await expect(
      captureRoomCardVersion(e, { roomId: "rid_policy_02", cardRef: String(card.id), viewerAllowAdult: true, now: now + 2_000 }),
    ).rejects.toMatchObject({ status: 403, message: "card_private_unavailable" });

    state.access = "public";
    state.restriction = "suspended";
    state.epoch = 4;
    await env.DB.prepare("UPDATE managed_work_access SET access = 'public', restriction = 'suspended', epoch = 4 WHERE work_id = ?").bind(workId).run();
    expect(mockR2.store.size).toBe(1);
    expect((await callWorker(`/arkolink-api/rooms/P23CYAAA22/open/v1/role/author-asset/serve?roleId=${v1RoleId}`, { token: "alice", env: e })).status).toBe(410);

    state.restriction = "none";
    state.epoch = 5;
    state.approvedSet.delete(v1RoleId);
    await env.DB.prepare("UPDATE managed_work_access SET restriction = 'none', epoch = 5 WHERE work_id = ?").bind(workId).run();
    expect((await callWorker(`/arkolink-api/rooms/P23CYAAA22/open/v1/role/author-asset/serve?roleId=${v1RoleId}`, { token: "alice", env: e })).status).toBe(410);

    state.approvedSet.add(v1RoleId);
    await env.DB.prepare("UPDATE cards SET public_blocked = 1 WHERE id = ?").bind(card.id).run();
    expect((await callWorker(`/arkolink-api/rooms/P23CYAAA22/open/v1/role/author-asset/serve?roleId=${v1RoleId}`, { token: "alice", env: e })).status).toBe(410);

    // 房間正在倒數結束：原本的成員仍能載入與存檔，沒進過房的人照樣擋
    const told: string[] = [];
    let open = true;
    setRoomMembershipGateway({
      membership: async (_env, code, key) => { const at = roomSeats.get(code); return at?.members.has(key) ? { roomId: at.roomId, version: at.version } : null; },
      withdraw: async (_env, roomId) => { told.push(roomId); return open; },
    });
    const serve = (token: string) => callWorker(`/arkolink-api/rooms/P23CYAAA22/open/v1/role/author-asset/serve?roleId=${v1RoleId}`, { token, env: e });
    expect([(await serve("alice")).status, (await serve("stranger")).status]).toEqual([200, 404]);
    expect((await callWorker("/v1/rooms/P23CYAAA22/card", { token: "alice", env: e })).status).toBe(200);
    expect(await checkRoomJoinCardEligibility(e, "rid_policy_01", { allowAdult: true }, now + 2_000, "member_read")).toMatchObject({ ok: true });
    expect(await checkRoomJoinCardEligibility(e, "rid_policy_01", { allowAdult: true }, now + 2_000)).toMatchObject({ ok: false, status: 410 });
    expect(new Set(told)).toEqual(new Set(["rid_policy_01"]));
    // 倒數期間，分級與地區照樣看
    await env.DB.prepare("UPDATE cards SET rating = 'R' WHERE id = ?").bind(card.id).run();
    expect(await checkRoomJoinCardEligibility(e, "rid_policy_01", { allowAdult: true, countryRegion: "CN" }, now + 2_000, "member_read")).toMatchObject({ ok: false, status: 403, error: "region_unavailable" });
    expect(await checkRoomJoinCardEligibility(e, "rid_policy_01", { allowAdult: false }, now + 2_000, "member_read")).toMatchObject({ ok: false, status: 403, error: "adult_content" });
    await env.DB.prepare("UPDATE members SET country_region = 'CN' WHERE id = ?").bind(aliceId).run();
    expect((await serve("alice")).status).toBe(403);
    await env.DB.prepare("UPDATE members SET country_region = 'TW' WHERE id = ?").bind(aliceId).run();
    open = false;
    expect((await serve("alice")).status).toBe(410);
  }, T);

  it("定時巡查的查詢都走索引、不排序", async () => {
    const args: Record<string, unknown[]> = { cards: [1, 2], rooms: [1, 2, "p", "r", "v", 9], people: [1], codes: ["m", 1], text: [1] };
    for (const [name, sql] of Object.entries(ROOM_REVIEW_SQL)) {
      const plan = (await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...args[name]).all<{ detail: string }>()).results.map((x) => x.detail).join(" | ");
      expect(plan, name).toMatch(name === "cards" || name === "rooms" ? /USING COVERING INDEX/ : /USING (COVERING )?INDEX/);
      expect(plan, name).not.toMatch(/TEMP B-TREE/);
    }
  });

  it("定時巡查：只叫卡片不能再玩的房間；改私人、查不到時不動；已經結束的登記結束", async () => {
    const { card, sourceRoleId, workId, state } = await seedManagedCard();
    installProviderMock(sourceRoleId, workId, state);
    const told: string[] = [];
    let open = true;
    const e = { ...makeEnv(), ROOMS: { idFromString: (id: string) => id, idFromName: (code: string) => code, get: (id: string) => ({ withdraw: async () => { told.push(id); return open; } }) } } as never as ReturnType<typeof makeEnv>;
    const now = Date.now(), later = now + 2 * 60_000;
    await captureRoomCardVersion(e, { roomId: "rid_sweep_01", cardRef: String(card.id), viewerAllowAdult: true, now });
    await captureRoomCardVersion(e, { roomId: "rid_sweep_02", cardRef: String(card.id), viewerAllowAdult: true, now });
    const work = async (set: string) => { await env.DB.prepare(`UPDATE managed_work_access SET ${set} WHERE work_id = ?`).bind(workId).run(); };
    await reviewActiveRooms(e, later);
    state.access = "private"; state.epoch = 2; await work("access = 'private', epoch = 2");
    await reviewActiveRooms(e, later);
    // Provider 沒回：當作沒查到
    const provider = globalThis.fetch;
    globalThis.fetch = (async () => { throw new Error("down"); }) as typeof fetch;
    await reviewActiveRooms(e, later);
    globalThis.fetch = provider;
    expect(told).toEqual([]);
    state.access = "public"; state.restriction = "suspended"; state.epoch = 3; await work("access = 'public', restriction = 'suspended', epoch = 3");
    // 剛開的房間還在建立，先不碰
    await reviewActiveRooms(e, now + 1_000);
    expect(told).toEqual([]);
    await reviewActiveRooms(e, later);
    expect(told.sort()).toEqual(["rid_sweep_01", "rid_sweep_02"]);
    open = false;
    await reviewActiveRooms(e, later);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM room_card_versions WHERE ended_at IS NULL").first()).toEqual({ n: 0 });
    await reviewActiveRooms(e, later);
    expect(told).toHaveLength(4);
  }, T);

  it("entrance: opens with the pinned version, keeps people inside after the author goes private, ends for everyone on suspension", async () => {
    const { card, sourceRoleId, workId, state } = await seedManagedCard();
    installProviderMock(sourceRoleId, workId, state);
    // 房間服務是假的，其他都是真的
    bindRoomMembership();
    const opened = new Map<string, { version: string; people: Set<string> }>();
    let refuse = false;
    const ROOMS = {
      idFromName: (code: string) => `id_of_${code}`,
      get: (id: string) => {
        const code = id.slice(6);
        return {
          membership: async (key: string) => { const at = opened.get(code); return at?.people.has(key) ? { roomId: id, memberId: "m", version: at.version, from: null } : null; },
          enter: async (_code: string, version: string, person: { accountKey: string }, how: { create?: unknown }) => {
            if (refuse) return { ok: false, code: "INVALID_ARGS" };
            if (how.create !== undefined) opened.set(code, { version, people: new Set() });
            const at = opened.get(code);
            if (!at) return { ok: false, code: "ROOM_UNAVAILABLE" };
            if (at.version !== version) return { ok: false, code: "VERSION_MISMATCH" };
            at.people.add(person.accountKey);
            return { ok: true, ticket: "t", page: 1 };
          },
          next: async (_p: unknown, _o: unknown, opening: { code: string } | null) => ({ ok: true, code: opening?.code ?? null }),
          preview: async () => ({ version: "", host: { name: "Alice", avatarUrl: "" }, people: [{ name: "Alice", avatarUrl: "" }], capacity: 6, full: false, spectatable: true }),
        };
      },
    };
    const e = { ...makeEnv(), ROOMS, ROOMS_ORIGIN: "wss://rooms.test" } as unknown as Env;
    const call = async (token: string, path: string, body?: unknown) => {
      const res = await callWorker(`/v1/rooms${path}`, { token, env: e, ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) });
      return { status: res.status, body: await res.json() as Record<string, unknown> };
    };
    const active = async () => (await env.DB.prepare("SELECT COUNT(*) n FROM room_card_versions WHERE ended_at IS NULL").first<{ n: number }>())!.n;

    refuse = true;
    expect(await call("alice", "", { card: String(card.id), options: {} })).toMatchObject({ status: 400, body: { error: "INVALID_ARGS" } });
    expect(await active()).toBe(0);
    refuse = false;
    const made = await call("alice", "", { card: String(card.id), options: {} });
    expect(made).toMatchObject({ status: 200, body: { card: Number(card.id), ticket: "t" } });
    const code = made.body.code as string;
    expect(made.body.version).toBe(opened.get(code)!.version);
    expect((await call("alice", `/${code}/card`)).body).toMatchObject({ version: made.body.version, cardNumber: String(card.id) });
    expect((await call("bob", `/${code}/card`)).status).toBe(404);
    expect((await call("bob", `/${code}/invite`)).body).toMatchObject({ kind: "open", cardName: expect.any(String), hostName: "Alice" });

    state.access = "private"; state.epoch = 2;
    await env.DB.prepare("UPDATE managed_work_access SET access = 'private', epoch = 2 WHERE work_id = ?").bind(workId).run();
    expect((await call("bob", `/${code}/invite`)).body).toEqual({ kind: "card_closed" });
    expect(await call("bob", `/${code}/enter`, {})).toMatchObject({ status: 403, body: { error: "NOT_ALLOWED" } });
    expect((await call("alice", `/${code}/enter`, {})).status).toBe(200);
    expect(await call("alice", `/${code}/next`, {})).toMatchObject({ status: 403, body: { error: "NOT_ALLOWED", reason: "card_private_unavailable" } });

    state.access = "public"; state.restriction = "suspended"; state.epoch = 3;
    await env.DB.prepare("UPDATE managed_work_access SET access = 'public', restriction = 'suspended', epoch = 3 WHERE work_id = ?").bind(workId).run();
    expect((await call("alice", `/${code}/invite`)).body).toEqual({ kind: "unavailable" });
    expect((await call("alice", `/${code}/card`)).status).toBe(410);
  }, T);

  it("deduplicates snapshots by content hash, deletes only after last room ends, sweeps expired rooms, and enforces 16 MiB cap", async () => {
    const { card, sourceRoleId, v1RoleId, workId, state } = await seedManagedCard();
    installProviderMock(sourceRoleId, workId, state);
    const e = makeEnv();
    const now = Date.now();

    // 64-char hex Durable Object roomId accepted & listActiveRoomIdsByCard returns active room IDs
    const doRoomId1 = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
    const doRoomId2 = "f0e1d2c3b4a5968778695a4b3c2d1e0ff0e1d2c3b4a5968778695a4b3c2d1e0f";
    const r1 = await captureRoomCardVersion(e, { roomId: doRoomId1, cardRef: String(card.id), viewerAllowAdult: true, now });
    const r2 = await captureRoomCardVersion(e, { roomId: doRoomId2, cardRef: String(card.id), viewerAllowAdult: true, now: now + 1_000 });
    expect(r1.snapshotHash).toBe(r2.snapshotHash);
    expect(r1.reused).toBe(false);
    expect(r2.reused).toBe(true);
    expect(mockR2.puts).toHaveLength(1);
    expect(mockR2.store.size).toBe(1);
    expect((await listActiveRoomIdsByCard(env.DB, "arkolink", sourceRoleId, now + 1_500)).sort()).toEqual([doRoomId1, doRoomId2].sort());

    expect(await releaseRoomCardVersion(e, doRoomId1, now + 2_000)).toEqual({ released: true, snapshotDeleted: false });
    expect(mockR2.store.size).toBe(1);
    expect(await listActiveRoomIdsByCard(env.DB, "arkolink", sourceRoleId, now + 2_000)).toEqual([doRoomId2]);

    roomSeats.set("DEDUPBBB33", { roomId: doRoomId2, version: r2.versionToken, members: new Set([aliceId]) });
    expect((await callWorker(`/arkolink-api/rooms/DEDUPBBB33/open/v1/role/author-asset/serve?roleId=${v1RoleId}`, { token: "alice", env: e })).status).toBe(200);

    expect(await releaseRoomCardVersion(e, doRoomId2, now + 3_000)).toEqual({ released: true, snapshotDeleted: true });
    expect(mockR2.store.size).toBe(0);
    expect(await listActiveRoomIdsByCard(env.DB, "arkolink", sourceRoleId, now + 3_000)).toEqual([]);

    // Re-capturing same hash after deletion allocates a fresh generation r2_key (zero TOCTOU collision)
    const r3 = await captureRoomCardVersion(e, { roomId: "rid_sweep_001", cardRef: String(card.id), viewerAllowAdult: true, now: now + 4_000, ttlMs: 60_000 });
    expect(mockR2.store.size).toBe(1);
    expect(mockR2.puts[1]).not.toBe(mockR2.puts[0]);
    expect(await sweepExpiredRoomCardVersions(e, r3.expiresAt + 1)).toEqual({ roomsExpired: 1, snapshotsDeleted: 1 });
    expect(mockR2.store.size).toBe(0);

    state.baseAssets.set(v1RoleId, {
      rules: [{ id: "huge", name: "huge", find: "a", replace: "x".repeat(ROOM_SNAPSHOT_MAX_BYTES + 1024), enabled: true }],
      pageMode: "sandbox",
    });
    await expect(
      captureRoomCardVersion(e, { roomId: "rid_huge_0001", cardRef: String(card.id), viewerAllowAdult: true, now: now + 5_000 }),
    ).rejects.toMatchObject({ status: 413, message: "room_snapshot_too_large" });
    expect(mockR2.store.size).toBe(0);

    const metricsText = await opsMetrics(env.DB);
    expect(metricsText).toContain('hearthroom_room_card_version_total{operation="capture",outcome="created"}');
    expect(metricsText).toContain('hearthroom_room_card_version_total{operation="capture",outcome="reused"}');
    expect(metricsText).toContain('hearthroom_room_card_version_total{operation="capture",outcome="too_large"}');
    expect(metricsText).toContain('hearthroom_room_card_version_total{operation="release",outcome="deleted"}');
  }, T);

  it("enforces adult and region gates on room card reads", async () => {
    const { card, sourceRoleId, v1RoleId, workId, state } = await seedManagedCard({ rating: "R" });
    installProviderMock(sourceRoleId, workId, state);
    const e = makeEnv();
    const now = Date.now();

    const r1 = await captureRoomCardVersion(e, { roomId: "rid_adult_001", cardRef: String(card.id), viewerAllowAdult: true, viewerCountryRegion: "TW", now });
    roomSeats.set("AD23TAAA22", { roomId: "rid_adult_001", version: r1.versionToken, members: new Set([aliceId, bobId]) });

    await env.DB.prepare("UPDATE members SET show_nsfw = 0 WHERE id = ?").bind(bobId).run();
    expect((await callWorker(`/arkolink-api/rooms/AD23TAAA22/open/v1/role/author-asset/serve?roleId=${v1RoleId}`, { token: "bob", env: e })).status).toBe(403);

    await env.DB.prepare("UPDATE members SET country_region = 'CN' WHERE id = ?").bind(aliceId).run();
    expect((await callWorker(`/arkolink-api/rooms/AD23TAAA22/open/v1/role/author-asset/serve?roleId=${v1RoleId}`, { token: "alice", env: e })).status).toBe(403);
  }, T);

  it("leaves non-room card loading request count and behavior completely unchanged", async () => {
    const { card, sourceRoleId, v1RoleId, workId, state } = await seedManagedCard();
    const v2RoleId = crypto.randomUUID();
    state.approvedRoleId = v2RoleId;
    state.approvedSet.add(v2RoleId);
    state.epoch = 2;
    state.details.set(v2RoleId, { characterRoleId: v2RoleId, roleName: "Wolf v2", roomFunding: { modes: ["host"] } });
    state.baseAssets.set(v2RoleId, { rules: [], mountTrigger: "v2-script", pageMode: "sandbox", workshopHash: "" });
    await env.DB.batch([
      env.DB.prepare("UPDATE managed_work_access SET approved_role_id = ?, epoch = 2 WHERE work_id = ?").bind(v2RoleId, workId),
      env.DB.prepare("UPDATE cards SET approved_hosted_role_id = ? WHERE id = ?").bind(v2RoleId, card.id),
    ]);
    const { calls } = installProviderMock(sourceRoleId, workId, state);
    const e = makeEnv();

    const platRes = await callWorker(`/v1/cards/${card.id}/platforms?version=${v1RoleId}`, { token: "alice", env: e });
    expect(platRes.status).toBe(200);
    expect(await platRes.json()).toEqual({ platforms: [{ provider: "arkolink", roleId: v2RoleId, playable: true }] });
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0].url).pathname).toBe("/open/v1/hosting/work-access/batch");

    calls.length = 0;
    const directRes = await callWorker(`/arkolink-api/open/v1/role/author-asset/serve?roleId=${v2RoleId}`, { token: "alice", env: e });
    expect(directRes.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0].url).pathname).toBe("/open/v1/role/author-asset/serve");
    expect(calls[0].auth).toBe("Bearer alice");
    expect(mockR2.puts).toHaveLength(0);
  }, T);

  it("isolates ROOM_SNAPSHOTS to src/room-version.ts, blocks all public routes from reading room-snapshots, and degrades cleanly when unbound", async () => {
    // 1) Static invariant: only src/room-version.ts (and Env typing in src/types.ts) references ROOM_SNAPSHOTS
    const sources = (import.meta as unknown as {
      glob: (pattern: string, opts: { query: string; import: string; eager: true }) => Record<string, string>;
    }).glob("../src/**/*.ts", { query: "?raw", import: "default", eager: true });
    expect(Object.keys(sources).length).toBeGreaterThan(20);
    const refs = Object.entries(sources)
      .filter(([, text]) => /\bROOM_SNAPSHOTS\b/.test(text))
      .map(([path]) => path)
      .sort();
    expect(refs).toEqual(["../src/room-version.ts", "../src/types.ts"]);

    // 2) Capture an unlisted card snapshot -> stored ONLY in ROOM_SNAPSHOTS, never in AVATARS
    const { card, sourceRoleId, workId, state } = await seedManagedCard({ access: "unlisted" });
    installProviderMock(sourceRoleId, workId, state);
    const e = makeEnv();
    const now = Date.now();
    const captured = await captureRoomCardVersion(e, {
      roomId: "rid_private_r2",
      cardRef: String(card.id),
      viewerAllowAdult: true,
      now,
    });
    expect(mockR2.puts).toHaveLength(1);
    expect(mockAvatars.puts).toHaveLength(0);
    const r2Key = mockR2.puts[0];
    expect(r2Key.startsWith("room-snapshots/")).toBe(true);

    // 3) No public or avatar/media/evidence route can read room-snapshots (anonymous or signed-in non-member).
    // When web/dist is built, unmatched *.json paths fall through to ASSETS with not_found_handling = "single-page-application"
    // and return the exact same HTML shell as any nonexistent *.json path (never the R2 snapshot).
    const spaControlRes = await callWorker("/no-such/page.json", { env: e });
    const spaControlBody = await spaControlRes.text();
    const hasSpaShell = spaControlRes.status === 200;
    if (hasSpaShell) {
      expect((spaControlRes.headers.get("content-type") ?? "").toLowerCase()).toContain("text/html");
      expect(spaControlBody).not.toContain("v1-script");
      expect(spaControlBody).not.toContain("Wolf v1");
      expect(spaControlBody).not.toContain("Welcome to v1");
      expect(spaControlBody).not.toContain(r2Key);
    }

    function assertBlockedOrSpaShell(label: string, res: Response, body: string, allowSpaShell: boolean) {
      if (allowSpaShell && hasSpaShell && res.status === 200) {
        expect((res.headers.get("content-type") ?? "").toLowerCase(), label).toContain("text/html");
        expect(body, label).toBe(spaControlBody);
        expect(body, label).not.toContain(r2Key);
      } else {
        expect([400, 401, 403, 404], label).toContain(res.status);
      }
      expect(body, label).not.toContain("v1-script");
      expect(body, label).not.toContain("Wolf v1");
      expect(body, label).not.toContain("Welcome to v1");
    }

    const getsBefore = mockR2.gets.length;
    const probeRoutes: { path: string; allowSpaShell: boolean }[] = [
      { path: `/${r2Key}`, allowSpaShell: true },
      { path: `/v1/${r2Key}`, allowSpaShell: true },
      { path: `/avatars/${r2Key}`, allowSpaShell: true },
      { path: `/v1/avatars/${r2Key}`, allowSpaShell: false },
      { path: `/v1/media/${r2Key}`, allowSpaShell: true },
      { path: `/v1/blog/media/${r2Key}`, allowSpaShell: true },
      { path: `/media/${r2Key}`, allowSpaShell: true },
      { path: `/v1/campaign/evidence/${encodeURIComponent(r2Key)}`, allowSpaShell: false },
      { path: `/arkolink-api/open/v1/${r2Key}`, allowSpaShell: false },
      { path: `/v1/rooms/room-snapshots/card`, allowSpaShell: false },
    ];
    for (const { path, allowSpaShell } of probeRoutes) {
      const anonRes = await callWorker(path, { env: e });
      const anonBody = await anonRes.text();
      assertBlockedOrSpaShell(`anon ${path}`, anonRes, anonBody, allowSpaShell);

      const userRes = await callWorker(path, { token: "stranger", env: e });
      const userBody = await userRes.text();
      assertBlockedOrSpaShell(`stranger ${path}`, userRes, userBody, allowSpaShell);
    }
    expect(mockR2.gets.length).toBe(getsBefore);
    expect(captured.snapshotHash).toMatch(/^[a-f0-9]{64}$/);

    // 4) Missing ROOM_SNAPSHOTS binding: room capture fails cleanly with 503 without writing D1, while normal site features work
    const unboundEnv = makeEnv({ ROOM_SNAPSHOTS: undefined });
    await expect(
      captureRoomCardVersion(unboundEnv, {
        roomId: "rid_unbound_01",
        cardRef: String(card.id),
        viewerAllowAdult: true,
        now: now + 1_000,
      }),
    ).rejects.toMatchObject({ status: 503, message: "room_snapshot_unavailable" });
    expect(await env.DB.prepare("SELECT 1 FROM room_card_versions WHERE room_id = 'rid_unbound_01'").first()).toBeNull();

    // Non-room endpoints remain completely unaffected when ROOM_SNAPSHOTS is unbound
    const directRes = await callWorker(`/arkolink-api/open/v1/role/author-asset/serve?roleId=${sourceRoleId}`, { token: "alice", env: unboundEnv });
    expect(directRes.status).toBe(200);
    const cardRes = await callWorker(`/v1/cards/${card.id}/platforms`, { token: "alice", env: unboundEnv });
    expect(cardRes.status).toBe(200);
  }, T);

  it("room-card-access: distinguishes moderator requiresReview (410) from author private, handles unlisted→public mid-room, and enforces author_only zero-leak access", async () => {
    const { card, sourceRoleId, v1RoleId, workId, state } = await seedManagedCard({ access: "unlisted" });
    installProviderMock(sourceRoleId, workId, state);
    const told: string[] = [];
    const ROOMS_SWEEP = {
      idFromString: (id: string) => id,
      idFromName: (code: string) => code,
      get: (id: string) => ({ withdraw: async () => { told.push(id); return false; } }),
    };
    const e = { ...makeEnv(), ROOMS: ROOMS_SWEEP } as unknown as Env;
    const now = Date.now();

    // 1) Unlisted room WITH an approved extension opens like single-player link
    const unlistedExt: MockWorkshopSpec = {
      workshopId: "ws-unlisted-ext-1",
      releaseId: "rel-unlisted-ext-1",
      version: 1,
      name: "Unlisted Pack",
      rating: "G",
      kinds: ["rules"],
      contentHash: "hash-unlisted-ext-1",
      moderationState: "approved",
      ownerState: "visible",
      ruleReplace: "UNLISTED_R1",
      mountSnippet: "UNLISTED_M1",
    };
    state.workshops.set(unlistedExt.workshopId, unlistedExt);
    state.selectionsByAuth.set("Bearer alice", [unlistedExt.workshopId]);
    const rUnlisted = await captureRoomCardVersion(e, {
      roomId: "rid_unlisted_acc1",
      cardRef: String(card.id),
      viewerAllowAdult: true,
      viewerCountryRegion: "TW",
      hostAuthorization: "Bearer alice",
      now,
    });
    expect(rUnlisted.accessMode).toBe("unlisted");
    expect(rUnlisted.pinnedExtensions.map((x) => x.workshopId)).toEqual(["ws-unlisted-ext-1"]);
    roomSeats.set("U77ACC2233", { roomId: "rid_unlisted_acc1", version: rUnlisted.versionToken, members: new Set([aliceId]) });

    // 1a) Mid-room unlisted -> public (approved & published) WITH extension:
    //     existing member finishes on pinned snapshot (no 503 workshop_not_found!), new joiner blocked, sweep does NOT withdraw
    const approvedRoleId = crypto.randomUUID();
    state.access = "public";
    state.approvedRoleId = approvedRoleId;
    state.approvedSet.add(approvedRoleId);
    state.epoch = 2;
    await env.DB.prepare("UPDATE managed_work_access SET access = 'public', epoch = 2, approved_role_id = ? WHERE work_id = ?").bind(approvedRoleId, workId).run();
    await env.DB.prepare("UPDATE cards SET status = 'approved', approved_hosted_role_id = ? WHERE id = ?").bind(approvedRoleId, card.id).run();
    expect((await callWorker(`/v1/rooms/U77ACC2233/card`, { token: "alice", env: e })).status).toBe(200);
    expect((await callWorker(`/arkolink-api/rooms/U77ACC2233/open/v1/role/author-asset/serve?roleId=${sourceRoleId}`, { token: "alice", env: e })).status).toBe(200);
    expect(await checkRoomJoinCardEligibility(e, "rid_unlisted_acc1", { allowAdult: true, countryRegion: "TW" }, now + 1_000, "join_new")).toEqual({
      ok: false, status: 403, error: "card_private_unavailable",
    });
    expect(await checkRoomJoinCardEligibility(e, "rid_unlisted_acc1", { allowAdult: true, countryRegion: "TW" }, now + 1_000, "member_read")).toMatchObject({ ok: true });
    await reviewActiveRooms(e, now + 2 * 60_000);
    expect(told).toEqual([]);

    // 1b) Mid-room moderator sets private (access='private', restriction='none', requiresReview=true):
    //     MUST immediately return 410 (even for existing members & author), sweep withdraws, and author CANNOT open a new room!
    state.access = "private";
    state.restriction = "none";
    state.requiresReview = true;
    state.epoch = 3;
    await env.DB.prepare("UPDATE managed_work_access SET access = 'private', restriction = 'none', epoch = 3 WHERE work_id = ?").bind(workId).run();
    expect((await callWorker(`/arkolink-api/rooms/U77ACC2233/open/v1/role/author-asset/serve?roleId=${sourceRoleId}`, { token: "alice", env: e })).status).toBe(410);
    expect(await checkRoomJoinCardEligibility(e, "rid_unlisted_acc1", { allowAdult: true, countryRegion: "TW" }, now + 2_000, "member_read")).toEqual({
      ok: false, status: 410, error: "card_version_unavailable",
    });
    // Author also blocked from opening when requiresReview=true
    await expect(
      captureRoomCardVersion(e, {
        roomId: "rid_mod_priv_author",
        cardRef: String(card.id),
        viewerAllowAdult: true,
        viewerCountryRegion: "TW",
        viewerMemberId: authorId,
        viewerExternalId: 11,
        hostAuthorization: "Bearer author",
        now: now + 2_000,
      }),
    ).rejects.toMatchObject({ status: 404, message: "card_unavailable" });
    await reviewActiveRooms(e, now + 2 * 60_000);
    expect(told).toEqual(["rid_unlisted_acc1"]);

    // Also test local D1 requires_review=1 fence (even if provider omitted requiresReview)
    state.requiresReview = false;
    state.epoch = 4;
    await env.DB.prepare("UPDATE managed_work_access SET requires_review = 1, epoch = 4 WHERE work_id = ?").bind(workId).run();
    const localRev = await evaluateRoomCardPolicy(e, {
      card_id: Number(card.id),
      provider: "arkolink",
      source_role_id: sourceRoleId,
      pinned_role_id: sourceRoleId,
      is_unlisted: 1,
    }, "member_read");
    expect(localRev).toEqual({ allowed: false, status: 410, reason: "card_version_unavailable" });

    // 2) Draft / unapproved / private card (D1 registered, status='pending') -> author ONLY, non-author gets generic unavailable (zero leak!)
    const draftSourceId = crypto.randomUUID();
    const draftWorkId = crypto.randomUUID();
    await upsertCard(
      env.DB,
      role({ roleId: draftSourceId, authorNumId: 11, name: "Secret Draft" }),
      now,
      { status: "pending" },
    );
    const draftCard = (await getCard(env.DB, draftSourceId, "arkolink"))!;
    await env.DB.prepare("UPDATE cards SET rating = 'R' WHERE id = ?").bind(draftCard.id).run();
    const draftState: MockProviderState = {
      access: "private",
      restriction: "none",
      requiresReview: false,
      epoch: 1,
      approvedRoleId: null,
      approvedSet: new Set(),
      details: new Map([[draftSourceId, {
        characterRoleId: draftSourceId,
        roleName: "Secret Draft",
        roleNameEn: "Secret Draft EN",
        accountNumId: 11,
        revisionHash: "rev-draft-001",
        roomFunding: { modes: ["host"] },
        roleDetailDesc: "TOP_SECRET_PROMPT",
        roleDetailDescEn: "TOP_SECRET_PROMPT_EN",
        roleOutputContract: "TOP_SECRET_CONTRACT",
        talkExample: "TOP_SECRET_EXAMPLE",
        cardMeta: { secret: true },
        responseDefaults: { temp: 0.7 },
        contexts: [{ key: "secret" }],
        world: { title: "W", description: "SECRET_WORLD_DESC", characters: [{ id: "c1", name: "N", description: "SECRET_CHAR_DESC" }] },
      }]]),
      privateDetailAuth: new Map([[draftSourceId, "Bearer author"]]),
      baseAssets: new Map([[draftSourceId, { mountTrigger: "draft-script", pageMode: "sandbox", version: 1 }]]),
      openings: new Map(),
      workshopAllowNew: true,
      workshops: new Map(),
      selectionsByAuth: new Map(),
    };
    installProviderMock(draftSourceId, draftWorkId, draftState);

    // Wire real room-entry routes with a fake Room DO to verify full HTTP /invite, /enter, /card & zero leak
    bindRoomMembership();
    const opened = new Map<string, { version: string; people: Set<string> }>();
    const ROOMS_ENTRY = {
      idFromName: (code: string) => `id_of_${code}`,
      idFromString: (id: string) => id,
      get: (id: string) => {
        const code = id.startsWith("id_of_") ? id.slice(6) : id;
        return {
          membership: async (key: string) => { const at = opened.get(code); return at?.people.has(key) ? { roomId: id, memberId: "m", version: at.version, from: null } : null; },
          enter: async (_code: string, version: string, person: { accountKey: string }, how: { create?: unknown }) => {
            if (how.create !== undefined) opened.set(code, { version, people: new Set() });
            const at = opened.get(code);
            if (!at) return { ok: false, code: "ROOM_UNAVAILABLE" };
            if (at.version !== version) return { ok: false, code: "VERSION_MISMATCH" };
            at.people.add(person.accountKey);
            return { ok: true, ticket: "t", page: 1 };
          },
          next: async () => ({ ok: true, code: null }),
          preview: async () => ({ version: "", host: { name: "Author", avatarUrl: "" }, people: [{ name: "Author", avatarUrl: "" }], capacity: 6, full: false, spectatable: true }),
          withdraw: async () => { told.push(id); return false; },
        };
      },
    };
    const entryEnv = { ...makeEnv(), ROOMS: ROOMS_ENTRY, ROOMS_ORIGIN: "wss://rooms.test" } as unknown as Env;
    const call = async (token: string | undefined, path: string, body?: unknown) => {
      const res = await callWorker(`/v1/rooms${path}`, { token, env: entryEnv, ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) });
      return { status: res.status, body: await res.json() as Record<string, unknown> };
    };

    // Non-author tries to open the draft -> generic card_unavailable (same as nonexistent card!)
    const nonAuthorDraftOpen = await call("bob", "", { card: String(draftCard.id), options: {} });
    const missingCardOpen = await call("bob", "", { card: "99999999", options: {} });
    expect(nonAuthorDraftOpen).toEqual(missingCardOpen);
    expect(nonAuthorDraftOpen).toMatchObject({ status: 403, body: { error: "NOT_ALLOWED", reason: "card_unavailable" } });

    // Author opens the draft -> succeeds!
    const authorOpen = await call("author", "", { card: String(draftCard.id), options: {} });
    expect(authorOpen).toMatchObject({ status: 200, body: { card: Number(draftCard.id), ticket: "t" } });
    const draftCode = authorOpen.body.code as string;
    const draftRoomId = `id_of_${draftCode}`;

    // Author reads /card and /invite -> 200, and ALL author-private prompt/config/world fields are stripped from snapshot!
    const authorCardBody = (await call("author", `/${draftCode}/card`)).body;
    expect(authorCardBody).toMatchObject({
      roomId: draftRoomId,
      roleId: draftSourceId,
      accessMode: "author_only",
      isUnlisted: false,
    });
    const authorCardJson = JSON.stringify(authorCardBody);
    for (const secret of [
      "TOP_SECRET_PROMPT",
      "TOP_SECRET_PROMPT_EN",
      "TOP_SECRET_CONTRACT",
      "TOP_SECRET_EXAMPLE",
      "SECRET_WORLD_DESC",
      "SECRET_CHAR_DESC",
      "cardMeta",
      "responseDefaults",
      "contexts",
    ]) {
      expect(authorCardJson).not.toContain(secret);
    }
    expect((await call("author", `/${draftCode}/invite`)).body).toMatchObject({ kind: "open", cardName: "Secret Draft" });

    // Unlogged caller on /invite -> 401 (zero leak)
    expect((await call(undefined, `/${draftCode}/invite`)).status).toBe(401);

    // Non-author (bob, even if adult-eligible or CN/non-adult!) on /invite & /enter -> generic unavailable / 404 (zero leak of cardName/coverUrl/adult/region!)
    const bobInvite = await call("bob", `/${draftCode}/invite`);
    expect(bobInvite.status).toBe(200);
    expect(bobInvite.body).toEqual({ kind: "unavailable" });
    expect(JSON.stringify(bobInvite.body)).not.toContain("Secret Draft");
    expect((await call("bob", `/${draftCode}/enter`, {})).status).toBe(404);
    expect((await call("bob", `/${draftCode}/card`)).status).toBe(404);
    // Even direct checkRoomJoinCardEligibility with non-adult/CN non-author returns generic 404 card_unavailable (NOT adult/region!)
    expect(await checkRoomJoinCardEligibility(entryEnv, draftRoomId, { allowAdult: false, countryRegion: "CN", externalId: 22 }, now + 1_000, "join_new")).toEqual({
      ok: false, status: 404, error: "card_unavailable",
    });

    // Healthy author_only room is NOT withdrawn by periodic sweep
    told.length = 0;
    await reviewActiveRooms(entryEnv, now + 2 * 60_000);
    expect(told).toEqual([]);

    // roomAiOpening reads pinned snapshot (hostPay, workId=null for unmanaged draft, versionId, expectedRevisionHash)
    const draftRow = (await readActiveRoomCardVersion(env.DB, draftRoomId, now + 1_000))!;
    expect(await roomAiOpening(entryEnv, draftRow)).toEqual({
      hostPay: true,
      workId: null,
      versionId: draftSourceId,
      expectedRevisionHash: "rev-draft-001",
    });

    // Mid-room takedown (sourceLive=false) on D1-registered author_only room -> immediate 410 + author cannot reopen!
    draftState.sourceLive = false;
    expect((await call("author", `/${draftCode}/card`)).status).toBe(410);
    expect(told).toEqual([draftRoomId]);
    expect(await call("author", "", { card: String(draftCard.id), options: {} })).toMatchObject({
      status: 403, body: { error: "NOT_ALLOWED", reason: "card_unavailable" },
    });
    draftState.sourceLive = true;
    told.length = 0;

    // Suspension of draft immediately stops author's room (410 + withdraw) and blocks author from opening new room
    draftState.restriction = "suspended";
    expect((await call("author", `/${draftCode}/card`)).status).toBe(410);
    expect(told).toEqual([draftRoomId]);
    expect(await call("author", "", { card: String(draftCard.id), options: {} })).toMatchObject({
      status: 403, body: { error: "NOT_ALLOWED", reason: "card_unavailable" },
    });
    told.length = 0;
    await reviewActiveRooms(entryEnv, now + 2 * 60_000);
    expect(told).toEqual([draftRoomId]);

    // Open a second author_only room on D1 draft to verify periodic sweep withdraws on sourceLive=false
    draftState.restriction = "none";
    const authorOpen2 = await call("author", "", { card: String(draftCard.id), options: {} });
    expect(authorOpen2.status).toBe(200);
    const draftRoomId2 = `id_of_${authorOpen2.body.code as string}`;
    told.length = 0;
    draftState.sourceLive = false;
    await reviewActiveRooms(entryEnv, now + 2 * 60_000);
    expect(told).toEqual([draftRoomId2]);
    draftState.sourceLive = true;
    told.length = 0;

    // 3) Pure Harbor draft UUID NOT in D1 cards -> real Provider schema (accountNumId, roleName, roleBackground), author ONLY, non-author gets generic 404
    const pureDraftId = crypto.randomUUID();
    draftState.restriction = "none";
    draftState.details.set(pureDraftId, {
      characterRoleId: pureDraftId,
      roleName: "Pure Harbor Draft",
      roleNameEn: "Pure Harbor Draft EN",
      roleBackground: "https://cdn.test/draft-bg.png",
      roleTag: ["推理"],
      rating: "R",
      accountNumId: 11,
      revisionHash: "rev-pure-draft",
      roomFunding: { modes: ["host"] },
      roleDetailDesc: "PURE_SECRET_PROMPT",
      roleOutputContract: "PURE_SECRET_CONTRACT",
    });
    draftState.privateDetailAuth!.set(pureDraftId, "Bearer author");
    draftState.baseAssets.set(pureDraftId, { mountTrigger: "pure-draft-script", pageMode: "sandbox", version: 1 });
    const mockCalls = installProviderMock(draftSourceId, draftWorkId, draftState).calls;

    // Non-UUID bad slug must fail immediately with 404 card_unavailable and ZERO Provider work-access calls
    const callsBeforeSlug = mockCalls.length;
    expect(await call("author", "", { card: "not-a-valid-uuid-slug", options: {} })).toMatchObject({
      status: 403, body: { error: "NOT_ALLOWED", reason: "card_unavailable" },
    });
    expect(mockCalls.length).toBe(callsBeforeSlug);

    // Taken-down draft (takenDown: true on /open/v1/role/detail) blocks even the author!
    draftState.details.set(pureDraftId, { ...draftState.details.get(pureDraftId)!, takenDown: true });
    expect(await call("author", "", { card: pureDraftId, options: {} })).toMatchObject({
      status: 403, body: { error: "NOT_ALLOWED", reason: "card_unavailable" },
    });
    draftState.details.set(pureDraftId, { ...draftState.details.get(pureDraftId)!, takenDown: false });

    // Unmanaged draft attaching an extension is refused (410 -> NOT_ALLOWED room_extension_safety_disabled)
    const extSpec: MockWorkshopSpec = {
      workshopId: "ws-ext-1",
      releaseId: "rel-ext-1",
      version: 1,
      name: "Approved Pack",
      rating: "G",
      kinds: ["rules"],
      contentHash: "hash-ext-1",
      moderationState: "approved",
      ownerState: "visible",
      ruleReplace: "R1",
      mountSnippet: "M1",
    };
    draftState.workshops.set(extSpec.workshopId, extSpec);
    draftState.selectionsByAuth.set("Bearer author", [extSpec.workshopId]);
    expect(await call("author", "", { card: pureDraftId, options: {} })).toMatchObject({
      status: 403, body: { error: "NOT_ALLOWED", reason: "room_extension_safety_disabled" },
    });
    draftState.selectionsByAuth.delete("Bearer author");

    expect(await call("bob", "", { card: pureDraftId, options: {} })).toMatchObject({
      status: 403, body: { error: "NOT_ALLOWED", reason: "card_unavailable" },
    });
    const pureOpen = await call("author", "", { card: pureDraftId, options: {} });
    expect(pureOpen).toMatchObject({ status: 200, body: { card: pureDraftId, ticket: "t" } });
    const pureCode = pureOpen.body.code as string;
    const pureRoomId = `id_of_${pureCode}`;
    expect((await call("bob", `/${pureCode}/invite`)).body).toEqual({ kind: "unavailable" });
    expect((await call("author", `/${pureCode}/invite`)).body).toMatchObject({
      kind: "open",
      cardName: "Pure Harbor Draft",
      coverUrl: "https://cdn.test/draft-bg.png",
    });
    const pureRow = (await readActiveRoomCardVersion(env.DB, pureRoomId, now + 1_000))!;
    expect(await roomAiOpening(entryEnv, pureRow)).toEqual({
      hostPay: true,
      workId: null,
      versionId: pureDraftId,
      expectedRevisionHash: "rev-pure-draft",
    });

    // During active withdraw countdown (withdraw() => true): non-author on author_only STILL gets 404,
    // and R-rated pure Harbor draft STILL enforces CN / adult gates using snapshot.cardRating!
    const countdownEnv = {
      ...entryEnv,
      ROOMS: {
        ...ROOMS_ENTRY,
        get: (id: string) => ({ ...ROOMS_ENTRY.get(id), withdraw: async () => true }),
      },
    } as unknown as Env;
    draftState.restriction = "suspended";
    expect(await checkRoomJoinCardEligibility(countdownEnv, pureRoomId, { allowAdult: true, countryRegion: "TW", externalId: 22 }, now + 2_000, "member_read")).toEqual({
      ok: false, status: 404, error: "card_unavailable",
    });
    expect(await checkRoomJoinCardEligibility(countdownEnv, pureRoomId, { allowAdult: true, countryRegion: "CN", externalId: 11 }, now + 2_000, "member_read")).toEqual({
      ok: false, status: 403, error: "region_unavailable",
    });
    expect(await checkRoomJoinCardEligibility(countdownEnv, pureRoomId, { allowAdult: false, countryRegion: "TW", externalId: 11 }, now + 2_000, "member_read")).toEqual({
      ok: false, status: 403, error: "adult_content",
    });
    expect(await checkRoomJoinCardEligibility(countdownEnv, pureRoomId, { allowAdult: true, countryRegion: "TW", externalId: 11 }, now + 2_000, "member_read")).toMatchObject({
      ok: true,
    });

    // Mid-room takedown (sourceLive=false) on pure Harbor draft (card_id=0) -> immediate 410 + sweep withdraw!
    draftState.restriction = "none";
    told.length = 0;
    draftState.sourceLive = false;
    expect((await call("author", `/${pureCode}/card`)).status).toBe(410);
    expect(told).toEqual([pureRoomId]);
    told.length = 0;
    await reviewActiveRooms(entryEnv, now + 2 * 60_000);
    expect(told).toEqual([pureRoomId]);
    draftState.sourceLive = true;
    told.length = 0;

    // 4) Managed public card: roomAiOpening freezes workId & revisionHash; next() after author sets private MUST refuse (never downgrade public -> author_only);
    //    author opening a brand-new managed private room WITH an approved extension succeeds (no 503 on anonymous sourceRoleId).
    const managed = await seedManagedCard({ access: "public" });
    managed.state.details.set(managed.v1RoleId, {
      characterRoleId: managed.v1RoleId,
      roleName: "Wolf v1",
      accountNumId: 11,
      revisionHash: "rev-pub-v1",
      roomFunding: { modes: ["host"] },
    });
    managed.state.details.set(managed.sourceRoleId, {
      characterRoleId: managed.sourceRoleId,
      roleName: "Wolf Private Source",
      accountNumId: 11,
      revisionHash: "rev-priv-src",
      roomFunding: { modes: ["host"] },
    });
    managed.state.baseAssets.set(managed.sourceRoleId, { version: 1, mountTrigger: "private-script" });
    managed.state.privateDetailAuth = new Map([[managed.sourceRoleId, "Bearer author"]]);
    managed.state.workshops.set(extSpec.workshopId, extSpec);
    managed.state.selectionsByAuth.set("Bearer author", [extSpec.workshopId]);
    installProviderMock(managed.sourceRoleId, managed.workId, managed.state);
    await captureRoomCardVersion(e, {
      roomId: "rid_ai_open_pub1",
      cardRef: String(managed.card.id),
      viewerAllowAdult: true,
      now: now + 5_000,
    });
    // Mutate live state to v2 -> roomAiOpening MUST still return pinned v1 workId/versionId/revisionHash
    managed.state.details.set(managed.v1RoleId, { characterRoleId: managed.v1RoleId, revisionHash: "rev-pub-v2-mutated" });
    const pubRow = (await readActiveRoomCardVersion(env.DB, "rid_ai_open_pub1", now + 6_000))!;
    expect(await roomAiOpening(e, pubRow)).toEqual({
      hostPay: true,
      workId: managed.workId,
      versionId: managed.v1RoleId,
      expectedRevisionHash: "rev-pub-v1",
    });
    // Public card with distinct sourceRoleId vs pinnedRoleId stays allowed during member_read & sweep,
    // and remains compatible when Provider hasn't rolled out sourceLive yet (undefined -> not blocked)
    expect(await evaluateRoomCardPolicy(e, pubRow, "member_read")).toMatchObject({ allowed: true, access: "public", canStartNext: true });
    managed.state.omitSourceLive = true;
    expect(await evaluateRoomCardPolicy(e, pubRow, "member_read")).toMatchObject({ allowed: true, access: "public", canStartNext: true });
    managed.state.omitSourceLive = false;

    // Author sets public card to private mid-room -> existing member continues on pinned snapshot,
    // calling next() from that public room MUST fail with 403 card_private_unavailable (NOT downgrade to author_only!),
    // AND subsequent mid-room takedown (sourceLive=false) MUST immediately return 410 & sweep-withdraw!
    managed.state.access = "private";
    managed.state.epoch = 2;
    await env.DB.prepare("UPDATE managed_work_access SET access = 'private', epoch = 2 WHERE work_id = ?").bind(managed.workId).run();
    expect(await evaluateRoomCardPolicy(e, pubRow, "member_read")).toMatchObject({ allowed: true, access: "private", canStartNext: false });
    await expect(
      captureRoomCardVersion(e, {
        roomId: "rid_next_no_downgrade",
        cardRef: managed.sourceRoleId,
        viewerAllowAdult: true,
        viewerCountryRegion: "TW",
        viewerMemberId: authorId,
        viewerExternalId: 11,
        hostAuthorization: "Bearer author",
        previousRoom: pubRow,
        now: now + 6_000,
      }),
    ).rejects.toMatchObject({ status: 403, message: "card_private_unavailable" });

    // Author opening a NEW room on that managed private card WITH an approved extension succeeds cleanly!
    const privWithExt = await captureRoomCardVersion(e, {
      roomId: "rid_priv_with_ext1",
      cardRef: String(managed.card.id),
      viewerAllowAdult: true,
      viewerCountryRegion: "TW",
      viewerMemberId: authorId,
      viewerExternalId: 11,
      hostAuthorization: "Bearer author",
      now: now + 6_000,
    });
    expect(privWithExt.accessMode).toBe("author_only");
    expect(privWithExt.pinnedExtensions.map((x) => x.workshopId)).toEqual(["ws-ext-1"]);

    const previousRoom = (await readActiveRoomCardVersion(env.DB, "rid_priv_with_ext1", now + 6_500))!;
    const authorNext = () => captureRoomCardVersion(e, {
      previousRoom, roomId: "rid_priv_next1", cardRef: String(managed.card.id), viewerAllowAdult: true,
      viewerMemberId: authorId, viewerExternalId: 11, hostAuthorization: "Bearer author", now: now + 7_000,
    });
    managed.state.selectionsByAuth.set("Bearer author", []);
    await expect(authorNext()).rejects.toMatchObject({ status: 409, message: "VERSION_MISMATCH" });
    managed.state.selectionsByAuth.set("Bearer author", [extSpec.workshopId]);
    await expect(authorNext()).resolves.toMatchObject({ versionToken: privWithExt.versionToken });

    // Mid-room takedown (sourceLive=false) while card is author-set-private stops BOTH the existing public-turned-private room AND the author_only room!
    managed.state.sourceLive = false;
    expect(await evaluateRoomCardPolicy(e, pubRow, "member_read")).toEqual({
      allowed: false, status: 410, reason: "card_version_unavailable",
    });
    expect(await evaluateRoomCardPolicy(e, previousRoom, "member_read")).toEqual({
      allowed: false, status: 410, reason: "card_version_unavailable",
    });
    told.length = 0;
    await reviewActiveRooms(e, now + 2 * 60_000);
    expect(told).toContain("rid_ai_open_pub1");
    expect(told).toContain("rid_priv_with_ext1");
    expect(v1RoleId).toBeTruthy();
  }, T);

  it("opens room AI when card declares split-only roomFunding mode", async () => {
    const managed = await seedManagedCard({ access: "public" });
    managed.state.details.set(managed.v1RoleId, {
      characterRoleId: managed.v1RoleId,
      roleName: "Split Card v1",
      accountNumId: 11,
      revisionHash: "rev-split-v1",
      roomFunding: { modes: ["split"] },
    });
    installProviderMock(managed.sourceRoleId, managed.workId, managed.state);
    const now = Date.now();
    const res = await captureRoomCardVersion(env, {
      roomId: "rid_split_only_1",
      cardRef: String(managed.card.id),
      viewerAllowAdult: true,
      now,
    });
    expect(res.hostPay).toBe(true);
    const row = (await readActiveRoomCardVersion(env.DB, "rid_split_only_1", now + 1000))!;
    expect(await roomDeclaresAi(env, row)).toBe(true);
  }, T);

  it("uses indexed query plans (zero table scans) for all new D1 queries", async () => {
    const queries = [
      ["SELECT * FROM room_card_versions WHERE room_id = ?", ["rid_room_0001"]],
      ["SELECT 1 AS used FROM room_card_versions WHERE snapshot_hash = ? AND ended_at IS NULL AND expires_at > ? LIMIT 1", ["abc", 1]],
      ["SELECT room_id, snapshot_hash FROM room_card_versions WHERE ended_at IS NULL AND expires_at <= ? LIMIT 100", [1]],
      ["SELECT snapshot_hash FROM room_card_snapshots WHERE last_referenced_at <= ? ORDER BY last_referenced_at LIMIT 50", [1]],
      ["SELECT snapshot_hash, r2_key FROM room_card_snapshots WHERE snapshot_hash = ?", ["abc"]],
      ["SELECT r2_key FROM room_card_snapshots WHERE snapshot_hash = ?", ["abc"]],
      ["SELECT room_id FROM room_card_versions WHERE provider = ?1 AND source_role_id = ?2 AND ended_at IS NULL AND expires_at > ?3 LIMIT ?4", ["arkolink", "src-1", 1, 200]],
      ["SELECT allow_new FROM workshop_policies WHERE card_id = ? LIMIT 1", [1]],
      ["SELECT id, name, kinds, rating, version_no, approved_release_id, content_hash, moderation_state, owner_state FROM workshops WHERE id IN (?1, ?2)", ["w1", "w2"]],
      ["SELECT id, name, rating, moderation_state, owner_state, approved_release_id FROM workshops WHERE id IN (?1, ?2)", ["w1", "w2"]],
      ["SELECT state FROM hosting_versions WHERE card_id = ? AND provider = ? AND hosted_revision_id = ? ORDER BY created_at DESC LIMIT 1", [1, "arkolink", "rev-1"]],
      ["SELECT public_blocked FROM moderation_state WHERE provider = ? AND source_role_id = ? LIMIT 1", ["arkolink", "src-1"]],
      ["SELECT 1 AS hit FROM reviewer_card_deletions WHERE provider = ? AND source_role_id = ? AND state <> 'restored' LIMIT 1", ["arkolink", "src-1"]],
      ["SELECT 1 AS hit FROM permanent_card_removals WHERE provider = ? AND source_role_id = ? AND removed = 1 LIMIT 1", ["arkolink", "src-1"]],
    ] as const;

    const plans: string[] = [];
    for (const [sql, binds] of queries) {
      const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...binds).all<{ detail: string }>();
      const details = plan.results.map((r) => r.detail).join(" | ");
      plans.push(`${sql} => ${details}`);
      expect(details, sql).toMatch(/SEARCH .* USING (?:COVERING )?INDEX/);
      expect(details, sql).not.toMatch(/\bSCAN\b/);
    }
    console.info("[room-version EXPLAIN QUERY PLAN]\n" + plans.join("\n"));
  }, T);
});
