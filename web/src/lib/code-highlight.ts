/**
 * 程式文件 README 的輕量語法上色（ui.md §4.4）：只認 js、sh、json 三種，其餘原樣輸出。
 *
 * 不引整包 highlight.js：官方組件 README 的程式碼區塊全是 js 或 sh，五類顏色（關鍵字、字串、
 * 數字與常數、函式與指令、註解）就夠讀；在解析時上色成 <span class="t-*">，瀏覽器不再跑第二次。
 * 輸入是 README 作者寫的原文（其他源的 README 是任何人寫的），所以每一段字都先跳脫再包標籤。
 */

export type CodeLanguage = "js" | "sh" | "json";

const ALIASES: Record<string, CodeLanguage> = {
  js: "js", javascript: "js", mjs: "js", cjs: "js",
  sh: "sh", bash: "sh", shell: "sh", zsh: "sh", console: "sh",
  json: "json", jsonc: "json",
};
const NAMES: Record<CodeLanguage, string> = { js: "JavaScript", sh: "Shell", json: "JSON" };

export function codeLanguage(info: string): CodeLanguage | null {
  return ALIASES[info.toLowerCase()] ?? null;
}

/** 標題列上的語言名：認得的換成通用名，其餘照作者寫的（專有名詞不翻譯） */
export function codeLanguageName(info: string): string {
  const lang = codeLanguage(info);
  return lang ? NAMES[lang] : info;
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c]!);
/** 文字節點只需跳脫 & < >：程式碼裡的引號照原樣，複製與搜尋都不受影響 */
const escapeText = (s: string) => s.replace(/[&<>]/g, (c) => ESCAPES[c]!);

type Kind = "k" | "s" | "n" | "f" | "c";
const span = (kind: Kind | null, text: string) => kind ? `<span class="t-${kind}">${escapeText(text)}</span>` : escapeText(text);

const JS_KEYWORDS = new Set(("await async break case catch class const continue debugger default delete do else export extends " +
  "finally for from function if import in instanceof let new of return static super switch this throw try typeof var void while with yield").split(" "));
const JS_CONSTANTS = new Set(["true", "false", "null", "undefined", "NaN", "Infinity"]);

// 依序嘗試；第一個命中的決定這一段的種類。每條都是 sticky，從目前位置往下吃
const JS_RULES: [RegExp, Kind | "word" | null][] = [
  [/\/\/[^\n]*/y, "c"],
  [/\/\*[\s\S]*?(?:\*\/|$)/y, "c"],
  [/"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?|`(?:[^`\\]|\\[\s\S])*`?/y, "s"],
  [/(?:0[xob][\da-f_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:e[+-]?\d+)?)n?\b/iy, "n"],
  [/[A-Za-z_$][\w$]*/y, "word"],
  [/\s+/y, null],
  [/[\s\S]/y, null],
];

function highlightJs(code: string): string {
  let out = "", at = 0;
  while (at < code.length) {
    for (const [re, kind] of JS_RULES) {
      re.lastIndex = at;
      const m = re.exec(code);
      if (!m || !m[0]) continue;
      const text = m[0];
      at += text.length;
      if (kind !== "word") { out += span(kind, text); break; }
      if (JS_KEYWORDS.has(text)) out += span("k", text);
      else if (JS_CONSTANTS.has(text)) out += span("n", text);
      else if (/^\s*\(/.test(code.slice(at, at + 40))) out += span("f", text);
      else out += span(null, text);
      break;
    }
  }
  return out;
}

const JSON_RULE = /("(?:[^"\\\n]|\\.)*"?)(\s*:)?|(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?\b|\btrue\b|\bfalse\b|\bnull\b)|(\/\/[^\n]*)|([\s\S])/giy;

function highlightJson(code: string): string {
  let out = "";
  JSON_RULE.lastIndex = 0;
  for (let m = JSON_RULE.exec(code); m; m = JSON_RULE.exec(code)) {
    if (m[1] !== undefined) out += m[2] !== undefined ? span("f", m[1]) + escapeText(m[2]) : span("s", m[1]);
    else if (m[3] !== undefined) out += span("n", m[3]);
    else if (m[4] !== undefined) out += span("c", m[4]);
    else out += escapeText(m[5]!);
    if (JSON_RULE.lastIndex >= code.length) break;
  }
  return out;
}

/**
 * Shell：行首、管線與 && || ; 之後的第一個字是指令；--旗標與 -x 當關鍵字色；$VAR 與 <佔位> 當常數色。
 * # 只有在行首或空白之後才是註解（網址裡的 # 不是）。
 */
const SH_RULE = /((?<=^|\s)#[^\n]*)|("(?:[^"\\]|\\[\s\S])*"?|'[^']*'?)|(\$\{[^}\n]*\}?|\$[A-Za-z_]\w*|\$[0-9#?@*!$-]|<[^\s<>|;&]+>)|(\|\||&&|[|;])|(\n)|([ \t]+)|(--?[A-Za-z0-9][\w-]*(?==|\b|$))|([^\s|;&"'$<>]+)|([\s\S])/gy;

function highlightSh(code: string): string {
  // assign：剛讀到 FOO= 這種環境變數指定，值讀完之後下一個字仍是指令
  let out = "", command = true, assign = false;
  SH_RULE.lastIndex = 0;
  for (let m = SH_RULE.exec(code); m; m = SH_RULE.exec(code)) {
    const [text] = m;
    if (m[1] !== undefined) out += span("c", text);
    else if (m[2] !== undefined) { out += span("s", text); command = assign; }
    else if (m[3] !== undefined) { out += span("n", text); command = assign; }
    else if (m[4] !== undefined) { out += escapeText(text); command = true; }
    else if (m[5] !== undefined) {
      out += text;
      assign = false;
      // 行尾的反斜線是續行，下一行接著同一個指令的參數
      command = !/\\$/.test(code.slice(0, SH_RULE.lastIndex - 1));
    }
    else if (m[6] !== undefined) { out += text; assign = false; }
    else if (m[7] !== undefined && !command) out += span("k", text);
    else if (m[8] !== undefined || m[7] !== undefined) {
      // 環境變數指定（FOO=1 cmd）不算指令
      if (command && !/^[A-Za-z_]\w*=/.test(text)) { out += span("f", text); command = false; }
      else { out += escapeText(text); if (command && /^[A-Za-z_]\w*=/.test(text)) { assign = true; continue; } }
    } else out += escapeText(text);
    if (SH_RULE.lastIndex >= code.length) break;
  }
  return out;
}

/** 回傳已跳脫的 HTML；不認得的語言只跳脫 */
export function highlightCode(code: string, info: string): string {
  switch (codeLanguage(info)) {
    case "js": return highlightJs(code);
    case "json": return highlightJson(code);
    case "sh": return highlightSh(code);
    default: return escapeText(code);
  }
}
