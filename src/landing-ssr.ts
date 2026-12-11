import { esc, landingMeta, renderHead } from "./head";
import { joinHalves, landingCopy } from "../shared/landing-seo";

/**
 * 根網址的介紹頁 HTML（任務 2026-12-11-landing-page，owner 12/11 放行上線）。
 *
 * 不跑 JS 的爬蟲與連結預覽只看得到伺服器給的這份：標題、主要文案、FAQ 都直接寫進 #app，
 * 與前端畫出來的同一份字（shared/landing-seo）。前端掛載時整個換成互動版。
 * 訪客在框架載入前會短暫看到它，所以給最少的版面（頁面底色、墨色字、置中欄）；
 * App／主畫面版與這台瀏覽器記過登入的人前端會畫榜單，開頁腳本先把它藏起來（web/index.html）。
 */
export function landingRootPage(shell: Response, lang: string, canonical: string): Response {
  const meta = { ...landingMeta(lang, canonical), htmlData: { landing: "root" } };
  return new HTMLRewriter()
    .on("div#app", { element: (e) => { e.setInnerContent(landingBody(lang), { html: true }); } })
    .transform(renderHead(shell, meta));
}

const STYLE = "#ssr-landing{max-width:760px;margin:0 auto;padding:96px 20px 64px;background:#f9f4ea;color:#2a2540;font:16px/1.7 system-ui,sans-serif}"
  + "#ssr-landing h1,#ssr-landing h2{font-family:Georgia,'Noto Serif TC','Songti TC',serif;line-height:1.3}"
  + "#ssr-landing a{color:#c2385a}html[data-ssr-off] #ssr-landing{display:none}";

function landingBody(lang: string): string {
  const t = landingCopy(lang);
  const prefix = lang === "zh-Hant" ? "" : `/${lang}`;
  const p = (s: string) => `<p>${esc(s)}</p>`;
  const two = (a: string, b: string) => esc(joinHalves(lang, t(a), t(b)));
  const faq = [1, 2, 3, 4, 5].map((n) => `<h3>${esc(t(`faq.q${n}`))}</h3>${p(t(`faq.a${n}`))}`).join("");
  return `<style>${STYLE}</style><main id="ssr-landing">`
    + `<h1>${esc(t("hero.playTitleA"))}${esc(t("hero.playTitleB"))}</h1>${p(t("hero.playLead"))}`
    + `<p><a href="${prefix}/login">${esc(t("hero.playCta"))}</a>　<a href="${prefix}/discover">${esc(t("nav.board"))}</a></p>${p(t("hero.tagline"))}`
    + `<h2>${esc(t("wall.titleA"))}${esc(t("wall.titleB"))}</h2>${p(t("wall.lead"))}`
    + `<h2>${esc(t("hero.makeTitleA"))}${esc(t("hero.makeTitleB"))}</h2>${p(t("hero.makeLead"))}`
    + `<h2>${esc(t("make.title"))}</h2>${p(t("make.lead"))}<p><a href="https://github.com/hearthroom/cli">${esc(t("hero.makeCta"))}</a></p>`
    + `<h2>${esc(t("faq.title"))}</h2>${faq}`
    + `<h2>${esc(t("end.title"))}</h2><p><a href="${prefix}/login">${esc(t("hero.playCta"))}</a></p>`
    + `</main>`;
}

/**
 * /about 怎麼處理：開關關著是預覽（noindex）；打開後訪客（含爬蟲）301 到 /，
 * 已登入的人照常看（頁尾的「關於」入口），canonical 指 /。
 */
export function aboutPlan(on: boolean, signedIn: boolean): "preview" | "redirect" | "page" {
  if (!on) return "preview";
  return signedIn ? "page" : "redirect";
}
