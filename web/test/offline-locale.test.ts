import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";

const script = readFileSync("public/offline.html", "utf8").match(/<script>([\s\S]*?)<\/script>/)![1];

function offline(pathname: string, saved: string | null | undefined, language: string) {
  const document = { documentElement: { lang: "" }, getElementById: () => ({}) };
  runInNewContext(script, {
    document, location: { pathname }, navigator: { language },
    localStorage: saved === undefined ? undefined : { getItem: (key: string) => key === "hearthroom.locale" ? saved : null },
  });
  return document.documentElement.lang;
}

it("離線頁先看網址，再用記住的語言，無有效偏好才看瀏覽器", () => {
  expect(offline("/download", "zh-Hans", "zh-TW")).toBe("zh-Hans");
  expect(offline("/guide", "zh-Hant", "zh-CN")).toBe("zh-Hant");
  expect(offline("/ja/download", "zh-Hans", "zh-TW")).toBe("ja");
  expect(offline("/guide", "constructor", "zh-TW")).toBe("zh-Hant");
  expect(offline("/guide", undefined, "ko-KR")).toBe("ko");
  expect(offline("/guide", null, "zh-CN")).toBe("zh-Hans");
});
