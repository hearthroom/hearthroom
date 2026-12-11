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

afterEach(() => vi.unstubAllGlobals());

describe("first paint of the landing page at /", () => {
  it("paints the landing page light even when the system is dark", () => {
    expect(firstPaint({ landing: true, dark: true })).toEqual({ mode: "light", ssrOff: false });
  });

  it("hides the server-written text and keeps the person's look when the board will show instead", () => {
    expect(firstPaint({ landing: true, dark: true, signedIn: true })).toEqual({ mode: "dark", ssrOff: true });
    expect(firstPaint({ landing: true, dark: true, standalone: true })).toEqual({ mode: "dark", ssrOff: true });
  });

  it("leaves every other page to the person's own setting", () => {
    expect(firstPaint({ landing: false, dark: true })).toEqual({ mode: "dark", ssrOff: false });
  });
});
