/**
 * 介紹頁固定晴空淺色（ui.md v8 §2）：在頁上的期間頁首、頁尾、整頁都是淺色，不管使用者選了深色或聖誕主題；
 * 離開就回到使用者自己的外觀，選擇本身不被改掉。
 */
import { beforeEach, expect, it, vi } from "vitest";

const root = document.documentElement;
beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  delete root.dataset.skin; delete root.dataset.theme; delete root.dataset.mode;
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("dark"), media: query, addEventListener: () => {}, removeEventListener: () => {} }));
});

it("keeps the page light while it is open and restores the visitor's own mode after", async () => {
  const a = await import("../src/lib/appearance");
  const ap = a.useAppearance();
  ap.init();
  expect(root.dataset.mode).toBe("dark");
  a.holdLightPage(true);
  expect(root.dataset.mode).toBe("light");
  ap.setMode("dark");
  expect(root.dataset.mode).toBe("light");
  a.holdLightPage(false);
  expect(root.dataset.mode).toBe("dark");
  expect(localStorage.getItem("hearthroom.mode")).toBe("dark");
});

it("sets a Christmas skin aside while the page is open", async () => {
  const a = await import("../src/lib/appearance");
  a.setOwned(["theme_xmas_night"]);
  const ap = a.useAppearance();
  ap.setSkin("night");
  expect(root.dataset.skin).toBe("night");
  a.holdLightPage(true);
  expect(root.dataset.skin).toBeUndefined();
  expect(root.dataset.mode).toBe("light");
  a.holdLightPage(false);
  expect(root.dataset.skin).toBe("night");
  expect(root.dataset.mode).toBe("dark");
});
