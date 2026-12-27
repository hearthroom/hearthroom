import vue from "@vitejs/plugin-vue";
import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import { llmsDocsPlugin } from "./build/llms-docs";
import { publicSite } from "./build/public-site";
import { landingHeadPlugin } from "./build/landing-head";

const STAGE_SRC = fileURLToPath(new URL("../stage/src/", import.meta.url));
const WEB_SRC = fileURLToPath(new URL("./src/", import.meta.url));

export default defineConfig(({ mode }) => ({
  // llmsDocsPlugin：給 AI agent 讀的 /guide.md、/developers.md、/llms-full.txt 等原文（web/build/llms-docs.ts）
  plugins: [vue(), llmsDocsPlugin(), landingHeadPlugin(), ...(mode === "public-site" ? [publicSite()] : [])],
  resolve: {
    // 陣列形式：順序即優先序。舞台原始碼（../stage/src）裡的 @/ 要解析回舞台自己的 src，本站的 @/ 才是本站 src；
    // 這樣舞台的面板元件（模型選單、人設、長期指令、存檔列表、彈層）能原樣在本站編譯，遊戲頁直接複用，不另寫一套。
    alias: [
      { find: "@stage-site", replacement: fileURLToPath(new URL(mode === "public-site" ? "./src/lib/stage-site.public.ts" : "./src/lib/stage-site.ts", import.meta.url)) },
      { find: "@/utils/display-rule-engine.js", replacement: fileURLToPath(new URL("../stage/src/utils/display-rule-engine.js", import.meta.url)) },
      { find: "@/common/card-format", replacement: fileURLToPath(new URL("../stage/src/common/card-format.ts", import.meta.url)) },
      // 建卡頁「玩家看到的」開場白預覽：只要規則套用本身（core 不帶 Web Worker 那層）。放在 rule-engine 之前，前綴才不會被它先吃掉。
      { find: "stage-canvas/rule-engine-core", replacement: fileURLToPath(new URL("../stage/src/pages/canvas/canvas-rule-engine-core.ts", import.meta.url)) },
      // 開場網頁的預覽：跟畫布同一份 srcdoc（白底、hearthroom.fill／send 橋接）。
      { find: "stage-common/opening-page", replacement: fileURLToPath(new URL("../stage/src/common/opening-page.ts", import.meta.url)) },
      { find: "stage-canvas/rule-engine", replacement: fileURLToPath(new URL("../stage/src/pages/canvas/canvas-rule-engine.ts", import.meta.url)) },
      { find: "stage-canvas/style-scope", replacement: fileURLToPath(new URL("../stage/src/pages/canvas/canvas-style-scope.ts", import.meta.url)) },
      { find: "stage-canvas/platform-defaults", replacement: fileURLToPath(new URL("../stage/src/pages/canvas/canvas-platform-defaults.ts", import.meta.url)) },
      { find: "stage-canvas/memory", replacement: fileURLToPath(new URL("../stage/src/pages/canvas/canvas-memory.ts", import.meta.url)) },
      { find: "stage-canvas/components", replacement: fileURLToPath(new URL("../stage/src/pages/canvas/components", import.meta.url)) },
      // 舞台作者規則快取的資料庫名與刪除（無依賴的小檔）：登出時刪掉，不必為此載入整個舞台。
      { find: "stage-author-rules/store", replacement: fileURLToPath(new URL("../stage/src/common/author-rules/store.ts", import.meta.url)) },
      // 卡片數值面板的皮膚怎麼畫（模板渲染器＋皮膚樣式前綴，無依賴、不跑 JS）：建卡頁預覽跟遊玩畫布的面板同一支。
      { find: "stage-panel/state-panel", replacement: fileURLToPath(new URL("../stage/src/common/panel/state-panel.ts", import.meta.url)) },
      {
        find: /^@\/(.*)$/,
        replacement: "$1",
        customResolver(source, importer) {
          const base = importer && importer.includes("/stage/src/") ? STAGE_SRC : WEB_SRC;
          return this.resolve(base + source, importer, { skipSelf: true });
        },
      },
      { find: "moonstage/display-script", replacement: fileURLToPath(new URL("../stage/dist-stage/display-script.js", import.meta.url)) },
      { find: "moonstage/stage.css", replacement: fileURLToPath(new URL("../stage/dist-stage/moonstage-stage.css", import.meta.url)) },
      { find: "moonstage/stage", replacement: fileURLToPath(new URL("../stage/dist-stage/moonstage-stage.js", import.meta.url)) },
    ],
    // 套件把 vue／vue-i18n／pinia 留給宿主：一定要解析到本站那一份，否則兩個 Vue 實例互不相認
    dedupe: ["vue", "vue-i18n", "pinia"],
  },
  server: {
    port: 8850,
    // 本地開發時把 /v1 打到 wrangler dev；正式環境同一個 Worker 服務兩者，不需要代理。
    // 同時開兩組（例如假上游一組、接本機 Harbor 一組）時用 HEARTHROOM_WORKER 指到另一個 wrangler dev。
    // 卡片工坊的本站端點還沒進 Worker 前，用 HEARTHROOM_WORKSHOP_MOCK 指到假上游（scripts/mock-workshop.mjs）；
    // 正則鍵要排在 /v1 前面，vite 依序比對。
    proxy: {
      // 遊戲專區的本站端點（站台 Worker 第一、二輪）上線前，用 HEARTHROOM_GAMES_MOCK 指到 scripts/mock-games.mjs；
      // 它自己回遊戲專區的端點，其餘原樣轉給 Worker。
      ...(process.env.HEARTHROOM_GAMES_MOCK ? { "^/v1/(cards|components|component-sources|component-reports|game-tags|me/component-sources)": process.env.HEARTHROOM_GAMES_MOCK } : {}),
      ...(process.env.HEARTHROOM_WORKSHOP_MOCK ? { "^/v1/(workshops|me/workshops|me/workshop-cards|cards/[^/]+/workshop)": process.env.HEARTHROOM_WORKSHOP_MOCK } : {}),
      "/v1": process.env.HEARTHROOM_WORKER || "http://127.0.0.1:8787",
    },
  },
  build: {
    outDir: mode === "public-site" ? "dist-public" : "dist",
    copyPublicDir: mode !== "public-site",
    emptyOutDir: true,
    rollupOptions: {
      // device-bridge：主站與 device. 之間搬草稿的小頁面（shared/device-bridge.ts）
      input: ["index.html", "device-bridge.html"].map(page => fileURLToPath(new URL(page, import.meta.url))),
      output: {
        // Keep generated decrement expressions distinct from the retired name prefix.
        minify: { mangle: { reserved: ["hh"] } },
        manualChunks(id) {
          // Preserve the library's data-only boundaries when rebundling it for the site.
          if (/\/stage\/dist-stage\/chinese-dictionary-[^/]+\.mjs$/.test(id)) return "chinese-dictionary";
          const locale = id.match(/\/stage\/dist-stage\/stage-locale-(en|ja|ko|zh-Hans|zh-Hant)-[^/]+\.mjs$/)?.[1];
          if (locale) return `stage-locale-${locale}`;
        },
      },
    },
  },
}));
