import { describe, expect, it } from "vitest";
import type { OutputBundle } from "rollup";
import { landingHead } from "../build/landing-head";

// facade 是 null 時，第二個參數當成區塊裡的模組（App、路由的區塊實際就是這樣）
const chunk = (fileName: string, module: string | null, imports: string[] = [], css: string[] = [], isEntry = false, facade = true) =>
  ({ type: "chunk", fileName, facadeModuleId: facade ? module : null, moduleIds: module ? [module] : [], imports, isEntry, viteMetadata: { importedCss: new Set(css), importedAssets: new Set() } });
const asset = (fileName: string, source: string) => ({ type: "asset", fileName, source });

describe("landing first-screen build list", () => {
  it("lists the landing stylesheet, its scope, and the App/router/landing chunks to preload", () => {
    const bundle = {
      "assets/index-a.js": chunk("assets/index-a.js", "/w/src/main.ts", [], [], true),
      "assets/App-b.js": chunk("assets/App-b.js", "/w/src/App.vue", ["assets/index-a.js", "assets/shared-c.js"], ["assets/App-b.css"], false, false),
      "assets/shared-c.js": chunk("assets/shared-c.js", null),
      "assets/routes-d.js": chunk("assets/routes-d.js", "/w/src/router.ts", ["assets/shared-c.js"], [], false, false),
      "assets/LandingPage-e.js": chunk("assets/LandingPage-e.js", "/w/src/pages/LandingPage.vue", ["assets/shared-c.js"], ["assets/LandingPage-e.css"]),
      "assets/LandingPage-e.css": asset("assets/LandingPage-e.css", ".lp[data-v-9689d301]{--lp-bg:#f9f4ea}"),
      "assets/App-b.css": asset("assets/App-b.css", "header{}"),
    } as unknown as OutputBundle;
    expect(landingHead(bundle)).toEqual({
      scope: "9689d301",
      css: ["/assets/LandingPage-e.css"],
      preloadCss: ["/assets/App-b.css"],
      modules: ["/assets/App-b.js", "/assets/shared-c.js", "/assets/routes-d.js", "/assets/LandingPage-e.js"],
    });
  });

  it("emits nothing when the landing chunk or its scope cannot be found", () => {
    expect(landingHead({} as OutputBundle)).toBeNull();
    const noScope = {
      "assets/LandingPage-e.js": chunk("assets/LandingPage-e.js", "/w/src/pages/LandingPage.vue", [], ["assets/LandingPage-e.css"]),
      "assets/LandingPage-e.css": asset("assets/LandingPage-e.css", ".x{}"),
    } as unknown as OutputBundle;
    expect(landingHead(noScope)).toBeNull();
  });
});
