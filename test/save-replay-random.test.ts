/**
 * 離頁補送的亂數測試：真的頁面程式（web/src/lib/save-replay.ts）接真的資料庫，只有網路是假的。
 * 一張卡兩格，兩個分頁輪流存；請求會遺失、晚到、離頁後才到；中間別台也會存（沒附版本與附版本的都有）。
 * 不變的事：不蓋掉別台的進度；不會只補一半；沒有別人寫過，重開看到的就是離開時的。故意改壞的五種都要抓得到。
 */
import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { createSaveReplay, type Locks, type ReplayItem as PageItem } from "../web/src/lib/save-replay";
import { replayBase, replaySaves } from "../src/save-replay";
import { checkedSave, putSave, removeSave, saveSnapshot } from "../src/saves";
import { resetDb } from "./helpers";

type Break = "" | "blind" | "each" | "last" | "early" | "dup";
const KEYS = ["a", "b"], ROLE = "role-1";
const random = (s: number) => () => { s |= 0; s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

beforeEach(resetDb);

async function round(seed: number, broken: Break, stat: Record<string, number>): Promise<string | null> {
  const r = random(seed), rnd = (n: number) => Math.floor(r() * n), M = `m-${broken}-${seed}`, log: string[] = [];
  const now = () => saveSnapshot(env.DB, M, ROLE);
  const theirs = new Set<string>();
  let clock = 1_000, id = 0, wrong: string | null = null;
  const fail = (why: string) => { wrong ??= `${seed}：${why}｜${log.join(" ")}`; };

  const disk = new Map<string, string>();
  const storage = { get length() { return disk.size; }, key: (i: number) => [...disk.keys()][i] ?? null, getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => void disk.set(k, v), removeItem: (k: string) => void disk.delete(k) };
  const held = new Set<string>();
  const tab = () => {
    const mine: string[] = [];
    const request = (async (name: string, a: any, b?: any) => {
      if (held.has(name)) { if (a.ifAvailable) return b(null); throw new DOMException("aborted", "AbortError"); } // 那一頁還開著：等到時間到
      held.add(name); mine.push(name);
      const out = (b ?? a)({});
      if (b) try { return await out; } finally { held.delete(name); }
      return out;
    }) as unknown as Locks["request"];
    const sends: { items: PageItem[]; keepalive: boolean }[] = [];
    const pack = async (items: PageItem[]) => {
      const before = await now();
      if (broken === "blind") items = items.map((i) => ({ ...i, accept: [...i.accept, before.versions[i.key] ?? null] }));
      if (broken === "last") items = items.map((i) => ({ ...i, accept: i.accept.slice(-1) }));
      const parts = broken === "each" ? items.map((i) => [i]) : [items];
      let done!: Awaited<ReturnType<typeof replaySaves>>;
      for (const part of parts) done = await replaySaves(env.DB, M, ROLE, part, ++clock);
      const after = await now();
      const target = (i: PageItem) => ("rev" in i ? i.rev : null), at = (s: typeof after, i: PageItem) => s.versions[i.key] ?? null;
      const landed = items.filter((i) => at(after, i) === target(i)), changed = items.filter((i) => at(after, i) !== at(before, i));
      for (const i of changed) if (theirs.has(at(before, i) ?? "")) fail(`蓋掉別台的進度 ${i.key}`);
      if (changed.length && landed.length < items.length) fail("只補了一半");
      stat[done.result] = (stat[done.result] ?? 0) + 1;
      return done;
    };
    // 沒有答覆的失敗晚一點才算數：有時來得及，有時頁面先走了
    const page = createSaveReplay({ storage, locks: { request }, later: (work) => { if (rnd(2)) work(); }, send: async (_role, { items }, how) => { const keepalive = "keepalive" in how; sends.push({ items, keepalive }); if (keepalive) throw new Error("left"); return pack(items); }, reread: () => now() });
    const open = async () => { const s = await now(); return page.opened(ROLE, { saves: s.saves, versions: null, replay: await replayBase(M, ROLE, s.versions) }); };
    return { page, open, sends, pack, close: () => { for (const name of mine) held.delete(name); } };
  };
  type Tab = ReturnType<typeof tab>;
  type Flight = { key: string; value: unknown; gone: boolean; write: NonNullable<ReturnType<Tab["page"]["write"]>> };
  // 瀏覽器或中間的線路偶爾會把同一個請求送到兩次
  const arrive = async (f: Flight) => { await land(f); if (!rnd(4)) { await land(f); log.push(`又到${f.key}${f.value}`); } };
  const land = async (f: Flight) => {
    if (f.gone) await removeSave(env.DB, M, ROLE, f.key);
    else if (broken === "dup") await env.DB.prepare("INSERT INTO card_saves (member_id, role_id, key, value, updated_at, rev) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT (member_id, role_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, rev = excluded.rev").bind(M, ROLE, f.key, JSON.stringify(f.value), ++clock, f.write.rev).run();
    else await putSave(env.DB, M, ROLE, f.key, f.value, ++clock, f.write.rev);
  };
  const elsewhere = async () => {
    const key = KEYS[rnd(2)], rev = `elsewhere-version-${seed}-${++id}`;
    if (rnd(2)) await putSave(env.DB, M, ROLE, key, `乙${id}`, ++clock, rev);
    else await checkedSave(env.DB, M, ROLE, key, { value: `乙${id}`, rev }, [(await now()).versions[key] ?? null], ++clock);
    theirs.add(rev); log.push(`乙存${key}`);
  };

  for (const key of KEYS) if (rnd(3)) await putSave(env.DB, M, ROLE, key, "舊", ++clock);
  const A = tab();
  const seen = { ...(await A.open()).saves } as Record<string, unknown>;
  const flying: Flight[] = [], loose = new Set<string>();
  for (let n = 1 + rnd(4); n > 0; n--) {
    const key = KEYS[rnd(2)], gone = !rnd(5), value = `甲${++id}`;
    const write = A.page.write(ROLE, key, gone ? { remove: true } : { value })!;
    flying.push({ key, value, gone, write }); log.push(`甲${gone ? "刪" : "存"}${key}${id}`);
    if (gone) delete seen[key]; else seen[key] = value;
    while (flying.length && rnd(2)) {
      const at = rnd(flying.length), [f] = flying.splice(at, 1);
      // 同一格亂序到、或告訴卡片失敗：頁面顯示的本來就不一定留得住，不在這份的範圍
      if (flying.some((o, i) => i < at && o.key === f.key)) loose.add(f.key);
      if (rnd(6)) { await arrive(f); f.write.done(); log.push(`到${f.key}${f.value}`); }
      else { if (rnd(2)) await arrive(f); f.write.done(new TypeError("Failed to fetch")); loose.add(f.key); log.push(`失敗${f.key}${f.value}`); }
    }
    if (!rnd(6)) await elsewhere();
  }
  // 另一個分頁在甲還開著時打開：不能碰甲的紀錄
  if (!rnd(4)) { const D = tab(), had = disk.size; await D.open(); if (disk.size !== had) fail("動了還開著的那一頁的紀錄"); D.close(); }
  log.push("離頁");
  A.page.leave();
  if (broken === "early") disk.clear();
  const late: Flight[] = [];
  for (const f of flying) if (!rnd(3)) { if (rnd(3)) { await arrive(f); log.push(`離頁後到${f.key}${f.value}`); } else late.push(f); }
  for (const { items } of A.sends) if (rnd(2) && broken !== "early") { await A.pack(items); log.push("離頁整包到"); for (const f of late.splice(0)) { await arrive(f); log.push(`更晚到${f.key}${f.value}`); } }
  if (!rnd(4)) await elsewhere();
  A.close();
  const C = tab(), again = await C.open();
  log.push("重開");
  if (disk.size) fail("補完還留著紀錄");
  if (JSON.stringify(again.saves) !== JSON.stringify((await now()).saves)) fail("交給卡片的不是網站上的那一份");
  if (!theirs.size) for (const key of KEYS) if (!loose.has(key) && again.saves[key] !== seen[key]) fail(`重開後 ${key} 是 ${again.saves[key]}，離開時是 ${seen[key]}`);
  return wrong;
}

/**
 * 同一個瀏覽器一頁接一頁地玩，沒有別台：補送有時送不到，玩家就從手上的進度繼續。
 * 重開時每一格都要是「最後往下存的那一頁」看過或寫過的值，不能插進更早那一頁的；補送送得到時，就是它離開時的樣子。
 */
async function chain(seed: number, stat: Record<string, number>, together = false): Promise<string | null> {
  const r = random(seed), rnd = (n: number) => Math.floor(r() * n), M = `chain-${seed}`, log: string[] = [], disk = new Map<string, string>(), held = new Set<string>();
  const now = () => saveSnapshot(env.DB, M, ROLE);
  const storage = { get length() { return disk.size; }, key: (i: number) => [...disk.keys()][i] ?? null, getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => void disk.set(k, v), removeItem: (k: string) => void disk.delete(k) };
  let clock = 1_000, id = 0, at = Date.now() - 86_400_000;
  const realNow = Date.now;
  Date.now = () => ++at;
  const page = async (down: boolean) => {
    const mine: string[] = [];
    const request = (async (name: string, a: any, b?: any) => {
      if (held.has(name)) { if (a.ifAvailable) return b(null); throw new DOMException("aborted", "AbortError"); }
      held.add(name); mine.push(name);
      const out = (b ?? a)({});
      if (b) try { return await out; } finally { held.delete(name); }
      return out;
    }) as unknown as Locks["request"];
    const p = createSaveReplay({ storage, locks: { request }, later: (work) => work(), reread: () => now(), send: async (_role, { items }, how) => {
      if (down || "keepalive" in how) { stat.down = (stat.down ?? 0) + 1; throw new Error("offline"); }
      const done = await replaySaves(env.DB, M, ROLE, items, ++clock);
      stat[done.result] = (stat[done.result] ?? 0) + 1;
      return done;
    } });
    const s = await now(), read = await p.opened(ROLE, { saves: s.saves, versions: null, replay: await replayBase(M, ROLE, s.versions) });
    const view = { ...read.saves } as Record<string, unknown>, seen = new Map(KEYS.map((k) => [k, new Set<unknown>([view[k]])]));
    return { view, seen, wrote: false, close: () => { for (const name of mine) held.delete(name); }, async play(name: string, times = rnd(3)) {
      for (let n = times; n > 0; n--) {
        const key = KEYS[rnd(2)], value = `${name}${++id}`, sure = !together && !!rnd(2);
        this.wrote = true; view[key] = value; seen.get(key)!.add(value);
        const w = p.write(ROLE, key, { value })!;
        if (sure) { await putSave(env.DB, M, ROLE, key, value, ++clock, w.rev); w.done(); }
        log.push(`${name}存${key}${id}${sure ? "" : "沒送完"}`);
      }
    } };
  };
  try {
    for (const key of KEYS) await putSave(env.DB, M, ROLE, key, "舊", ++clock);
    if (together) {
      // 兩頁同時開著，輪流存、都沒送完就關：後存的那一頁整份留下，先存的只有沒撞到同一格才補得進來
      const two = [await page(false), await page(false)], keys = [new Set<string>(), new Set<string>()];
      let later = 0;
      for (let n = 2 + rnd(4); n > 0; n--) {
        later = rnd(2);
        const before = { ...two[later].view };
        await two[later].play(`第${later}頁`, 1);
        for (const key of KEYS) if (two[later].view[key] !== before[key]) keys[later].add(key);
      }
      for (const p of two) p.close();
      const got = (await page(false)).view, clash = KEYS.some((key) => keys[0].has(key) && keys[1].has(key));
      for (const key of KEYS) {
        const want = keys[later].has(key) ? two[later].view[key] : !clash && keys[1 - later].has(key) ? two[1 - later].view[key] : "舊";
        if (got[key] !== want) return `${seed}：${key} 是 ${got[key]}，應該是 ${want}｜${log.join(" ")}`;
      }
      return null;
    }
    let last: Awaited<ReturnType<typeof page>> | null = null;
    for (let n = 0; n < 4; n++) {
      const down = n < 3 && !!rnd(2), p = await page(down);
      log.push(`開${n}${down ? "補送不通" : ""}`);
      if (last) for (const key of KEYS) {
        if (!last.seen.get(key)!.has(p.view[key])) return `${seed}：${key} 變成 ${p.view[key]}，不是最後那一頁的｜${log.join(" ")}`;
        if (!down && p.view[key] !== last.view[key]) return `${seed}：${key} 是 ${p.view[key]}，離開時是 ${last.view[key]}｜${log.join(" ")}`;
      }
      await p.play(`第${n}頁`);
      p.close();
      if (p.wrote || !last || !down) last = p;
    }
    return null;
  } finally { Date.now = realNow; }
}

it("一頁接一頁地玩、補送有時不通：留下的都是最後往下存的那一頁的進度", async () => {
  const stat: Record<string, number> = {}, bad: string[] = [];
  for (let seed = 1; seed <= 300; seed++) { const why = await chain(seed, stat); if (why) bad.push(why); }
  expect(bad.slice(0, 5)).toEqual([]);
  expect(Math.min(stat.stored, stat.down)).toBeGreaterThan(30);
}, 120_000);

it("兩頁同時開著、都沒送完就關：留後存的那一頁", async () => {
  const bad: string[] = [];
  for (let seed = 1; seed <= 150; seed++) { const why = await chain(seed, {}, true); if (why) bad.push(why); }
  expect(bad.slice(0, 5)).toEqual([]);
}, 120_000);

it("亂數三百組：不蓋別台、不補一半、沒有別人寫過就都接得回來", async () => {
  const stat: Record<string, number> = {}, bad: string[] = [];
  for (let seed = 1; seed <= 300; seed++) { const why = await round(seed, "", stat); if (why) bad.push(why); }
  expect(bad).toEqual([]);
  // 三種結果都真的走到過
  for (const result of ["stored", "same", "outdated"]) expect(stat[result], JSON.stringify(stat)).toBeGreaterThan(5);
}, 120_000);

for (const broken of ["blind", "each", "last", "early", "dup"] as const) it(`故意改壞 ${broken}：抓得到`, async () => {
  let caught = 0;
  for (let seed = 1; seed <= 300 && !caught; seed++) if (await round(seed, broken, {})) caught = seed;
  expect(caught).toBeGreaterThan(0);
}, 120_000);
