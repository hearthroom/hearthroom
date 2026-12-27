/**
 * 給 AI agent 讀的文件原文，建置時產進 dist/，由資源層直接出（不進 Worker）。
 *
 * 為什麼要另外產：/guide 與 /developers 頁面把 docs/*.md 打包進前端程式，網址上沒有 Markdown 原文，
 * agent 抓到的只是 SPA 殼。llms.txt 規範的做法是每個文件頁有一個同路徑加 .md 的孿生檔，另加一份把
 * 全部接起來的 /llms-full.txt。語言跟著網址前綴走（預設語言不帶前綴），跟 router 一致。
 *
 * 純函式 llmsDocs() 負責「產哪些路徑、裝什麼」；vite 外掛只是把它們寫進 dist（dev 時從記憶體出）。
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { bridgePolicy, DEVICE_BRIDGE_PATH, DEVICE_INLINE_SCRIPT, DEVICE_PERMISSIONS, devicePolicy } from "../../shared/device-policy";
import { PRIMARY_HOST, SITE_HOSTS } from "../../shared/site-hosts";

/** 倉根：由本檔位置推；測試環境（happy-dom）的 import.meta.url 不是 file:，就從工作目錄往上找到 docs/。 */
function repoRoot(): string {
  if (import.meta.url.startsWith("file:")) return resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  let dir = process.cwd();
  while (!existsSync(resolve(dir, "docs/community-openapi.json"))) {
    const parent = dirname(dir);
    if (parent === dir) throw new Error("hearthroom repository root not found");
    dir = parent;
  }
  return dir;
}
const ROOT = repoRoot();
const read = (rel: string) => readFileSync(resolve(ROOT, rel.startsWith("public/") ? `web/${rel}` : `docs/${rel}`), "utf8");

/** 語言 → 網址前綴。順序與網站相同：繁中是預設語言，網址不帶前綴。 */
const LOCALES: ReadonlyArray<readonly [locale: string, prefix: string]> = [
  ["zh-Hant", ""], ["zh-Hans", "zh-Hans/"], ["en", "en/"], ["ja", "ja/"], ["ko", "ko/"],
];
const developersSource = (locale: string) => (locale === "en" ? "developers.md" : `developers/${locale}.md`);

/** 舞台 API 文件的語言：還沒翻譯的語言讀哪一份，與頁面一致（web/src/lib/stage-docs.ts）。 */
const STAGE_SOURCE: Record<string, "en" | "zh-Hant" | "zh-Hans"> = { "zh-Hant": "zh-Hant", "zh-Hans": "zh-Hans", en: "en", ja: "en", ko: "en" };
interface StageIndex { topics: Array<{ id: string; title: Record<string, string>; summary: Record<string, string> }> }

/** 舞台 API 給 AI 讀的三種：目錄、每個主題一份、全部接成一份。標題的固定錨點只有網頁用得到，這裡拿掉。 */
function stageDocs(locale: string, prefix: string): LlmsDoc[] {
  const source = STAGE_SOURCE[locale]!;
  const { topics } = JSON.parse(read("stage/index.json")) as StageIndex;
  const url = (path: string) => `https://${PRIMARY_HOST}/${prefix}developers/stage${path}`;
  const text = (id: string) => read(`stage/${source}/${id}.md`).replace(/^(#{1,3} .+?) \{#[^\s{}]+\}$/gm, "$1").trimEnd() + "\n";
  const words = source === "en"
    ? { title: "Stage API", lead: "Everything a Hearthroom card's scripts and styles can use. Read the topic you need, or all of them in one file.", all: "All topics in one file" }
    : source === "zh-Hans"
    ? { title: "舞台 API", lead: "绮梦社卡片的脚本和样式可以使用的全部能力。读需要的主题，或一次读完整份。", all: "全部主题合成一份" }
    : { title: "舞台 API", lead: "綺夢社卡片的腳本和樣式可以使用的全部能力。讀需要的主題，或一次讀完整份。", all: "全部主題合成一份" };
  const index = [`# ${words.title}`, "", words.lead, "", ...topics.map(t => `- [${t.title[source]}](${url(`/${t.id}.md`)}): ${t.summary[source]}`), "", `- [${words.all}](${url("-full.md")})`, ""].join("\n");
  // 主題之間的連結是 saves.md#…，只在 stage/ 底下對得到；合成一份之後要寫完整網址
  const full = [`# ${words.title}\n`, ...topics.map(t => text(t.id))].join("\n---\n\n").replace(/\]\(([a-z0-9-]+\.md)(?=[#)])/g, (_, file) => `](${url(`/${file}`)}`);
  return [
    { path: `${prefix}developers/stage.md`, content: index, contentType: MD },
    { path: `${prefix}developers/stage-full.md`, content: full, contentType: MD },
    ...topics.map(t => ({ path: `${prefix}developers/stage/${t.id}.md`, content: text(t.id), contentType: MD })),
  ];
}

export interface LlmsDoc { path: string; content: string; contentType: string }

const MD = "text/markdown; charset=utf-8";
const JSON_TYPE = "application/json; charset=utf-8";
const TEXT = "text/plain; charset=utf-8";

// 頁面上開發者文件會把兩份 OpenAPI 展開成端點列表；Markdown 孿生檔沒有那一段，所以補上原檔位置。
const REFERENCE = [
  "",
  "## OpenAPI sources",
  "",
  `- Community API: https://${PRIMARY_HOST}/developers/community-openapi.json`,
  `- Service integration API: https://${PRIMARY_HOST}/developers/integration-openapi.json`,
  "",
].join("\n");

/** 頁面用站內路徑連到舞台 API；離開網頁的 Markdown 要完整網址，而且直接指到 Markdown 版。 */
const absolute = (md: string) => md.replace(/\]\((\/(?:[a-zA-Z-]+\/)?developers\/stage(?:\/[a-z-]+)?)\)/g, `](https://${PRIMARY_HOST}$1.md)`);

export function llmsDocs(): LlmsDoc[] {
  const docs: LlmsDoc[] = [];
  for (const [locale, prefix] of LOCALES) {
    docs.push({ path: `${prefix}guide.md`, content: absolute(read(`guide/card-authoring.${locale}.md`)), contentType: MD });
    docs.push({ path: `${prefix}developers.md`, content: absolute(read(developersSource(locale))).trimEnd() + "\n" + REFERENCE, contentType: MD });
    docs.push(...stageDocs(locale, prefix));
  }
  // 「讓 AI Agent 幫你寫卡」按鈕複製的那句話叫 Agent 讀這份照做：裝 CLI、裝寫卡技能、登入。
  // 只出英文、不分語言前綴：Agent 什麼語言都讀，英文最省 token；回話語言由使用者那句話決定。
  docs.push({ path: "agent-setup.md", content: read("guide/agent-setup.md"), contentType: MD });
  docs.push({ path: "developers/community-openapi.json", content: read("community-openapi.json"), contentType: JSON_TYPE });
  docs.push({ path: "developers/integration-openapi.json", content: read("integration-openapi.json"), contentType: JSON_TYPE });
  // 全文版：索引在前，接英文開發者文件、寫卡指南與舞台 API。OpenAPI 太大，留連結就好。
  const stage = docs.find(d => d.path === "en/developers/stage-full.md")!.content;
  const full = [read("public/llms.txt"), absolute(read("developers.md")), absolute(read("guide/card-authoring.en.md")), stage].map(s => s.trimEnd()).join("\n\n---\n\n") + "\n";
  docs.push({ path: "llms-full.txt", content: full, contentType: TEXT });
  return docs;
}

export const LLMS_DOC_PATHS: readonly string[] = llmsDocs().map(d => d.path);

/**
 * 資源層的 _headers：替這些檔補上 charset。沒有 charset 的 text/plain 會讓瀏覽器自己猜編碼
 * （繁中系統猜 Big5），整頁中日韓文字都變亂碼（owner 2026-09-29 在瀏覽器開 /llms.txt 看到）。
 * 資源層最多收 100 條，所以舞台 API 的主題每種語言合成一條，其他一條路徑一條。萬用字元後面一定要留 .md：
 * 同路徑沒有 .md 的是網頁，資源層直接出 index.html，也會照網址套這裡的規則。
 */
const STAGE_TOPIC = /(^|\/)developers\/stage\/[^/]+\.md$/;
export function llmsHeaders(): string {
  const rules = [...new Set([{ path: "llms.txt", contentType: TEXT }, ...llmsDocs()].map(d => `/${STAGE_TOPIC.test(d.path) ? d.path.replace(/[^/]+$/, "*.md") : d.path}\n  Content-Type: ${d.contentType}`))];
  return rules.join("\n\n") + "\n";
}

/**
 * 資源層 _headers 全文：上面的 charset 規則，加上沒有 hash 的靜態圖的快取。
 * 資源層預設 max-age=0, must-revalidate：蘇綺的四十多張貼圖與骨架每換一頁都要再問一次
 * （100257 實測 2026-10-22：熱快取 46 個請求）。檔名不帶 hash、改圖時檔名不變，所以只快取一小時，
 * 過期後一天內先用舊的、背景再問：改了圖最多一個多小時後看到新的。
 * _headers 只能有一份（資源層只讀根目錄這個檔），所以跟 charset 規則寫在一起。
 */
const STATIC_CACHE = "public, max-age=3600, stale-while-revalidate=86400";
export function assetHeaders(): string {
  const cache = ["/mascot/*", "/rating/*"].map(p => `${p}\n  Cache-Control: ${STATIC_CACHE}`);
  // Assets-first navigation can serve legacy card-app routes before the Worker runs.
  const cardApps = SITE_HOSTS.map(host => `https://play.${host}/*\n  X-Robots-Tag: noindex, nofollow`);
  // 資源層直接出的檔不經過 src/device-host.ts，規則要在這裡帶上。
  const devices = SITE_HOSTS.map(host => [
    `https://device.${host}/*`, `Content-Security-Policy: ${devicePolicy(host)}`, `Permissions-Policy: ${DEVICE_PERMISSIONS}`,
    "Cross-Origin-Opener-Policy: same-origin", "X-Content-Type-Options: nosniff", "X-Robots-Tag: noindex, nofollow",
  ].join("\n  "));
  const bridges = SITE_HOSTS.map(host => `https://${host}${DEVICE_BRIDGE_PATH}\n  Content-Security-Policy: ${bridgePolicy(host)}\n  X-Content-Type-Options: nosniff\n  X-Robots-Tag: noindex, nofollow`);
  return llmsHeaders() + "\n" + [...cache, ...cardApps, ...devices, ...bridges].join("\n\n") + "\n";
}

/** device. 的規則只放行首繪前那一段行內腳本。它改了、或多出一段，那個網域的頁面就會壞，所以建置時就停下來。 */
export function checkInlineScript(html: string): void {
  const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/g)].filter(m => !/type="application\//.test(m[1]!));
  const found = inline.map(m => `sha256-${createHash("sha256").update(m[2]!).digest("base64")}`);
  if (found.length !== 1 || found[0] !== DEVICE_INLINE_SCRIPT) {
    throw new Error(`web/index.html 的行內腳本跟 shared/device-policy.ts 的 DEVICE_INLINE_SCRIPT 對不上：${found.join(", ")}`);
  }
}

/** 建置時寫進 dist；dev server 直接從記憶體回，讓本機也能對 /en/guide.md 這種網址驗。 */
export function llmsDocsPlugin(): Plugin {
  return {
    name: "hearthroom:llms-docs",
    transformIndexHtml: { order: "post", handler(html, ctx) { if (ctx.bundle && ctx.path === "/index.html") checkInlineScript(html); } },
    generateBundle() {
      for (const d of llmsDocs()) this.emitFile({ type: "asset", fileName: d.path, source: d.content });
      this.emitFile({ type: "asset", fileName: "_headers", source: assetHeaders() });
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? "").split("?")[0]!.replace(/^\//, "");
        const doc = LLMS_DOC_PATHS.includes(path) ? llmsDocs().find(d => d.path === path) : undefined;
        if (!doc) return next();
        res.setHeader("Content-Type", doc.contentType);
        res.end(doc.content);
      });
    },
  };
}
