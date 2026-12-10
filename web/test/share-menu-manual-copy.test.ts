// 分享選單拿不到剪貼簿時，改跳視窗讓人自己複製連結：這也是產生了一條分享連結，新手七日「分享一張卡」要算到（2026-11-23）。
import { afterEach, expect, it, vi } from "vitest";
import { createApp, nextTick } from "vue";
import { i18n } from "../src/lib/i18n";

const noted = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../src/lib/share-ref", () => ({ noteShareLinkCreated: noted }));
vi.mock("../src/lib/track", () => ({ track: vi.fn() }));
const dialog = vi.hoisted(() => vi.fn(async () => true));
vi.mock("../src/lib/confirm", () => ({ confirmDialog: dialog }));
import ShareMenu from "../src/components/ShareMenu.vue";

let app: ReturnType<typeof createApp> | undefined;
afterEach(() => { app?.unmount(); vi.unstubAllGlobals(); noted.mockClear(); dialog.mockClear(); });

it("剪貼簿寫不進去、改成手動複製：照樣記下產生了分享連結", async () => {
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: () => Promise.reject(new Error("denied")) } });
  app = createApp(ShareMenu, { url: "https://sukisuki.ai/cards/12", title: "卡", subject: "role-1" }).use(i18n);
  const root = document.createElement("div");
  document.body.appendChild(root);
  app.mount(root);
  root.querySelector<HTMLButtonElement>(".sh__btn")!.click();
  await nextTick();
  const copy = [...root.querySelectorAll<HTMLButtonElement>("button.sh__item")].find((b) => b.textContent?.includes(i18n.global.t("share.copyLink")));
  copy!.click();
  await vi.waitFor(() => expect(dialog).toHaveBeenCalled());
  expect(noted).toHaveBeenCalledWith("role-1");
});

it("copies the short card URL and keeps the full URL on preview-bearing targets", async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  const long = "https://sukisuki.ai/zh-Hans/cards/123?ref=ABCD1234";
  const short = "https://one.test/AbCd1234";
  const prepareCopyUrl = vi.fn(async () => short);
  app = createApp(ShareMenu, { url: long, prepareCopyUrl, shortCopyKey: "card:123", title: "Fixture", subject: "role-1" }).use(i18n);
  const root = document.createElement("div");
  document.body.appendChild(root);
  app.mount(root);
  root.querySelector<HTMLButtonElement>(".sh__btn")!.click();
  await nextTick();
  expect(root.querySelector<HTMLAnchorElement>('a[href^="https://t.me"]')?.href).toContain(encodeURIComponent(long));
  const copy = [...root.querySelectorAll<HTMLButtonElement>("button.sh__item")].find(b => b.textContent?.includes(i18n.global.t("share.copyLink")));
  await vi.waitFor(() => expect(copy?.disabled).toBe(false));
  copy!.click();
  await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(short));
  expect(prepareCopyUrl).toHaveBeenCalledTimes(1);
  root.remove();
});

it("offers retry and never copies the long address when short link preparation fails", async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  const prepareCopyUrl = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce("https://one.test/AbCd1234");
  app = createApp(ShareMenu, {
    url: "https://sukisuki.ai/zh-Hans/cards/123", prepareCopyUrl, shortCopyKey: "card:123", title: "Fixture",
  }).use(i18n);
  const root = document.createElement("div");
  document.body.appendChild(root);
  app.mount(root);
  root.querySelector<HTMLButtonElement>(".sh__btn")!.click();
  await nextTick();
  const copy = root.querySelector<HTMLButtonElement>("button.sh__item")!;
  await vi.waitFor(() => expect(root.querySelector("[data-short-link-retry]")).not.toBeNull());
  expect(copy.disabled).toBe(true);
  copy.click();
  expect(writeText).not.toHaveBeenCalled();
  root.querySelector<HTMLButtonElement>("[data-short-link-retry] button")!.click();
  await vi.waitFor(() => expect(copy.disabled).toBe(false));
  expect(writeText).not.toHaveBeenCalled();
  copy.click();
  await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("https://one.test/AbCd1234"));
  root.remove();
});
