/**
 * 每一句翻譯都要能被 vue-i18n 編譯：`@`、`|`、`{` 在 vue-i18n 裡有語法意義，寫錯時那一句在畫面上
 * 會讓整個元件停止更新（組件頁「AI 助手」分頁按了不換，就是提示裡的 `{id}@{version}`）。字面的 @ 寫成 {'@'}。
 */
import { baseCompile } from "@intlify/message-compiler";
import { describe, expect, it } from "vitest";

const files = import.meta.glob("../src/locales/**/*.json", { eager: true, import: "default" }) as Record<string, Record<string, string>>;

describe("translations", () => {
  it("all compile", () => {
    const broken: string[] = [];
    for (const [file, messages] of Object.entries(files)) {
      for (const [key, text] of Object.entries(messages)) {
        if (typeof text !== "string") continue;
        baseCompile(text, { onError: (e) => broken.push(`${file.replace("../src/locales/", "")} ${key}: ${e.message}`) });
      }
    }
    expect(Object.keys(files).length).toBeGreaterThanOrEqual(5);
    expect(broken).toEqual([]);
  });
});
