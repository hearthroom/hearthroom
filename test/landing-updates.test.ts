import { SELF } from "cloudflare:test";
import { afterEach, expect, it } from "vitest";
import { UPDATES } from "../src/generated/updates";
import { allAges } from "../src/landing-updates";
import { restoreUpdates } from "../src/updates";
import { LANDING_UPDATE_LIMIT, LANDING_UPDATE_TERMS } from "../shared/landing-updates";
import { UPDATE_LOCALES } from "../shared/updates";
import { resetDb } from "./helpers";

afterEach(async () => {
  restoreUpdates();
  await resetDb();
});

type Item = { id: string; tier: string; title: string; body: string | null; liveAt: number };
const fetchItems = async (locale: string) => {
  const res = await SELF.fetch(`https://x/v1/landing/updates?locale=${locale}`);
  expect(res.status).toBe(200);
  expect(res.headers.get("Cache-Control")).toBe("public, max-age=300");
  return ((await res.json()) as { items: Item[] }).items;
};

it("lists the site's own updates newest first, in every language, without a single all-ages word out of place", async () => {
  for (const locale of UPDATE_LOCALES) {
    const items = await fetchItems(locale);
    expect(items.length).toBeGreaterThan(0);
    expect(items.length).toBeLessThanOrEqual(LANDING_UPDATE_LIMIT);
    expect(items.map((i) => i.liveAt)).toEqual([...items.map((i) => i.liveAt)].sort((a, b) => b - a));
    for (const item of items) {
      const text = `${item.title}\n${item.body ?? ""}`.toLowerCase();
      for (const term of LANDING_UPDATE_TERMS) expect(text, `${locale} ${item.id}`).not.toContain(term.toLowerCase());
    }
  }
});

it("drops an update everywhere when any of its languages mentions an excluded word", () => {
  const entry = (id: string) => UPDATES.find((e) => e.id === id)!;
  // 韓文標題只寫 R18，其他語言才寫成人內容：照樣整則不出
  expect(allAges(entry("2026-12-07-adult-requires-login"))).toBe(false);
  expect(allAges(entry("2026-10-02-home-phone-layout"))).toBe(false);
  // 只有日文、韓文寫到分級的那則
  expect(allAges(entry("2026-11-05-unlisted-no-rating"))).toBe(false);
  // 清單刻意不收的詞不會誤殺：「累計成年度」的成年、韓文的徽章等級
  expect(allAges(entry("2026-11-08-badge-rarity"))).toBe(true);
  expect(allAges({ title: { ...entry("2026-11-08-badge-rarity").title, "zh-Hant": "榜單名次現在會累計成年度排行" }, body: null })).toBe(true);
});

it("leaves out drafts and author-only notes, and anything about prices, credits or odds", async () => {
  expect(allAges(UPDATES.find((e) => e.id === "2026-11-03-board-rewards")!)).toBe(false);
  expect(allAges(UPDATES.find((e) => e.id === "2026-10-29-models")!)).toBe(false);
  // 付款頁那則一個點數字眼都沒有，靠儲值／付款／退款擋下
  expect(allAges(UPDATES.find((e) => e.id === "2026-11-16-pay-page")!)).toBe(false);
  // 只擋「分級」意義的 rating，不擋 generating 這類字
  expect(allAges({ title: { "zh-Hant": "圖片生成更快", "zh-Hans": "图片生成更快", en: "Image generating is faster", ja: "画像生成が速く", ko: "이미지 생성이 빨라져요" }, body: null })).toBe(true);
  for (const item of await fetchItems("ko")) {
    const entry = UPDATES.find((e) => e.id === item.id)!;
    expect(entry.draft).toBe(false);
    expect(entry.audience).toBe("everyone");
    expect(item.tier).toBe(entry.tier);
  }
});
