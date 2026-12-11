import { describe, expect, it } from "vitest";
import { aboutPlan, landingRootPage } from "../src/landing-ssr";
import { landingMeta } from "../src/head";
import { LANDING_UPDATE_TERMS } from "../shared/landing-updates";
import { siteName } from "../shared/site-name";
import COPY from "../shared/landing-seo-copy.json";

const LANGS = ["zh-Hant", "zh-Hans", "en", "ja", "ko"] as const;
const shell = () => new Response('<!doctype html><html lang="zh-Hant"><head><title>x</title><meta name="description" content="x"><link rel="canonical" href="https://sukisuki.ai/"></head><body><div id="app"></div></body></html>', { headers: { "Content-Type": "text/html" } });
const fill = (lang: string, s: string) => s.replaceAll("{site}", siteName(lang));
const canonicalOf = (lang: string) => `https://sukisuki.ai${lang === "zh-Hant" ? "/" : `/${lang}`}`;
const htmlText = (s: string) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");

// 正式站有建置清單，伺服器會寫出跟元件一樣的首屏；沒有清單時退回純文字。兩種都要讓爬蟲讀到整頁
const HEAD = { scope: "abcdef12", css: ["/assets/LandingPage-x.css"], preloadCss: [], modules: [] };

describe("landing page at / for visitors and crawlers", () => {
  for (const [mode, head] of [["text only", null], ["server-drawn hero", HEAD]] as const)
  for (const lang of LANGS) {
    it(`puts the whole page text in the raw HTML, no JS needed (${lang}, ${mode})`, async () => {
      const c = (COPY as Record<string, Record<string, string>>)[lang]!;
      const raw = await landingRootPage(shell(), lang, canonicalOf(lang), { head }).text();
      // 首屏的大標拆成兩個 span，爬蟲讀到的是去掉標記後的文字
      const html = htmlText(head ? raw.replace(/<h1([^>]*)>(.*?)<\/h1>/s, (_m, _a, inner: string) => `<h1>${inner.replace(/<[^>]+>/g, "")}</h1>`) : raw);
      const body = html.slice(html.indexOf('<div id="app">'));
      const space = lang === "en" || lang === "ko" ? " " : "";
      expect(body).toContain(`<h1>${c["hero.playTitleA"]}${space}${c["hero.playTitleB"]}</h1>`);
      expect(body).toContain(c["hero.playTitleB"]);
      expect(body).toContain(fill(lang, c["hero.playLead"]!));
      expect(body).toContain(fill(lang, c["wall.lead"]!));
      for (const n of [1, 2, 3, 4, 5]) {
        expect(body, `q${n}`).toContain(fill(lang, c[`faq.q${n}`]!));
        expect(body, `a${n}`).toContain(fill(lang, c[`faq.a${n}`]!));
      }
      // 入口是真的連結：爬蟲與訪客都跟得到榜單
      expect(body).toContain(`href="${lang === "zh-Hant" ? "" : `/${lang}`}/discover"`);
      // 「立即啟程」去榜單，不去登入（owner 12/11 第十三次意見）
      expect(body).toMatch(/href="[^"]*\/discover"/);
      expect(body).not.toMatch(/href="[^"]*\/login/);
      // 首屏先畫淺色：開頁腳本靠這個記號，不必猜網址
      expect(html).toMatch(/<html[^>]*data-landing="root"/);
    });

    it(`describes itself with five-language links and FAQ data that match the visible text (${lang})`, async () => {
      const c = (COPY as Record<string, Record<string, string>>)[lang]!;
      const html = await landingRootPage(shell(), lang, canonicalOf(lang)).text();
      expect(html).toContain(`<link rel="canonical" href="${canonicalOf(lang)}">`);
      for (const alt of LANGS) expect(html).toContain(`hreflang="${alt}" href="${canonicalOf(alt)}"`);
      expect(html).toContain('hreflang="x-default" href="https://sukisuki.ai/"');
      expect(html).toContain('property="og:image"');
      const ld = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)![1]!);
      expect(ld["@type"]).toBe("FAQPage");
      expect(ld.mainEntity.map((q: { name: string }) => q.name)).toEqual([1, 2, 3, 4, 5].map((n) => fill(lang, c[`faq.q${n}`]!)));
      expect(ld.mainEntity.map((q: { acceptedAnswer: { text: string } }) => q.acceptedAnswer.text)).toEqual([1, 2, 3, 4, 5].map((n) => fill(lang, c[`faq.a${n}`]!)));
      const meta = landingMeta(lang, canonicalOf(lang));
      expect(meta.title).toContain(c["meta.title"]);
      expect(meta.description).toBe(c["meta.description"]);
    });

    it(`keeps every word all-ages and money-free (${lang})`, async () => {
      const html = (await landingRootPage(shell(), lang, canonicalOf(lang)).text()).toLowerCase();
      for (const term of LANDING_UPDATE_TERMS) expect(html, term).not.toContain(term.toLowerCase());
    });
  }

  it("sends visitors from /about to / once the switch is on, and keeps it for signed-in people", () => {
    expect(aboutPlan(false, false)).toBe("preview");
    expect(aboutPlan(false, true)).toBe("preview");
    expect(aboutPlan(true, false)).toBe("redirect");
    expect(aboutPlan(true, true)).toBe("page");
  });
});
