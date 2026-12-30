/**
 * 沙箱卡的存檔：每個成員每張卡自己一份；key 規則、單值上限、key 數上限；讀回整包。
 */
import { createExecutionContext, SELF, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import { listSaves, putSave, removeSave, sandboxSources } from "../src/saves";
import { bearer, envWithAssets, identities, resetDb } from "./helpers";

beforeEach(async () => {
  await resetDb();
  identities({ "a-token": 10001, "b-token": 20002 });
});

const base = "https://c.test/v1/me/cards/role-1/saves";
const list = async (token = "a-token") => {
  const res = await SELF.fetch(base, { headers: bearer(token) });
  return { status: res.status, body: (await res.json()) as { saves: Record<string, unknown> } };
};
const put = async (key: string, value: unknown, token = "a-token") =>
  SELF.fetch(`${base}/${encodeURIComponent(key)}`, { method: "PUT", headers: { "Content-Type": "application/json", ...bearer(token) }, body: JSON.stringify({ value }) });
const del = async (key: string, token = "a-token") => SELF.fetch(`${base}/${encodeURIComponent(key)}`, { method: "DELETE", headers: bearer(token) });

const MB = 1024 * 1024;
// JSON.stringify 後恰好 n bytes 的字串值
const sized = (n: number) => "x".repeat(n - 2);
const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;

describe("/v1/me/cards/:roleId/saves", () => {
  it("沒帶 token → 401；空的卡回空包", async () => {
    expect((await SELF.fetch(base)).status).toBe(401);
    const got = await list();
    expect(got.status).toBe(200);
    expect(got.body).toEqual({ saves: {}, versions: {} });
  });

  it("寫、覆寫、刪；讀回整包；別人看不到、別張卡看不到", async () => {
    expect((await put("hp", { cur: 3, max: 5 })).status).toBe(200);
    expect((await put("scene", "forest")).status).toBe(200);
    expect((await put("hp", { cur: 4, max: 5 })).status).toBe(200);
    expect((await list()).body.saves).toEqual({ hp: { cur: 4, max: 5 }, scene: "forest" });
    expect((await list("b-token")).body.saves).toEqual({});
    const other = await SELF.fetch("https://c.test/v1/me/cards/role-2/saves", { headers: bearer("a-token") });
    expect(((await other.json()) as { saves: Record<string, unknown> }).saves).toEqual({});
    expect((await del("scene")).status).toBe(200);
    expect((await list()).body.saves).toEqual({ hp: { cur: 4, max: 5 } });
    const rows = await env.DB.prepare("SELECT COUNT(*) AS n FROM card_saves").first<{ n: number }>();
    expect(rows?.n).toBe(1);
  });

  it("key 含冒號或太長 → key_invalid；沒有 value → value_required；null 可以存", async () => {
    const bad = await put("hp:cur", 1);
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toBe("key_invalid");
    expect((await put("k".repeat(65), 1)).status).toBe(400);
    const missing = await SELF.fetch(`${base}/hp`, { method: "PUT", headers: { "Content-Type": "application/json", ...bearer("a-token") }, body: "{}" });
    expect(((await missing.json()) as { error: string }).error).toBe("value_required");
    expect((await put("cleared", null)).status).toBe(200);
    expect((await list()).body.saves).toEqual({ cleared: null });
  });

  it("單值超過 1 MB → value_too_large；第 11 個 key → saves_full，覆寫既有的不算", async () => {
    const big = await put("big", sized(MB + 1));
    expect(big.status).toBe(400);
    expect(((await big.json()) as { error: string }).error).toBe("value_too_large");
    for (let i = 0; i < 10; i++) expect((await put(`k${i}`, i)).status).toBe(200);
    const full = await put("k10", 10);
    expect(full.status).toBe(400);
    expect(((await full.json()) as { error: string }).error).toBe("saves_full");
    expect((await put("k0", "again")).status).toBe(200);
    expect((await list()).body.saves.k0).toBe("again");
  });

  it("一張卡的每一版共用同一份存檔：舊版留下的接得上、寫進卡本身、刪掉每一版的同一個 key", async () => {
    const now = Date.now();
    await env.DB.prepare("INSERT INTO cards (id, source_role_id, author_num_id, registered_at, last_synced_at, provider, approved_hosted_role_id) VALUES (100077, 'src-1', 1, ?, ?, 'arkolink', 'rev-2')").bind(now, now).run();
    for (const [v, rev] of [["v1", "rev-1"], ["v2", "rev-2"]]) {
      await env.DB.prepare("INSERT INTO hosting_versions (version_id, work_id, member_id, operation_id, source_role_id, provider, hosted_revision_id, card_id, state, created_at) VALUES (?, 'w', 'm', ?, 'src-1', 'arkolink', ?, 100077, 'approved', ?)").bind(v, v, rev, now).run();
    }
    const member = (await env.DB.prepare("SELECT DISTINCT member_id FROM card_saves").first<{ member_id: string }>())?.member_id;
    expect(member).toBeUndefined();
    // a save written while the card was at its first version (the old per-roleId row)
    const at = (rid: string) => `https://c.test/v1/me/cards/${rid}/saves`;
    await SELF.fetch(`${at("rev-1")}/prefs`, { method: "PUT", headers: { "Content-Type": "application/json", ...bearer("a-token") }, body: JSON.stringify({ value: { seenVer: "1.0" } }) });
    await env.DB.prepare("UPDATE card_saves SET role_id = 'rev-1'").run();
    // the card is approved again: the player now opens rev-2 and still finds it
    const read = async (rid: string) => ((await (await SELF.fetch(at(rid), { headers: bearer("a-token") })).json()) as { saves: Record<string, unknown> }).saves;
    expect(await read("rev-2")).toEqual({ prefs: { seenVer: "1.0" } });
    // writing goes to the card, and the newer value wins over the old version's row
    await SELF.fetch(`${at("rev-2")}/prefs`, { method: "PUT", headers: { "Content-Type": "application/json", ...bearer("a-token") }, body: JSON.stringify({ value: { seenVer: "1.1" } }) });
    expect(await read("rev-2")).toEqual({ prefs: { seenVer: "1.1" } });
    expect(await read("src-1")).toEqual({ prefs: { seenVer: "1.1" } });
    const keys = await env.DB.prepare("SELECT role_id FROM card_saves ORDER BY role_id").all<{ role_id: string }>();
    expect(keys.results.map((r) => r.role_id)).toEqual(["card:100077", "rev-1"]);
    // deleting removes the key from every version, so the old row does not come back
    await SELF.fetch(`${at("rev-2")}/prefs`, { method: "DELETE", headers: bearer("a-token") });
    expect(await read("rev-1")).toEqual({});
  });

  it("每張卡總額度 1 MB：單一 key 可以用滿；加總超過 → saves_full 且不寫入；覆寫只算差額；刪掉就騰出空間", async () => {
    identities({ "q-token": 40001 });
    expect((await put("all", sized(MB), "q-token")).status).toBe(200);
    expect((await list("q-token")).body.saves.all).toHaveLength(MB - 2);
    const over = await put("one", 1, "q-token");
    expect(over.status).toBe(400);
    expect(await errorOf(over)).toBe("saves_full");
    expect(Object.keys((await list("q-token")).body.saves)).toEqual(["all"]);
    // 覆寫 all：舊值不算
    expect((await put("all", sized(600 * 1024), "q-token")).status).toBe(200);
    expect((await put("b", sized(424 * 1024), "q-token")).status).toBe(200);
    expect(await errorOf(await put("c", 1, "q-token"))).toBe("saves_full");
    expect((await put("b", sized(400 * 1024), "q-token")).status).toBe(200);
    expect((await put("c", sized(24 * 1024), "q-token")).status).toBe(200);
    expect((await del("all", "q-token")).status).toBe(200);
    expect((await put("d", sized(600 * 1024), "q-token")).status).toBe(200);
  });

  it("總額度只算每個 key 最新那一列：舊版留下、被蓋過的列不重複計", async () => {
    const now = Date.now();
    await env.DB.prepare("INSERT INTO cards (id, source_role_id, author_num_id, registered_at, last_synced_at, provider, approved_hosted_role_id) VALUES (100078, 'src-q', 1, ?, ?, 'arkolink', 'rev-q2')").bind(now, now).run();
    for (const [v, rev] of [["vq1", "rev-q1"], ["vq2", "rev-q2"]]) {
      await env.DB.prepare("INSERT INTO hosting_versions (version_id, work_id, member_id, operation_id, source_role_id, provider, hosted_revision_id, card_id, state, created_at) VALUES (?, 'w', 'm', ?, 'src-q', 'arkolink', ?, 100078, 'approved', ?)").bind(v, v, rev, now).run();
    }
    const at = (rid: string, key: string) => `https://c.test/v1/me/cards/${rid}/saves/${key}`;
    const putAt = (rid: string, key: string, value: unknown) =>
      SELF.fetch(at(rid, key), { method: "PUT", headers: { "Content-Type": "application/json", ...bearer("a-token") }, body: JSON.stringify({ value }) });
    // 舊版時代寫的兩個 key，各 400 KB，搬回舊版 roleId 底下
    expect((await putAt("rev-q1", "a", sized(400 * 1024))).status).toBe(200);
    expect((await putAt("rev-q1", "b", sized(400 * 1024))).status).toBe(200);
    await env.DB.prepare("UPDATE card_saves SET role_id = 'rev-q1', updated_at = updated_at - 1000").run();
    // 新版覆寫 a：舊版那列 a 被蓋過、不算；現在是 a 400 KB + b 400 KB
    expect((await putAt("rev-q2", "a", sized(400 * 1024))).status).toBe(200);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM card_saves").first<{ n: number }>())?.n).toBe(3);
    // 還剩 224 KB：放得下 224 KB，再多 1 byte 不行
    expect(await errorOf(await putAt("rev-q2", "c", sized(224 * 1024 + 1)))).toBe("saves_full");
    expect((await putAt("rev-q2", "c", sized(224 * 1024))).status).toBe(200);
  });

  it("查卡片那一句失敗時整個拒絕：不把存檔讀成空的，也不寫到別的位置", async () => {
    const now = Date.now();
    await env.DB.prepare("INSERT INTO cards (id, source_role_id, author_num_id, registered_at, last_synced_at, provider, approved_hosted_role_id) VALUES (100079, 'src-f', 1, ?, ?, 'arkolink', 'rev-f')").bind(now, now).run();
    await putSave(env.DB, "m-f", "rev-f", "slot", { turn: 23 }, now);
    // 只有「roleId 對回卡」那一句失敗，其他查詢都正常
    const db = new Proxy(env.DB, {
      get(target, prop) {
        const v = Reflect.get(target, prop);
        if (prop !== "prepare") return typeof v === "function" ? v.bind(target) : v;
        return (sql: string) => {
          if (sql.includes("c.approved_hosted_role_id FROM")) throw new Error("D1_ERROR: storage operation exceeded timeout");
          return target.prepare(sql);
        };
      },
    });
    await expect(listSaves(db, "m-f", "rev-f")).rejects.toThrow("D1_ERROR");
    await expect(putSave(db, "m-f", "rev-f", "slot", { turn: 4 }, now + 1)).rejects.toThrow("D1_ERROR");
    await expect(removeSave(db, "m-f", "rev-f", "slot")).rejects.toThrow("D1_ERROR");
    await expect(sandboxSources(db, "m-f", "arkolink", "rev-f")).rejects.toThrow("D1_ERROR");
    const rows = await env.DB.prepare("SELECT role_id FROM card_saves WHERE member_id = 'm-f'").all<{ role_id: string }>();
    expect(rows.results).toEqual([{ role_id: "card:100079" }]);
    expect(await listSaves(env.DB, "m-f", "rev-f")).toEqual({ slot: { turn: 23 } });
  });

  it("兩台裝置同時寫不同 key、合計超過 1 MB：兩邊都先讀完才寫，仍只有一個成功", async () => {
    // 把兩次寫入都擋在 INSERT 前，等兩邊的讀取都做完才一起放行：讀和寫分兩句的話，兩邊都會看到「還有空間」
    let arrived = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const db = new Proxy(env.DB, {
      get(target, prop) {
        if (prop !== "prepare") {
          const v = Reflect.get(target, prop);
          return typeof v === "function" ? v.bind(target) : v;
        }
        return (sql: string) => {
          const stmt = target.prepare(sql);
          if (!/^\s*INSERT INTO card_saves/.test(sql)) return stmt;
          return {
            bind: (...args: unknown[]) => {
              const bound = stmt.bind(...args);
              return { run: async () => { if (++arrived === 2) release(); await gate; return bound.run(); } };
            },
          };
        };
      },
    }) as D1Database;
    const results = await Promise.allSettled([
      putSave(db, "m-race", "role-race", "a", sized(700 * 1024), 1),
      putSave(db, "m-race", "role-race", "b", sized(700 * 1024), 2),
    ]);
    expect(arrived).toBe(2);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const failed = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(failed.reason).toMatchObject({ status: 400, message: "saves_full" });
    const total = await env.DB.prepare("SELECT SUM(octet_length(value)) AS b FROM card_saves WHERE member_id = 'm-race'").first<{ b: number }>();
    expect(total?.b).toBeLessThanOrEqual(MB);
  });

  it("請求本體超過 1 MB 加信封 → value_too_large，不讀進記憶體", async () => {
    const res = await SELF.fetch(`${base}/huge`, { method: "PUT", headers: { "Content-Type": "application/json", ...bearer("a-token") }, body: JSON.stringify({ value: sized(MB + 8 * 1024) }) });
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe("value_too_large");
  });

  it("寫入限流每分鐘 60 次：第 60 次成功、第 61 次 429 rate_limited 且不寫入；其他成員不受影響", async () => {
    identities({ "rl-a": 30001, "rl-b": 30002, "rl-a2": 30003, "rl-a3": 30004 });
    // 本機限流器照整分鐘換桶，跨過整分鐘計數就歸零、第 61 次會放行（2026-12-22 CI 在 07:26:00 紅過）。
    // 限流器跑在另一個 Durable Object，假時鐘管不到；跨了就換一個沒用過的成員重跑。
    const minute = () => Math.floor(Date.now() / 60_000);
    let member = "", straddled = true, statuses: number[] = [], blocked!: Response;
    for (const token of ["rl-a", "rl-a2", "rl-a3"]) {
      const started = minute();
      member = token;
      statuses = [];
      for (let i = 1; i <= 60; i++) statuses.push((await put("slot", i, token)).status);
      blocked = await put("slot", 61, token);
      straddled = minute() !== started;
      if (!straddled) break;
    }
    expect(straddled, "三次都跨過整分鐘").toBe(false);
    expect(statuses).toEqual(Array(60).fill(200));
    expect(blocked.status).toBe(429);
    expect(((await blocked.json()) as { error: string }).error).toBe("rate_limited");
    expect((await list(member)).body.saves).toEqual({ slot: 60 });
    expect((await put("slot", 1, "rl-b")).status).toBe(200);
    expect((await list("rl-b")).body.saves).toEqual({ slot: 1 });
  });

  it("限流綁定異常時不擋正常存檔，限流拒絕時直接回 429 不寫庫", async () => {
    identities({ "rl-c": 30003 });
    const call = async (limiter: { limit: (opts: { key: string }) => Promise<{ success: boolean }> }, value: unknown) => {
      const ctx = createExecutionContext();
      const res = await worker.fetch(
        new Request(`${base}/slot`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", ...bearer("rl-c") },
          body: JSON.stringify({ value }),
        }),
        { ...envWithAssets(), CARD_SAVE_MEMBER_LIMIT: limiter },
        ctx,
      );
      await waitOnExecutionContext(ctx);
      return res;
    };
    const seenKeys: string[] = [];
    const denied = await call({ limit: async ({ key }) => (seenKeys.push(key), { success: false }) }, "blocked");
    expect(denied.status).toBe(429);
    expect(((await denied.json()) as { error: string }).error).toBe("rate_limited");
    expect(seenKeys).toHaveLength(1);
    expect((await list("rl-c")).body.saves).toEqual({});

    const failOpen = await call({ limit: async () => { throw new Error("limiter unavailable"); } }, "ok");
    expect(failOpen.status).toBe(200);
    expect((await list("rl-c")).body.saves).toEqual({ slot: "ok" });
  });

  // 2026-12-19 D1 主庫停擺時存檔寫入掉到 500 internal error，宿主與組件分不出能不能重試。
  it("D1 過載時寫入回 503 temporarily_unavailable 並帶 Retry-After；不是 D1 的錯維持 500", async () => {
    identities({ "d1-c": 40004 });
    const failing = (message: string) => ({
      prepare(sql: string) {
        if (sql.includes("INSERT INTO card_saves")) throw new Error(message);
        return env.DB.prepare(sql);
      },
      batch: env.DB.batch.bind(env.DB),
    });
    const call = async (db: unknown) => {
      const ctx = createExecutionContext();
      const res = await worker.fetch(
        new Request(`${base}/slot`, { method: "PUT", headers: { "Content-Type": "application/json", ...bearer("d1-c") }, body: JSON.stringify({ value: 1 }) }),
        { ...envWithAssets(), DB: db as D1Database },
        ctx,
      );
      await waitOnExecutionContext(ctx);
      return res;
    };
    const overloaded = await call(failing("D1_ERROR: D1 DB is overloaded. Requests queued for too long. (7429)"));
    expect(overloaded.status).toBe(503);
    expect(await overloaded.json()).toEqual({ error: "temporarily_unavailable" });
    expect(overloaded.headers.get("Retry-After")).toBe("2");
    expect(overloaded.headers.get("Cache-Control")).toContain("no-store");

    const broken = await call(failing("unexpected failure"));
    expect(broken.status).toBe(500);
    expect(await broken.json()).toEqual({ error: "internal error" });

    // 寫入逾時、或沒說是排隊被拒的 7429：可能已經落庫，不標成可重試
    expect((await call(failing("D1_ERROR: query timed out"))).status).toBe(500);
    expect((await call(failing("D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window."))).status).toBe(500);
  });

  it("D1 讀取逾時或過載時讀存檔回 503 temporarily_unavailable", async () => {
    identities({ "d1-r": 40005 });
    for (const message of ["D1_ERROR: D1 DB is overloaded (7429)", "D1_ERROR: query timed out"]) {
      const db = {
        prepare(sql: string) {
          if (sql.includes("FROM card_saves")) throw new Error(message);
          return env.DB.prepare(sql);
        },
        batch: env.DB.batch.bind(env.DB),
      };
      const ctx = createExecutionContext();
      const res = await worker.fetch(new Request(base, { headers: bearer("d1-r") }), { ...envWithAssets(), DB: db as unknown as D1Database }, ctx);
      await waitOnExecutionContext(ctx);
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "temporarily_unavailable" });
      expect(res.headers.get("Retry-After")).toBe("2");
    }
  });
});

describe("/v1/me/cards/:roleId/sandbox-sources", () => {
  const record = (roleId: string, token = "a-token") => SELF.fetch("https://c.test/v1/me/conversations", {
    method: "PUT", headers: { "Content-Type": "application/json", ...bearer(token) }, body: JSON.stringify({ roleId, conversationId: `conv-${roleId}` }),
  });
  const sources = async (roleId: string, token = "a-token") => {
    const res = await SELF.fetch(`https://c.test/v1/me/cards/${roleId}/sandbox-sources`, { headers: bearer(token) });
    return { status: res.status, body: (await res.json()) as { roleIds: string[] } };
  };

  it("只回這位玩家玩過的、這張卡的版本，最近玩的在前；別張卡、別人的紀錄不出現", async () => {
    expect((await SELF.fetch("https://c.test/v1/me/cards/rev-2/sandbox-sources")).status).toBe(401);
    const now = Date.now();
    await env.DB.prepare("INSERT INTO cards (id, source_role_id, author_num_id, registered_at, last_synced_at, provider, approved_hosted_role_id) VALUES (100077, 'src-1', 1, ?, ?, 'arkolink', 'rev-3')").bind(now, now).run();
    await env.DB.prepare("INSERT INTO cards (id, source_role_id, author_num_id, registered_at, last_synced_at, provider, approved_hosted_role_id) VALUES (100078, 'src-9', 1, ?, ?, 'arkolink', 'other-1')").bind(now, now).run();
    for (const [v, rev, card, state] of [["v1", "rev-1", 100077, "superseded"], ["v2", "rev-2", 100077, "superseded"], ["v3", "rev-3", 100077, "approved"], ["o1", "other-1", 100078, "approved"]] as const) {
      await env.DB.prepare("INSERT INTO hosting_versions (version_id, work_id, member_id, operation_id, source_role_id, provider, hosted_revision_id, card_id, state, created_at) VALUES (?, 'w', 'm', ?, 'src', 'arkolink', ?, ?, ?, ?)").bind(v, v, rev, card, state, now).run();
    }
    for (const rid of ["rev-1", "other-1", "src-1", "rev-2"]) {
      expect((await record(rid)).status).toBe(200);
      await env.DB.prepare("UPDATE member_conversations SET updated_at = ? WHERE role_id = ?").bind(now + ["rev-1", "other-1", "src-1", "rev-2"].indexOf(rid), rid).run();
    }
    expect((await record("rev-1", "b-token")).status).toBe(200);
    const got = await sources("rev-3");
    expect(got.status).toBe(200);
    expect(got.body.roleIds).toEqual(["rev-2", "src-1", "rev-1"]);
    expect((await sources("rev-3", "b-token")).body.roleIds).toEqual(["rev-1"]);
    expect((await sources("other-1")).body.roleIds).toEqual(["other-1"]);
  });

  it("還沒登記的草稿：只有它自己", async () => {
    expect((await record("draft-1")).status).toBe(200);
    expect((await sources("draft-1")).body.roleIds).toEqual(["draft-1"]);
    expect((await sources("draft-2")).body.roleIds).toEqual([]);
  });
});
