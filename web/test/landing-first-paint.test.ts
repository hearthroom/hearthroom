import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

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
  new Function(script)();
  return { mode: d.dataset.mode, ssrOff: d.hasAttribute("data-ssr-off") };
}

afterEach(() => { vi.unstubAllGlobals(); sessionStorage.clear(); });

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
