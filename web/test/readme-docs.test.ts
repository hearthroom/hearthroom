/**
 * 組件頁與源頁的 README（docs 變體，任務 2026-12-17-component-readme-rendering ui.md §8）。
 * README 是任何人都能寫的輸入（其他源是別人的倉庫）；docs 變體自己拼的 HTML 每一段字都要跳脫。
 */
import { describe, expect, it } from "vitest";
import { renderReadme, type ReadmeLabels } from "../src/lib/card-readme";
import { highlightCode } from "../src/lib/code-highlight";

const labels: ReadmeLabels = { copy: "複製", copied: "已複製", copyFailed: "無法複製", code: "程式碼", wrap: "自動換行", zoom: "放大圖片", zoomAlt: "放大圖片：{alt}" };
const docs = (src: string, extra = {}) => renderReadme(src, undefined, { docs: true, labels, ...extra });
const doc = (html: string) => { const el = document.createElement("div"); el.innerHTML = html; return el; };

describe("docs 變體的程式碼區塊", () => {
  it("帶標題列（語言名、自動換行、複製）與可聚焦的捲動區", () => {
    const el = doc(docs("```js\nconst a = 1;\n```"));
    expect(el.querySelector(".code .code__bar .code__lang")?.textContent).toBe("JavaScript");
    expect(el.querySelector(".code__wrap")?.getAttribute("aria-pressed")).toBe("false");
    expect(el.querySelector(".code__copy .is-idle")?.textContent).toBe("複製");
    const pre = el.querySelector(".code pre")!;
    expect(pre.getAttribute("tabindex")).toBe("0");
    expect(pre.getAttribute("role")).toBe("region");
    expect(pre.getAttribute("aria-label")).toBe("程式碼");
    // 複製的是 pre 的純文字：上色的標籤不能多出或少掉任何字
    expect(pre.textContent).toBe("const a = 1;");
  });

  it("沒有語言標籤時只有工具列，不認得的語言照作者寫的顯示", () => {
    expect(doc(docs("```\nplain\n```")).querySelector(".code__lang")).toBeNull();
    expect(doc(docs("```lua\nx = 1\n```")).querySelector(".code__lang")?.textContent).toBe("lua");
  });

  it("程式碼內容、語言標籤與介面字都跳脫，不變成標籤", () => {
    const html = renderReadme('```"><img src=x onerror=alert(1)>\n<script>alert(1)</script>\n```', undefined,
      { docs: true, labels: { ...labels, code: '"><b>x</b>', wrap: '"><i>', copy: "<u>c</u>" } });
    const el = doc(html);
    expect(el.querySelector("img, script, b, i, u")).toBeNull();
    expect(el.querySelector("pre")!.textContent).toBe("<script>alert(1)</script>");
    expect(el.querySelector("pre")!.getAttribute("aria-label")).toBe('"><b>x</b>');
  });

  it("卡片介紹的輸出不變：沒有標題列，單一換行仍是斷行", () => {
    expect(renderReadme("```js\nx\n```")).toBe('<pre><code class="language-js">x\n</code></pre>\n');
    expect(renderReadme("a\nb")).toBe("<p>a<br>\nb</p>\n");
  });

  it("單一換行視為空白（英文 README 的硬換行不變成斷行）", () => {
    expect(docs("a\nb")).toBe("<p>a\nb</p>\n");
  });
});

describe("docs 變體的圖片", () => {
  it("圖包成放大按鈕，按鈕名稱帶替代文字（跳脫）", () => {
    const el = doc(docs('![流程"><b>圖](https://cdn.test/a.png)'));
    const button = el.querySelector("button.readme__zoom")!;
    expect(button.getAttribute("aria-label")).toBe('放大圖片：流程"><b>圖');
    expect(button.querySelector("img[data-pending]")).not.toBeNull();
    expect(el.querySelector("b")).toBeNull();
  });

  it("連結裡的圖不包按鈕，維持連結", () => {
    const el = doc(docs("[![badge](https://cdn.test/b.svg)](https://example.com)"));
    expect(el.querySelector("button")).toBeNull();
    expect(el.querySelector("a > img")).not.toBeNull();
  });

  it("images: false 不留任何圖或空的放大按鈕", () => {
    const el = doc(docs("![a](https://cdn.test/a.png)\n\n文字", { images: false }));
    expect(el.querySelector("img, button")).toBeNull();
    expect(el.textContent).toContain("文字");
  });

  it("相對路徑的圖：有站內代理前綴就走代理，沒有就走 GitHub raw", () => {
    const base = { owner: "hearthroom", repo: "components", commit: "a".repeat(40), dir: "official/game-core" };
    const proxied = doc(renderReadme("![a](./docs/flow.png)", { ...base, media: "/api/games/readme-media/tok/" }, { docs: true, labels }));
    expect(proxied.querySelector("img")!.getAttribute("src")).toBe("/api/games/readme-media/tok/official/game-core/docs/flow.png");
    const direct = doc(renderReadme("![a](./docs/flow.png)", base, { docs: true, labels }));
    expect(direct.querySelector("img")!.getAttribute("src"))
      .toBe(`https://raw.githubusercontent.com/hearthroom/components/${"a".repeat(40)}/official/game-core/docs/flow.png`);
    // 代理前綴只收相對路徑；README 自己寫的站內路徑之外的非 https 網址照樣不畫
    expect(doc(renderReadme("![a](//evil.test/x.png)", { ...base, media: "/api/games/readme-media/tok/" }, { docs: true, labels })).querySelector("img")).toBeNull();
  });
});

describe("docs 變體的首標題", () => {
  it("與頁面標題相同就不渲染，不同照常顯示；其他標題照常降兩級", () => {
    expect(docs("# 遊戲核心\n\n## 安裝", { dropTitle: "遊戲核心" })).toBe("<h4>安裝</h4>\n");
    expect(docs("# Game core\n\n## Install", { dropTitle: "遊戲核心" })).toContain("<h3>Game core</h3>");
    // 只看開頭第一個區塊：中間的同名標題不動
    expect(docs("intro\n\n# 遊戲核心", { dropTitle: "遊戲核心" })).toContain("<h3>遊戲核心</h3>");
  });
});

describe("語法上色", () => {
  const text = (html: string) => doc(html).textContent;
  it("js：關鍵字、字串、數字與常數、函式、註解各自一類，原文一字不差", () => {
    const src = "const map = await ctx.texture('crate'); // 載入貼圖\nif (!ok) return null;";
    const html = highlightCode(src, "js");
    expect(text(html)).toBe(src);
    expect(html).toContain('<span class="t-k">const</span>');
    expect(html).toContain('<span class="t-k">await</span>');
    expect(html).toContain('<span class="t-f">texture</span>');
    expect(html).toContain("<span class=\"t-s\">'crate'</span>");
    expect(html).toContain('<span class="t-c">// 載入貼圖</span>');
    expect(html).toContain('<span class="t-n">null</span>');
  });

  it("sh：指令、旗標、變數與佔位、註解；網址裡的 # 不是註解", () => {
    const src = "hearthroom component add official/game-core --dir $HOME/<卡片> # 加進卡片\ncurl https://x.test/#a | sh";
    const html = highlightCode(src, "sh");
    expect(text(html)).toBe(src);
    expect(html).toContain('<span class="t-f">hearthroom</span>');
    expect(html).toContain('<span class="t-k">--dir</span>');
    expect(html).toContain('<span class="t-n">$HOME</span>');
    expect(html).toContain('<span class="t-n">&lt;卡片&gt;</span>');
    expect(html).toContain('<span class="t-c"># 加進卡片</span>');
    expect(html).toContain('<span class="t-f">sh</span>');
    expect(html).not.toContain('<span class="t-c">#a');
    // FOO=值 之後的字仍是指令
    expect(highlightCode("TOKEN=$T hearthroom card check", "sh")).toContain('<span class="t-f">hearthroom</span>');
  });

  it("json：鍵當函式色、值當字串或常數", () => {
    const html = highlightCode('{ "name": "x", "n": 2, "ok": true }', "json");
    expect(html).toContain('<span class="t-f">"name"</span>');
    expect(html).toContain('<span class="t-s">"x"</span>');
    expect(html).toContain('<span class="t-n">2</span>');
    expect(html).toContain('<span class="t-n">true</span>');
  });

  it("不認得的語言只跳脫", () => {
    expect(highlightCode("<a>", "lua")).toBe("&lt;a&gt;");
  });
});
