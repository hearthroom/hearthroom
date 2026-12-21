import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import mine from "../src/pages/MyCardsPage.vue?raw";
import season from "../src/components/CreatorSeason.vue?raw";

const palette = ["tokens", "themes", "skins"].map(file => readFileSync(`src/styles/${file}.css`, "utf8")).join("\n");

// Both quota meters show used slots with a solid fill and free slots with a thin outline.
it.each([
  ["My Cards", mine, "quota__pips", "quota__pip", "quota__pip--on"],
  ["Creator Season", season, "creator__pips", "", "on"],
])("%s keeps free slots visible on dark surfaces", (_, source, group, pip, used) => {
  const style = document.createElement("style");
  style.textContent = [palette, source.split("<style scoped>")[1].split("</style>")[0]].join("\n");
  const root = document.documentElement;
  const original = ["data-mode", "data-theme", "data-skin"].map(key => [key, root.getAttribute(key)] as const);
  const meter = document.createElement("span");
  meter.className = group;
  const empty = document.createElement("i"), filled = document.createElement("i");
  empty.className = pip;
  filled.className = pip + " " + used;
  meter.append(empty, filled);
  try {
    for (const [mode, theme, skin] of [["light", "", ""], ["dark", "", ""], ["dark", "sepia", ""],
      ["light", "", "red"], ["light", "", "night"], ["light", "", "warm"]]) {
      root.dataset.mode = mode;
      root.dataset.theme = theme;
      root.dataset.skin = skin;
      document.head.append(style);
      document.body.append(meter);
      const target = mode === "dark" || skin ? "--text-3" : "--line-strong";
      const color = getComputedStyle(root).getPropertyValue(target).trim();
      expect(color).not.toBe("");
      expect(getComputedStyle(empty).boxShadow, [mode, theme, skin].join(" ")).toContain(color);
      expect(getComputedStyle(filled).boxShadow).toBe("none");
      meter.remove();
      style.remove();
    }
  } finally {
    style.remove();
    meter.remove();
    for (const [key, value] of original) {
      if (value === null) root.removeAttribute(key);
      else root.setAttribute(key, value);
    }
  }
});
