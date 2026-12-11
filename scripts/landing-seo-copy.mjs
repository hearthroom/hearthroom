#!/usr/bin/env node
/**
 * 介紹頁伺服器端正文用到的字，從五語介面字串抽出來（只抽這幾個鍵，Worker 不必載入整份介面字串）。
 * 改了介紹頁文案就重跑：node scripts/landing-seo-copy.mjs。test/landing-seo.test.ts 會檢查兩邊一致。
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const LANDING_SEO_KEYS = [
  "landing.meta.title", "landing.meta.description",
  "landing.hero.playTitleA", "landing.hero.playTitleB", "landing.hero.playLead", "landing.hero.playCta", "landing.hero.tagline",
  "landing.hero.makeTitleA", "landing.hero.makeTitleB", "landing.hero.makeLead", "landing.hero.makeCta",
  "landing.hero.playPill", "landing.hero.makePill", "landing.hero.invite",
  "landing.wall.titleA", "landing.wall.titleB", "landing.wall.lead",
  "landing.make.title", "landing.make.lead",
  "landing.end.title", "landing.faq.title", "nav.board",
  ...[1, 2, 3, 4, 5].flatMap((n) => [`landing.faq.q${n}`, `landing.faq.a${n}`]),
];
export const LOCALES = ["zh-Hant", "zh-Hans", "en", "ja", "ko"];

export function build(root) {
  return Object.fromEntries(LOCALES.map((lang) => {
    const all = JSON.parse(readFileSync(new URL(`web/src/locales/${lang}.json`, root), "utf8"));
    return [lang, Object.fromEntries(LANDING_SEO_KEYS.map((key) => {
      if (typeof all[key] !== "string") throw new Error(`${lang} 缺少 ${key}`);
      return [key.replace(/^landing\./, ""), all[key]];
    }))];
  }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = new URL("../", import.meta.url);
  writeFileSync(new URL("shared/landing-seo-copy.json", root), JSON.stringify(build(root), null, 2) + "\n");
  console.log("已寫入 shared/landing-seo-copy.json");
}
