#!/usr/bin/env node
/**
 * 聯機房間「一鍵關閉（feature_gates.rooms）」演練腳本。
 *
 * 同一支腳本支援本機與正式站演練：
 *   本機演練（不連正式站、不花點）：
 *     node scripts/drill-rooms-killswitch.mjs --mode local
 *
 *   正式站演練（部署後由值班／發布用 QA 測試帳號執行，會自動記住原開關並在結束／出錯時還原）：
 *     DRILL_HOST_TOKEN=<qa1_token> DRILL_GUEST_TOKEN=<qa2_token> \
 *     node scripts/drill-rooms-killswitch.mjs --mode prod --confirm-prod \
 *       --site https://sukisuki.ai --card <qa_card_id>
 *
 * 驗證四個不變量：
 *   1. 開關打開時：單人卡片讀取正常；房主與客人可開 Room A、建立真 WebSocket 連線並互傳訊息。
 *   2. 執行 `scripts/test-group.mjs gate rooms off` 後（正式站最長等 35 秒讓節點快取過期）：
 *      - 開新房（POST /v1/rooms）與加入（POST /v1/rooms/:code/enter）一律回 404。
 *      - 進行中的 Room A 兩條既有 WebSocket 連線仍可正常互傳訊息（不中斷、不被踢）。
 *      - 單人遊玩介面（GET /v1/cards?limit=1）維持 200，完全不受影響。
 *   3. 還原原開關狀態（on 或 group <id>）後（正式站最長等 35 秒）：
 *      - 可再次成功開 Room B 並連線傳訊。
 *   4. 無論成功或中途失敗，`finally` 都會還原開關（正式站）並關閉本機程序與清理暫存目錄。
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const ROOM_PROTOCOL = "room.v1";

export function parseDrillArgs(argv) {
  const opts = {
    mode: "local",
    site: "https://sukisuki.ai",
    card: "",
    hostToken: process.env.DRILL_HOST_TOKEN ?? "",
    guestToken: process.env.DRILL_GUEST_TOKEN ?? "",
    confirmProd: false,
    propagationTimeoutMs: 40_000,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--mode") opts.mode = argv[++i] ?? "";
    else if (a === "--site") opts.site = (argv[++i] ?? "").replace(/\/$/, "");
    else if (a === "--card") opts.card = argv[++i] ?? "";
    else if (a === "--host-token") opts.hostToken = argv[++i] ?? "";
    else if (a === "--guest-token") opts.guestToken = argv[++i] ?? "";
    else if (a === "--confirm-prod") opts.confirmProd = true;
    else if (a === "--propagation-timeout-ms") opts.propagationTimeoutMs = Number(argv[++i] ?? 40_000);
    else if (a === "--json") opts.json = true;
    else if (a === "--help" || a === "-h") return { help: true, opts };
    else return { error: `不認得的參數：${a}` };
  }
  if (opts.mode !== "local" && opts.mode !== "prod") {
    return { error: "--mode 必須是 local 或 prod。" };
  }
  if (!Number.isFinite(opts.propagationTimeoutMs) || opts.propagationTimeoutMs <= 0) {
    return { error: "--propagation-timeout-ms 必須是正數（毫秒）。" };
  }
  if (opts.mode === "prod") {
    if (!opts.confirmProd) return { error: "正式站演練必須明確加上 --confirm-prod（並使用 QA 測試帳號）。" };
    if (!opts.hostToken || !opts.guestToken) return { error: "正式站演練需要 --host-token 與 --guest-token（或環境變數 DRILL_HOST_TOKEN / DRILL_GUEST_TOKEN）。" };
    if (!opts.card) return { error: "正式站演練需要 --card <卡片編號或 ref>。" };
  }
  return { opts };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => resolve(typeof addr === "object" && addr ? addr.port : 0));
    });
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function runCommand(cmd, args, cwd = ROOT) {
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, CI: "true", NO_COLOR: "1" },
  });
  if (r.status !== 0) {
    throw new Error(`指令失敗 (${r.status}): ${cmd} ${args.join(" ")}\n${r.stderr || r.stdout}`);
  }
  return r.stdout;
}

function d1Query(sql, { local, persistTo }) {
  const args = ["wrangler", "d1", "execute", "DB", local ? "--local" : "--remote", "--json", "--command", sql];
  if (local && persistTo) args.push("--persist-to", persistTo);
  const out = runCommand("npx", args);
  const parsed = JSON.parse(out);
  return parsed.at(-1)?.results ?? [];
}

function readRoomsGate({ local, persistTo }) {
  const rows = d1Query("SELECT mode, group_id FROM feature_gates WHERE feature='rooms';", { local, persistTo });
  const row = rows[0] ?? { mode: "off", group_id: null };
  return { mode: row.mode ?? "off", group: row.group_id ?? null };
}

function setRoomsGate(mode, group, { local, persistTo }) {
  if (local && persistTo) {
    // 沿用 scripts/test-group.mjs 同一套 plan() SQL，只是透過 --persist-to 指向本機演練獨立資料庫
    const now = Date.now();
    const groupSql = mode === "group" ? `'${String(group).replaceAll("'", "''")}'` : "NULL";
    const sql = [
      `UPDATE feature_gates SET mode='${mode}', group_id=${groupSql}, updated_at=${now} WHERE feature='rooms';`,
      `INSERT INTO audit_log (id, subject_kind, subject_id, actor_member_id, actor_kind, action, reason, before_json, after_json, operation_id, created_at) VALUES ('${crypto.randomUUID()}', 'feature_gate', 'rooms', NULL, 'human', 'mode', 'drill-rooms-killswitch', '{}', json_object('mode','${mode}','group',${groupSql}), '${crypto.randomUUID()}', ${now});`,
    ].join("\n");
    d1Query(sql, { local: true, persistTo });
    return;
  }
  const argv = [path.join(HERE, "test-group.mjs"), "gate", "rooms", mode];
  if (mode === "group" && group) argv.push(group);
  if (local) argv.push("--local");
  runCommand("node", argv);
}

/** 連線至真實的房間 WebSocket（主站或本機 rooms DO 皆同一協定）。 */
async function connectRoomWs(wsUrl, ticket, label) {
  const ws = new WebSocket(wsUrl, [ROOM_PROTOCOL, ticket]);
  const frames = [];
  const waiters = [];

  const notify = (frame) => {
    frames.push(frame);
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      if (waiters[i].pred(frame)) {
        const w = waiters.splice(i, 1)[0];
        clearTimeout(w.timer);
        w.resolve(frame);
      }
    }
  };

  ws.addEventListener("message", (ev) => {
    if (typeof ev.data !== "string" || ev.data === "pong") return;
    try {
      notify(JSON.parse(ev.data));
    } catch {
      // ignore non-json
    }
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} WebSocket 連線逾時`)), 10_000);
    ws.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
    ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error(`${label} WebSocket 連線失敗`)); }, { once: true });
  });

  const waitFor = (pred, desc, timeoutMs = 8_000) => {
    const hit = frames.find(pred);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.findIndex((w) => w.timer === timer);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(new Error(`${label} 等待逾時：${desc}`));
      }, timeoutMs);
      waiters.push({ pred, resolve, reject, timer });
    });
  };

  // 依 stage/src/common/room.ts 協定：送出 page hidden=false 與 hello 取得 sync，並每 5 秒送 ping 保活
  // （Room DO 對前景連線的靜默門檻為 12 秒，正式站階段 2 等快取過期可達 30 秒，沒有 ping 會被 1001 斷線）
  const pingTimer = setInterval(() => {
    if (ws.readyState === WebSocket.OPEN) {
      try { ws.send("ping"); } catch { /* ignore */ }
    }
  }, 5_000);
  pingTimer.unref?.();
  ws.addEventListener("close", () => clearInterval(pingTimer), { once: true });

  ws.send(JSON.stringify({ t: "page", hidden: false }));
  ws.send(JSON.stringify({ t: "hello", since: 0 }));
  const sync = await waitFor((f) => f.t === "sync", "sync");

  let seqId = 0;
  return {
    info: sync.info,
    async sendText(text) {
      const id = `drill-${label}-${++seqId}-${Date.now()}`;
      ws.send(JSON.stringify({ t: "send", id, term: 0, text, to: "everyone", keep: true }));
      const ack = await waitFor((f) => f.t === "re" && f.id === id, `ack:${text}`);
      if (!ack.ok) throw new Error(`${label} 送訊失敗：${ack.code}`);
      return ack;
    },
    waitMessage(text) {
      return waitFor((f) => f.t === "msg" && f.message?.text === text, `msg:${text}`);
    },
    close() {
      clearInterval(pingTimer);
      try { ws.close(1000, "drill done"); } catch { /* ignore */ }
    },
  };
}

/** 本機模式：啟動真實 rooms Durable Object（wrangler dev）與讀真實本機 D1 開關的代理入口。 */
async function startLocalRig() {
  const tmpDir = mkdtempSync(path.join(tmpdir(), "hearthroom-killswitch-drill-"));
  const dbPersist = path.join(tmpDir, "d1");
  const roomsPersist = path.join(tmpDir, "rooms");
  let roomsProc = null;
  let server = null;

  const cleanup = async () => {
    if (server) await new Promise((r) => server.close(r));
    if (roomsProc && roomsProc.exitCode === null) {
      roomsProc.kill("SIGTERM");
      await new Promise((r) => {
        const t = setTimeout(() => { try { roomsProc.kill("SIGKILL"); } catch { /* ignore */ } r(); }, 4_000);
        roomsProc.once("exit", () => { clearTimeout(t); r(); });
      });
    }
    rmSync(tmpDir, { recursive: true, force: true });
  };

  try {
    // 1. 套用真實本機 D1 遷移（含 feature_gates 表）
    runCommand("npx", ["wrangler", "d1", "migrations", "apply", "DB", "--local", "--persist-to", dbPersist]);
    setRoomsGate("on", null, { local: true, persistTo: dbPersist });

    // 2. 啟動真實 rooms Durable Object Worker
    const roomsPort = await freePort();
    const roomsLogs = [];
    roomsProc = spawn(
      "npx",
      ["wrangler", "dev", "-c", "wrangler.dev.toml", "--port", String(roomsPort), "--ip", "127.0.0.1", "--persist-to", roomsPersist],
      { cwd: path.join(ROOT, "rooms"), stdio: ["ignore", "pipe", "pipe"] },
    );
    roomsProc.stdout.on("data", (d) => roomsLogs.push(String(d)));
    roomsProc.stderr.on("data", (d) => roomsLogs.push(String(d)));

    const roomsOrigin = `http://127.0.0.1:${roomsPort}`;
    const deadline = Date.now() + 25_000;
    let ready = false;
    while (Date.now() < deadline) {
      if (roomsProc.exitCode !== null) {
        throw new Error(`本機 rooms Worker 提前退出 (${roomsProc.exitCode}):\n${roomsLogs.join("")}`);
      }
      try {
        const r = await fetch(`${roomsOrigin}/dev/stats?code=PING`);
        if (r.ok) { ready = true; break; }
      } catch { /* retrying */ }
      await sleep(300);
    }
    if (!ready) throw new Error(`等待本機 rooms Worker 就緒逾時：\n${roomsLogs.join("")}`);

    // 3. 啟動本機主站模擬閘門：每次請求讀真實本機 D1 feature_gates.rooms，
    //    開關為 off 時對 /v1/rooms* 回 404，單人 /v1/cards 恆 200，通過時轉呼叫真實 rooms DO。
    const gatePort = await freePort();
    const readGateLive = () => readRoomsGate({ local: true, persistTo: dbPersist }).mode;

    const readJson = (req) => new Promise((resolve, reject) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); }
        catch (e) { reject(e); }
      });
      req.on("error", reject);
    });

    server = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${gatePort}`);
      try {
        // 單人遊玩端點（不受 rooms 總開關影響）
        if (req.method === "GET" && url.pathname === "/v1/cards") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ cards: [{ id: 1, name: "local-single-player-card" }] }));
          return;
        }
        // 唯讀邀請查詢（受 feature_gates.rooms 保護）
        if (req.method === "GET" && /^\/v1\/rooms\/[A-Z0-9]+\/invite$/.test(url.pathname)) {
          if (readGateLive() === "off") {
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "not_found" }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ kind: "open" }));
          return;
        }
        // 聯機入口（受 feature_gates.rooms 保護）
        if (url.pathname === "/v1/rooms" || /^\/v1\/rooms\/[A-Z0-9]+\/enter$/.test(url.pathname)) {
          if (readGateLive() === "off") {
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "not_found" }));
            return;
          }
          const auth = req.headers.authorization ?? "";
          const account = auth.includes("host") ? "local_qa_host" : "local_qa_guest";
          const name = auth.includes("host") ? "DrillHost" : "DrillGuest";
          const body = await readJson(req);
          const enterPayload = url.pathname === "/v1/rooms"
            ? { account, name, version: "1", create: body.options ?? { capacity: 4 } }
            : { account, name, version: "1", code: url.pathname.split("/")[3], spectator: false };
          const up = await fetch(`${roomsOrigin}/dev/enter`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(enterPayload),
          });
          const text = await up.text();
          res.writeHead(up.status, { "Content-Type": "application/json" });
          res.end(text);
          return;
        }
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "not_found" }));
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: String(err) }));
      }
    });

    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(gatePort, "127.0.0.1", resolve);
    });

    return {
      site: `http://127.0.0.1:${gatePort}`,
      dbPersist,
      hostToken: "local-host-token",
      guestToken: "local-guest-token",
      card: "1",
      stop: cleanup,
    };
  } catch (err) {
    await cleanup().catch(() => undefined);
    throw err;
  }
}

async function apiJson(site, pathname, { method = "GET", token, body } = {}) {
  const res = await fetch(`${site}${pathname}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

export async function runDrill(opts, hooks = {}) {
  const startedAt = Date.now();
  const steps = [];
  const recordStep = (name, ok, detail, ms) => {
    steps.push({ name, ok, detail, ms });
  };
  const readGateFn = hooks.readGate ?? readRoomsGate;
  const setGateFn = hooks.setGate ?? setRoomsGate;
  const apiFn = hooks.api ?? apiJson;
  const connectWsFn = hooks.connectWs ?? connectRoomWs;
  const sleepFn = hooks.sleep ?? sleep;

  let rig = null;
  let originalGate = null;
  // 只有在階段 2 真的切過 off、且階段 4 尚未還原成功時，finally 才代為還原，
  // 避免階段 4 已經還原成功後，finally 又覆蓋中途因事故被人工切關的開關。
  let needsRestore = false;
  let hostWs = null;
  let guestWs = null;
  let hostWsB = null;

  try {
    const local = opts.mode === "local";
    if (local) {
      const t0 = Date.now();
      rig = await startLocalRig();
      recordStep("boot_local_rig", true, `site=${rig.site}`, Date.now() - t0);
    }

    const site = local ? rig.site : opts.site;
    const hostToken = local ? rig.hostToken : opts.hostToken;
    const guestToken = local ? rig.guestToken : opts.guestToken;
    const card = local ? rig.card : opts.card;
    const gateTarget = { local, persistTo: rig?.dbPersist };

    originalGate = readGateFn(gateTarget);
    if (!local && originalGate.mode === "off") {
      throw new Error("目前正式站 feature_gates.rooms 已是 off，請先切為 group <分組> 或 on 再進行關閉演練。");
    }

    // 階段 1：關閉前——單人正常、開 Room A、兩人連線互傳訊息
    const t1 = Date.now();
    const spBefore = await apiFn(site, "/v1/cards?limit=1");
    if (spBefore.status !== 200) throw new Error(`關閉前單人端點異常：HTTP ${spBefore.status}`);

    const openA = await apiFn(site, "/v1/rooms", {
      method: "POST",
      token: hostToken,
      body: { card, options: { capacity: 4 } },
    });
    if (openA.status !== 200 || !openA.data?.code || !openA.data?.ticket || !openA.data?.url) {
      throw new Error(`關閉前開 Room A 失敗：HTTP ${openA.status} ${JSON.stringify(openA.data)}`);
    }
    const roomACode = openA.data.code;
    const joinA = await apiFn(site, `/v1/rooms/${roomACode}/enter`, {
      method: "POST",
      token: guestToken,
      body: { spectator: false },
    });
    if (joinA.status !== 200 || !joinA.data?.ticket) {
      throw new Error(`關閉前客人進 Room A 失敗：HTTP ${joinA.status} ${JSON.stringify(joinA.data)}`);
    }

    hostWs = await connectWsFn(openA.data.url, openA.data.ticket, "hostA");
    guestWs = await connectWsFn(joinA.data.url, joinA.data.ticket, "guestA");
    const preMsg = `drill-before-off-${Date.now()}`;
    const guestRecvPre = guestWs.waitMessage(preMsg);
    await hostWs.sendText(preMsg);
    await guestRecvPre;
    recordStep("stage1_before_off", true, `Room A opened, 2 WS connected & exchanged message, single-player HTTP 200`, Date.now() - t1);

    // 階段 2：切關（feature_gates.rooms = off）
    // 先輪詢唯讀 GET /invite 等節點快取過期（不產生孤兒房間與 R2 快照），確認 404 後再驗 POST /rooms 與 /enter（皆容許短暫多節點快取落差）。
    const t2 = Date.now();
    needsRestore = true;
    setGateFn("off", null, gateTarget);
    const offDeadline = Date.now() + opts.propagationTimeoutMs;
    const wait404 = async (fn, label) => {
      let last = null;
      while (Date.now() <= offDeadline) {
        last = await fn();
        if (last.status === 404) return last;
        await sleepFn(local ? 100 : 2_000);
      }
      throw new Error(`切關後 ${label} 未被 404 擋下：HTTP ${last?.status}`);
    };
    await wait404(() => apiFn(site, `/v1/rooms/${roomACode}/invite`, { token: hostToken }), "GET /v1/rooms/:code/invite");
    await wait404(
      () => apiFn(site, "/v1/rooms", { method: "POST", token: hostToken, body: { card, options: { capacity: 4 } } }),
      "POST /v1/rooms",
    );
    await wait404(
      () => apiFn(site, `/v1/rooms/${roomACode}/enter`, { method: "POST", token: guestToken, body: { spectator: false } }),
      "POST /v1/rooms/:code/enter",
    );
    recordStep("stage2_gate_off_blocks_new", true, `GET /invite -> 404, POST /v1/rooms -> 404, POST /v1/rooms/:code/enter -> 404`, Date.now() - t2);

    // 階段 3：關閉期間——進行中 Room A 雙向照玩、單人照常 200
    const t3 = Date.now();
    const duringMsg1 = `drill-while-off-h2g-${Date.now()}`;
    const guestRecvDuring = guestWs.waitMessage(duringMsg1);
    await hostWs.sendText(duringMsg1);
    await guestRecvDuring;

    const duringMsg2 = `drill-while-off-g2h-${Date.now()}`;
    const hostRecvDuring = hostWs.waitMessage(duringMsg2);
    await guestWs.sendText(duringMsg2);
    await hostRecvDuring;

    const spDuring = await apiFn(site, "/v1/cards?limit=1");
    if (spDuring.status !== 200) throw new Error(`關閉期間單人端點受影響：HTTP ${spDuring.status}`);
    recordStep("stage3_active_room_and_single_player_ok", true, `Room A bidirectional WS ok while gate=off; single-player HTTP 200`, Date.now() - t3);

    // 階段 4：還原原開關狀態——可再次開 Room B 並連線傳訊
    const t4 = Date.now();
    setGateFn(originalGate.mode, originalGate.group, gateTarget);
    needsRestore = false;
    const onDeadline = Date.now() + opts.propagationTimeoutMs;
    let openB = null;
    while (Date.now() <= onDeadline) {
      openB = await apiFn(site, "/v1/rooms", {
        method: "POST",
        token: hostToken,
        body: { card, options: { capacity: 4 } },
      });
      if (openB.status === 200 && openB.data?.code && openB.data?.ticket) break;
      await sleepFn(local ? 100 : 2_000);
    }
    if (!openB || openB.status !== 200 || !openB.data?.ticket) {
      throw new Error(`還原開關後開 Room B 失敗：HTTP ${openB?.status}`);
    }
    hostWsB = await connectWsFn(openB.data.url, openB.data.ticket, "hostB");
    await hostWsB.sendText(`drill-after-restore-${Date.now()}`);
    recordStep("stage4_restore_allows_new_room", true, `restored gate=${originalGate.mode}${originalGate.group ? `:${originalGate.group}` : ""}, Room B opened & WS ok`, Date.now() - t4);

    return {
      ok: true,
      mode: opts.mode,
      totalMs: Date.now() - startedAt,
      originalGate,
      steps,
    };
  } finally {
    hostWs?.close();
    guestWs?.close();
    hostWsB?.close();
    // 只有在階段 2 切過 off 且階段 4 尚未還原成功時才補做一次還原，絕不覆蓋階段 4 之後的人工關閘。
    if (opts.mode === "prod" && needsRestore && originalGate) {
      try {
        setGateFn(originalGate.mode, originalGate.group, { local: false });
      } catch (restoreErr) {
        console.error("警告：還原正式站 feature_gates.rooms 失敗，請立即手動檢查：", restoreErr);
      }
    }
    if (rig) await rig.stop().catch(() => undefined);
  }
}

async function main() {
  const parsed = parseDrillArgs(process.argv.slice(2));
  if (parsed.help) {
    console.log("用法：node scripts/drill-rooms-killswitch.mjs --mode local | --mode prod --confirm-prod --site <url> --card <id> --host-token <t1> --guest-token <t2>");
    process.exit(0);
  }
  if (parsed.error) {
    console.error(parsed.error);
    process.exit(2);
  }
  const receipt = await runDrill(parsed.opts);
  if (parsed.opts.json) {
    console.log(JSON.stringify(receipt, null, 2));
  } else {
    console.log(`\n[kill-switch drill] PASS (${receipt.mode}, ${receipt.totalMs} ms)`);
    for (const s of receipt.steps) {
      console.log(`  ✔ ${s.name} (${s.ms} ms): ${s.detail}`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error("[kill-switch drill] FAIL:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
