/**
 * 文件頁的 Markdown 渲染：標題帶 id、抽出 h2／h3 當目錄。
 *
 * 為什麼自己寫而不裝 markdown-it-anchor：要的只有「id 穩定、中文能當錨點、同名不撞」三件事，
 * 十幾行就夠；多一個依賴要多維護一份它的 slug 規則。文件不允許內嵌 HTML（html: false）。
 */
import MarkdownIt from "markdown-it";

export interface TocItem {
  level: 2 | 3;
  id: string;
  text: string;
}

/** 中英數保留（含 CJK）、空白變連字號、其餘標點丟掉、大小寫壓平。 */
export function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^\p{L}\p{N}-]+/gu, "")
    .replace(/-{2,}/g, "-")
    .replace(/^-|-$/g, "");
}

const md = new MarkdownIt({ html: false, linkify: true });

/**
 * 標題尾端寫 {#save.get} 就用那個當 id，不從標題文字推：文字改了，別人存的連結還在。
 * anchoredRows（舞台 API）：第一格只有一個 `名稱` 的表格列，id 就是那個名稱；條目裡的小節（h4）每條都有，不給 id，
 * 免得「Errors」先占走之後固定錨點的名字。
 */
export function renderDoc(source: string, { anchoredRows = false } = {}): { html: string; toc: TocItem[] } {
  const toc: TocItem[] = [];
  const seen = new Map<string, number>();
  const tokens = md.parse(source, {});
  for (let i = 0; i < tokens.length; i++) {
    const open = tokens[i];
    if (anchoredRows && open.type === "tr_open") {
      const cell = tokens[i + 1]?.type === "td_open" ? tokens[i + 2]?.children ?? [] : [];
      const name = cell.length === 1 && cell[0]!.type === "code_inline" ? cell[0]!.content : "";
      if (name && !seen.has(name)) { seen.set(name, 1); open.attrSet("id", name); }
    }
    if (open.type !== "heading_open") continue;
    const level = Number(open.tag.slice(1));
    if (anchoredRows && level > 3) continue;
    const last = tokens[i + 1]?.children?.at(-1);
    const fixed = last?.type === "text" ? /\s*\{#([^\s{}]+)\}$/.exec(last.content) : null;
    if (fixed) last!.content = last!.content.slice(0, fixed.index);
    // 目錄與 id 用的是看得見的字：`code` 的反引號、**粗體** 的星號不該出現在目錄裡
    const text = (tokens[i + 1]?.children ?? [])
      .filter((c) => c.type === "text" || c.type === "code_inline")
      .map((c) => c.content)
      .join("")
      .trim() || (tokens[i + 1]?.content ?? "");
    const base = fixed?.[1] ?? (slugify(text) || "section");
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    const id = n === 1 ? base : `${base}-${n}`;
    open.attrSet("id", id);
    if (level === 2 || level === 3) toc.push({ level, id, text });
  }
  return { html: md.renderer.render(tokens, md.options, {}), toc };
}
