<script setup lang="ts">
/**
 * 聖誕主題的動效畫布（從原型 christmas-skins.html 搬來）：三層雪加冰晶、光斑、星芒、雪夜的流星、
 * 花環彩燈（四種節奏輪流）、彩紙。App.vue 只在「套著主題、擁有動態版、沒關動效」時用 defineAsyncComponent 載入，
 * 平常的人不下載這段。彩紙由 window 上的 skin:burst 事件觸發（detail 是畫面座標 x、y 與數量 n）。
 */
import { onBeforeUnmount, onMounted, ref } from "vue";
import { useAppearance, type Skin } from "@/lib/appearance";
import { SKIN_BULBS } from "@/lib/skin-bulbs";

type Glow = HTMLCanvasElement | ImageBitmap;
const FXCFG: Record<Skin, { snow: number; bulbs: string[]; paper: string[]; bokeh: [string, string] }> = {
  red: { snow: 0.85, bulbs: ["gold", "red", "green", "gold", "blue", "white"], paper: ["#f4dfae", "#e23b4e", "#2fa866", "#ffffff", "#d6ae66"], bokeh: ["gold", "rose"] },
  night: { snow: 1.25, bulbs: ["white", "ice", "gold", "ice", "white", "blue"], paper: ["#e8c98a", "#9fc4ff", "#ffffff", "#5b8cff", "#f4dfae"], bokeh: ["ice", "gold"] },
  warm: { snow: 0.7, bulbs: ["gold", "red", "amber", "green", "gold", "white"], paper: ["#e6b85a", "#c8452f", "#3f8f55", "#fff2e0", "#f0cf8a"], bokeh: ["gold", "amber"] },
};
const RGB: Record<string, string> = { gold: "255,208,110", red: "255,76,64", green: "90,240,130", blue: "96,165,255", white: "255,246,226", ice: "176,218,255", rose: "255,150,170", amber: "255,160,70" };

const { skin } = useAppearance();
const canvas = ref<HTMLCanvasElement | null>(null);

/** 預先畫好的柔邊圓：雪、燈、光斑、碎光都貼這張，比每格重畫漸層省 */
function glow(c: string, soft: number): Glow {
  const cv = document.createElement("canvas"); cv.width = cv.height = 64;
  const x = cv.getContext("2d")!;
  const gr = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, `rgba(${c},1)`); gr.addColorStop(soft, `rgba(${c},.55)`); gr.addColorStop(1, `rgba(${c},0)`);
  x.fillStyle = gr; x.fillRect(0, 0, 64, 64);
  return cv;
}
const GLOW: Record<string, Glow> = {};
let SP_SNOW: Glow, SP_NEAR: Glow, SP_STAR: Glow;
function sprites() {
  for (const k in RGB) GLOW[k] = glow(RGB[k], 0.25);
  SP_SNOW = glow("255,255,255", 0.45); SP_NEAR = glow("255,255,255", 0.1);
  // 四芒星：兩條細長的光加兩條短斜光
  SP_STAR = document.createElement("canvas"); SP_STAR.width = SP_STAR.height = 128;
  const x = SP_STAR.getContext("2d")!; x.globalCompositeOperation = "lighter";
  const arm = (rot: number, len: number, th: number) => { x.save(); x.translate(64, 64); x.rotate(rot); x.scale(len, th); x.drawImage(GLOW.white, -64, -64, 128, 128); x.restore(); };
  arm(0, 1, 0.07); arm(Math.PI / 2, 1, 0.07); arm(Math.PI / 4, 0.5, 0.05); arm(-Math.PI / 4, 0.5, 0.05); arm(0, 0.3, 0.3);
}
/** 貼圖轉成 ImageBitmap：畫的時候不用每次從 canvas 取像素（低階手機上 drawImage 是最大宗） */
async function bitmaps() {
  if (typeof createImageBitmap !== "function") return;
  const keys = Object.keys(GLOW);
  const [snow, near, star, ...rest] = await Promise.all([SP_SNOW, SP_NEAR, SP_STAR, ...keys.map((k) => GLOW[k])].map((c) => createImageBitmap(c)));
  SP_SNOW = snow; SP_NEAR = near; SP_STAR = star; keys.forEach((k, i) => { GLOW[k] = rest[i]; });
  // 光斑記著舊的貼圖，重撒一次
  seeded = null;
}
/** 四種真實冰晶，一條 4×1 */
const flakeImg = new Image();

interface Flake { x: number; y: number; layer: number; ph: number; sp: number; sw: number; rot: number; vr: number; k: number; r: number; vy: number; a: number }
interface Part { x: number; y: number; vx: number; vy: number; life: number; ttl: number; col?: string; w?: number; h?: number; rot?: number; vr?: number; fl?: number; vf?: number; ph?: number; r?: number; sp?: Glow; star?: boolean }
let W = 0, H = 0, DPR = 1, flakes: Flake[] = [], parts: Part[] = [];
let rings: { x: number; y: number; life: number; ttl: number; r: number }[] = [];
let glints: { x: number; y: number; life: number; ttl: number; r: number; rot: number }[] = [];
let bokeh: { x: number; y: number; r: number; a: number; vx: number; vy: number; ph: number; sp: Glow }[] = [];
let meteor: { x: number; y: number; vx: number; vy: number; life: number; ttl: number } | null = null, nextMeteor = 3;

/** 遠、中、近（失焦）、冰晶 */
function mkFlake(any: boolean): Flake {
  const z = Math.random(), layer = z < 0.5 ? 0 : z < 0.8 ? 1 : z < 0.9 ? 2 : 3;
  const f = { x: Math.random() * W, y: any ? Math.random() * H : -30 - Math.random() * 60, layer, ph: Math.random() * 6.28, sp: 0.35 + Math.random() * 0.8, sw: 6 + Math.random() * 22, rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 1.2, k: (Math.random() * 4) | 0, r: 0, vy: 0, a: 0 };
  if (layer === 0) Object.assign(f, { r: 0.9 + Math.random() * 1.1, vy: 18 + Math.random() * 10, a: 0.6 });
  else if (layer === 1) Object.assign(f, { r: 1.8 + Math.random() * 1.8, vy: 34 + Math.random() * 18, a: 0.9 });
  else if (layer === 2) Object.assign(f, { r: 7 + Math.random() * 7, vy: 70 + Math.random() * 30, a: 0.2 });
  else Object.assign(f, { r: 7 + Math.random() * 9, vy: 30 + Math.random() * 24, a: 0.92 });
  return f;
}
function reseed() {
  const cv = canvas.value; if (!cv) return;
  DPR = Math.min(devicePixelRatio || 1, 1.5); W = innerWidth; H = innerHeight;
  cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR);
  const cfg = skin.value && FXCFG[skin.value];
  if (!cfg) { flakes = []; bokeh = []; return; }
  flakes = Array.from({ length: Math.min(380, Math.round((W * H / 4000) * cfg.snow * density)) }, () => mkFlake(true));
  bokeh = Array.from({ length: W < 700 ? 6 : 14 }, (_, i) => ({ x: Math.random() * W, y: Math.random() * H, r: 40 + Math.random() * 80, a: 0.05 + Math.random() * 0.08, vx: (Math.random() - 0.5) * 10, vy: -(4 + Math.random() * 10), ph: Math.random() * 6.28, sp: GLOW[cfg.bokeh[i % 2]] }));
}
function paper(x: number, y: number, vx: number, vy: number, ttl: number, i: number, pal: string[]): Part {
  const a = Math.random() * 6.28;
  return { x, y, vx, vy, life: 0, ttl, col: pal[i % pal.length], w: 5 + Math.random() * 6, h: 8 + Math.random() * 8, rot: a, vr: (Math.random() - 0.5) * 10, fl: a, vf: 5 + Math.random() * 9, ph: a };
}
/** 從一點炸開：一圈光、碎光、星芒、彩紙，再從上面撒一陣 */
function burst(e: Event) {
  const cfg = skin.value && FXCFG[skin.value]; if (!cfg) return;
  const { x, y, n = 120 } = (e as CustomEvent<{ x: number; y: number; n?: number }>).detail ?? {};
  if (typeof x !== "number" || typeof y !== "number") return;
  const gl = [GLOW.gold, GLOW.white, GLOW[cfg.bokeh[0]]];
  rings.push({ x, y, life: 0, ttl: 0.7, r: Math.min(280, n * 2.2) });
  for (let i = 0; i < n; i++) {
    const a = Math.random() * 6.28, v = 120 + Math.random() * 420, vx = Math.cos(a) * v, vy = Math.sin(a) * v - 200;
    if (i % 2) parts.push(paper(x, y, vx, vy, 1.6 + Math.random() * 1.6, i, cfg.paper));
    else parts.push({ x, y, vx: vx * 0.8, vy: vy * 0.8, life: 0, ttl: 0.8 + Math.random() * 0.9, r: 2 + Math.random() * 5, sp: gl[i % 3], star: i % 8 === 0 });
  }
  for (let i = 0; i < n * 0.6; i++) {
    // 觸發後自己從清單拿掉，連續簽到不會越積越多
    const t = setTimeout(() => { timers.delete(t); parts.push(paper(Math.random() * W, -12, (Math.random() - 0.5) * 120, 60 + Math.random() * 160, 3.2 + Math.random() * 2, i, cfg.paper)); }, Math.random() * 1400);
    timers.add(t);
  }
}
const timers = new Set<ReturnType<typeof setTimeout>>();
const hash = (n: number) => { const s = Math.sin(n * 127.1) * 43758.5453; return s - Math.floor(s); };
/** 彩燈四種節奏輪流：各自閃、跑馬、交替、一起呼吸 */
function bulbV(mode: number, i: number, px: number, t: number, h: number) {
  if (mode === 0) { const a = 0.5 + 0.5 * Math.sin(t * (1.6 + h * 3.2) + h * 40); return a * a; }
  if (mode === 1) { const a = 0.5 + 0.5 * Math.sin(t * 4.4 - px * 0.022); return a * a * a; }
  if (mode === 2) { const a = 0.5 + 0.5 * Math.sin(t * 4.2 + i * Math.PI); return a * a; }
  return 0.5 + 0.5 * Math.sin(t * 2.6);
}
/** 花環：尺寸與是否在畫面上交給觀察者記著，每格不去讀版面（每格讀會逼瀏覽器重排） */
const garlands = new Map<HTMLElement, { cv: HTMLCanvasElement; cw: number; ch: number; on: boolean }>();
let sizeObs: ResizeObserver | null = null, viewObs: IntersectionObserver | null = null, garlandScan = -Infinity;
function scanGarlands(now: number) {
  if (now - garlandScan < 1000) return; garlandScan = now;
  for (const el of garlands.keys()) if (!el.isConnected) { sizeObs?.unobserve(el); viewObs?.unobserve(el); garlands.delete(el); }
  for (const el of document.querySelectorAll<HTMLElement>(".skin-garland")) {
    const cv = el.querySelector("canvas"); if (!cv || garlands.has(el)) continue;
    garlands.set(el, { cv, cw: el.clientWidth, ch: el.clientHeight, on: false }); sizeObs?.observe(el); viewObs?.observe(el);
  }
}
function drawGarland(gl: { cv: HTMLCanvasElement; cw: number; ch: number; on: boolean }, t: number, s: Skin) {
  const { cv, cw, ch } = gl; if (!gl.on || !cw || !ch) return;
  if (cv.width !== Math.round(cw * DPR) || cv.height !== Math.round(ch * DPR)) { cv.width = Math.round(cw * DPR); cv.height = Math.round(ch * DPR); }
  const g = cv.getContext("2d")!; g.setTransform(DPR, 0, 0, DPR, 0, 0); g.clearRect(0, 0, cw, ch); g.globalCompositeOperation = "lighter";
  const tile = SKIN_BULBS[s], pal = FXCFG[s].bulbs, tw = (ch * tile.w) / tile.h;
  let x0 = ((cw - tw) / 2) % tw; if (x0 > 0) x0 -= tw;
  const dense = tile.pts.length > 40, SEG = 7, m = Math.floor(t / SEG) % 4, f = t % SEG, mix = f > SEG - 1 ? f - (SEG - 1) : 0;
  for (let k = 0, x = x0; x < cw; x += tw, k++) for (let i = 0; i < tile.pts.length; i++) {
    const px = x + tile.pts[i][0] * tw, py = tile.pts[i][1] * ch; if (px < -30 || px > cw + 30) continue;
    const h = hash(k * 131 + i * 17 + 3); let v = bulbV(m, i, px, t, h); if (mix) v += (bulbV((m + 1) % 4, i, px, t, h) - v) * mix; v = 0.14 + 0.86 * v;
    const R = ch * (dense ? 0.1 : 0.19) * (0.7 + 0.6 * v); g.globalAlpha = v;
    g.drawImage(GLOW[pal[(i + k * 3) % pal.length]], px - R, py - R, R * 2, R * 2);
    if (v > 0.8) { const S = R * (dense ? 1.5 : 1.9); g.globalAlpha = (v - 0.8) * 4.2; g.drawImage(SP_STAR, px - S, py - S, S * 2, S * 2); }
  }
  g.globalAlpha = 1; g.globalCompositeOperation = "source-over";
}

let raf = 0, last = 0, seeded: Skin | null = null;
/** 手機（粗指標或窄螢幕）跑 30 fps：雪與彩燈看不出差別，主執行緒省一半 */
let minGap = 0;
/** 雪量倍率：低階裝置一開始就減半；每格畫太久（平均超過 6ms）再減半，最少到 1/4 */
let density = 1, cost = 0;
function budget(ms: number) {
  cost = cost * 0.95 + ms * 0.05;
  if (cost > 6 && density > 0.25) { density /= 2; cost = 0; seeded = null; }
}
function frame(now: number) {
  raf = requestAnimationFrame(frame);
  if (now - last < minGap) return;
  const t0 = performance.now();
  const dt = Math.min(0.05, (now - last) / 1000), t = now / 1000; last = now;
  const s = skin.value, c = canvas.value?.getContext("2d");
  if (!s || !c) return;
  if (seeded !== s) { seeded = s; reseed(); }
  c.setTransform(DPR, 0, 0, DPR, 0, 0); c.clearRect(0, 0, W, H);
  // 光斑：大顆、很淡、慢慢往上飄
  c.globalCompositeOperation = "lighter";
  for (const b of bokeh) {
    b.x += b.vx * dt; b.y += b.vy * dt; if (b.y < -b.r) b.y = H + b.r; if (b.x < -b.r) b.x = W + b.r; else if (b.x > W + b.r) b.x = -b.r;
    c.globalAlpha = b.a * (0.6 + 0.4 * Math.sin(t * 0.7 + b.ph)); c.drawImage(b.sp, b.x - b.r, b.y - b.r, b.r * 2, b.r * 2);
  }
  // 雪：平常有微風，每隔十幾秒來一陣大的
  c.globalCompositeOperation = "source-over";
  const gust = Math.pow(Math.max(0, Math.sin(t * 0.5)), 10) * 70 * (Math.sin(t * 0.07) > 0 ? 1 : -1), wind = Math.sin(t * 0.13) * 16 + Math.sin(t * 0.05 + 1) * 10 + gust;
  for (const f of flakes) {
    f.y += f.vy * dt; f.x += (wind * (0.4 + f.layer * 0.35) + Math.cos(t * f.sp + f.ph) * f.sw) * dt;
    if (f.y > H + 30) Object.assign(f, mkFlake(false)); if (f.x < -30) f.x = W + 20; else if (f.x > W + 30) f.x = -20;
    c.globalAlpha = f.a;
    if (f.layer === 3 && flakeImg.naturalWidth) {
      f.rot += f.vr * dt; const S = flakeImg.naturalHeight;
      c.save(); c.translate(f.x, f.y); c.rotate(f.rot); c.scale(1, 0.7 + 0.3 * Math.cos(t * f.sp * 1.6 + f.ph)); c.drawImage(flakeImg, f.k * S, 0, S, S, -f.r, -f.r, f.r * 2, f.r * 2); c.restore();
    } else { const R = f.r * (f.layer === 2 ? 2.4 : 1.7); c.drawImage(f.layer === 2 ? SP_NEAR : SP_SNOW, f.x - R, f.y - R, R * 2, R * 2); }
  }
  // 彩紙（不疊加），順便把碎光的位置也往前推
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i]; p.life += dt; if (p.life > p.ttl || p.y > H + 40) { parts.splice(i, 1); continue; }
    if (p.col) { if (p.vy < 0) p.vy *= 1 - 2.2 * dt; p.vy = Math.min(p.vy + 520 * dt, 230); p.vx = p.vx * (1 - 1.8 * dt) + Math.cos(t * 3 + p.ph!) * 40 * dt; p.rot! += p.vr! * dt; p.fl! += p.vf! * dt; }
    else { p.vy += 420 * dt; p.vx *= 0.985; }
    p.x += p.vx * dt; p.y += p.vy * dt;
    if (p.col) { c.globalAlpha = Math.min(1, (1 - p.life / p.ttl) * 3); c.save(); c.translate(p.x, p.y); c.rotate(p.rot!); c.scale(1, Math.cos(p.fl!)); c.fillStyle = p.col; c.fillRect(-p.w! / 2, -p.h! / 2, p.w!, p.h!); c.restore(); }
  }
  c.globalCompositeOperation = "lighter";
  for (const p of parts) { if (p.col) continue; const k = 1 - p.life / p.ttl, R = p.r! * (1 + k) * (p.star ? 2.6 : 1); c.globalAlpha = k; c.drawImage(p.star ? SP_STAR : p.sp!, p.x - R, p.y - R, R * 2, R * 2); }
  // 星芒：隨機亮一下，偏畫面上半
  if (Math.random() < dt * (W < 700 ? 4 : 9)) glints.push({ x: Math.random() * W, y: Math.random() * Math.random() * H, life: 0, ttl: 0.6 + Math.random() * 0.9, r: 7 + Math.random() * 16, rot: (Math.random() - 0.5) * 0.6 });
  for (let i = glints.length - 1; i >= 0; i--) {
    const g = glints[i]; g.life += dt; if (g.life > g.ttl) { glints.splice(i, 1); continue; }
    const k = Math.sin((Math.PI * g.life) / g.ttl), R = g.r * k;
    c.globalAlpha = k * 0.9; c.save(); c.translate(g.x, g.y); c.rotate(g.rot + g.life * 0.5); c.drawImage(SP_STAR, -R, -R, R * 2, R * 2); c.restore();
  }
  // 雪夜才有的流星
  if (s === "night") {
    nextMeteor -= dt;
    if (nextMeteor <= 0 && !meteor) { const dir = Math.random() < 0.5 ? 1 : -1; meteor = { x: dir > 0 ? Math.random() * W * 0.5 : W * (0.5 + Math.random() * 0.5), y: 60 + Math.random() * H * 0.25, vx: dir * (520 + Math.random() * 260), vy: 170 + Math.random() * 90, life: 0, ttl: 0.9 }; nextMeteor = 4 + Math.random() * 5; }
    if (meteor) {
      const m = meteor; m.life += dt; m.x += m.vx * dt; m.y += m.vy * dt; const k = Math.sin(Math.PI * Math.min(1, m.life / m.ttl)), L = 0.24;
      const gr = c.createLinearGradient(m.x, m.y, m.x - m.vx * L, m.y - m.vy * L); gr.addColorStop(0, `rgba(255,250,235,${0.95 * k})`); gr.addColorStop(1, "rgba(255,250,235,0)");
      c.globalAlpha = 1; c.strokeStyle = gr; c.lineWidth = 2; c.lineCap = "round"; c.beginPath(); c.moveTo(m.x, m.y); c.lineTo(m.x - m.vx * L, m.y - m.vy * L); c.stroke();
      c.globalAlpha = k; c.drawImage(SP_STAR, m.x - 18, m.y - 18, 36, 36); if (m.life > m.ttl) meteor = null;
    }
  }
  // 炸開時的那一圈光
  for (let i = rings.length - 1; i >= 0; i--) {
    const r = rings[i]; r.life += dt; if (r.life > r.ttl) { rings.splice(i, 1); continue; }
    const k = r.life / r.ttl, e = 1 - Math.pow(1 - k, 3);
    c.globalAlpha = (1 - k) * 0.9; c.strokeStyle = "rgb(255,236,190)"; c.lineWidth = 10 * (1 - k) + 1; c.beginPath(); c.arc(r.x, r.y, r.r * e, 0, 6.28); c.stroke();
    const R = r.r * 0.9 * (0.4 + e); c.globalAlpha = (1 - k) * (1 - k) * 0.8; c.drawImage(GLOW.white, r.x - R, r.y - R, R * 2, R * 2);
  }
  c.globalAlpha = 1; c.globalCompositeOperation = "source-over";
  scanGarlands(now);
  for (const gl of garlands.values()) drawGarland(gl, t, s);
  budget(performance.now() - t0);
}

onMounted(() => {
  // 無 2D canvas（停用硬體加速或測試環境）時直接不畫
  if (!document.createElement("canvas").getContext("2d")) return;
  sprites();
  void bitmaps().catch(() => undefined);
  flakeImg.src = "/skins/xmas/flakes.webp";
  minGap = matchMedia("(pointer: coarse)").matches || innerWidth < 700 ? 1000 / 30 - 4 : 0;
  const nav = navigator as Navigator & { deviceMemory?: number };
  density = (navigator.hardwareConcurrency || 8) <= 4 || (nav.deviceMemory ?? 8) <= 4 ? 0.5 : 1;
  if (typeof ResizeObserver === "function") sizeObs = new ResizeObserver((es) => { for (const e of es) { const g = garlands.get(e.target as HTMLElement); if (g) { g.cw = (e.target as HTMLElement).clientWidth; g.ch = (e.target as HTMLElement).clientHeight; } } });
  if (typeof IntersectionObserver === "function") viewObs = new IntersectionObserver((es) => { for (const e of es) { const g = garlands.get(e.target as HTMLElement); if (g) g.on = e.isIntersecting; } });
  last = performance.now();
  reseed();
  addEventListener("resize", reseed);
  addEventListener("skin:burst", burst);
  raf = requestAnimationFrame(frame);
});
onBeforeUnmount(() => {
  cancelAnimationFrame(raf);
  removeEventListener("resize", reseed);
  removeEventListener("skin:burst", burst);
  timers.forEach(clearTimeout); timers.clear();
  sizeObs?.disconnect(); viewObs?.disconnect(); sizeObs = viewObs = null; garlands.clear(); garlandScan = -Infinity;
  parts = []; rings = []; glints = []; meteor = null; seeded = null;
});
</script>

<template>
  <canvas ref="canvas" class="skin-fx" aria-hidden="true" />
</template>

<style scoped>
.skin-fx { position: fixed; inset: 0; width: 100%; height: 100%; z-index: 28; pointer-events: none; }
</style>
