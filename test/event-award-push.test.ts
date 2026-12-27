import { expect, it } from "vitest";
import en from "../web/src/locales/en.json";
import ja from "../web/src/locales/ja.json";
import ko from "../web/src/locales/ko.json";
import zhHans from "../web/src/locales/zh-Hans.json";
import zhHant from "../web/src/locales/zh-Hant.json";
import { pushLine, pushTitle, PUSH_LOCALES } from "../src/community/push";

// 活動獎勵的通知在推播與 Discord 私訊裡，跟網站用同一套字。
const sites = { en, ja, ko, "zh-Hans": zhHans, "zh-Hant": zhHant } as unknown as Record<string, Record<string, string>>;
const DATE = Date.parse("2027-01-12T00:00:00+08:00"), DEADLINE = Date.parse("2027-01-10T08:00:00+08:00");
const ZONE: Record<string, string> = { "zh-Hant": "（台北時間）", "zh-Hans": "（北京时间）", en: " (UTC+8)", ja: "（UTC+8）", ko: " (UTC+8)" };

it.each(PUSH_LOCALES)("uses the site's words in %s", (locale) => {
  const row = (kind: string, extra: object) => ({ kind, extra: JSON.stringify({ names: { zh: "雪夜便利店" }, ...extra }), actor_name: null, actor_handle: null, card_names: null });
  const site = (key: string, named: Record<string, string | number> = {}) => sites[locale]!["eventAwards.notice." + key]!.replace(/\{(\w+)\}/g, (_, k: string) => String({ card, ...named }[k]));
  const card = locale.startsWith("zh") ? "「雪夜便利店」" : locale === "ja" ? "『雪夜便利店』" : "“雪夜便利店”";
  const same = (r: ReturnType<typeof row>, title: string, body: string) => { expect(pushTitle(r, locale)).toBe(title); expect(pushLine(r, locale)).toBe(body); };
  same(row("event_award", { rank: 1, credits: 1_515_000, entry: true }), site("won"), site("won.both", { rank: 1, credits: "1,515,000" }));
  same(row("event_award", { rank: 4, credits: 150_000, entry: false }), site("won"), site("won.rank", { rank: 4, credits: "150,000" }));
  same(row("event_award", { rank: null, credits: 15_000, entry: true }), site("entry"), site("entry.body", { credits: "15,000" }));
  same(row("event_award_restored", { expectedAt: DATE }), site("restored"), site("restored.body", { date: new Intl.DateTimeFormat(locale, { timeZone: "Asia/Taipei", dateStyle: "long" }).format(DATE) }));
  // 收件人的時區在這裡不知道，所以期限寫明是哪裡的時間。
  same(row("event_award_excluded", { reason: "刷熱度。", deadline: DEADLINE }), site("excluded"), site("excluded.body", { reason: "刷熱度", deadline: "2027-01-10 08:00" + ZONE[locale] }));
});
