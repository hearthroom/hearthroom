/**
 * 用桌面 Chrome 凍結分頁，模擬手機把 App 切到背景。只是模擬：真機還可能更早或更晚停住網頁。
 *   node freeze.mjs <房間服務> <freeze-page 打包檔>
 */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
const [, , base, pageJs] = process.argv;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const server = createServer(async (req, res) => {
  if (req.url === "/page.js") return res.end(readFileSync(pageJs));
  if (req.url !== "/dev/enter") { res.setHeader("content-type", "text/html"); return res.end(`<script>WS=${JSON.stringify(base.replace("http", "ws"))}</script><script src=/page.js></script>`); }
  const chunks = []; for await (const c of req) chunks.push(c);
  const r = await fetch(`${base}/dev/enter`, { method: "POST", body: Buffer.concat(chunks) });
  res.statusCode = r.status; res.end(await r.text());
}).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const profile = mkdtempSync(path.join(tmpdir(), "room-freeze-"));
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], { stdio: "ignore" });
process.on("exit", () => chrome.kill());
let port; for (let i = 0; i < 100 && !port; i += 1) { await wait(100); try { port = readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch { /* 還沒起來 */ } }
async function run(told) {
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?http://127.0.0.1:${server.address().port}/`, { method: "PUT" })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
  let n = 0; const waiting = new Map(); ws.onmessage = (e) => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m.result); };
  const cdp = (method, params = {}) => new Promise((r) => { waiting.set(++n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const js = async (expression) => (await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result.value;
  await wait(800);
  const code = await js("room.create({ capacity: 4 }).then((i) => i.code)");
  const other = await (await fetch(`${base}/dev/enter`, { method: "POST", body: JSON.stringify({ account: `o${told}`, name: "other", code }) })).json();
  const sock = new WebSocket(other.url, ["room.v1", other.ticket]);
  const leads = []; let since = 0;
  sock.onmessage = (e) => { if (e.data === "pong") return; const f = JSON.parse(e.data); if (f.t === "lead") leads.push(Math.round((Date.now() - since) / 100) / 10); };
  await new Promise((r) => { sock.onopen = r; }); sock.send(JSON.stringify({ t: "hello", since: 0 })); sock.send(JSON.stringify({ t: "page", hidden: false }));
  const ping = setInterval(() => sock.send("ping"), 5000);
  await wait(1000);
  since = Date.now();
  if (told) await js("socket.hidden(true)");
  await cdp("Page.setWebLifecycleState", { state: "frozen" });
  await wait(35_000);
  await cdp("Page.setWebLifecycleState", { state: "active" });
  const back = Date.now(); let state = "";
  while (Date.now() - back < 12_000 && state !== "online") { await wait(100); state = await js("room.connection()"); }
  await wait(3000);
  const result = { told, leadMovedAfterSeconds: leads, connectionAfterReturn: await js("room.connection()"), leadAfterReturn: await js("room.lead.get().self"), events: await js("log.slice(-6).map((x) => x.slice(1).join(':'))") };
  clearInterval(ping); sock.close(); ws.close();
  return result;
}
console.log(JSON.stringify(await Promise.all([run(true), run(false)]), null, 1));
process.exit(0);
