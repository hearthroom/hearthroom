import { expect, it } from "vitest";
import { createApp, nextTick } from "vue";
import { i18n } from "../src/lib/i18n";
import ReviewCardInfo from "../src/components/ReviewCardInfo.vue";

it("reads the same nine sections without mounting submission actions or running sealed HTML", async () => {
  const el = document.createElement("div");
  const app = createApp(ReviewCardInfo, {
    info: {
      document: { roleName: "Fixture", roleDetailDesc: "sealed persona", roleTag: "[]", talkExample: "" },
      greetings: { welcome: "sealed opening", alternates: [], prologue: [] },
      authorAsset: { rules: [], openingPage: "<script>alert(1)</script>", pageMode: "page" },
      worldbook: { name: "sealed lore", entries: [] },
      costProfile: { personaChars: 15 },
    },
  }).use(i18n);
  app.mount(el);
  try {
    const tabs = el.querySelectorAll<HTMLButtonElement>("nav button");
    expect(tabs).toHaveLength(9);
    for (const [index, text] of [[2,"sealed persona"],[4,"sealed opening"],[5,"sealed lore"]] as const) {
      tabs[index].click();
      await nextTick();
      expect(el.querySelector("section:not([style*='display: none'])")?.textContent).toContain(text);
    }
    expect(el.querySelector("iframe,script,form,textarea,section button")).toBeNull();
    expect(el.textContent).toContain("<script>alert(1)</script>");
  } finally { app.unmount(); }
});
