import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp, h, nextTick, ref, type App } from "vue";
import { i18n, loadLocale } from "../src/lib/i18n";
import WorldbookEntriesDialog from "../src/components/editor/WorldbookEntriesDialog.vue";
import type { WorldbookEntryDraft } from "../src/lib/role-draft";

// 關鍵詞欄是作者一個字一個字打出來的：分隔符要能留在詞尾，輸入法組字中途也不能被改寫。
let app: App;
let entries: ReturnType<typeof ref<WorldbookEntryDraft[]>>;

const draft = (name: string, keywords: string[], secondaryKeywords: string[] = []): WorldbookEntryDraft =>
  ({ name, content: "…", keywords, secondaryKeywords, isEnabled: true, isConstant: false });

beforeEach(async () => {
  await loadLocale("zh-Hans");
  i18n.global.locale.value = "zh-Hans";
  entries = ref<WorldbookEntryDraft[]>([draft("雨城", [], []), draft("码头", ["老码头"], ["渔船"])]);
  app = createApp({
    render: () => h(WorldbookEntriesDialog, {
      modelValue: entries.value!, language: "zh-Hans",
      "onUpdate:modelValue": (v: WorldbookEntryDraft[]) => { entries.value = v; },
    }),
  });
  const root = document.createElement("div");
  document.body.append(root);
  app.use(i18n).mount(root);
  await nextTick();
});
afterEach(() => { app?.unmount(); document.body.innerHTML = ""; });

const field = (id: string) => document.querySelector<HTMLInputElement>(`#${id}`)!;
async function type(input: HTMLInputElement, value: string, composing = false) {
  input.value = value;
  input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: composing }));
  await nextTick();
}

describe.each([
  ["wbd-kw", "keywords"],
  ["wbd-sk", "secondaryKeywords"],
] as const)("%s", (id, key) => {
  it("keeps a trailing delimiter while typing and tidies it on blur", async () => {
    const input = field(id);
    await type(input, "雨城、");
    expect(input.value).toBe("雨城、");
    expect(entries.value![0][key]).toEqual(["雨城"]);

    await type(input, "雨城、老码头,");
    expect(input.value).toBe("雨城、老码头,");
    expect(entries.value![0][key]).toEqual(["雨城", "老码头"]);

    input.dispatchEvent(new FocusEvent("blur"));
    await nextTick();
    expect(input.value).toBe("雨城、老码头");
  });

  it("leaves the field alone while the input method is composing", async () => {
    const input = field(id);
    await type(input, "雨城、");
    input.dispatchEvent(new CompositionEvent("compositionstart"));
    await type(input, "雨城，lao", true);
    expect(input.value).toBe("雨城，lao");
    expect(entries.value![0][key]).toEqual(["雨城"]);

    input.value = "雨城，老";
    input.dispatchEvent(new CompositionEvent("compositionend", { data: "老" }));
    await nextTick();
    expect(input.value).toBe("雨城，老");
    expect(entries.value![0][key]).toEqual(["雨城", "老"]);
  });

  it("shows the other entry's words after switching entries", async () => {
    const input = field(id);
    await type(input, "雨城、");
    document.querySelectorAll<HTMLButtonElement>(".wbd__row-name")[1].click();
    await nextTick();
    expect(field(id).value).toBe(key === "keywords" ? "老码头" : "渔船");
  });
});
