/**
 * 卡片介紹（作者用 Markdown 寫的 README，owner 2026-10-11）。
 *
 * 這是作者寫給訪客看的公開頁面，不是 AI 生成的 HTML 卡（那條功能刻意執行作者的 script，見
 * .claude/rules/ai-generated-html-trust-model.md）。這裡只收 Markdown：
 *   - 不收內嵌 HTML（html: false），標籤原樣當字顯示；
 *   - 圖片只收 https，其他來源的圖不畫（http 會被瀏覽器擋成混合內容，data: 可以塞很大一包）；
 *   - 連結開新分頁，不帶來源、不替外站加權（nofollow ugc）；
 *   - 標題往下降兩級：頁面的 h1 是卡名，介紹裡的 # 不能跟它搶。
 *
 * 組件頁與源頁的 README 是程式文件，走 docs 變體（任務 2026-12-17-component-readme-rendering ui.md §8）：
 *   - 單一換行視為空白（breaks: false，與 GitHub 一致）：英文 README 多半 80 欄硬換行，照字面斷行段落會參差不齊；
 *   - 程式碼區塊帶標題列（語言、自動換行、複製）並上色；圖包成可放大的按鈕；
 *   - 這些結構都是手拼的 HTML，README 是任何人都能寫的輸入，所以每一段字都要跳脫。
 */
import MarkdownIt from "markdown-it";
import { cardMarkdownOptions, cardImageSource } from "../../../shared/review-introduction";
import type Token from "markdown-it/lib/token.mjs";
import { codeLanguageName, escapeHtml, highlightCode } from "./code-highlight";

/**
 * 組件源的 README 放在 GitHub 倉庫裡，相對路徑指的是倉庫裡的檔（遊戲專區 spec §1.4「源的 README」）：
 * 換成讀這份 README 的那個 commit 在 GitHub 上的網址——連結到 github.com 的檔案頁，圖到 raw 檔。
 * `dir` 是 README 所在的資料夾（組件 README 在組件資料夾裡）；開頭是 / 的路徑從倉庫根目錄算，跟 GitHub 一樣。
 * `media`：伺服器給的站內圖片網址前綴（官方源與社群源才有），相對路徑的圖改從這裡載，不直連 GitHub。
 */
export interface ReadmeBase { owner: string; repo: string; commit: string; dir?: string; media?: string }

/** docs 變體自己拼出來的介面字（解析器不碰 i18n，由呼叫端翻好傳進來） */
export interface ReadmeLabels {
  copy: string; copied: string; copyFailed: string; code: string; wrap: string;
  /** 放大按鈕的名稱：沒有替代文字時用 zoom，有就用 zoomAlt（{alt} 換成替代文字） */
  zoom: string; zoomAlt: string;
}
export interface ReadmeOptions {
  /** 程式文件版面：組件頁與源頁 */
  docs?: boolean;
  labels?: ReadmeLabels;
  /** false：不輸出任何圖（其他源的 README 在看的人沒開成人內容時只留文字） */
  images?: boolean;
  /** README 第一個標題與這個字相同時不渲染（頁面標題已經寫了同一句） */
  dropTitle?: string;
}
type Env = { base?: ReadmeBase; options: ReadmeOptions };

const card = new MarkdownIt(cardMarkdownOptions);
const docs = new MarkdownIt({ html: false, linkify: true, breaks: false });

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
function repoPath(ref: string, base: ReadmeBase): URL {
  const dir = (base.dir ?? "").replace(/^\/+|\/+$/g, "");
  // 用網址解析 ./ 與 ../（超出倉庫根目錄的停在根目錄）；查詢字串與錨點照留
  return new URL(ref, `https://repo.invalid/${dir ? `${dir}/` : ""}`);
}
function fromRepo(ref: string, base: ReadmeBase | undefined, kind: "blob" | "raw"): string {
  if (!base || !ref || SCHEME.test(ref) || ref.startsWith("//") || ref.startsWith("#")) return ref;
  const at = repoPath(ref, base);
  const path = at.pathname.replace(/^\/+/, "");
  const [owner, repo, commit] = [base.owner, base.repo, base.commit].map(encodeURIComponent);
  if (kind === "raw" && base.media) return `${base.media}${path}`;
  return kind === "raw"
    ? `https://raw.githubusercontent.com/${owner}/${repo}/${commit}/${path}${at.search}`
    : `https://github.com/${owner}/${repo}/blob/${commit}/${path}${at.search}${at.hash}`;
}

const ICON_ZOOM = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" /></svg>';
const ICON_WRAP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16M4 12h13a3 3 0 0 1 0 6h-4M4 18h5" /><path d="m15 16-2 2 2 2" /></svg>';
const ICON_COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></svg>';
const ICON_DONE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5L20 7" /></svg>';
const ICON_FAIL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8v5M12 16.5v.01" /><circle cx="12" cy="12" r="9" /></svg>';

/** 圖在連結裡（[![](圖)](網址)）：不包放大按鈕，維持連結 */
function insideLink(tokens: Token[], idx: number): boolean {
  for (let i = idx - 1; i >= 0; i--) {
    if (tokens[i]!.type === "link_close") return false;
    if (tokens[i]!.type === "link_open") return true;
  }
  return false;
}

function setup(md: MarkdownIt) {
  const defaultImage = md.renderer.rules.image!;
  md.renderer.rules.image = (tokens, idx, options, env: Env, self) => {
    if (env.options.images === false) return "";
    const token = tokens[idx]!;
    const src = fromRepo(token.attrGet("src") ?? "", env.base, "raw");
    token.attrSet("src", src);
    const media = env.base?.media;
    if (!cardImageSource(src) && !(media && src.startsWith(media))) return "";
    token.attrSet("loading", "lazy");
    token.attrSet("decoding", "async");
    // Markdown 沒有寬高：載好之前由 ReadmeView 佔位，不然高 0 的圖全擠在首屏、延遲載入形同虛設
    token.attrSet("data-pending", "");
    token.attrSet("referrerpolicy", "no-referrer");
    const img = defaultImage(tokens, idx, options, env, self);
    const labels = env.options.labels;
    if (!env.options.docs || !labels || insideLink(tokens, idx)) return img;
    const alt = self.renderInlineAsText(token.children ?? [], options, env).trim();
    const label = escapeHtml(alt ? labels.zoomAlt.replace("{alt}", () => alt) : labels.zoom);
    return `<button type="button" class="readme__zoom" aria-label="${label}">${img}<span class="readme__chip" aria-hidden="true">${ICON_ZOOM}</span></button>`;
  };

  md.renderer.rules.link_open = (tokens, idx, options, env: Env, self) => {
    const token = tokens[idx]!;
    if (env?.base) token.attrSet("href", fromRepo(token.attrGet("href") ?? "", env.base, "blob"));
    token.attrSet("target", "_blank");
    token.attrSet("rel", "noopener noreferrer nofollow ugc");
    return self.renderToken(tokens, idx, options);
  };

  // # → h3、## → h4，最深到 h6；頁面標題已經寫了同一句時，收掉 README 開頭那個標題
  md.core.ruler.push("readme_heading_shift", (state) => {
    const drop = (state.env as Env).options.dropTitle?.trim();
    const [open, inline] = state.tokens;
    if (drop && open?.type === "heading_open" && inline?.content.trim() === drop) state.tokens.splice(0, 3);
    for (const token of state.tokens) {
      if (token.type !== "heading_open" && token.type !== "heading_close") continue;
      token.tag = `h${Math.min(6, Number(token.tag.slice(1)) + 2)}`;
    }
  });

  // 表格包一層可以橫捲的框：窄螢幕上不把整頁撐寬
  md.renderer.rules.table_open = () => '<div class="readme__table"><table>';
  md.renderer.rules.table_close = () => "</table></div>";
}
setup(card);
setup(docs);

/** 程式碼區塊：標題列（語言名、自動換行、複製）＋上色的 pre；按鈕的動作由 ReadmeView 用事件委派接 */
const defaultFence = docs.renderer.rules.fence!;
docs.renderer.rules.fence = (tokens, idx, options, env: Env, self) => {
  const labels = env.options.labels;
  if (!labels) return defaultFence(tokens, idx, options, env, self);
  const token = tokens[idx]!;
  const info = token.info.trim().split(/\s+/)[0] ?? "";
  const name = info ? `<span class="code__lang">${escapeHtml(codeLanguageName(info))}</span>` : "<span></span>";
  const code = token.content.replace(/\n$/, "");
  const wrap = escapeHtml(labels.wrap);
  return `<div class="code">` +
    `<div class="code__bar">${name}<span class="code__tools">` +
    `<button type="button" class="btn btn--ghost btn--icon btn--sm code__wrap" aria-pressed="false" aria-label="${wrap}" title="${wrap}">${ICON_WRAP}</button>` +
    `<button type="button" class="btn btn--ghost btn--sm code__copy">` +
    `<span class="is-idle">${ICON_COPY}${escapeHtml(labels.copy)}</span>` +
    `<span class="is-done" aria-hidden="true">${ICON_DONE}${escapeHtml(labels.copied)}</span>` +
    `<span class="is-fail" aria-hidden="true">${ICON_FAIL}${escapeHtml(labels.copyFailed)}</span>` +
    `</button></span></div>` +
    `<pre tabindex="0" role="region" aria-label="${escapeHtml(labels.code)}"><code>${highlightCode(code, info)}</code></pre></div>\n`;
};

/** `base`：README 來自 GitHub 倉庫時給，相對連結與圖換成那個 commit 的網址；卡片介紹不給 */
export function renderReadme(source: string, base?: ReadmeBase, options: ReadmeOptions = {}): string {
  return (options.docs ? docs : card).render(source, { base, options } satisfies Env);
}
