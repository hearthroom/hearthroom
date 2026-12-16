/**
 * 介紹裡的圖延遲載入，但 Markdown 不帶寬高：載好之前每張高 0，九張全擠在首屏附近、
 * 全部落進瀏覽器的延遲載入範圍，一進頁就一起下載（100257 實測 944 KB，九張全下）。
 * 所以載好之前先佔一塊位置（data-pending），載好就換回原本的大小。
 *
 * 組件頁與源頁的 README（docs 變體）多了：載不到的圖換成可重試的失敗框、程式碼複製與自動換行、
 * 點開放大（任務 2026-12-17-component-readme-rendering ui.md §4.3、§4.7）。
 */
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { createI18n } from "vue-i18n";
import ReadmeView from "../src/components/ReadmeView.vue";
import zhHant from "../src/locales/zh-Hant.json";

let app: App | null = null;
let el: HTMLElement | null = null;
// happy-dom 的 <img> 一律 complete=true；瀏覽器裡還沒開始載的延遲載入圖是 false。照瀏覽器的樣子設，個別用例再改
let complete = false;
const completeDescriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "complete");
Object.defineProperty(HTMLImageElement.prototype, "complete", { get: () => complete, configurable: true });
afterAll(() => { if (completeDescriptor) Object.defineProperty(HTMLImageElement.prototype, "complete", completeDescriptor); });
afterEach(() => { app?.unmount(); el?.remove(); app = null; el = null; complete = false; vi.restoreAllMocks(); });

async function mount(props: Record<string, unknown>) {
  el = document.createElement("div"); document.body.appendChild(el);
  app = createApp(ReadmeView, props).use(createI18n({ legacy: false, locale: "zh-Hant", messages: { "zh-Hant": zhHant } }));
  app.mount(el); await nextTick();
  return el;
}

it("圖載好之前佔位，載好或載失敗就拿掉佔位", async () => {
  const root = await mount({ source: "![a](https://cdn.test/a.webp)\n\n![b](https://cdn.test/b.webp)" });
  const [a, b] = [...root.querySelectorAll("img")];
  expect(a!.hasAttribute("data-pending")).toBe(true);
  expect(b!.hasAttribute("data-pending")).toBe(true);
  a!.dispatchEvent(new Event("load"));
  b!.dispatchEvent(new Event("error"));
  expect(a!.hasAttribute("data-pending")).toBe(false);
  expect(b!.hasAttribute("data-pending")).toBe(false);
});

describe("docs 變體", () => {
  it("載不到的圖換成失敗框（替代文字＋重新載入）；重新載入換一個網址再試", async () => {
    const root = await mount({ variant: "docs", source: "![流程圖](https://cdn.test/flow.png)\n\n![](https://cdn.test/x.png)" });
    const [first, second] = [...root.querySelectorAll("img")];
    first!.dispatchEvent(new Event("error"));
    second!.dispatchEvent(new Event("error"));
    const boxes = [...root.querySelectorAll(".readme__fail")];
    expect(boxes.map((box) => box.querySelector(".readme__fail-text")!.textContent)).toEqual(["流程圖", "圖片無法載入"]);
    expect(root.querySelector(".readme__zoom img")).toBeNull();

    (boxes[0]!.querySelector(".readme__retry") as HTMLButtonElement).click();
    const again = root.querySelector<HTMLImageElement>(".readme__zoom img")!;
    expect(again.hasAttribute("data-pending")).toBe(true);
    expect(new URL(again.src).searchParams.get("r")).toMatch(/^\d+$/);
    expect(root.querySelectorAll(".readme__fail")).toHaveLength(1);
  });

  it("處理器接上之前就失敗的圖（例如離線、快取裡的失敗）掛載後也換成失敗框", async () => {
    complete = true;
    vi.spyOn(HTMLImageElement.prototype, "decode").mockRejectedValue(new Error("broken"));
    const root = await mount({ variant: "docs", source: "![離線](https://cdn.test/offline.png)" });
    await vi.waitFor(() => expect(root.querySelector(".readme__fail-text")?.textContent).toBe("離線"));
  });

  it("連結裡的圖載不到時不放重新載入按鈕（連結裡不能再有按鈕）", async () => {
    const root = await mount({ variant: "docs", source: "[![badge](https://cdn.test/b.svg)](https://example.com)" });
    root.querySelector("img")!.dispatchEvent(new Event("error"));
    expect(root.querySelector("a .readme__fail")).not.toBeNull();
    expect(root.querySelector("a button")).toBeNull();
  });

  it("複製的是程式碼純文字，按下後短暫顯示已複製；剪貼簿被拒絕就退舊方法，都不行顯示無法複製", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const root = await mount({ variant: "docs", source: "```js\nconst a = 1; // 註解\n```" });
    const button = root.querySelector<HTMLButtonElement>(".code__copy")!;
    button.click();
    await vi.waitFor(() => expect(button.dataset.state).toBe("done"));
    expect(writeText).toHaveBeenCalledWith("const a = 1; // 註解");
    expect(document.body.querySelector("[role=status]")?.textContent).toBe("已複製");

    writeText.mockRejectedValue(new Error("denied"));
    Object.defineProperty(document, "execCommand", { value: () => false, configurable: true });
    button.click();
    await vi.waitFor(() => expect(button.dataset.state).toBe("fail"));
  });

  it("自動換行每個區塊各自切換", async () => {
    const root = await mount({ variant: "docs", source: "```sh\na\n```\n\n```sh\nb\n```" });
    const [one, two] = [...root.querySelectorAll<HTMLButtonElement>(".code__wrap")];
    one!.click();
    expect(one!.getAttribute("aria-pressed")).toBe("true");
    expect(one!.closest(".code")!.hasAttribute("data-wrap")).toBe(true);
    expect(two!.closest(".code")!.hasAttribute("data-wrap")).toBe(false);
  });

  it("可以放大的圖點開檢視層，Esc 關掉、焦點回到原圖", async () => {
    const root = await mount({ variant: "docs", source: "![大圖](https://cdn.test/big.png)" });
    const img = root.querySelector("img")!;
    Object.defineProperty(img, "naturalWidth", { value: 2400 });
    Object.defineProperty(img, "naturalHeight", { value: 1200 });
    img.dispatchEvent(new Event("load"));
    const button = root.querySelector<HTMLButtonElement>(".readme__zoom")!;
    expect(button.dataset.zoomable).toBe("yes");
    expect(button.getAttribute("aria-label")).toBe("放大圖片：大圖");
    button.click();
    await nextTick(); await nextTick();
    const dialog = document.body.querySelector(".viewer")!;
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(document.activeElement).toBe(dialog.querySelector(".viewer__close"));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await nextTick(); await nextTick();
    expect(document.body.querySelector(".viewer")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("images: false 不畫圖", async () => {
    const root = await mount({ variant: "docs", source: "![a](https://cdn.test/a.png)\n\n字", images: false });
    expect(root.querySelector("img, .readme__zoom")).toBeNull();
  });
});
