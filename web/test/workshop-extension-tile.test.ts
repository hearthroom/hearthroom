/** 工坊列表的一格：名稱下方的簡介。作者寫的字照純文字顯示；沒寫就整行不出現，不放佔位字。 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { createApp, h, type App } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import ExtensionTile from "../src/components/workshop/ExtensionTile.vue";
import { i18n } from "../src/lib/i18n";
import type { ExtensionSummary } from "../src/lib/workshop";

const EXT: ExtensionSummary = {
  id: "w1", cardId: "abc", name: "雪夜篇", summary: "", coverUrl: "", author: { handle: null, name: "霧港" }, joinCount: 12,
  version: 2, updatedAt: 1763000000000, kinds: ["lore"], kind: "lorebook", loreCount: 12, rating: "G", adult: false,
};
let app: App | null = null;
let el: HTMLElement;
function mount(ext: Partial<ExtensionSummary>, props: { canHide?: boolean } = {}) {
  el = document.createElement("div"); document.body.appendChild(el);
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:pathMatch(.*)*", component: { template: "<div />" } }] });
  app = createApp({ render: () => h(ExtensionTile, { ext: { ...EXT, ...ext }, joined: false, ...props }) }).use(router).use(i18n);
  app.mount(el);
  return el;
}
beforeEach(() => { i18n.global.locale.value = "zh-Hant"; });
afterEach(() => { app?.unmount(); app = null; el.remove(); });

it("shows the summary right under the name, before the author line", () => {
  const root = mount({ summary: "\n  冬季限定的新篇章，\n燈塔與失蹤的船。  \n" });
  const summary = root.querySelector(".ext-tile__summary");
  expect(summary?.textContent).toBe("冬季限定的新篇章，\n燈塔與失蹤的船。");
  expect(summary?.previousElementSibling?.classList.contains("ext-tile__name")).toBe(true);
  expect(summary?.nextElementSibling?.classList.contains("ext-tile__meta")).toBe(true);
});

it("shows markup in the summary as plain text", () => {
  const text = '<b>粗體</b><img src="x" onerror="alert(1)"> **星號**';
  const summary = mount({ summary: text }).querySelector(".ext-tile__summary");
  expect(summary?.textContent).toBe(text);
  expect(summary?.children.length).toBe(0);
});

it.each(["", "  \n　", undefined])("leaves the line out when nothing was written (%j)", (summary) => {
  const root = mount({ summary: summary as string });
  expect(root.querySelector(".ext-tile__summary")).toBeNull();
  expect(root.querySelector(".ext-tile__name")?.nextElementSibling?.classList.contains("ext-tile__meta")).toBe(true);
});

it("keeps the summary and the unhide action on a tile its card author hid", () => {
  const root = mount({ summary: "測試用道具。", ownerState: "hidden" }, { canHide: true });
  expect(root.querySelector(".ext-tile--hidden .ext-tile__summary")?.textContent).toBe("測試用道具。");
  expect(root.querySelector("[data-ext-unhide]")).not.toBeNull();
});
