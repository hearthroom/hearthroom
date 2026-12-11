import COPY from "./landing-seo-copy.json";
import { siteName } from "./site-name";

/**
 * 介紹頁伺服器端用到的字（標題、說明、正文、FAQ）。來源是五語介面字串，
 * 由 scripts/landing-seo-copy.mjs 抽成 landing-seo-copy.json；`{site}` 換成該語言的站名，與前端同一套。
 */
export function landingCopy(lang: string): (key: string) => string {
  const table = (COPY as Record<string, Record<string, string>>)[lang] ?? COPY["zh-Hant"];
  const name = siteName(lang in COPY ? lang : "zh-Hant");
  return (key) => (table[key] ?? "").replaceAll("{site}", name);
}

/** 兩行標題寫成一行時怎麼接：英文、韓文詞之間有空格，中日文的前半已帶標點、直接接 */
export function joinHalves(lang: string, a: string, b: string): string {
  return /^(?:en|ko)/.test(lang) ? `${a} ${b}` : `${a}${b}`;
}
