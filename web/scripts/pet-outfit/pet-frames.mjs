#!/usr/bin/env node
/**
 * 桌寵自審：用站上同一個渲染器（src/pet/puppet.ts、driver.ts）在無頭 Chrome 裡把一套造型的每個參數、
 * 每個姿勢組與一段動作逐格畫出來，存成 PNG，再拼成檢查表與 GIF（設定集「桌寵」：調試）。
 *
 *   node web/scripts/pet-outfit/pet-frames.mjs xmas [out-dir]
 *
 * 輸出：每一格的 PNG（param-*、expr-*、set-*、phone-*、motion-*）與 motion.gif／motion.mp4（待機、轉頭、眨眼、
 * 說話、揮手、坐下、頭髮與披肩物理）；檢查表由 `outfit.py <name> review` 拼。需要 Google Chrome 與 ffmpeg。
 *
 * 指定組合模式（驗「某個表情加某個口型加轉頭」這類固定掃描沒涵蓋的組合；不跑整套掃描、不需要 ffmpeg）：
 *
 *   CASES='{"happymo":{"Expr_happy":1,"MouthOpen":0.8}}' AXS='[-1,0,1]' H=720 \
 *     node web/scripts/pet-outfit/pet-frames.mjs night-imp,day [out-dir]
 *
 * CASES 是「名稱 → 參數」，AXS 是要掃的 AngleX，H 是畫面高度（預設 480）；造型可用逗號列多套，輸出
 * <造型>-<名稱>-ax<值>.png。PETDIR 指到另一份 public/mascot/pet（例如 git archive 出來的舊版）就能拿同一組
 * 參數畫修前修後。表情貼片的嘴有沒有對齊口型用 align-mouth.py 量。
 */
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve, extname } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, "../..");
const pet = process.env.PETDIR ? resolve(process.env.PETDIR) : join(web, "public/mascot/pet");
const custom = process.env.CASES ? { cases: JSON.parse(process.env.CASES), axs: JSON.parse(process.env.AXS ?? "[0]"), h: Number(process.env.H ?? 480) } : null;
const skin = process.argv[2] ?? "xmas";
const out = resolve(process.argv[3] ?? join(process.env.HOME, ".cache/hearthroom-pet", skin, "frames"));
mkdirSync(out, { recursive: true });
const chrome = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const lib = (await build({
  stdin: { contents: `export { Rig, PetRenderer, compose } from "./src/pet/puppet.ts"; export { Driver } from "./src/pet/driver.ts";`, resolveDir: web, loader: "ts" },
  bundle: true, format: "iife", globalName: "Pet", write: false,
})).outputFiles[0].text;

// 頁面：照 pet-ui 的算法設畫布（四周留邊、貼圖先縮），逐格設參數、畫、POST 回來
const page = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#fff"><script>${lib}</script><script>
const SKIN = ${JSON.stringify(skin)};
const CUSTOM = ${JSON.stringify(custom)};
// 貼在淺色頁面底上再存（GIF 沒有半透明）；WebGL 畫完同一個 task 裡就讀，不必保留緩衝
function post(name, canvas) {
  const c = document.createElement("canvas"); c.width = canvas.width; c.height = canvas.height;
  const g = c.getContext("2d"); g.fillStyle = "#f7f1ee"; g.fillRect(0, 0, c.width, c.height); g.drawImage(canvas, 0, 0);
  return fetch("/save?name=" + encodeURIComponent(name), { method: "POST", body: c.toDataURL("image/png") });
}
async function rigFor(skin) {
  const skel = await (await fetch("/pet/skeleton.json")).json();
  const sk = await (await fetch("/pet/skin-" + skin + ".json")).json();
  return new Pet.Rig(Pet.compose(skel, sk));
}
async function view(skin, cssH, dpr) {
  const rig = await rigFor(skin);
  const [W, H] = rig.model.size, pad = [W * 0.4, H * 0.12], k = cssH / H;
  const c = document.createElement("canvas");
  c.width = Math.round((W + pad[0] * 2) * k * dpr); c.height = Math.round((H + pad[1] * 2) * k * dpr);
  document.body.append(c);
  const v = new Pet.PetRenderer(c, rig, pad);
  await v.load("/pet", Math.min(1, k * dpr * 1.5));
  return { rig, v, c };
}
const REST = { EyeOpen: 1 };
const SETS = ["book", "mug", "hips", "scope", "wave", "sit", "doze"];
const setP = (s, w = 1) => ({ ["Set_" + s]: w, HideArms: w >= 1 ? 1 : 0, HideLocks: w >= 1 ? 1 : 0, HideBody: w >= 1 && (s === "sit" || s === "doze") ? 1 : 0 });
const LIM = {
  AngleX: [-1, 1], AngleY: [-1, 1], AngleZ: [-10, 10], EyeX: [-1, 1], EyeY: [-1, 1], EyeOpen: [0, 0.5], MouthOpen: [0.5, 1],
  BodyZ: [-6, 6], Breath: [0, 1], ArmR: [-3, 12], ArmL: [-12, 3], ElbowR: [-15, 15], ElbowL: [-15, 15], WristR: [-15, 15], WristL: [-15, 15],
  LegR: [-8, 8], LegL: [-8, 8], KneeR: [-10, 10], KneeL: [-10, 10], Ponytail: [-14, 14], HairFront: [-4, 4], HairBack: [-6, 6],
  Skirt: [-5, 5], Cape: [-5, 5], Die: [-25, 25], Dangle: [-20, 20], Jump: [-70, 0], Squash: [-0.08, 0.08],
};
const EXPR = ["happy", "surprised", "pout", "shy", "sleepy", "dizzy", "wink", "peek"];
function pose(rig, p) { for (const k in rig.params) delete rig.params[k]; Object.assign(rig.params, REST, p); }
async function shoot(ctx, name, p) { pose(ctx.rig, p); ctx.v.draw(); await post(name, ctx.c); }
(async () => {
  if (CUSTOM) {
    for (const name of SKIN.split(",")) {
      const v = await view(name, CUSTOM.h, 1);
      for (const ax of CUSTOM.axs) for (const k in CUSTOM.cases) await shoot(v, name + "-" + k + "-ax" + ax, { ...CUSTOM.cases[k], AngleX: ax });
    }
    await fetch("/done", { method: "POST" });
    return;
  }
  const big = await view(SKIN, 480, 1);
  for (const [k, [a, b]] of Object.entries(LIM)) { await shoot(big, "param-" + k + "-a", { [k]: a }); await shoot(big, "param-" + k + "-b", { [k]: b }); }
  for (const e of EXPR) await shoot(big, "expr-" + e, { ["Expr_" + e]: 1 });
  await shoot(big, "rest", {});
  for (const s of SETS) { await shoot(big, "set-" + s, setP(s)); await shoot(big, "set-" + s + "-half", setP(s, 0.5)); }
  // 同一副骨架下的 day，當左右、比例的對照
  const ref = await view("day", 480, 1);
  await shoot(ref, "day-rest", {});
  for (const s of SETS) await shoot(ref, "day-set-" + s, setP(s));
  // 手機：132px 高、3 倍密度；探出時身體與頭往頁面歪（pet-ui 的 LEAN）
  const ph = await view(SKIN, 132, 3);
  await shoot(ph, "phone-rest", {});
  await shoot(ph, "phone-peek", { BodyZ: 14, AngleZ: 8.4 });
  await shoot(ph, "phone-wave", setP("wave"));
  await shoot(ph, "phone-happy", { Expr_happy: 1, MouthOpen: 0.8 });
  // 動作：30fps，真的 Driver（呼吸、眨眼、視線、說話）＋物理，中間插揮手、轉頭、被拎起來、坐下
  const mv = await view(SKIN, 360, 1);
  const d = new Pet.Driver(mv.rig, (() => { let s = 7; return () => (s = (s * 16807) % 2147483647) / 2147483647; })());
  const N = 330, dt = 1 / 30;
  for (let i = 0; i < N; i++) {
    const t = i * dt, p = mv.rig.params;
    d.state.look = t < 2 ? null : t < 4 ? [Math.sin(t * 2), Math.cos(t * 1.3) * 0.5] : null;
    d.state.talking = t > 4 && t < 5.5;
    const ramp = (a, b) => Math.max(0, Math.min(1, Math.min((t - a) / 0.12, (b - t) / 0.12)));
    const wave = ramp(5.6, 7.6), sit = ramp(8.2, 10.4);
    p.Dangle = t > 2 && t < 4 ? Math.sin((t - 2) * 5) * 18 * (4 - t) / 2 : 0;
    d.update(dt);
    Object.assign(p, { Set_wave: wave, Set_sit: sit, HideArms: wave >= 1 || sit >= 1 ? 1 : 0, HideLocks: wave >= 1 || sit >= 1 ? 1 : 0, HideBody: sit >= 1 ? 1 : 0 });
    if (wave > 0) p.ArmR = 0;
    if (t > 4 && t < 5.5) p.Expr_happy = 1; else p.Expr_happy = 0;
    if (Math.abs(t - 7.9) < dt / 2) mv.rig.kick("Skirt", 120), mv.rig.kick("Cape", 120), mv.rig.kick("Die", 300);
    mv.v.draw();
    await post("motion-" + String(i).padStart(4, "0"), mv.c);
  }
  await fetch("/done", { method: "POST" });
})().catch((e) => fetch("/done?error=" + encodeURIComponent(String(e && e.stack || e)), { method: "POST" }));
</script>`;

let finish;
const done = new Promise((r) => (finish = r));
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (req.method === "POST") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (url.pathname === "/save") writeFileSync(join(out, `${url.searchParams.get("name")}.png`), Buffer.from(body.split(",")[1], "base64"));
      if (url.pathname === "/done") finish(url.searchParams.get("error"));
      res.end("ok");
    });
    return;
  }
  if (url.pathname === "/") { res.setHeader("content-type", "text/html"); return res.end(page); }
  const f = join(pet, url.pathname.replace(/^\/pet\//, ""));
  if (!url.pathname.startsWith("/pet/") || !existsSync(f)) { res.statusCode = 404; return res.end(); }
  res.setHeader("content-type", { ".json": "application/json", ".webp": "image/webp", ".png": "image/png" }[extname(f)] ?? "application/octet-stream");
  res.end(readFileSync(f));
});
server.listen(0, "127.0.0.1", () => {
  const port = server.address().port;
  const profile = join(out, ".chrome");
  const c = spawn(chrome, ["--headless=new", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--no-first-run", `--user-data-dir=${profile}`, "--window-size=900,900", `http://127.0.0.1:${port}/`], { stdio: "ignore" });
  done.then((err) => {
    c.kill(); server.close();
    if (err) { console.error(err); process.exit(1); }
    assemble();
  });
});

function ff(...args) { const r = spawnSync("ffmpeg", ["-v", "error", "-y", ...args]); if (r.status) throw new Error(String(r.stderr)); }
// 動作：GIF（給 owner 看）與 mp4；檢查表由 outfit.py review 拼
function assemble() {
  if (custom) return console.log(out);
  ff("-framerate", "30", "-i", join(out, "motion-%04d.png"), "-vf", "fps=15,scale=360:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse", join(out, "motion.gif"));
  ff("-framerate", "30", "-i", join(out, "motion-%04d.png"), "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", "-pix_fmt", "yuv420p", join(out, "motion.mp4"));
  console.log(out);
}
