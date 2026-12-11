#!/usr/bin/env node
/**
 * 介紹頁素材轉檔（任務 2026-12-11-landing-page，ui.md §9）。
 *
 *   node scripts/landing-assets.mjs <美工素材目錄>
 *
 * 讀美工交的 PNG 原檔，照下表輸出 WebP 到 web/public/landing/：每個尺寸一份，
 * 品質由高往下試到檔案小於預算為止。原檔不進倉庫，只放轉好的圖；換一批新素材時
 * 用同樣的檔名放好再跑一次即可。找不到的原檔列出來並以非零結束，不會半套輸出。
 */
import { mkdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const OUT = resolve(fileURLToPath(new URL("../web/public/landing", import.meta.url)));

/** 名稱、原檔（相對素材目錄）、輸出寬度、每份預算（KB）、是否保留透明 */
export const LANDING_ASSETS = [
  { name: "hero-play", src: "v5/hero-play.png", widths: [864, 540], kb: 80 },
  { name: "hero-create", src: "v5/hero-create.png", widths: [864, 540], kb: 80 },
  { name: "p-cover", src: "v6/p-cover.png", widths: [864, 540], kb: 90 },
  { name: "p-scene-1", src: "v6/p-scene-1.png", widths: [1344, 800], kb: 110 },
  { name: "p-scene-2", src: "v6/p-scene-2.png", widths: [1344, 800], kb: 110 },
  { name: "p-map", src: "v6/p-map.png", widths: [960, 640], kb: 100 },
  { name: "p-roster", src: "v6/p-roster.png", widths: [1152, 768], kb: 160 },
  ...[1, 2, 3, 4, 5, 6].map((i) => ({ name: `world-${i}`, src: `v6/world-${i}.png`, widths: [1344, 800], kb: 75 })),
];

const QUALITIES = [82, 76, 70, 64, 58, 52, 46, 40];

async function encode(input, width, kb, alpha) {
  for (const quality of QUALITIES) {
    const buf = await sharp(input).resize({ width, withoutEnlargement: true }).webp({ quality, alphaQuality: alpha ? 80 : 100, effort: 6 }).toBuffer();
    if (buf.length <= kb * 1024) return { buf, quality };
  }
  throw new Error(`${input} @${width}px 在最低品質仍超過 ${kb} KB，請美工簡化畫面或放寬預算`);
}

async function main() {
  const root = process.argv[2];
  if (!root) {
    console.error("用法：node scripts/landing-assets.mjs <美工素材目錄>");
    process.exit(2);
  }
  const missing = [];
  for (const a of LANDING_ASSETS) await stat(join(root, a.src)).catch(() => missing.push(a.src));
  if (missing.length) {
    console.error(`找不到原檔：${missing.join("、")}`);
    process.exit(1);
  }
  await mkdir(OUT, { recursive: true });
  let total = 0;
  for (const a of LANDING_ASSETS) {
    for (const w of a.widths) {
      const { buf, quality } = await encode(join(root, a.src), w, a.kb, a.alpha);
      await sharp(buf).toFile(join(OUT, `${a.name}-${w}.webp`));
      total += buf.length;
      console.log(`${a.name}-${w}.webp  ${(buf.length / 1024).toFixed(0)} KB  q${quality}`);
    }
  }
  console.log(`合計 ${(total / 1024).toFixed(0)} KB → ${OUT}`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
