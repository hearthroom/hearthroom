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

it("lists the device permissions the sealed card declares, and nothing for a card that declares none", () => {
  const show = (permissions?: string[]) => {
    const el = document.createElement("div");
    const app = createApp(ReviewCardInfo, { info: {
      document: { roleName: "Fixture", roleTag: "[]", talkExample: "" }, greetings: { welcome: "", alternates: [], prologue: [] },
      authorAsset: { rules: [], pageMode: "sandbox", permissions }, worldbook: null, costProfile: {},
    } }).use(i18n);
    app.mount(el);
    const at = el.querySelector("[data-permissions]");
    try { return at && [at.querySelector("input")!.value, at.querySelector("p")?.textContent]; } finally { app.unmount(); }
  };
  // A reviewer who hears nothing in the test play must know the card is not at fault.
  expect(show(["microphone"])).toEqual([i18n.global.t("editor.permissions.microphone"), i18n.global.t("play.microphone.review")]);
  expect(show([])).toBeNull();
  expect(show()).toBeNull();
});

it("shows the introduction, link targets and translated display fields without running markup", () => {
  const el = document.createElement("div");
  const app = createApp(ReviewCardInfo, { info: {
    document: { roleName: "Fixture", roleTag: "[]", talkExample: "", roleReadme: "**Sun** [map](https://map.test)", roleReadmeJa: "## 月", roleWelcomeEn: "Good morning" },
    greetings: { welcome: "", alternates: [], prologue: [] }, authorAsset: { rules: [] }, worldbook: null, costProfile: {},
  } }).use(i18n);
  app.mount(el);
  try {
    expect(el.querySelector(".readme strong")?.textContent).toBe("Sun");
    expect(el.textContent).toContain("https://map.test");
    expect(el.textContent).toContain("日本語");
    expect(el.textContent).toContain("Good morning");
  } finally { app.unmount(); }
});
