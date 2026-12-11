import { esc, landingMeta, renderHead, type PageMeta } from "./head";
import { joinHalves, landingCopy } from "../shared/landing-seo";
import { isLandingHead, type LandingHead } from "../shared/landing-head";
import { PRIMARY_HOST, siteRootOf } from "../shared/site-hosts";
import { siteName } from "../shared/site-name";

/**
 * 根網址的介紹頁 HTML（任務 2026-12-11-landing-page，owner 12/11 放行上線）。
 *
 * 不跑 JS 的爬蟲與連結預覽只看得到伺服器給的這份：標題、主要文案、FAQ 都直接寫進 #app，
 * 與前端畫出來的同一份字（shared/landing-seo）。前端掛載時整個換成互動版。
 *
 * 首屏（owner 12/11 第十三次意見：載入時字先堆在那裡、載完才鋪開）：有建置清單（web/build/landing-head.ts）時，
 * 首屏寫成跟 LandingPage.vue 一模一樣的標記，帶它的 scoped 樣式屬性，介紹頁樣式表放進 <head> 當阻塞樣式表，
 * App、路由、介紹頁的程式與樣式、首屏兩張圖都先預載。首次繪製就是最終版面；掛載時換成同樣的版面，看不出替換。
 * 頁首在 App 的樣式裡，這裡只畫一條同高同色、品牌同位置的底條，掛載後選單才出現。
 * 首屏標記改了要同步這裡（test/landing.test.ts 比對兩邊的 class 序列）。
 * 沒有清單（本機開發、清單讀不到）就退回只有純文字的舊版，不會壞。
 *
 * App／主畫面版與這台瀏覽器記過登入的人前端會畫榜單，開頁腳本先把整塊藏起來（web/index.html）。
 */
export function landingRootPage(shell: Response, lang: string, canonical: string, opts: { head?: LandingHead | null; invite?: string | null; host?: string; meta?: PageMeta } = {}): Response {
  const head = opts.head ?? null;
  const meta = { ...(opts.meta ?? landingMeta(lang, canonical)), htmlData: { landing: "root" } };
  const rewriter = new HTMLRewriter()
    .on("div#app", { element: (e) => { e.setInnerContent(landingBody(lang, head, opts.invite ?? null, opts.host ?? PRIMARY_HOST), { html: true }); } });
  if (head) rewriter.on("head", { element: (e) => { e.append(headLinks(head), { html: true }); } });
  return rewriter.transform(renderHead(shell, meta));
}

/** 讀建置清單（每個 isolate 讀一次；同一次部署檔名不變）。讀不到或格式不對回 null，呼叫端退回純文字版 */
let cachedHead: Promise<LandingHead | null> | null = null;
export function landingHeadOf(assets: { fetch: (req: Request) => Promise<Response> }, origin: string): Promise<LandingHead | null> {
  cachedHead ??= assets.fetch(new Request(new URL("/landing-head.json", origin).toString()))
    .then(async (r) => { const j: unknown = r.ok ? await r.json() : null; return isLandingHead(j) ? j : null; })
    .catch(() => null)
    .then((h) => { if (!h) cachedHead = null; return h; });
  return cachedHead;
}
/** 測試用：換一份資源層時重讀清單 */
export function forgetLandingHead(): void { cachedHead = null; }

/** 介紹頁樣式表阻塞、其餘預載；首屏圖照容器寬切兩份（lib/landing-art.ts：寬 864、窄 540，界線 760） */
function headLinks(h: LandingHead): string {
  return h.css.map((f) => `<link rel="stylesheet" crossorigin href="${f}">`).join("")
    + h.preloadCss.map((f) => `<link rel="preload" as="style" crossorigin href="${f}">`).join("")
    + h.modules.map((f) => `<link rel="modulepreload" crossorigin href="${f}">`).join("")
    + `<link rel="preload" as="image" href="/landing/hero-play-864.webp" media="(min-width: 761px)" fetchpriority="high">`
    + `<link rel="preload" as="image" href="/landing/hero-create-864.webp" media="(min-width: 761px)">`
    + `<link rel="preload" as="image" href="/landing/hero-play-540.webp" media="(max-width: 760px)" fetchpriority="high">`;
}

// 整塊自帶不透明底色：首繪時頁面根背景未必已畫上，不靠它
// 首屏高度讀 --site-header-h（App 掛載後才量好寫上）；掛載前用同一個頁首高度 token，手機 52、桌機 60（tokens.css）
const STYLE = "#ssr-landing{background:#f9f4ea;--site-header-h:calc(var(--header-h,60px) + env(safe-area-inset-top,0px));padding:0 env(safe-area-inset-right,0px) 0 env(safe-area-inset-left,0px)}#ssr-landing .ssr-text{max-width:760px;margin:0 auto;padding:96px 20px 64px;color:#2a2540;font:16px/1.7 system-ui,sans-serif}"
  + "#ssr-landing .ssr-text h1,#ssr-landing .ssr-text h2{font-family:Georgia,'Noto Serif TC','Songti TC',serif;line-height:1.3}"
  + "#ssr-landing .ssr-text a{color:#c2385a}html[data-ssr-off] #ssr-landing{display:none}"
  // 頁首底條：與 App 頁首同高（--header-h，加上狀態列／瀏海的安全區，App.vue .header 也是這樣讓開）、
  // 同色（App 是白 84% 疊在 #f5f5f7 上，合起來就是 #fdfdfe）、品牌在 1200 寬內容欄左緣；內容區左右讓開安全區（App.vue .site-main），底條自己撐滿
  + "#ssr-landing .ssr-bar{position:sticky;top:0;z-index:20;box-sizing:border-box;height:calc(var(--header-h,60px) + env(safe-area-inset-top,0px));padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) 0 env(safe-area-inset-left,0px);margin:0 calc(0px - env(safe-area-inset-right,0px)) 0 calc(0px - env(safe-area-inset-left,0px));background:#fdfdfe;box-shadow:0 1px 0 rgba(16,16,24,.08)}"
  + "#ssr-landing .ssr-bar>span{display:flex;align-items:center;gap:8px;height:100%;max-width:1200px;margin:0 auto;padding:0 24px;box-sizing:border-box;font:700 18px/1.6 system-ui,sans-serif;letter-spacing:-.02em;color:#17171c}"
  + "@media (max-width:700px){#ssr-landing .ssr-bar>span{padding:0 12px}}";

/**
 * 「立即啟程」的去處：榜單。邀請連結的碼也帶上——伺服器畫的按鈕在程式載完前就點得到，
 * 那時路由守衛還沒把碼記進瀏覽器；帶在網址上，到了榜單一樣會記下並從網址拿掉（router.ts）。
 */
const startHref = (prefix: string, invite: string | null) => `${prefix}/discover${invite ? `?ref=${encodeURIComponent(invite)}` : ""}`;

function landingBody(lang: string, head: LandingHead | null, invite: string | null, host: string): string {
  const t = landingCopy(lang);
  const prefix = lang === "zh-Hant" ? "" : `/${lang}`;
  const start = startHref(prefix, invite);
  const p = (s: string) => `<p>${esc(s)}</p>`;
  const two = (a: string, b: string) => esc(joinHalves(lang, t(a), t(b)));
  const faq = [1, 2, 3, 4, 5].map((n) => `<h3>${esc(t(`faq.q${n}`))}</h3>${p(t(`faq.a${n}`))}`).join("");
  const rest = `<h2>${two("wall.titleA", "wall.titleB")}</h2>${p(t("wall.lead"))}`
    + `<h2>${two("hero.makeTitleA", "hero.makeTitleB")}</h2>${p(t("hero.makeLead"))}`
    + `<h2>${esc(t("make.title"))}</h2>${p(t("make.lead"))}<p><a href="https://github.com/hearthroom/cli">${esc(t("hero.makeCta"))}</a></p>`
    + `<h2>${esc(t("faq.title"))}</h2>${faq}`
    + `<h2>${esc(t("end.title"))}</h2><p><a href="${esc(start)}">${esc(t("hero.playCta"))}</a></p>`;
  if (!head) {
    return `<style>${STYLE}</style><div id="ssr-landing"><main class="ssr-text">`
      + `<h1>${two("hero.playTitleA", "hero.playTitleB")}</h1>${p(t("hero.playLead"))}`
      + `<p><a href="${esc(start)}">${esc(t("hero.playCta"))}</a>　<a href="${esc(start)}">${esc(t("nav.board"))}</a></p>${p(t("hero.tagline"))}`
      + rest + `</main></div>`;
  }
  const bar = `<div class="ssr-bar" aria-hidden="true"><span><img src="/mascot/suki-mark.webp" alt="" width="28" height="28">${esc(siteName(lang))}</span></div>`;
  return `<style>${STYLE}</style><div id="ssr-landing">${bar}${heroHtml(lang, head.scope, invite, host)}<main class="ssr-text">${rest}</main></div>`;
}

/**
 * LandingPage.vue 首屏的同一份標記（訪客版：「立即啟程」去榜單）。每個元素都帶 data-v-<scope>，元件的 scoped 樣式才套得上。
 */
export function heroHtml(lang: string, scope: string, invite: string | null, host: string): string {
  const t = landingCopy(lang);
  const prefix = lang === "zh-Hant" ? "" : `/${lang}`;
  const v = `data-v-${scope}`;
  const cli = `https://cli.${siteRootOf(host) ?? PRIMARY_HOST}/`;
  const art = (name: string) => `--art: url(/landing/${name}-864.webp); --art-m: url(/landing/${name}-540.webp);`;
  // 英韓兩半之間有空格（joinHalves）：第二半是區塊、換行顯示，空格看不見，但只讀原始 HTML 的爬蟲讀得到兩個詞
  const gap = joinHalves(lang, "", "");
  const title = (a: string, b: string) => `<span ${v}>${esc(t(a))}</span>${gap}<span class="lp-accent" ${v}>${esc(t(b))}</span>`;
  const pill = invite ? `<span class="lp-pill lp-pill--warm" ${v}>${esc(t("hero.invite"))}</span>` : `<span class="lp-pill" ${v}>${esc(t("hero.playPill"))}</span>`;
  return `<div class="lp" ${v} data-tone="sky" data-landing><section class="hero" ${v}>`
    + `<div class="hero__half hero__half--play" ${v}><div class="hero__art" ${v} style="${art("hero-play")}" aria-hidden="true"></div><div class="hero__tint" ${v} aria-hidden="true"></div>`
    + `<div class="hero__body" ${v}>${pill}<h1 class="hero__title" ${v}>${title("hero.playTitleA", "hero.playTitleB")}</h1><p class="hero__lead" ${v}>${esc(t("hero.playLead"))}</p>`
    + `<div class="hero__cta" ${v} data-dock-watch="hero"><a href="${esc(startHref(prefix, invite))}" class="btn btn--lg lp-primary hero__start" ${v} data-landing-start>${esc(t("hero.playCta"))}</a></div>`
    + `<p class="hero__tagline" ${v}>${esc(t("hero.tagline"))}</p></div></div>`
    + `<div class="hero__half hero__half--make" ${v}><div class="hero__art" ${v} style="${art("hero-create")}" aria-hidden="true"></div><div class="hero__tint" ${v} aria-hidden="true"></div>`
    + `<div class="hero__body" ${v}><span class="lp-pill" ${v}>${esc(t("hero.makePill"))}</span><h2 class="hero__title hero__title--make" ${v}>${title("hero.makeTitleA", "hero.makeTitleB")}</h2><p class="hero__lead hero__lead--make" ${v}>${esc(t("hero.makeLead"))}</p>`
    + `<div class="hero__cta" ${v}><a href="${cli}" target="_blank" rel="noopener" class="btn lp-line hero__make" ${v} data-landing-make>${esc(t("hero.makeCta"))}</a></div>`
    + `<p class="hero__tagline hero__tagline--spacer" ${v} aria-hidden="true">&nbsp;</p></div></div>`
    + `<i class="hero__divider" ${v} aria-hidden="true"></i>`
    + `<div class="hero__mline" ${v}><span ${v}>${two(lang, t("hero.makeTitleA"), t("hero.makeTitleB"))}</span><a href="${cli}" target="_blank" rel="noopener" class="btn btn--sm lp-line" ${v}>${esc(t("hero.makeCta"))}</a></div>`
    + `</section></div>`;
}
const two = (lang: string, a: string, b: string) => esc(joinHalves(lang, a, b));

/**
 * /about 怎麼處理：開關關著是預覽（noindex）；打開後訪客（含爬蟲）301 到 /，
 * 已登入的人照常看（頁尾的「關於」入口），canonical 指 /。
 */
export function aboutPlan(on: boolean, signedIn: boolean): "preview" | "redirect" | "page" {
  if (!on) return "preview";
  return signedIn ? "page" : "redirect";
}
