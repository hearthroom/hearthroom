import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyLocale, i18n, loadGamesMessages } from "@/lib/i18n";
import { SITE_NAME, siteName } from "../../shared/site-name";
import enMain from "../src/locales/en.json";
import jaMain from "../src/locales/ja.json";
import koMain from "../src/locales/ko.json";
import zhHansMain from "../src/locales/zh-Hans.json";

// 遊戲專區與組件庫的文案另放在 locales/games/、locales/components/：一起檢查
const zhHant = { ...zhHantMain, ...cZhHant, ...gZhHant };
const zhHans = { ...zhHansMain, ...cZhHans, ...gZhHans };
const en = { ...enMain, ...cEn, ...gEn };
const ja = { ...jaMain, ...cJa, ...gJa };
const ko = { ...koMain, ...cKo, ...gKo };
import zhHantMain from "../src/locales/zh-Hant.json";
import cEn from "../src/locales/components/en.json";
import gEn from "../src/locales/games/en.json";
import cJa from "../src/locales/components/ja.json";
import gJa from "../src/locales/games/ja.json";
import cKo from "../src/locales/components/ko.json";
import gKo from "../src/locales/games/ko.json";
import cZhHans from "../src/locales/components/zh-Hans.json";
import gZhHans from "../src/locales/games/zh-Hans.json";
import cZhHant from "../src/locales/components/zh-Hant.json";
import gZhHant from "../src/locales/games/zh-Hant.json";

// 這兩條講的是 Hearthroom CLI 這個工具，工具名不跟站名走。
// CLI 是工具名，不是站名：shared/site-name.ts 列明 CLI 的名字仍叫 Hearthroom（games.cp.get.prompt、games.comp.agent.prompt 是交給 AI 助手照打的 CLI 指令）
const TOOL_NAME_KEYS = new Set(["guide.start.agent.lead", "guide.start.agent.cli", "landing.hero.makeCta", "landing.make.cli", "landing.faq.q5", "landing.faq.a5", "landing.meta.description", "games.cp.get.prompt", "games.comp.agent.prompt"]);

describe("外語介面的站名只從 shared/site-name.ts 來", () => {
  it.each([["zh-Hant", zhHant], ["zh-Hans", zhHans], ["en", en], ["ja", ja], ["ko", ko]] as const)("%s 的字串不寫死舊站名", (_code, messages) => {
    const hardcoded = Object.entries(messages as Record<string, string>)
      .filter(([key, text]) => !TOOL_NAME_KEYS.has(key) && /hearth\s*room/i.test(text))
      .map(([key]) => key);
    expect(hardcoded).toEqual([]);
  });

  it("{site} 在載入時換成該語言的站名", async () => {
    await applyLocale("en");
    expect(i18n.global.t("share.text", { name: "月光" })).toBe(`Found this card on ${siteName("en")}: 月光`);
    await applyLocale("ko");
    expect(i18n.global.t("download.title")).toBe(`${siteName("ko")} 다운로드`);
    await applyLocale("ja");
    expect(i18n.global.t("pwa.install.title")).not.toContain("{site}");
  });

  it.each([["zh-Hant", zhHant], ["zh-Hans", zhHans], ["en", en], ["ja", ja], ["ko", ko]] as const)("%s 載入後沒有一句還留著 {site}", async (code, messages) => {
    await applyLocale(code);
    await loadGamesMessages(code);
    const left = Object.keys(messages).filter((key) => (i18n.global.getLocaleMessage(code) as Record<string, string>)[key]?.includes("{site}"));
    expect(left).toEqual([]);
  });

  it("讀不到 TS 的靜態檔跟 SITE_NAME 一致", () => {
    const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
    const index = read("../index.html");
    expect(index).toContain(`<meta name="apple-mobile-web-app-title" content="${SITE_NAME}" />`);
    const manifest = JSON.parse(read("../public/manifest.webmanifest"));
    expect([manifest.name, manifest.short_name]).toEqual([SITE_NAME, SITE_NAME]);
    const offline = read("../public/offline.html");
    expect(offline).toContain(`<title>${SITE_NAME}</title>`);
    expect(offline).toContain(`: "${SITE_NAME}"`);
  });
});

describe("中文介面代入中文站名", () => {
  it("{site} 在中文代入綺夢社／绮梦社", async () => {
    await applyLocale("zh-Hant");
    expect(i18n.global.t("mascot.pet.guide.download.hello")).toBe("想把綺夢社裝進手機看這裡。");
    await applyLocale("zh-Hans");
    expect(i18n.global.t("mascot.pet.guide.download.hello")).toBe("想把绮梦社装进手机就看这里。");
    expect(i18n.global.t("card.featured")).toBe("绮梦社精选卡");
  });
});
