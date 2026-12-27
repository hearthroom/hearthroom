/** 裝置權限（任務 2026-12-22-sandbox-microphone）：宣告跟作者資產一起讀寫，開關在傳統聊天頁停用但不清掉宣告。 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createApp, h, nextTick, ref, type App } from "vue";
import DevicePermissions from "../src/components/editor/DevicePermissions.vue";
import { applyLocale, i18n } from "../src/lib/i18n";
import { emptyRuleSet, ruleSetFromAuthorAsset, ruleSetFromImport, ruleSetToAuthorAsset, usesMicrophone, withMicrophone } from "../src/lib/regex-rules";
import { permissionsText } from "../src/lib/review-diff-labels";

beforeAll(async () => { await applyLocale("zh-Hant"); });

describe("declaration", () => {
  it("round-trips the stored list and keeps names this page does not know", () => {
    const set = ruleSetFromAuthorAsset({ rules: [], permissions: ["future", "microphone"] });
    expect(usesMicrophone(set)).toBe(true);
    expect(ruleSetToAuthorAsset(set, 1).permissions).toEqual(["future", "microphone"]);
    expect(withMicrophone(set, false)).toEqual(["future"]);
    expect(withMicrophone({ permissions: ["future"] }, true)).toEqual(["future", "microphone"]);
  });

  it("does not send the field before the stored value is known, and sends an empty list to clear it", () => {
    expect(ruleSetToAuthorAsset(emptyRuleSet(), 1)).not.toHaveProperty("permissions");
    expect(ruleSetToAuthorAsset(ruleSetFromAuthorAsset({ rules: [] }), 1)).not.toHaveProperty("permissions");
    expect(ruleSetToAuthorAsset({ ...emptyRuleSet(), permissions: withMicrophone({ permissions: ["microphone"] }, false) }, 1).permissions).toEqual([]);
  });

  it("never turns the microphone on from an imported rule file", () => {
    const imported = ruleSetFromImport({ rules: [{ find: "x", replace: "y" }], permissions: ["microphone"] })!;
    expect(imported.set).not.toHaveProperty("permissions");
  });

  it("shows the change in words, and an unknown name as it is", () => {
    const t = (key: string) => i18n.global.t(key);
    expect([permissionsText("", t), permissionsText("microphone", t), permissionsText("microphone, future", t)]).toEqual(["未開啟", "麥克風", "麥克風, future"]);
  });
});

describe("editor switch", () => {
  let app: App | null = null;
  afterEach(() => { app?.unmount(); app = null; document.body.innerHTML = ""; });

  it("switches on the sandbox page; on the classic page it is off and disabled without losing the choice", async () => {
    const on = ref(false), classic = ref(false);
    const root = document.body.appendChild(document.createElement("div"));
    app = createApp(() => h(DevicePermissions, { modelValue: on.value, classic: classic.value, "onUpdate:modelValue": (v: boolean) => { on.value = v; } })).use(i18n);
    app.mount(root);
    const button = root.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(button.getAttribute("aria-checked")).toBe("false");
    button.click(); await nextTick();
    expect([on.value, button.getAttribute("aria-checked"), root.querySelector(".chip")!.textContent]).toEqual([true, "true", "已開啟"]);
    classic.value = true; await nextTick();
    expect([on.value, button.disabled, button.getAttribute("aria-checked"), root.querySelector(".chip")!.textContent]).toEqual([true, true, "false", "未開啟"]);
    expect(root.textContent).toContain("請先到「顯示」切換");
    classic.value = false; await nextTick();
    expect(button.getAttribute("aria-checked")).toBe("true");
  });
});
