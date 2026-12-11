#!/usr/bin/env node
/**
 * 介紹頁素材轉檔（任務 2026-12-11-landing-page，ui.md §9）。
 *
 *   node scripts/landing-assets.mjs <美工素材目錄>
 *
 * 讀美工交的 PNG 原檔，照下表輸出 WebP 到 web/public/landing/：每個尺寸一份，
 * 品質由高往下試到檔案小於預算為止。原檔不進倉庫，只放轉好的圖；換一批新素材時
 * 用同樣的檔名放好再跑一次即可。找不到的原檔列出來並以非零結束，不會半套輸出。
 *
 * 每項可列多個來源，取第一個存在的。素材目錄是 private/landing-assets（世界畫格與地圖在 codex/v8，其餘在 antigravity/v8）。
 * 人物名冊 p-roster 由 roster-01…13（各 432×576、去背；PM 12/11 定 13 位）拼進 4×4 的前 13 格，其餘格循環補位、不上畫面。
 */
import { mkdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const OUT = resolve(fileURLToPath(new URL("../web/public/landing", import.meta.url)));

/** 名稱、原檔（相對素材目錄）、輸出寬度、每份預算（KB）、是否保留透明 */
/** 名冊人數（PM 12/11：13 位）。改這裡要一併改創作場景的人物數 */
export const ROSTER = 13;

export const LANDING_ASSETS = [
  { name: "hero-play", src: ["antigravity/v8/hero-play.png"], widths: [864, 540], kb: 80 },
  { name: "hero-create", src: ["antigravity/v8/hero-create.png"], widths: [864, 540], kb: 80 },
  { name: "p-cover", src: ["antigravity/v8/p-cover.png"], widths: [864, 540], kb: 90 },
  { name: "p-scene-1", src: ["antigravity/v8/p-scene-1.png"], widths: [1344, 800], kb: 110 },
  { name: "p-scene-2", src: ["antigravity/v8/p-scene-2.png"], widths: [1344, 800], kb: 110 },
  { name: "p-map", src: ["codex/v8/p-map.png"], widths: [960, 640], kb: 100 },
  // 名冊只給小尺寸用（扇形、關係圖、人物牌，每格 192×256）；對話的大立繪用下面的單張
  { name: "p-roster", roster: ["antigravity/v8"], widths: [768], kb: 170, alpha: true },
  ...Array.from({ length: ROSTER }, (_, i) => String(i + 1).padStart(2, "0")).map((n) => ({ name: `roster-${n}`, src: [`antigravity/v8/roster-${n}.png`], widths: [432], kb: 60, alpha: true })),
  ...[1, 2, 3, 4, 5, 6].map((i) => ({ name: `world-${i}`, src: [`codex/v8/world-${i}.png`], widths: [1344, 800], kb: 75 })),
];

const exists = (path) => stat(path).then(() => true, () => false);

async function firstOf(root, list) {
  for (const rel of list) if (await exists(join(root, rel))) return rel;
  return null;
}

/** 名冊：從第一個有 roster-01.png 的資料夾拼 4×4 */
async function rosterSheet(root, dirs) {
  for (const dir of dirs) {
    const files = [];
    for (let i = 1; i <= ROSTER; i++) {
      const path = join(root, dir, `roster-${String(i).padStart(2, "0")}.png`);
      if (await exists(path)) files.push(path);
    }
    if (!files.length) continue;
    const cells = await Promise.all(files.map((f) => sharp(f).resize(432, 576, { fit: "cover" }).png().toBuffer()));
    const composite = Array.from({ length: 16 }, (_, i) => ({ input: cells[i % cells.length], left: (i % 4) * 432, top: Math.floor(i / 4) * 576 }));
    const sheet = await sharp({ create: { width: 1728, height: 2304, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite(composite).png().toBuffer();
    return { sheet, from: `${dir}/roster-01…（${files.length} 張）` };
  }
  return null;
}

const QUALITIES = [82, 76, 70, 64, 58, 52, 46, 40];

/** input 是檔案路徑或已拼好的 PNG buffer */
async function encode(name, input, width, kb, alpha) {
  for (const quality of QUALITIES) {
    const buf = await sharp(input).resize({ width, withoutEnlargement: true }).webp({ quality, alphaQuality: alpha ? 80 : 100, effort: 6 }).toBuffer();
    if (buf.length <= kb * 1024) return { buf, quality };
  }
  throw new Error(`${name} @${width}px 在最低品質仍超過 ${kb} KB，請美工簡化畫面或放寬預算`);
}

async function main() {
  const root = process.argv[2];
  if (!root) {
    console.error("用法：node scripts/landing-assets.mjs <美工素材目錄>");
    process.exit(2);
  }
  const missing = [];
  const inputs = new Map();
  for (const a of LANDING_ASSETS) {
    if (a.roster) {
      const r = await rosterSheet(root, a.roster);
      if (r) inputs.set(a.name, { input: r.sheet, from: r.from });
      else missing.push(`${a.roster.join("|")}/roster-01.png`);
      continue;
    }
    const rel = await firstOf(root, a.src);
    if (rel) inputs.set(a.name, { input: join(root, rel), from: rel });
    else missing.push(a.src.join(" | "));
  }
  if (missing.length) {
    console.error(`找不到原檔：${missing.join("、")}`);
    process.exit(1);
  }
  await mkdir(OUT, { recursive: true });
  let total = 0;
  for (const a of LANDING_ASSETS) {
    const { input, from } = inputs.get(a.name);
    for (const w of a.widths) {
      const { buf, quality } = await encode(a.name, input, w, a.kb, a.alpha);
      await sharp(buf).toFile(join(OUT, `${a.name}-${w}.webp`));
      total += buf.length;
      console.log(`${a.name}-${w}.webp  ${(buf.length / 1024).toFixed(0)} KB  q${quality}  ← ${from}`);
    }
  }
  console.log(`合計 ${(total / 1024).toFixed(0)} KB → ${OUT}`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
