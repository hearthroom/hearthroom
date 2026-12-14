import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** index.html 第一段同步腳本（外觀在首繪前決定） */
const script = (() => {
  const html = readFileSync(resolve(__dirname, "../index.html"), "utf8");
  return html.match(/<script>\s*(\(function \(\) \{[\s\S]*?\}\)\(\);)\s*<\/script>/)![1]!;
})();

function firstPaint(opts: { landing: boolean; dark: boolean; signedIn?: boolean; standalone?: boolean }) {
  const d = document.documentElement;
  for (const a of [...d.attributes]) if (a.name !== "lang") d.removeAttribute(a.name);
  if (opts.landing) d.dataset.landing = "root";
  localStorage.clear();
  if (opts.signedIn) localStorage.setItem("hearthroom.signedIn", "42");
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("dark") ? opts.dark : q.includes("standalone") ? !!opts.standalone : false }));
  // 這組只看外觀：用繁中瀏覽器，免得觸發首繪前的語言轉址（下一組測）
  if (!(navigator.languages ?? []).some((l) => l.startsWith("zh-TW"))) vi.stubGlobal("navigator", { ...navigator, userAgent: navigator.userAgent, languages: ["zh-TW"] });
  new Function(script)();
  return { mode: d.dataset.mode, ssrOff: d.hasAttribute("data-ssr-off") };
}

// 開機腳本每跑一次就在 document 掛一個點擊監聽；每個測試結束拿掉，免得前一次的監聽影響下一個測試
const added: Parameters<Document["addEventListener"]>[] = [];
const addListener = document.addEventListener.bind(document);
beforeEach(() => {
  vi.spyOn(document, "addEventListener").mockImplementation((...args: Parameters<Document["addEventListener"]>) => { added.push(args); addListener(...args); });
});
afterEach(() => {
  for (const [type, fn, opts] of added.splice(0)) document.removeEventListener(type, fn, opts);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("first paint of the landing page at /", () => {
  it("paints the landing page light even when the system is dark", () => {
    expect(firstPaint({ landing: true, dark: true })).toEqual({ mode: "light", ssrOff: false });
  });

  it("hides the server-written text and keeps the person's look when the board will show instead", () => {
    expect(firstPaint({ landing: true, dark: true, signedIn: true })).toEqual({ mode: "dark", ssrOff: true });
    expect(firstPaint({ landing: true, dark: true, standalone: true })).toEqual({ mode: "dark", ssrOff: true });
    sessionStorage.setItem("hearthroom.androidApp", "1");
    expect(firstPaint({ landing: true, dark: true })).toEqual({ mode: "dark", ssrOff: true });
    sessionStorage.clear();
  });

  it("still paints the landing page in other apps' built-in browsers, which get the landing page too", () => {
    vi.stubGlobal("navigator", { ...navigator, userAgent: "Mozilla/5.0 (Linux; Android 14; wv) AppleWebKit/537.36 Line/14.0" });
    expect(firstPaint({ landing: true, dark: true })).toEqual({ mode: "light", ssrOff: false });
  });

  it("leaves every other page to the person's own setting", () => {
    expect(firstPaint({ landing: false, dark: true })).toEqual({ mode: "dark", ssrOff: false });
  });
});

/** 首繪前的語言轉址：跟路由第一次導航同一條規則（lib/i18n.ts detectLocale），只是提早到畫面出來前 */
function redirectAt(opts: { languages: string[]; path?: string; search?: string; hash?: string; lang?: string; saved?: string; signedIn?: boolean }) {
  const d = document.documentElement;
  for (const a of [...d.attributes]) d.removeAttribute(a.name);
  d.dataset.landing = "root";
  d.lang = opts.lang ?? "zh-Hant";
  localStorage.clear();
  if (opts.saved) localStorage.setItem("hearthroom.locale", opts.saved);
  if (opts.signedIn) localStorage.setItem("hearthroom.signedIn", "42");
  const replace = vi.fn();
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("navigator", { ...navigator, languages: opts.languages });
  vi.stubGlobal("location", { pathname: opts.path ?? "/", search: opts.search ?? "", hash: opts.hash ?? "", replace });
  new Function(script)();
  return replace.mock.calls[0]?.[0] ?? null;
}

describe("language of the first paint at /", () => {
  it("sends a browser in another language to its own page before anything is painted", () => {
    expect(redirectAt({ languages: ["en-US", "en"] })).toBe("/en");
    expect(redirectAt({ languages: ["ja-JP"] })).toBe("/ja");
    expect(redirectAt({ languages: ["zh-CN"] })).toBe("/zh-Hans");
    expect(redirectAt({ languages: ["fr-FR", "ko-KR"] })).toBe("/ko");
  });

  it("keeps the invite code and anything after #", () => {
    expect(redirectAt({ languages: ["en-US"], search: "?ref=ABCD1234", hash: "#faq" })).toBe("/en?ref=ABCD1234#faq");
  });

  it("stays when the page is already in the right language", () => {
    expect(redirectAt({ languages: ["zh-TW"] })).toBeNull();
    expect(redirectAt({ languages: ["zh-HK"] })).toBeNull();
    expect(redirectAt({ languages: ["fr-FR"] })).toBeNull();
    // 邀請連結：伺服器照瀏覽器語言寫了簡中，不必再轉一次
    expect(redirectAt({ languages: ["zh-CN"], lang: "zh-Hans", search: "?ref=ABCD1234" })).toBeNull();
    expect(redirectAt({ languages: ["en-US"], path: "/en" , lang: "en" })).toBeNull();
  });

  it("follows the language picked in the site menu first", () => {
    expect(redirectAt({ languages: ["en-US"], saved: "zh-Hant" })).toBeNull();
    expect(redirectAt({ languages: ["zh-TW"], saved: "ja" })).toBe("/ja");
  });

  it("leaves the app and signed-in browsers to the board, which redirects as before", () => {
    expect(redirectAt({ languages: ["en-US"], signedIn: true })).toBeNull();
  });
});

/** 首屏排法：寬 ÷（高 − 頁首 60）< 1.5 且寬 > 760 時上下排（ui.md v10）；首繪前決定，視窗縮放時重算 */
function heroLayout(w: number, h: number) {
  const d = document.documentElement;
  for (const a of [...d.attributes]) d.removeAttribute(a.name);
  localStorage.clear();
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("innerWidth", w);
  vi.stubGlobal("innerHeight", h);
  new Function(script)();
  return d.dataset.hero ?? null;
}

describe("hero layout chosen before first paint", () => {
  it("stacks the hero on 4:3, 5:4, tablets and tall screens", () => {
    for (const [w, h] of [[1024, 768], [1280, 960], [1600, 1200], [1280, 1024], [768, 1024], [1024, 1366], [1200, 1600], [1080, 1920], [1280, 1000]])
      expect(heroLayout(w, h), `${w}x${h}`).toBe("stack");
  });

  it("keeps the two halves on wide screens and the phone layout on phones", () => {
    for (const [w, h] of [[1920, 1080], [1440, 900], [1366, 768], [1280, 800], [1440, 960], [1280, 900], [390, 844], [760, 1024]])
      // 1280×900：1280 ÷ 840 ≈ 1.52，照定義屬寬（ui.md 例子寫 1.42 是沒扣頁首）
      expect(heroLayout(w, h), `${w}x${h}`).toBeNull();
  });

  it("switches when the window is resized", () => {
    heroLayout(1920, 1080);
    vi.stubGlobal("innerWidth", 1024);
    vi.stubGlobal("innerHeight", 768);
    window.dispatchEvent(new Event("resize"));
    expect(document.documentElement.dataset.hero).toBe("stack");
    vi.stubGlobal("innerWidth", 1920);
    vi.stubGlobal("innerHeight", 1080);
    window.dispatchEvent(new Event("resize"));
    expect(document.documentElement.dataset.hero).toBeUndefined();
  });
});

describe("signed-in marker on the board HTML", () => {
  it("lets the page know this visit carried a sign-in, even when the server sent the plain shell", async () => {
    const { inlineSession, resetInlineBoardForTest } = await import("../src/lib/board-inline");
    resetInlineBoardForTest();
    document.documentElement.removeAttribute("data-session");
    expect(inlineSession()).toBe(false);
    document.documentElement.dataset.session = "1";
    expect(inlineSession()).toBe(true);
    document.documentElement.removeAttribute("data-session");
  });
});

/** 程式載完前點了伺服器畫的首屏按鈕：開機腳本在這個分頁記一筆，程式一啟動就補送成 landing 事件（lib/landing-early.ts） */
describe("taps on the server-drawn hero before the app loads", () => {
  const tapOn = (selector: string) => {
    document.body.innerHTML = `<div id="ssr-landing"><a class="hero__start" href="/discover"><span>立即啟程</span></a>`
      + `<a class="hero__make" href="https://example.test/cli" target="_blank">CLI</a><div class="hero__mline"><a href="https://example.test/cli">CLI</a></div>`
      + `<a class="other" href="/about">about</a></div>`;
    const stop = (e: Event) => e.preventDefault();
    document.addEventListener("click", stop);
    (document.querySelector(selector) as HTMLElement).click();
    document.removeEventListener("click", stop);
    document.body.innerHTML = "";
    const marked = sessionStorage.getItem("hearthroom.landing.early");
    sessionStorage.clear();
    return marked;
  };

  it("remembers which hero button a guest pressed", () => {
    firstPaint({ landing: true, dark: false });
    expect(tapOn(".hero__start span")).toBe("start");
    expect(tapOn(".hero__make")).toBe("make");
    expect(tapOn(".hero__mline a")).toBe("make");
    expect(tapOn(".other")).toBeNull();
  });

  it("records nothing where the server-drawn landing page is not shown", () => {
    firstPaint({ landing: true, dark: false, signedIn: true });
    document.body.innerHTML = "";
    expect(tapOn(".hero__start")).toBeNull();
  });
});
