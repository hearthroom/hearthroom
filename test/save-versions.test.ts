/**
 * 存檔的版本與附條件的寫入（docs：CardSaveVersionCondition V0.3 §3、§4）。
 * 沒附條件的寫法由 saves.test.ts 守著，這裡只驗版本、條件，以及兩種寫法混用。
 */
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import { checkedSave, putSave, removeSave, saveSnapshot, type SaveVersion } from "../src/saves";
import { bearer, envWithAssets, identities, resetDb } from "./helpers";

const MB = 1024 * 1024;
const sized = (n: number) => "x".repeat(n - 2);
const M = "m-1", CARD = "card:100090";
let n = 0;
const newRev = () => `rev-of-this-write-${++n}`;
const set = async (key: string, value: unknown, want: SaveVersion | SaveVersion[], o: { rev?: string; now?: number; role?: string } = {}) =>
  checkedSave(env.DB, M, o.role ?? "rev-2", key, { value, rev: o.rev ?? newRev() }, [want].flat(), o.now ?? Date.now());
const remove = async (key: string, want: SaveVersion | SaveVersion[]) => checkedSave(env.DB, M, "rev-2", key, null, [want].flat(), Date.now());
const now = () => saveSnapshot(env.DB, M, "rev-2");
/** 換版期間還在跑的舊網站寫入的那一句：不認得 rev。 */
const oldSite = (key: string, value: unknown, at: number, role = CARD) =>
  env.DB.prepare(`INSERT INTO card_saves (member_id, role_id, key, value, updated_at) SELECT ?1, ?2, ?3, ?4, ?5 WHERE 1
    ON CONFLICT (member_id, role_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).bind(M, role, key, JSON.stringify(value), at).run();
const rowsOf = async () => (await env.DB.prepare("SELECT role_id, key, updated_at FROM card_saves ORDER BY role_id, key").all<{ role_id: string; key: string; updated_at: number }>()).results;

beforeEach(async () => {
  await resetDb();
  identities({ "a-token": 10001 });
  await env.DB.prepare("INSERT INTO cards (id, source_role_id, author_num_id, registered_at, last_synced_at, provider, approved_hosted_role_id) VALUES (100090, 'src-1', 1, 1, 1, 'arkolink', 'rev-2')").run();
  for (const [v, state] of [["1", "approved"], ["2", "approved"]]) {
    await env.DB.prepare("INSERT INTO hosting_versions (version_id, work_id, member_id, operation_id, source_role_id, provider, hosted_revision_id, card_id, state, created_at) VALUES (?1, 'w', 'm', ?1, 'src-1', 'arkolink', 'rev-' || ?1, 100090, ?2, 1)").bind(v, state).run();
  }
});

describe("版本", () => {
  it("任何寫入都換版本：舊網站同一毫秒連寫、寫相同內容也一樣", async () => {
    const seen = new Set<string>();
    for (const value of ["a", "b", "b"]) {
      await oldSite("s", value, 1000);
      const got = await now();
      expect(got.saves.s).toBe(value);
      expect(got.versions.s).toMatch(/^[0-9a-f]{24}$/);
      seen.add(got.versions.s);
    }
    expect(seen.size).toBe(3);
  });

  it("沒附條件的寫入：頁面帶來的版本就是新版本；沒帶的由網站產生，不會變回時間", async () => {
    await putSave(env.DB, M, "rev-2", "s", 1, 5000, "page-made-version-1");
    expect((await now()).versions).toEqual({ s: "page-made-version-1" });
    await putSave(env.DB, M, "rev-2", "s", 1, 5000, "page-made-version-2");
    expect((await now()).versions).toEqual({ s: "page-made-version-2" });
    await putSave(env.DB, M, "rev-2", "s", 2, 5000);
    const first = (await now()).versions.s;
    await putSave(env.DB, M, "rev-2", "s", 2, 5000);
    const second = (await now()).versions.s;
    for (const v of [first, second]) expect(v).not.toMatch(/^t\d+$/);
    expect(new Set(["page-made-version-2", first, second]).size).toBe(3);
  });

  it("上線前就有的列沒有 rev：版本是 t 加上時間，第一次附條件寫入就換掉", async () => {
    await oldSite("s", "before", 5000);
    await env.DB.prepare("UPDATE card_saves SET rev = NULL").run();
    expect((await now()).versions).toEqual({ s: "t5000" });
    expect((await set("s", "after", "t5000")).result).toBe("ok");
    expect((await set("s", "again", "t5000")).result).toBe("outdated");
    expect((await now()).saves).toEqual({ s: "after" });
  });
});

describe("附條件的寫入", () => {
  it("版本相同才寫；不同就不寫，並帶回整份最新存檔", async () => {
    const a = newRev(), b = newRev();
    expect(await set("s", 1, null, { rev: a })).toEqual({ result: "ok", saves: { s: 1 }, versions: { s: a } });
    expect((await set("s", 2, a, { rev: b })).result).toBe("ok");
    await putSave(env.DB, M, "rev-2", "other", "x", Date.now(), "version-of-other-key");
    expect(await set("s", 3, a)).toEqual({ result: "outdated", saves: { s: 2, other: "x" }, versions: { s: b, other: "version-of-other-key" } });
    expect((await set("s", 3, null)).result).toBe("outdated");
  });

  it("同一筆又到一次：已經寫成的算成功；中間有別的寫入就不再寫", async () => {
    const a = newRev();
    await set("s", "a", null, { rev: a });
    expect((await set("s", "a", null, { rev: a })).result).toBe("ok");
    await set("s", "b", a);
    expect((await set("s", "a", null, { rev: a })).result).toBe("outdated");
    expect((await now()).saves).toEqual({ s: "b" });
  });

  it("八筆同時以為那格是空的：只有一筆寫成", async () => {
    const got = await Promise.all(Array.from({ length: 8 }, (_, i) => set("s", i, null)));
    expect(got.map((r) => r.result).sort()).toEqual(["ok", ...Array(7).fill("outdated")]);
  });

  it("離頁的那一筆可以認兩版：前一筆先到、後到、或因為放不下沒寫成，留下的都是最後一筆", async () => {
    const start = async (free: number) => {
      await env.DB.prepare("DELETE FROM card_saves").run();
      await set("big", sized(MB - free), null);
      const v0 = newRev();
      await set("s", "v0", null, { rev: v0 });
      return v0;
    };
    for (const order of ["前一筆先到", "後一筆先到"]) for (const free of [20_000, 3000]) {
      const v0 = await start(free), a = newRev();
      const sendA = () => set("s", "A".repeat(5000), v0, { rev: a });
      const sendB = () => set("s", "B", [v0, a]);
      if (order === "前一筆先到") {
        expect((await sendA()).result).toBe(free < 5000 ? "full" : "ok");
        expect((await sendB()).result).toBe("ok");
      } else {
        expect((await sendB()).result).toBe("ok");
        expect((await sendA()).result).toBe("outdated");
      }
      expect((await now()).saves.s, `${order}，剩 ${free}`).toBe("B");
    }
    // 中間有別人寫過：兩版都不是，不蓋
    const v0 = await start(20_000);
    await oldSite("s", "別的視窗", Date.now());
    expect((await set("s", "B", [v0, newRev()])).result).toBe("outdated");
    expect((await now()).saves.s).toBe("別的視窗");
  });

  it("格數與總額度：滿了回 full 且不寫；改既有的格子不受格數限制", async () => {
    for (let i = 0; i < 10; i++) expect((await set(`k${i}`, i, null)).result).toBe("ok");
    const full = await set("k10", 1, null);
    expect(full.result).toBe("full");
    expect(Object.keys(full.saves)).toHaveLength(10);
    expect((await set("k0", "again", full.versions.k0)).result).toBe("ok");
    // 另外九格各是一位數字，共 9 位元組
    const v = (await now()).versions.k0;
    expect((await set("k0", sized(MB - 8), v)).result).toBe("full");
    expect((await set("k0", sized(MB - 9), v)).result).toBe("ok");
  });

  it("刪除：版本相同才刪，連舊版留下的列一起；已經不在算成功", async () => {
    await oldSite("s", "old", 1000, "rev-1");
    await oldSite("s", "older", 900, "src-1");
    await oldSite("s", "new", 2000);
    const v = (await now()).versions.s;
    expect(await remove("s", "t1000")).toMatchObject({ result: "outdated", saves: { s: "new" } });
    expect(await remove("s", v)).toEqual({ result: "ok", saves: {}, versions: {} });
    expect(await rowsOf()).toEqual([]);
    expect((await remove("s", v)).result).toBe("ok");
  });
});

describe("存檔落在卡本身，不落在某一版", () => {
  it("舊版留下的列比較新也接得上：以它為準，寫完的時間一定比它晚", async () => {
    await oldSite("s", "card", 1000);
    await oldSite("s", "舊版", 9000, "rev-1");
    const v = (await now()).versions.s;
    expect((await now()).saves.s).toBe("舊版");
    expect((await set("s", "next", v, { now: 2000 })).saves.s).toBe("next");
    expect(await rowsOf()).toEqual([{ role_id: CARD, key: "s", updated_at: 9001 }, { role_id: "rev-1", key: "s", updated_at: 9000 }]);
  });

  it("時間相同時，讀到的內容和拿來比對的是同一列", async () => {
    await oldSite("s", "card", 1000);
    await oldSite("s", "舊版", 1000, "rev-1");
    const got = await now();
    expect(got.saves.s).toBe("舊版");
    expect((await set("s", "next", got.versions.s)).result).toBe("ok");
  });

  // 頁面還開著舊版時：作者的新版過審、舊版被改判駁回、之後又退役
  it.each(["approved", "rejected", "superseded"])("被取代的託管版（%s）寫的也是卡的那一份", async (state) => {
    await env.DB.prepare("UPDATE hosting_versions SET state = ? WHERE version_id = '1'").bind(state).run();
    await putSave(env.DB, M, "rev-1", "s", "從舊版的頁面寫", 1000);
    expect((await set("t", 1, null, { role: "rev-1" })).result).toBe("ok");
    expect((await rowsOf()).map((r) => r.role_id)).toEqual([CARD, CARD]);
    expect((await now()).saves).toEqual({ s: "從舊版的頁面寫", t: 1 });
    await removeSave(env.DB, M, "rev-1", "s");
    expect((await now()).saves).toEqual({ t: 1 });
  });

  it("版本很多的卡：舊版的列照樣讀得到、比得對、刪得掉", async () => {
    await env.DB.batch(Array.from({ length: 120 }, (_, i) =>
      env.DB.prepare("INSERT INTO hosting_versions (version_id, work_id, member_id, operation_id, source_role_id, provider, hosted_revision_id, card_id, state, created_at) VALUES (?1, 'w', 'm', ?1, 'src-1', 'arkolink', 'many-' || ?1, 100090, 'approved', 1)").bind(`x${String(i).padStart(3, "0")}`)));
    await oldSite("s", "最後一版", 5000, "many-x119");
    const got = await now();
    expect(got.saves).toEqual({ s: "最後一版" });
    expect((await set("s", "next", got.versions.s)).result).toBe("ok");
    await removeSave(env.DB, M, "rev-2", "s");
    expect((await now()).saves).toEqual({});
  });
});

describe("網站路徑", () => {
  const base = "https://c.test/v1/me/cards/rev-2/saves";
  const call = async (method: string, path = "", body?: unknown, vars: Record<string, unknown> = {}) => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(base + path, {
      method, headers: { "Content-Type": "application/json", ...bearer("a-token") }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    }), { ...envWithAssets(), ...vars }, ctx);
    await waitOnExecutionContext(ctx);
    return { status: res.status, body: (await res.json()) as Record<string, unknown>, cache: res.headers.get("Cache-Control") };
  };
  const rev = "0123456789abcdef01234567";

  it("寫、被擋、刪：狀態碼與內容", async () => {
    expect(await call("POST", "/s/checked", { value: 1, rev, ifVersion: null })).toEqual({ status: 200, body: { ok: true, saves: { s: 1 }, versions: { s: rev } }, cache: "no-store" });
    expect(await call("POST", "/s/checked", { value: 2, rev: `${rev}x`, ifVersion: null })).toMatchObject({ status: 409, body: { error: "outdated", saves: { s: 1 }, versions: { s: rev } } });
    expect(await call("POST", "/s/checked", { value: sized(MB), rev: `${rev}y`, ifVersion: [null, rev] })).toMatchObject({ status: 200 });
    expect(await call("POST", "/t/checked", { value: 1, rev: `${rev}z`, ifVersion: null })).toMatchObject({ status: 400, body: { error: "saves_full", versions: { s: `${rev}y` } } });
    expect(await call("POST", "/s/checked", { remove: true, ifVersion: rev })).toMatchObject({ status: 409 });
    expect(await call("POST", "/s/checked", { remove: true, ifVersion: `${rev}y` })).toMatchObject({ status: 200, body: { ok: true, saves: {}, versions: {} } });
  });

  it("沒給條件、給 null、給錯格式要分得出來；都不會當成沒附條件而寫下去", async () => {
    const bad = async (body: unknown, error: string, key = "s") => expect(await call("POST", `/${key}/checked`, body)).toMatchObject({ status: 400, body: { error } });
    await bad({ value: 1, rev }, "version_required");
    for (const ifVersion of [1, "", "有空 白", [], [null, "a", "b"], [1], {}]) await bad({ value: 1, rev, ifVersion }, "version_invalid");
    // t 開頭加數字是沒有 rev 的舊列的版本，不能被頁面拿來當新版本；以自己為條件也沒有意義
    for (const r of [undefined, 5, "short", "t1766400000000"]) await bad({ value: 1, rev: r, ifVersion: null }, "version_invalid");
    await bad({ value: 1, rev, ifVersion: rev }, "version_invalid");
    await bad({ rev, ifVersion: null }, "value_required");
    await bad("不是 JSON", "value_required");
    await bad({ value: 1, rev, ifVersion: null }, "key_invalid", "a:b");
    await bad({ value: sized(MB + 1), rev, ifVersion: null }, "value_too_large");
    expect(await rowsOf()).toEqual([]);
  });

  it("沒附條件的寫入也收頁面產生的版本；格式錯誤就不寫", async () => {
    expect((await call("PUT", "/s", { value: 1, rev })).status).toBe(200);
    expect(await call("PUT", "/s", { value: 2, rev: "short" })).toMatchObject({ status: 400, body: { error: "version_invalid" } });
    expect((await call("GET", "?fresh=1")).body).toEqual({ saves: { s: 1 }, versions: { s: rev } });
  });

  it("開關打開才在進頁的讀取附上版本，沒有存檔也附；重讀主庫的一律附", async () => {
    expect((await call("GET", "", undefined, { CARD_SAVE_VERSIONS: "off" })).body).toEqual({ saves: {} });
    expect((await call("GET", "", undefined, { CARD_SAVE_VERSIONS: "on" })).body).toEqual({ saves: {}, versions: {} });
    await call("PUT", "/s", { value: 1, rev });
    expect((await call("GET", "", undefined, { CARD_SAVE_VERSIONS: "off" })).body).toEqual({ saves: { s: 1 } });
    expect((await call("GET", "", undefined, { CARD_SAVE_VERSIONS: "on" })).body).toEqual({ saves: { s: 1 }, versions: { s: rev } });
    expect((await call("GET", "?fresh=1")).body).toEqual({ saves: { s: 1 }, versions: { s: rev } });
  });

  it("重讀從主庫開始，平常進頁的讀取照舊用就近的複本", async () => {
    await call("GET"); // 第一次登入會另外建立成員
    const opened: string[] = [];
    const DB = new Proxy(env.DB, { get(target, prop) {
      if (prop === "withSession") return (c: string) => (opened.push(c), target.withSession(c));
      const v = Reflect.get(target, prop);
      return typeof v === "function" ? v.bind(target) : v;
    } });
    await call("GET", "", undefined, { DB });
    await call("GET", "?fresh=1", undefined, { DB });
    await call("POST", "/s/checked", { value: 1, rev, ifVersion: null }, { DB });
    expect(opened).toEqual(["first-unconstrained", "first-primary", "first-primary"]);
  });

  it("寫入次數的限制跟沒附條件的合計；刪除照舊不限", async () => {
    const seen: string[] = [];
    const CARD_SAVE_MEMBER_LIMIT = { limit: async ({ key }: { key: string }) => (seen.push(key), { success: false }) };
    expect(await call("POST", "/s/checked", { value: 1, rev, ifVersion: null }, { CARD_SAVE_MEMBER_LIMIT })).toMatchObject({ status: 429, body: { error: "rate_limited" } });
    expect(await call("PUT", "/s", { value: 1 }, { CARD_SAVE_MEMBER_LIMIT })).toMatchObject({ status: 429 });
    expect(new Set(seen).size).toBe(1);
    expect((await call("POST", "/s/checked", { remove: true, ifVersion: null }, { CARD_SAVE_MEMBER_LIMIT })).status).toBe(200);
  });
});
