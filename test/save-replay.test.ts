/**
 * 離頁沒送完的存檔，下次打開時整包補（docs：D-20261223-34）。
 * 判斷與寫入是伺服器的事；頁面那一半在 web/test/save-replay.test.ts。
 */
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { BEACON_DETAILS, BEACON_EVENTS } from "../src/analytics";
import worker from "../src/index";
import { upstream } from "../src/upstream";
import { replayOwner, replaySaves, type ReplayItem } from "../src/save-replay";
import { checkedSave, putSave, removeSave, saveSnapshot, type SaveVersion } from "../src/saves";
import { bearer, envWithAssets, identities, resetDb } from "./helpers";

const MB = 1024 * 1024;
const sized = (n: number) => "x".repeat(n - 2);
const M = "m-1";
let n = 0;
const newRev = () => `rev-of-this-write-${++n}`;
const put = (key: string, value: unknown, rev = newRev()) => putSave(env.DB, M, "rev-2", key, value, Date.now(), rev).then(() => rev);
const now = () => saveSnapshot(env.DB, M, "rev-2");
const item = (key: string, value: unknown, accept: SaveVersion[], rev = newRev()): ReplayItem => ({ key, accept, value, rev });
const gone = (key: string, accept: SaveVersion[]): ReplayItem => ({ key, accept, remove: true });
const replay = (items: ReplayItem[], at = Date.now()) => replaySaves(env.DB, M, "rev-2", items, at);

beforeEach(async () => {
  await resetDb();
  identities({ "a-token": 10001 });
  await env.DB.prepare("INSERT INTO cards (id, source_role_id, author_num_id, registered_at, last_synced_at, provider, approved_hosted_role_id) VALUES (100090, 'src-1', 1, 1, 1, 'arkolink', 'rev-2')").run();
  for (const v of ["1", "2"]) {
    await env.DB.prepare("INSERT INTO hosting_versions (version_id, work_id, member_id, operation_id, source_role_id, provider, hosted_revision_id, card_id, state, created_at) VALUES (?1, 'w', 'm', ?1, 'src-1', 'arkolink', 'rev-' || ?1, 100090, 'approved', 1)").bind(v).run();
  }
});

describe("整包補送", () => {
  it("每一格都還是離開的那一頁認得的版本：全部寫成，帶回整份存檔", async () => {
    const a = await put("a", 1), mine = await put("b", 1);
    await put("other", "stays");
    const pack = [item("a", 2, [a]), item("b", 3, ["before-that-one-000", mine]), item("c", "new", [null])];
    const done = await replay(pack);
    expect(done).toMatchObject({ result: "stored", saves: { a: 2, b: 3, c: "new", other: "stays" } });
    for (const i of pack) expect(done.versions[i.key]).toBe("rev" in i && i.rev);
    expect(await now()).toEqual({ saves: done.saves, versions: done.versions });
  });

  it("有一格被別處改過：整包都不寫，別格也不動", async () => {
    const a = await put("a", 1), b = await put("b", 1);
    await put("b", "elsewhere");
    const before = await now();
    expect(await replay([item("a", 2, [a]), item("b", 2, [b]), gone("a2", [null])])).toEqual({ result: "outdated", ...before });
    expect(await now()).toEqual(before);
  });

  it("同一包送兩次都算成功，第二次什麼都不改；寫成之後別處又存過就不再寫", async () => {
    const a = await put("a", 1), b = await put("b", 1);
    const pack = [item("a", 2, [a]), gone("b", [b])];
    expect((await replay(pack)).result).toBe("stored");
    const after = await now();
    expect(after.saves).toEqual({ a: 2 });
    expect(await replay(pack)).toEqual({ result: "same", ...after });
    expect(await now()).toEqual(after);
    await put("a", "newer");
    expect((await replay(pack)).result).toBe("outdated");
    expect((await now()).saves).toEqual({ a: "newer" });
  });

  it("一般寫入先到了其中一格：補完其餘的", async () => {
    const a = await put("a", 1), b = await put("b", 1);
    const pack = [item("a", 2, [a]), item("b", 2, [b])];
    await put("a", 2, (pack[0] as { rev: string }).rev);
    expect(await replay(pack)).toMatchObject({ result: "stored", saves: { a: 2, b: 2 } });
  });

  it("額度算補完之後的樣子：同一包刪掉的騰得出空間；放不下就整包不寫", async () => {
    const big = await put("big", sized(MB - 100));
    expect(await replay([gone("big", [big]), item("next", sized(MB - 100), [null])])).toMatchObject({ result: "stored" });
    const before = await now();
    expect(Object.keys(before.saves)).toEqual(["next"]);
    expect(await replay([item("small", 1, [null]), item("more", sized(200), [null])])).toEqual({ result: "full", ...before });
    expect(await now()).toEqual(before);
  });

  it("格數也算補完之後的：第 11 格不行，換掉一格可以", async () => {
    const revs: string[] = [];
    for (let i = 0; i < 10; i++) revs.push(await put(`k${i}`, i));
    expect((await replay([item("k10", 1, [null])])).result).toBe("full");
    expect((await replay([item("k0", "changed", [revs[0]])])).result).toBe("stored");
    expect((await replay([gone("k1", [revs[1]]), item("k10", 1, [null])])).result).toBe("stored");
    expect(Object.keys((await now()).saves)).toHaveLength(10);
  });

  it("舊版留下的列比較新：補完以補的為準；刪的連舊版那一列一起刪", async () => {
    const later = Date.now() + 60_000;
    for (const key of ["a", "b"]) await env.DB.prepare("INSERT INTO card_saves (member_id, role_id, key, value, updated_at, rev) VALUES (?, 'rev-1', ?, '\"old\"', ?, ?)").bind(M, key, later, `old-row-version-${key}`).run();
    expect(await replay([item("a", "mine", ["old-row-version-a"]), gone("b", ["old-row-version-b"])])).toMatchObject({ result: "stored", saves: { a: "mine" } });
    expect((await now()).saves).toEqual({ a: "mine" });
  });

  it("附版本的寫入之後才補：那一格不是離開時的版本，不蓋", async () => {
    const a = await put("a", 1);
    const checked = newRev();
    expect((await checkedSave(env.DB, M, "rev-2", "a", { value: "confirmed", rev: checked }, [a], Date.now())).result).toBe("ok");
    expect((await replay([item("a", "late", [a])])).result).toBe("outdated");
    expect((await now()).saves).toEqual({ a: "confirmed" });
  });
});

describe("沒附條件的寫入帶著自己的版本", () => {
  it("同一筆又到就不動：版本不會變成別的，補送才認得", async () => {
    const rev = await put("a", 1);
    await put("a", 1, rev);
    expect((await now()).versions).toEqual({ a: rev });
    // 舊內容用同一個版本晚到，一樣不動
    expect((await replay([item("a", 2, [rev])])).result).toBe("stored");
  });

  it("滿了仍然說滿了，不會因為帶了版本就當成又到一次", async () => {
    await put("big", sized(MB));
    await expect(put("more", 1)).rejects.toMatchObject({ message: "saves_full" });
  });
});

describe("網站路徑", () => {
  const on = () => ({ ...envWithAssets(), CARD_SAVE_REPLAY: "on" });
  const call = async (method: string, path: string, body?: unknown, e: unknown = on()) => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(`https://hearthroom.club/v1/me/cards/rev-2/saves${path}`, {
      method, headers: { ...bearer("a-token"), ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body),
    }), e as never, ctx);
    await waitOnExecutionContext(ctx);
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };

  const me = async () => {
    await call("GET", "");
    return (await env.DB.prepare("SELECT member_id AS id FROM member_identities WHERE external_id = '10001'").first<{ id: string }>())!.id;
  };

  it("紀錄是別的帳號留下的：不寫，連格子空著也不寫", async () => {
    const items = [{ key: "a", accept: [null], value: 1, rev: "page-made-version-1" }];
    for (const owner of [await replayOwner("someone-else"), undefined, 5]) expect(await call("POST", "/replay", { owner, items })).toMatchObject({ status: 409, body: { error: "account_changed" } });
    expect((await call("GET", "")).body.saves).toEqual({});
  });

  it("開關關著：進頁的讀取跟以前一樣；打開才另外附上補送要用的版本，卡片看的 versions 照舊不附", async () => {
    await call("PUT", "/a", { value: 1, rev: "page-made-version-1" });
    expect((await call("GET", "", undefined, { ...envWithAssets(), CARD_SAVE_VERSIONS: "off" })).body).toEqual({ saves: { a: 1 } });
    const { body } = await call("GET", "", undefined, { ...on(), CARD_SAVE_VERSIONS: "off" });
    expect(body).toEqual({ saves: { a: 1 }, replay: { owner: expect.stringMatching(/^[0-9a-f]{16}$/), card: "card:100090", versions: { a: "page-made-version-1" } } });
  });

  it("只給測試帳號的檔位：測試帳號讀得到補送要用的版本，一般玩家跟關著一樣", async () => {
    const trial = { ...envWithAssets(), CARD_SAVE_REPLAY: "test", CARD_SAVE_VERSIONS: "off" };
    expect((await call("GET", "", undefined, trial)).body).toEqual({ saves: {} });
    upstream.fetchMe = async () => ({ accountNumId: 80001, accountClass: "test", testState: "active", testGeneration: 1 });
    expect((await call("GET", "", undefined, trial)).body.replay).toMatchObject({ card: "card:100090", versions: {} });
  });

  it("補成、不符、放不下：狀態碼與內容", async () => {
    await call("PUT", "/a", { value: 1, rev: "page-made-version-1" });
    const ok = await call("POST", "/replay", { owner: await replayOwner(await me()), items: [{ key: "a", accept: ["page-made-version-1"], value: 2, rev: "page-made-version-2" }] });
    expect(ok).toEqual({ status: 200, body: { result: "stored", saves: { a: 2 }, versions: { a: "page-made-version-2" } } });
    const no = await call("POST", "/replay", { owner: await replayOwner(await me()), items: [{ key: "a", accept: ["page-made-version-1"], value: 3, rev: "page-made-version-3" }] });
    expect(no).toEqual({ status: 200, body: { result: "outdated", saves: { a: 2 }, versions: { a: "page-made-version-2" } } });
  });

  it("開關關掉之後仍收得下：已經開著的頁面還會送", async () => {
    expect((await call("POST", "/replay", { owner: await replayOwner(await me()), items: [{ key: "a", accept: [null], value: 2, rev: "page-made-version-2" }] }, envWithAssets())).body.result).toBe("stored");
  });

  it("格式不對就不寫：沒有條件、同一格兩次、自己接自己、鍵名不合、太多格", async () => {
    const good = { key: "a", accept: [null], value: 1, rev: "page-made-version-1" };
    for (const items of [[], null, [{ ...good, accept: [] }], [{ ...good, accept: undefined }], [good, { ...good, rev: "page-made-version-2" }], [{ ...good, accept: ["page-made-version-1"] }],
      [{ ...good, key: "a:b" }], [{ ...good, rev: "short" }], [{ key: "a", accept: [null], rev: "page-made-version-1" }], [{ ...good, accept: Array(65).fill("page-made-version-0") }],
      Array.from({ length: 21 }, (_, i) => ({ ...good, key: `k${i}` }))]) {
      expect((await call("POST", "/replay", { owner: await replayOwner(await me()), items })).status, JSON.stringify(items)?.slice(0, 80)).toBe(400);
    }
    expect((await now()).saves).toEqual({});
  });

  it("補不成而丟掉的次數由頁面回報：名稱在收得下的清單裡", () => {
    expect([BEACON_EVENTS.has("card_save_replay"), BEACON_DETAILS.has("dropped")]).toEqual([true, true]);
  });

  it("別人的存檔碰不到", async () => {
    identities({ "a-token": 10001, "b-token": 10002 });
    await call("PUT", "/a", { value: 1, rev: "page-made-version-1" });
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request("https://hearthroom.club/v1/me/cards/rev-2/saves", { headers: bearer("b-token") }), on() as never, ctx);
    await waitOnExecutionContext(ctx);
    const theirs = (await res.json()) as Record<string, any>;
    expect(theirs.saves).toEqual({});
    expect(theirs.replay.owner).not.toBe((await call("GET", "")).body.replay.owner);
  });
});
