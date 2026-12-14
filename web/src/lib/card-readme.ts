/**
 * 卡片介紹（作者用 Markdown 寫的 README，owner 2026-10-11）。
 *
 * 這是作者寫給訪客看的公開頁面，不是 AI 生成的 HTML 卡（那條功能刻意執行作者的 script，見
 * .claude/rules/ai-generated-html-trust-model.md）。這裡只收 Markdown：
 *   - 不收內嵌 HTML（html: false），標籤原樣當字顯示；
 *   - 圖片只收 https，其他來源的圖不畫（http 會被瀏覽器擋成混合內容，data: 可以塞很大一包）；
 *   - 連結開新分頁，不帶來源、不替外站加權（nofollow ugc）；
 *   - 標題往下降兩級：頁面的 h1 是卡名，介紹裡的 # 不能跟它搶。
 */
import MarkdownIt from "markdown-it";

const md = new MarkdownIt({ html: false, linkify: true, breaks: true });

/**
 * 組件源的 README 放在 GitHub 倉庫裡，相對路徑指的是倉庫裡的檔（遊戲專區 spec §1.4「源的 README」）：
 * 換成讀這份 README 的那個 commit 在 GitHub 上的網址——連結到 github.com 的檔案頁，圖到 raw 檔。
 * `dir` 是 README 所在的資料夾（組件 README 在組件資料夾裡）；開頭是 / 的路徑從倉庫根目錄算，跟 GitHub 一樣。
 */
export interface ReadmeBase { owner: string; repo: string; commit: string; dir?: string }
type Env = { base?: ReadmeBase };
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
function fromRepo(ref: string, base: ReadmeBase | undefined, kind: "blob" | "raw"): string {
  if (!base || !ref || SCHEME.test(ref) || ref.startsWith("//") || ref.startsWith("#")) return ref;
  const dir = (base.dir ?? "").replace(/^\/+|\/+$/g, "");
  // 用網址解析 ./ 與 ../（超出倉庫根目錄的停在根目錄）；查詢字串與錨點照留
  const at = new URL(ref, `https://repo.invalid/${dir ? `${dir}/` : ""}`);
  const path = at.pathname.replace(/^\/+/, "");
  const [owner, repo, commit] = [base.owner, base.repo, base.commit].map(encodeURIComponent);
  return kind === "raw"
    ? `https://raw.githubusercontent.com/${owner}/${repo}/${commit}/${path}${at.search}`
    : `https://github.com/${owner}/${repo}/blob/${commit}/${path}${at.search}${at.hash}`;
}

const defaultImage = md.renderer.rules.image!;
md.renderer.rules.image = (tokens, idx, options, env: Env, self) => {
  const token = tokens[idx];
  const src = fromRepo(token.attrGet("src") ?? "", env?.base, "raw");
  token.attrSet("src", src);
  if (!/^https:\/\//i.test(src)) return "";
  token.attrSet("loading", "lazy");
  token.attrSet("decoding", "async");
  // Markdown 沒有寬高：載好之前由 ReadmeView 佔位，不然高 0 的圖全擠在首屏、延遲載入形同虛設
  token.attrSet("data-pending", "");
  token.attrSet("referrerpolicy", "no-referrer");
  return defaultImage(tokens, idx, options, env, self);
};

md.renderer.rules.link_open = (tokens, idx, options, env: Env, self) => {
  const token = tokens[idx];
  if (env?.base) token.attrSet("href", fromRepo(token.attrGet("href") ?? "", env.base, "blob"));
  token.attrSet("target", "_blank");
  token.attrSet("rel", "noopener noreferrer nofollow ugc");
  return self.renderToken(tokens, idx, options);
};

// # → h3、## → h4，最深到 h6
md.core.ruler.push("readme_heading_shift", (state) => {
  for (const token of state.tokens) {
    if (token.type !== "heading_open" && token.type !== "heading_close") continue;
    token.tag = `h${Math.min(6, Number(token.tag.slice(1)) + 2)}`;
  }
});

// 表格包一層可以橫捲的框：窄螢幕上不把整頁撐寬
md.renderer.rules.table_open = () => '<div class="readme__table"><table>';
md.renderer.rules.table_close = () => "</table></div>";

/** `base`：README 來自 GitHub 倉庫時給，相對連結與圖換成那個 commit 的網址；卡片介紹不給 */
export function renderReadme(source: string, base?: ReadmeBase): string {
  return md.render(source, { base } satisfies Env);
}
