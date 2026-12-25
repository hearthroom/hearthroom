import assert from "node:assert/strict";
import { test } from "node:test";
import { classify, connectRoom, judgeMoney, judgeStop, parseArgs, runDrill } from "./drill-room-ai-killswitch.mjs";

const env = { DRILL_HOST_TOKEN: "h", DRILL_GUEST_TOKEN: "g" };
const good = ["--confirm-prod", "--card", "42", "--context", "writer", "--credit-limit", "500", "--long-vars", '{"long":true}'];

test("參數：少了確認、卡片、AI 或上限就不跑；登入憑證不收參數", () => {
  assert.match(parseArgs([], env).error, /--confirm-prod/);
  assert.match(parseArgs(good, {}).error, /DRILL_HOST_TOKEN/);
  assert.match(parseArgs(["--confirm-prod", "--card", "42", "--context", "a"], env).error, /--credit-limit/);
  assert.match(parseArgs([...good, "--host-token", "secret-value"], env).error, /環境變數/);
  assert.doesNotMatch(parseArgs([...good, "--host-token", "secret-value"], env).error, /secret-value/);
  assert.match(parseArgs([...good, "--vars", "{bad"], env).error, /--vars/);
  assert.equal(parseArgs(good, env).opts.creditLimit, 500);
});

test("只有 AI_UNAVAILABLE 加 off 算被關掉，其他代碼都不算", () => {
  assert.equal(classify({ ok: true, value: { reused: false } }), "accepted");
  assert.equal(classify({ ok: false, code: "AI_UNAVAILABLE", data: { status: "off" } }), "off");
  assert.equal(classify({ ok: false, code: "AI_UNAVAILABLE", data: { status: "payer_short" } }), "other:AI_UNAVAILABLE/payer_short");
  assert.equal(classify({ ok: false, code: "NETWORK" }), "other:NETWORK");
  assert.equal(classify({ ok: true, value: { reused: true } }), "other:reused");
});

const every5 = (outcomeAt) => Array.from({ length: 14 }, (_, i) => ({ sentAt: i * 5_000, at: i * 5_000 + 200, outcome: outcomeAt(i * 5_000) }));
const stop = (probes) => judgeStop({ offAt: 0, probes, boundMs: 30_000, watchMs: 60_000, gapMs: 10_000 });
test("停止時間：看最後一次放行，不是第一次被擋", () => {
  assert.deepEqual(stop(every5((t) => (t < 20_000 ? "accepted" : "off"))), { verdict: "PASS", lastAcceptedMs: 15_200, detail: stop(every5((t) => (t < 20_000 ? "accepted" : "off"))).detail });
  assert.equal(stop(every5((t) => (t < 35_000 ? "accepted" : "off"))).verdict, "FAIL");
  // 有的節點先擋、有的晚放行
  assert.equal(stop(every5((t) => (t === 40_000 ? "accepted" : "off"))).verdict, "FAIL");
  assert.equal(stop(every5(() => "accepted")).verdict, "FAIL");
});
test("停止時間：中間空太久、沒看滿、混到別的錯誤，都是沒驗到", () => {
  const ok = every5((t) => (t < 20_000 ? "accepted" : "off"));
  assert.equal(stop(ok.filter((p) => p.sentAt < 20_000 || p.sentAt > 35_000)).verdict, "INCONCLUSIVE");
  assert.equal(stop(ok.slice(0, 8)).verdict, "INCONCLUSIVE");
  assert.equal(stop(ok.map((p, i) => (i === 6 ? { ...p, outcome: "other:NETWORK" } : p))).verdict, "INCONCLUSIVE");
});

const row = (at, amount) => ({ at, amount });
const money = (over = {}) => judgeMoney({ calls: ["complete", "complete"], items: [{ credits: 9 }, { credits: 11 }], total: 20, ledger: [row("t2", -11), row("t1", -9)], ...over });
test("對帳：一則會拆成好幾筆流水，同一則的時間相同，加起來再逐則比", () => {
  assert.equal(money().verdict, "PASS");
  assert.equal(money({ ledger: [row("t2", -4), row("t2", -7), row("t1", -9)] }).verdict, "PASS");
  assert.equal(money({ ledger: [row("t3", -11), row("t2", -11), row("t1", -9)] }).verdict, "FAIL");
  // 總數一樣、逐則不一樣：兩則的錯互相抵銷
  assert.equal(money({ ledger: [row("t2", -12), row("t1", -8)] }).verdict, "FAIL");
  assert.equal(money({ total: 21 }).verdict, "FAIL");
  assert.equal(money({ items: [{ credits: 9 }, { credits: 11 }, { credits: 5 }], total: 25, ledger: [row("t3", -5), row("t2", -11), row("t1", -9)] }).verdict, "FAIL");
});
test("對帳：不知道結果、或寫完卻沒扣點，都是沒驗到；失敗的不該扣", () => {
  const one = { items: [{ credits: 9 }], total: 9, ledger: [row("t1", -9)] };
  assert.equal(money({ calls: ["complete", "running"] }).verdict, "INCONCLUSIVE");
  assert.equal(money(one).verdict, "INCONCLUSIVE");
  assert.equal(money({ calls: ["complete", "failed"], ...one }).verdict, "PASS");
});

/** 假的整套：開關延遲幾秒生效、每則回覆寫幾秒、扣幾點都可調。 */
function world(o = {}) {
  const w = { t: 1_000, gate: { mode: "group", group: "rooms-preview" }, seen: 0, sets: [], ledger: [{ id: "old", amount: -7, roomPayment: true }], items: [], calls: 0, closed: 0, ended: false, limit: null, dropped: 0, ...o };
  const lag = o.lag ?? 20_000;
  let changedAt = -Infinity, before = w.gate;
  const effective = () => (w.t - changedAt >= lag ? w.gate : before).mode;
  const members = { host: "m1", guest: "m2" };
  let lead = "m1";
  const clients = [];
  const later = [];
  const client = (who) => {
    const c = { self: members[who], roomId: "r1", got: [], close() { w.dropped += 1; },
      lead: () => lead,
      async request(f) {
        w.t += 100;
        if (f.t === "lead") { lead = f.to; return { ok: true }; }
        if (f.t === "room") { w.ended = true; w.visibleAt = w.t + 4_000; return { ok: true }; }
        if (f.t === "send") { if (o.chatBroken && effective() === "off") return { ok: false, code: "NETWORK" }; for (const k of clients) k.got.push(f.text); return { ok: true }; }
        if (f.t === "ai") {
          if (o.throwOnAsk && w.gate.mode === "off") throw new Error("斷線了");
          if (lead !== c.self) return { ok: false, code: "NOT_ALLOWED" };
          if (effective() === "off") { if (o.broken) return { ok: false, code: "NETWORK" }; w.closed += 1; return { ok: false, code: "AI_UNAVAILABLE", data: { status: "off" } }; }
          w.calls += 1;
          const credits = 10;
          later.push({ at: w.t + (f.call.vars.long ? (o.longMs ?? 12_000) : 1_000), step: f.call.step, credits });
          return { ok: true, value: { reused: false } };
        }
        throw new Error(`沒有這種：${f.t}`);
      },
      touch() {},
      async outcome(step) {
        const x = later.find((l) => l.step === step);
        if (w.t < x.at) w.t = x.at;
        if (!x.paid) { x.paid = true; for (let i = 0; i < (o.charges ?? 1); i += 1) { w.items.push({ credits: x.credits }); for (const part of [4, x.credits - 4]) w.ledger.unshift({ id: `l${w.ledger.length}`, at: `t${w.items.length}`, amount: -part, roomPayment: true }); } }
        return "complete";
      },
      running: (step) => later.some((l) => l.step === step && l.at > w.t),
      async heard(text) { if (!c.got.includes(text)) throw new Error("沒收到"); },
    };
    clients.push(c);
    return c;
  };
  w.deps = {
    now: () => w.t, sleep: async (ms) => { w.t += ms + 7; }, log() {}, // 真的計時器一定晚一點
    readGate: async () => ({ ...w.gate }),
    setGate: async (mode, group) => { w.t += 1_000; w.sets.push(mode); before = { mode: effective() }; w.gate = { mode, group }; changedAt = w.t; },
    openRoom: async () => ({ code: "ABCDEFGHJK", client: client("host") }),
    joinRoom: async () => client("guest"),
    pay: async (_room, limit) => { w.limit = limit; },
    // 有隱藏行動的卡，房間結束的消息送到計費伺服器後才給看花費
    spending: async () => { if (!w.ended || w.t < w.visibleAt || o.neverVisible) throw new Error("room_funding_not_visible"); return { items: w.items, total: w.items.reduce((n, i) => n + i.credits, 0) }; },
    ledger: async (until) => (until === undefined ? w.ledger.slice(0, 2) : w.ledger), // 沒說翻到哪，只給最新一頁
    gateCounts: async () => ({ closed: o.counts?.closed ?? w.closed, unreachable: o.counts?.unreachable ?? 0 }),
  };
  return w;
}
const opts = parseArgs(good, env).opts;
const by = (r) => Object.fromEntries(r.checks.map((c) => [c.name, c.verdict]));

test("整輪通過：開關還原成原本的分組，付款有上限，房間收掉", async () => {
  const w = world();
  const r = await runDrill(opts, w.deps);
  assert.equal(r.verdict, "PASS", JSON.stringify(r.checks, null, 1));
  assert.deepEqual(w.gate, { mode: "group", group: "rooms-preview" });
  assert.deepEqual(w.sets, ["off", "group"]);
  assert.equal(w.limit, 500);
  assert.equal(w.ended, true);
});
test("開關是全開或全關就不跑，也不碰它", async () => {
  for (const mode of ["on", "off"]) {
    const w = world({ gate: { mode, group: null } });
    await assert.rejects(runDrill(opts, w.deps), /只開給測試分組/);
    assert.deepEqual(w.sets, []);
  }
});
test("停太慢、重複扣、真人斷訊都抓得到", async () => {
  assert.equal(by(await runDrill(opts, world({ lag: 45_000 }).deps)).停止扣點的時間, "FAIL");
  assert.equal(by(await runDrill(opts, world({ charges: 2 }).deps)).錢包流水, "FAIL");
  assert.equal(by(await runDrill(opts, world({ chatBroken: true }).deps)).真人照玩, "FAIL");
});
test("看起來停了、其實是壞掉：不算過", async () => {
  const net = await runDrill(opts, world({ broken: true }).deps);
  assert.notEqual(net.verdict, "PASS");
  assert.equal(by(net).停止扣點的時間, "INCONCLUSIVE");
  assert.equal(by(await runDrill(opts, world({ counts: { closed: 0, unreachable: 9 } }).deps)).真的是開關擋下的, "INCONCLUSIVE");
  assert.equal(by(await runDrill(opts, world({ counts: { closed: 0, unreachable: 0 } }).deps)).真的是開關擋下的, "FAIL");
});
test("切開關時長回覆已經寫完：那一項是沒驗到", async () => {
  const r = await runDrill(opts, world({ longMs: 50 }).deps);
  assert.equal(by(r).寫到一半的那則, "INCONCLUSIVE");
  assert.equal(r.verdict, "INCONCLUSIVE");
});
test("中途出錯也把開關還原；還原失敗要說出來", async () => {
  const w = world({ throwOnAsk: true });
  const r = await runDrill(opts, w.deps);
  assert.equal(r.verdict, "FAIL");
  assert.equal(w.gate.mode, "group");
  const bad = world({ throwOnAsk: true });
  const set = bad.deps.setGate;
  bad.deps.setGate = async (mode, group) => { if (mode === "group") throw new Error("wrangler 失敗"); return set(mode, group); };
  const r2 = await runDrill(opts, bad.deps);
  assert.match(r2.checks.at(-1).detail, /手動/);
});
test("演練途中別人改了開關：不蓋掉他的", async () => {
  const w = world();
  const { sleep } = w.deps;
  let done = false;
  w.deps.sleep = async (ms) => { await sleep(ms); if (!done && w.t > 40_000 && w.gate.mode === "off") { done = true; w.gate = { mode: "on", group: null }; } };
  const r = await runDrill(opts, w.deps);
  assert.equal(w.gate.mode, "on");
  assert.notEqual(r.verdict, "PASS");
});
test("房間結束後一直看不到花費：說明原因，不當作通過", async () => {
  const r = await runDrill(opts, world({ neverVisible: true }).deps);
  assert.equal(by(r).錢包流水, "INCONCLUSIVE");
  assert.match(r.checks.find((c) => c.name === "錢包流水").detail, /room_funding_not_visible/);
});
test("重連後的請求編號不重複：重複的話房間會當成已經送過的那則", async () => {
  const ids = [];
  class Socket extends EventTarget {
    constructor() { super(); queueMicrotask(() => this.dispatchEvent(new Event("open"))); }
    say(f) { this.dispatchEvent(Object.assign(new Event("message"), { data: JSON.stringify(f) })); }
    send(raw) {
      if (raw === "ping") return;
      const f = JSON.parse(raw);
      if (f.t === "hello") this.say({ t: "sync", info: { self: "m2" }, lead: { id: "m1", term: 1 } });
      if (f.id) { ids.push(f.id); this.say({ t: "re", id: f.id, ok: true }); }
    }
    close() { this.dispatchEvent(new Event("close")); }
  }
  for (let i = 0; i < 2; i += 1) { const c = await connectRoom({ url: "ws://x", ticket: "t", label: "客人", Socket }); await c.request({ t: "send", text: "hi", to: "everyone", keep: true }); c.close(); }
  assert.equal(new Set(ids).size, 2);
});
test("付款帳號原本沒有流水：也要翻完整份", async () => {
  const r = await runDrill(opts, world({ ledger: [] }).deps);
  assert.equal(by(r).錢包流水, "PASS", JSON.stringify(r.checks));
});
