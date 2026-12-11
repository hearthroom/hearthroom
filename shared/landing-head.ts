/** dist/landing-head.json 的形狀（web/build/landing-head.ts 產、src/landing-ssr.ts 讀） */
export interface LandingHead {
  /** 介紹頁元件的 scoped 樣式屬性 data-v-<scope> */
  scope: string;
  /** 介紹頁自己的樣式表：首屏靠它，放進 <head> 當阻塞樣式表 */
  css: string[];
  /** App、路由與介紹頁依賴的其他樣式表：先預載，掛載時不必再等 */
  preloadCss: string[];
  /** App、路由、介紹頁的程式區塊：modulepreload */
  modules: string[];
}

export function isLandingHead(x: unknown): x is LandingHead {
  const h = x as LandingHead;
  const paths = (a: unknown) => Array.isArray(a) && a.every((p) => typeof p === "string" && /^\/assets\/[\w.-]+\.(css|js)$/.test(p));
  return !!h && typeof h.scope === "string" && /^[0-9a-f]{8}$/.test(h.scope) && paths(h.css) && h.css.length > 0 && paths(h.preloadCss) && paths(h.modules);
}
