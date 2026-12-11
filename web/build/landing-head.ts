/**
 * 介紹頁首屏要的檔名清單（dist/landing-head.json），給 Worker 在根網址的訪客版 HTML 裡用（src/landing-ssr.ts）。
 *
 * 為什麼要：首屏原本是「主程式 → App 區塊 → 掛載 → 介紹頁區塊與樣式」一個接一個載，Slow 4G 冷開要 7 秒才看到正式版面，
 * 之前一直顯示伺服器給爬蟲的純文字（owner 12/11 第十三次意見：字先堆在那裡、載完才鋪開）。有了這份清單，伺服器可以：
 * - 直接寫出跟前端一模一樣的首屏標記，帶上介紹頁的 scoped 樣式屬性（scope），並把介紹頁樣式表當阻塞樣式表放進 <head>，
 *   首次繪製就是最終版面，樣式只有一份、不會跟元件漂移；
 * - 把 App、路由、介紹頁的程式與樣式在 <head> 先預載，掛載不用再等一輪。
 * 清單由打包結果算出，檔名每次建置都不同；找不到介紹頁區塊就不產，Worker 照舊只給純文字。
 */
import type { OutputBundle, OutputChunk } from "rollup";
import type { Plugin } from "vite";
import type { LandingHead } from "../../shared/landing-head";

const isChunk = (x: OutputBundle[string]): x is OutputChunk => x.type === "chunk";
/** 含有這個模組的區塊（App、路由的區塊沒有 facadeModuleId，所以看 moduleIds） */
const entryOf = (bundle: OutputBundle, suffix: string) => Object.values(bundle).filter(isChunk).find((c) => c.facadeModuleId?.endsWith(suffix) || c.moduleIds.some((id) => id.endsWith(suffix)));
const cssOf = (c: OutputChunk) => [...((c as OutputChunk & { viteMetadata?: { importedCss: Set<string> } }).viteMetadata?.importedCss ?? [])];

/** 從入口區塊往下收靜態依賴（不含主程式本身，它已在 index.html 裡） */
function closure(bundle: OutputBundle, roots: OutputChunk[]): OutputChunk[] {
  const seen = new Map<string, OutputChunk>();
  const walk = (c: OutputChunk) => {
    if (seen.has(c.fileName) || c.isEntry) return;
    seen.set(c.fileName, c);
    for (const dep of c.imports) { const d = bundle[dep]; if (d && isChunk(d)) walk(d); }
  };
  roots.forEach(walk);
  return [...seen.values()];
}

export function landingHead(bundle: OutputBundle): LandingHead | null {
  const landing = entryOf(bundle, "/src/pages/LandingPage.vue");
  if (!landing) return null;
  const css = cssOf(landing);
  const source = css.map((f) => bundle[f]).find((a) => a?.type === "asset");
  const scope = source && typeof source.source === "string" ? source.source.match(/\.lp\[data-v-([0-9a-f]{8})\]/)?.[1] : undefined;
  if (!scope || !css.length) return null;
  const app = [entryOf(bundle, "/src/App.vue"), entryOf(bundle, "/src/router.ts")].filter((c): c is OutputChunk => !!c);
  const chunks = closure(bundle, [...app, landing]);
  const all = (list: OutputChunk[]) => [...new Set(list.flatMap(cssOf))];
  return {
    scope,
    css: css.map((f) => `/${f}`),
    preloadCss: all(chunks).filter((f) => !css.includes(f)).map((f) => `/${f}`),
    modules: chunks.map((c) => `/${c.fileName}`),
  };
}

export function landingHeadPlugin(): Plugin {
  return {
    name: "hearthroom-landing-head",
    apply: "build",
    generateBundle(_, bundle) {
      const head = landingHead(bundle);
      if (head) this.emitFile({ type: "asset", fileName: "landing-head.json", source: JSON.stringify(head) });
    },
  };
}
