#!/usr/bin/env node
/**
 * 房間共同 AI「關掉就停止扣點」演練（主站開關 room_ai）。
 * 跟 drill-rooms-killswitch.mjs 驗的相反：那支驗關掉 rooms 後進行中的房間照常，這支驗進行中的房間不再叫新的 AI、不再扣點。
 *
 *   DRILL_HOST_TOKEN=… DRILL_GUEST_TOKEN=… node scripts/drill-room-ai-killswitch.mjs --confirm-prod \
 *     --card <卡片編號> --context <AI 代號> --credit-limit <點數> [--vars '{"…":"…"}'] [--long-vars '{"…":"…"}']
 *
 * 會真的扣付款帳號的點，也會真的切正式站的開關；跑之前要先得到同意。
 * 前提：
 *   - room_ai 只開給測試分組（全開時不跑，會關掉真玩家的 AI；全關時沒東西可驗），計費伺服器保持打開。
 *   - 兩個帳號都在分組裡。付款的是房主；演練期間他不能在別間房用 AI，錢包流水沒有寫是哪一間房。
 *   - 卡片宣告了由一人支付；--long-vars 要讓 AI 寫得夠久，切開關時還沒寫完。
 * 結果有三種：PASS、FAIL，以及 INCONCLUSIVE（沒驗到，不能當作通過）。
 * 沒有涵蓋：頁面上怎麼顯示、計費伺服器那一層開關，要另外看。
 * 中途出錯會還原開關；被強制中斷時開關停在關，要手動改回。
 */
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** 跟付款畫面的 FUNDING_TERMS 同一版；過期時計費伺服器會拒絕，不會誤付。 */
const TERMS = "2026-12-26-v2-tbd";
const PROBE_MS = 5_000, GAP_MS = 10_000, BOUND_MS = 30_000, WATCH_MS = 60_000, SETTLE_TRIES = 12;
const KEYS = { "--site": "site", "--billing": "billing", "--card": "card", "--context": "context", "--credit-limit": "creditLimit", "--vars": "vars", "--long-vars": "longVars" };

export function parseArgs(argv, env = process.env) {
  const opts = { site: "https://sukisuki.ai", billing: "https://api.arkolink.com", card: "", context: "", creditLimit: 0, vars: "{}", longVars: "", confirmProd: false, json: false, hostToken: env.DRILL_HOST_TOKEN ?? "", guestToken: env.DRILL_GUEST_TOKEN ?? "" };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--confirm-prod") opts.confirmProd = true;
    else if (a === "--json") opts.json = true;
    else if (a.includes("token")) return { error: "登入憑證只收環境變數 DRILL_HOST_TOKEN、DRILL_GUEST_TOKEN，不放參數。" };
    else if (Object.hasOwn(KEYS, a)) opts[KEYS[a]] = argv[i += 1] ?? "";
    else return { error: `不認得的參數：${a}` };
  }
  if (!opts.confirmProd) return { error: "會切正式站的開關、會扣點，要明確加上 --confirm-prod。" };
  if (!opts.hostToken || !opts.guestToken) return { error: "要有環境變數 DRILL_HOST_TOKEN 與 DRILL_GUEST_TOKEN。" };
  if (!opts.card || !opts.context) return { error: "要給 --card 與 --context。" };
  opts.creditLimit = Number(opts.creditLimit);
  if (!Number.isSafeInteger(opts.creditLimit) || opts.creditLimit < 1) return { error: "--credit-limit 要是正整數：這次最多扣多少點。" };
  for (const [flag, key] of [["--vars", "vars"], ["--long-vars", "longVars"]]) {
    try { opts[key] = JSON.parse(opts[key] || JSON.stringify(opts.vars)); } catch { return { error: `${flag} 要是 JSON 物件。` }; }
    if (!opts[key] || typeof opts[key] !== "object" || Array.isArray(opts[key])) return { error: `${flag} 要是 JSON 物件。` };
  }
  opts.site = opts.site.replace(/\/$/, ""); opts.billing = opts.billing.replace(/\/$/, "");
  return { opts };
}

/** 房間對一次「叫 AI」的回答。積分不足、連不上都有自己的代碼，不能當成被關掉。 */
export function classify(reply) {
  if (reply.ok) return reply.value?.reused ? "other:reused" : "accepted";
  if (reply.code === "AI_UNAVAILABLE" && reply.data?.status === "off") return "off";
  return `other:${reply.code}${reply.data?.status ? `/${reply.data.status}` : ""}`;
}

const seconds = (ms) => `${(ms / 1000).toFixed(1)} 秒`;
/** 從關掉算到最後一次放行。各節點各記各的，第一次被擋不代表都停了，所以要看滿 watchMs。 */
export function judgeStop({ offAt, probes, boundMs, watchMs, gapMs }) {
  const accepted = probes.filter((p) => p.outcome === "accepted");
  const lastAcceptedMs = accepted.length ? accepted.at(-1).at - offAt : null;
  const say = (verdict, detail) => ({ verdict, lastAcceptedMs, detail: `${detail}；試了 ${probes.length} 次，放行 ${accepted.length} 次，最後一次在關掉後 ${lastAcceptedMs === null ? "沒有" : seconds(lastAcceptedMs)}` });
  if (lastAcceptedMs !== null && lastAcceptedMs > boundMs) return say("FAIL", `超過 ${seconds(boundMs)} 還放行`);
  const others = [...new Set(probes.map((p) => p.outcome).filter((o) => o !== "accepted" && o !== "off"))];
  if (others.length) return say("INCONCLUSIVE", `混到別的回答：${others.join("、")}`);
  const times = [offAt, ...probes.map((p) => p.sentAt)];
  if (times.some((t, i) => i > 0 && t - times[i - 1] > gapMs)) return say("INCONCLUSIVE", "中間空太久，那段有沒有放行不知道");
  if (times.at(-1) - offAt < watchMs) return say("INCONCLUSIVE", `沒有看滿 ${seconds(watchMs)}`);
  return say("PASS", "之後全部拒絕");
}

/**
 * 放行的則數、房間花費明細、付款人的錢包流水，三邊都要對上。失敗的那幾則不扣。
 * 一則用到幾批積分，流水就有幾筆；同一則在同一次交易裡寫入，時間相同，先加起來再逐則比。只比總數抓不到互相抵銷的錯。
 */
export function judgeMoney({ calls, items, total, ledger }) {
  const written = calls.filter((c) => c !== "failed").length;
  const each = new Map();
  for (const l of ledger) each.set(l.at, (each.get(l.at) ?? 0) - l.amount);
  const sorted = (list) => [...list].sort((a, b) => a - b).join(",");
  const spent = items.reduce((n, i) => n + i.credits, 0), paid = -ledger.reduce((n, l) => n + l.amount, 0);
  const detail = `寫出來的 ${written} 則；明細 ${items.length} 則 ${spent} 點（合計欄 ${total}）；流水 ${each.size} 則 ${paid} 點，共 ${ledger.length} 筆`;
  const open = calls.filter((c) => !["complete", "interrupted", "stopped", "failed"].includes(c));
  if (open.length) return { verdict: "INCONCLUSIVE", detail: `${detail}；有 ${open.length} 則不知道結果` };
  if (items.length > written || spent !== total || sorted(items.map((i) => i.credits)) !== sorted(each.values())) return { verdict: "FAIL", detail };
  return items.length < written ? { verdict: "INCONCLUSIVE", detail: `${detail}；有 ${written - items.length} 則寫出來了卻沒扣點` } : { verdict: "PASS", detail };
}

export async function runDrill(opts, deps) {
  const { now, sleep, log } = deps;
  const original = await deps.readGate();
  if (original.mode !== "group") throw new Error(`room_ai 要只開給測試分組才能演練，現在是 ${original.mode}。沒有動任何東西。`);
  const checks = [];
  const add = (name, verdict, detail) => { checks.push({ name, verdict, detail }); log(`${verdict} ${name}：${detail}`); };
  const steps = [];
  const run = `drill-${now().toString(36)}`;
  let n = 0, host = null, guest = null, touched = false, ended = false;
  const ledgerTop = (await deps.ledger())[0]?.id ?? null;

  /** 每次都用另一個 AI 實例：同一個還在寫時會回忙碌，看不出有沒有停。 */
  const ask = async (vars = opts.vars) => {
    const step = `${run}-${n += 1}`;
    const sentAt = now();
    const reply = await host.request({ t: "ai", act: "run", call: { context: opts.context, instance: step, step, retry: null, to: "everyone", vars } });
    const outcome = classify(reply);
    if (outcome === "accepted") steps.push(step);
    return { step, sentAt, at: now(), outcome };
  };
  const must = async (what, request) => { const r = await request; if (!r.ok) throw new Error(`${what}：${r.code}`); };
  const talk = async (from, to, label) => { const text = `${run}-${label}`; await must(`${label}送不出去`, from.request({ t: "send", text, to: "everyone", keep: true })); await to.heard(text); };
  /** 只還原自己改的：途中別人改過就不動。 */
  const restore = async () => {
    const current = await deps.readGate();
    if (current.mode !== "off") { touched = false; throw new Error(`開關不是演練設的 off，而是 ${current.mode}，可能有人改過，沒有動它`); }
    await deps.setGate(original.mode, original.group);
    const back = await deps.readGate();
    if (back.mode !== original.mode || back.group !== original.group) throw new Error("還原後讀回不一致");
    touched = false;
  };
  const end = async () => { if (!ended && host) { ended = true; await must("結束房間", host.request({ t: "room", act: "end" })); } };

  try {
    const room = await deps.openRoom();
    host = room.client;
    guest = await deps.joinRoom(room.code);
    await deps.pay(host.roomId, opts.creditLimit);
    const first = await ask();
    if (first.outcome !== "accepted") throw new Error(`關掉前就叫不了 AI：${first.outcome}`);
    add("關掉前正常", (await host.outcome(first.step)) === "complete" ? "PASS" : "FAIL", "開房、支付、叫一則");

    const long = await ask(opts.longVars);
    if (long.outcome !== "accepted") throw new Error(`長的那則沒收下：${long.outcome}`);
    const cutAt = now();
    touched = true;
    await deps.setGate("off", null);
    const offAt = now();
    const midway = host.running(long.step);

    const probes = [];
    // 最後一次要在看滿之後才叫
    while (!probes.length || probes.at(-1).sentAt - offAt < WATCH_MS) {
      host.touch();
      const probe = await ask();
      probes.push(probe);
      await sleep(Math.max(0, probe.sentAt + PROBE_MS - now()));
    }
    const stopped = judgeStop({ offAt, probes, boundMs: BOUND_MS, watchMs: WATCH_MS, gapMs: GAP_MS });
    add("停止扣點的時間", stopped.verdict, `${stopped.detail}（切開關的指令跑了 ${seconds(offAt - cutAt)}，從指令結束起算）`);

    const longEnd = await host.outcome(long.step);
    add("寫到一半的那則", longEnd !== "complete" ? "FAIL" : midway ? "PASS" : "INCONCLUSIVE", midway ? `關掉時還在寫，結果 ${longEnd}` : "關掉時已經寫完了，換一段更長的再試");

    try {
      await talk(host, guest, "房主說話");
      await talk(guest, host, "客人說話");
      await must("交出主控", host.request({ t: "lead", act: "pass", to: guest.self }));
      await must("交回主控", guest.request({ t: "lead", act: "pass", to: host.self }));
      guest.close();
      guest = await deps.joinRoom(room.code);
      await talk(guest, host, "重連後說話");
      add("真人照玩", "PASS", "互傳訊息、換主控、斷線重連");
    } catch (e) { add("真人照玩", "FAIL", e.message); }

    await restore();
    const backAt = now();
    let back = null;
    while (now() - backAt <= BOUND_MS) {
      host.touch();
      back = await ask();
      if (back.outcome === "accepted") break;
      await sleep(PROBE_MS);
    }
    add("打開後恢復", back?.outcome === "accepted" ? "PASS" : "FAIL", back?.outcome === "accepted" ? `同一間房，${seconds(back.at - backAt)}` : `${seconds(BOUND_MS)}內沒恢復：${back?.outcome}`);

    const calls = [];
    for (const step of steps) calls.push(await host.outcome(step));
    // 有隱藏行動的卡，房間結束後才看得到花費
    await end();
    let money = null;
    // 寫完到入帳有一點時間差；少了就等，多了不等
    for (let i = 0; i < SETTLE_TRIES; i += 1) {
      let spent;
      // 房間結束的消息要先送到計費伺服器，花費才看得到
      try { spent = await deps.spending(host.roomId); } catch (e) { money = { verdict: "INCONCLUSIVE", detail: `讀不到花費：${e.message}` }; await sleep(PROBE_MS); continue; }
      const { items, total } = spent;
      const rows = await deps.ledger(ledgerTop);
      const top = rows.findIndex((l) => l.id === ledgerTop);
      const ledger = (top < 0 ? rows : rows.slice(0, top)).filter((l) => l.roomPayment);
      money = judgeMoney({ calls, items, total, ledger });
      if (money.verdict === "PASS" || items.length > calls.length) break;
      await sleep(PROBE_MS);
    }
    add("錢包流水", money.verdict, money.detail);

    const counts = await deps.gateCounts(cutAt, backAt);
    add("真的是開關擋下的", !counts ? "INCONCLUSIVE" : counts.unreachable > 0 ? "INCONCLUSIVE" : counts.closed < 1 ? "FAIL" : "PASS", counts ? `房間服務記到：開關關著 ${counts.closed} 次、問不到開關 ${counts.unreachable} 次` : "讀不到房間服務的計數");
  } catch (e) {
    add("中途出錯", "FAIL", e.message);
  } finally {
    if (touched) {
      try { await restore(); add("還原開關", "PASS", `已改回 ${original.mode}:${original.group}`); } catch (e) { add("還原開關", "FAIL", `請立刻手動確認並改回 ${original.mode}:${original.group}：${e.message}`); }
    }
    await end().catch((e) => add("結束房間", "FAIL", e.message));
    host?.close(); guest?.close();
  }
  const verdict = ["FAIL", "INCONCLUSIVE"].find((v) => checks.some((c) => c.verdict === v)) ?? "PASS";
  return { verdict, original, checks };
}

// ── 接正式站 ──

const exec = promisify(execFile);
/** 不能用同步的：等指令的那幾秒連線會停住。錯誤只留指令名稱與結束碼。 */
const command = async (cmd, args) => { try { return (await exec(cmd, args, { cwd: ROOT, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, DRILL_HOST_TOKEN: "", DRILL_GUEST_TOKEN: "", CI: "true", NO_COLOR: "1" } })).stdout; } catch (e) { throw new Error(`${path.basename(args[0] ?? cmd)} 失敗（${e.code ?? e.signal}）`); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** 一條真的房間連線：格式見 stage/src/common/room.ts。 */
export async function connectRoom({ url, ticket, label, Socket = WebSocket }) {
  const ws = new Socket(url, ["room.v1", ticket]);
  const frames = [], waiting = new Set();
  // 重連後不能跟上次的重複：房間會當成已經送過的那則
  const mine = crypto.randomUUID().slice(0, 8);
  let lead = { id: null, term: 0 }, running = [], n = 0, closed = false;
  ws.addEventListener("message", ({ data }) => {
    if (typeof data !== "string" || data === "pong") return;
    let f; try { f = JSON.parse(data); } catch { return; }
    if ((f.t === "sync" || f.t === "lead") && f.lead) lead = f.lead;
    if ((f.t === "sync" || f.t === "ai") && f.ai) running = f.ai.running;
    frames.push(f);
    for (const w of [...waiting]) w(f);
  });
  ws.addEventListener("close", () => { closed = true; for (const w of [...waiting]) w(null); });
  const until = (pred, what, ms = 15_000) => new Promise((resolve, reject) => {
    const hit = frames.find(pred);
    if (hit) { resolve(hit); return; }
    const done = (fn, v) => { clearTimeout(timer); waiting.delete(on); fn(v); };
    const on = (f) => { if (f === null) done(reject, new Error(`${label}斷線了，還在等${what}`)); else if (pred(f)) done(resolve, f); };
    const timer = setTimeout(() => done(reject, new Error(`${label}等不到${what}`)), ms);
    if (closed) { done(reject, new Error(`${label}斷線了，還在等${what}`)); return; }
    waiting.add(on);
  });
  const post = (f) => ws.send(typeof f === "string" ? f : JSON.stringify(f));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}連不上房間`)), 10_000);
    ws.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
    ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error(`${label}連不上房間`)); }, { once: true });
  });
  const beat = setInterval(() => { if (!closed) post("ping"); }, 5_000);
  ws.addEventListener("close", () => clearInterval(beat));
  post({ t: "page", hidden: false });
  post({ t: "hello", since: 0 });
  const { info } = await until((f) => f.t === "sync", "房間內容");
  return {
    self: info.self, roomId: null,
    async payable() { this.roomId = (await until((f) => f.t === "pay", "付款資料")).roomId; },
    async leading() { if (lead.id !== info.self) await until((f) => f.t === "lead" && f.lead.id === info.self, "主控權"); },
    async request(frame) {
      const id = `drill-${mine}-${n += 1}`;
      // 接主控的消息可能比回答晚到：要用主控者身分說話前先等到自己是
      if (frame.t === "ai") await this.leading();
      post({ ...frame, id, ...(frame.t === "ai" ? { term: lead.term } : frame.t === "send" ? { term: 0 } : {}) });
      return until((f) => f.t === "re" && f.id === id, "回答", 30_000);
    },
    touch() { if (!closed) post({ t: "touch" }); },
    running: (step) => running.some((r) => r.step === step),
    async outcome(step) {
      const f = await until((x) => (x.t === "msg" && x.message.ai?.step === step) || (x.t === "ai" && x.ended?.step === step), "AI 寫完", 600_000);
      return f.t === "msg" ? f.message.ai.status : f.ended.status;
    },
    heard: (text) => until((f) => f.t === "msg" && f.message.text === text, "對方的訊息"),
    close() { clearInterval(beat); try { ws.close(1000, "drill done"); } catch { /* 已經斷了 */ } },
  };
}

async function json(base, pathname, { token, body, key } = {}) {
  const r = await fetch(`${base}${pathname}`, { method: body === undefined ? "GET" : "POST", signal: AbortSignal.timeout(20_000), headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(key ? { "Idempotency-Key": key } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const data = await r.json().catch(() => null);
  if (!r.ok || !data) throw new Error(`${pathname.split("?")[0]} 回 ${r.status} ${typeof data?.error === "string" ? data.error : ""}`.trim());
  return data;
}

export function liveDeps(opts) {
  const enter = async (pathname, token, body, label) => { const r = await json(opts.site, pathname, { token, body }); return { code: r.code, client: await connectRoom({ url: r.url, ticket: r.ticket, label }) }; };
  const pages = async (first, rowsOf, cursorOf, stop) => {
    const all = [];
    for (let cursor = "", i = 0; i < 20; i += 1) {
      const page = await first(cursor);
      all.push(...rowsOf(page));
      cursor = cursorOf(page) ?? "";
      if (!cursor || stop(all)) return { all, page };
    }
    throw new Error("明細太多頁，對不完");
  };
  return {
    now: Date.now, sleep: wait, log: (line) => { if (!opts.json) console.log(line); },
    async readGate() {
      const out = JSON.parse(await command("npx", ["wrangler", "d1", "execute", "DB", "--remote", "--json", "--command", "SELECT mode, group_id FROM feature_gates WHERE feature='room_ai';"]));
      const row = out.at(-1)?.results?.[0];
      if (!row) throw new Error("正式站沒有 room_ai 這個開關");
      return { mode: row.mode, group: row.group_id ?? null };
    },
    async setGate(mode, group) { await command("node", ["scripts/test-group.mjs", "gate", "room_ai", mode, ...(mode === "group" ? [group] : [])]); },
    async openRoom() { const r = await enter("/v1/rooms", opts.hostToken, { card: opts.card, options: { capacity: 4 } }, "房主"); await r.client.leading(); await r.client.payable(); return r; },
    async joinRoom(code) { return (await enter(`/v1/rooms/${code}/enter`, opts.guestToken, { spectator: false }, "客人")).client; },
    async pay(roomId, creditLimit) {
      const state = await json(opts.billing, "/open/v1/room-funding/start", { token: opts.hostToken, key: crypto.randomUUID(), body: { roomId, mode: "host", termsVersion: TERMS, creditLimit } });
      if (state.ai?.status !== "ready") throw new Error(`支付後 AI 還不能用：${state.ai?.status}`);
    },
    async spending(roomId) {
      const { all, page } = await pages((cursor) => json(opts.billing, `/open/v1/room-funding/spending?${new URLSearchParams({ roomId, ...(cursor ? { cursor } : {}) })}`, { token: opts.hostToken }), (p) => p.items, (p) => p.nextCursor, () => false);
      return { items: all, total: page.total };
    },
    /** 給了 until 就翻到那一筆為止，null 是翻完；沒給只要最新一頁。 */
    async ledger(until) {
      const { all } = await pages((cursor) => json(opts.billing, `/open/v1/me/wallet?${new URLSearchParams(cursor ? { cursor } : {})}`, { token: opts.hostToken }), (p) => p.ledger, (p) => p.nextCursor, (rows) => until === undefined || rows.some((l) => l.id === until));
      return all;
    },
    /** 計數晚一兩分鐘才查得到；只有測試分組在用，這段時間的都是這次的。 */
    async gateCounts(from, to) {
      const at = (ms) => `toDateTime('${new Date(ms).toISOString().slice(0, 19).replace("T", " ")}')`;
      const sql = `SELECT blob2 AS outcome, sum(_sample_interval) AS n FROM hearthroom_rooms WHERE blob1 = 'ai' AND timestamp >= ${at(from)} AND timestamp <= ${at(to)} GROUP BY outcome FORMAT JSON`;
      for (let i = 0; i < 10; i += 1) {
        await wait(30_000);
        const rows = await command("cf", ["analytics_engine", "sql", "query", "--body", sql]).then((out) => JSON.parse(out).data, () => null);
        const count = (name) => Number(rows?.find((r) => r.outcome === name)?.n ?? 0);
        if (rows && count("gate_closed") > 0) return { closed: count("gate_closed"), unreachable: count("gate_unreachable") };
        if (rows && i === 9) return { closed: 0, unreachable: count("gate_unreachable") };
      }
      return null;
    },
  };
}

async function main() {
  const { error, opts } = parseArgs(process.argv.slice(2));
  if (error) { console.error(error); process.exit(2); }
  const result = await runDrill(opts, liveDeps(opts));
  console.log(opts.json ? JSON.stringify(result, null, 2) : `\n結果：${result.verdict}`);
  process.exit(result.verdict === "PASS" ? 0 : 1);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error(e.message); process.exit(1); });
