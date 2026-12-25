// 確認框的預設焦點：一般確認在確認鍵；危險操作與 focusCancel 在取消鍵
// （簽到斷簽時的「直接簽到」會讓連續天數退回，ui.md §3.6 要求預設停在「回去補簽」）。
import { afterEach, describe, expect, it } from "vitest";
import { createApp, nextTick } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import ConfirmDialog from "../src/components/ConfirmDialog.vue";
import { confirmChoice, confirmDialog, settleConfirm } from "../src/lib/confirm";
import { i18n } from "../src/lib/i18n";

async function mountDialog() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const app = createApp(ConfirmDialog);
  app.use(i18n);
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:locale(en)?", component: { render: () => null } }] });
  app.use(router);
  await router.push("/en");
  app.mount(host);
  return () => { app.unmount(); host.remove(); };
}

describe("確認框的預設焦點", () => {
  let unmount: (() => void) | null = null;
  afterEach(() => { settleConfirm(false); unmount?.(); unmount = null; });

  it("一般確認：焦點在確認鍵", async () => {
    unmount = await mountDialog();
    void confirmDialog({ message: "m", confirmText: "ok", cancelText: "back" });
    await nextTick(); await nextTick();
    expect((document.activeElement as HTMLElement | null)?.hasAttribute("data-confirm")).toBe(true);
  });

  it("清單上的連結另開分頁、念得出是哪一項；plain 的單顆按鈕不用主色", async () => {
    unmount = await mountDialog();
    void confirmDialog({ message: "m", confirmText: "close", single: true, plain: true, items: [{ name: "Night shift", link: { to: "/mine/workshops/w1/edit", text: "Update" } }] });
    await nextTick(); await nextTick();
    const link = document.querySelector<HTMLAnchorElement>(".dlg__items a");
    expect([link?.getAttribute("href"), link?.target, link?.getAttribute("aria-label")]).toEqual(["/en/mine/workshops/w1/edit", "_blank", "Update Night shift"]);
    expect(document.querySelector("[data-confirm]")?.classList.contains("btn--primary")).toBe(false);
  });

  it("focusCancel：焦點在取消鍵，確認鍵仍是一般樣式", async () => {
    unmount = await mountDialog();
    void confirmDialog({ message: "m", confirmText: "ok", cancelText: "back", focusCancel: true });
    await nextTick(); await nextTick();
    const active = document.activeElement as HTMLElement | null;
    expect(active?.hasAttribute("data-cancel")).toBe(true);
    expect(document.querySelector("[data-confirm]")?.classList.contains("btn--danger-solid")).toBe(false);
  });
});

// 低權重的危險確認（dangerAppearance: "subdued"，編輯頁的歸零與清空用）：確認鍵不是實心紅、
// 框掛自己的修飾 class（手機改成取消在上），焦點仍在取消。沒帶這個選項的危險確認照舊。
describe("低權重的危險確認", () => {
  let unmount: (() => void) | null = null;
  afterEach(() => { settleConfirm(false); unmount?.(); unmount = null; });

  it("subdued：確認鍵不是實心紅，框有修飾 class，焦點在取消", async () => {
    unmount = await mountDialog();
    void confirmDialog({ message: "m", confirmText: "ok", cancelText: "back", danger: true, dangerAppearance: "subdued", focusCancel: true });
    await nextTick(); await nextTick();
    const confirmBtn = document.querySelector("[data-confirm]")!;
    expect(confirmBtn.classList.contains("btn--danger-solid")).toBe(false);
    expect(confirmBtn.classList.contains("dlg__subdued")).toBe(true);
    expect(document.querySelector(".dlg")!.classList.contains("dlg--danger-subdued")).toBe(true);
    expect((document.activeElement as HTMLElement | null)?.hasAttribute("data-cancel")).toBe(true);
  });

  it("沒帶選項的危險確認照舊是實心紅；非危險確認忽略這個選項", async () => {
    unmount = await mountDialog();
    void confirmDialog({ message: "m", confirmText: "ok", cancelText: "back", danger: true });
    await nextTick(); await nextTick();
    expect(document.querySelector("[data-confirm]")!.classList.contains("btn--danger-solid")).toBe(true);
    expect(document.querySelector(".dlg")!.classList.contains("dlg--danger-subdued")).toBe(false);
    settleConfirm(false);
    void confirmDialog({ message: "m", confirmText: "ok", cancelText: "back", dangerAppearance: "subdued" });
    await nextTick(); await nextTick();
    expect(document.querySelector("[data-confirm]")!.classList.contains("btn--primary")).toBe(true);
    expect(document.querySelector(".dlg")!.classList.contains("dlg--danger-subdued")).toBe(false);
  });
});

describe("直排多選確認（confirmChoice）", () => {
  let unmount: (() => void) | null = null;
  afterEach(() => { settleConfirm(false); unmount?.(); unmount = null; });

  it("焦點落在安全主按鈕、絕不落在 subdued 破壞動作，點選回傳對應選項、取消回 null", async () => {
    unmount = await mountDialog();
    const p1 = confirmChoice<"new" | "replace">({
      title: "要怎麼匯入這份世界書？",
      message: "說明文字",
      choices: [
        { value: "new", label: "替這張卡另建一本", tone: "primary" },
        { value: "replace", label: "整本換掉（共 3 張卡）", tone: "subdued" },
      ],
    });
    await nextTick(); await nextTick();
    const dlg = document.querySelector(".dlg")!;
    expect(dlg.classList.contains("dlg--choices")).toBe(true);
    expect(dlg.classList.contains("dlg--phrase-wrap")).toBe(false);
    expect(dlg.querySelector(".dlg__actions--stack")).not.toBeNull();
    const btnNew = dlg.querySelector<HTMLButtonElement>('[data-choice="new"]')!;
    const btnReplace = dlg.querySelector<HTMLButtonElement>('[data-choice="replace"]')!;
    expect(document.activeElement).toBe(btnNew);
    expect(document.activeElement).not.toBe(btnReplace);
    btnNew.click();
    expect(await p1).toBe("new");

    const p2 = confirmChoice<"new" | "replace">({
      title: "要怎麼匯入這份世界書？",
      message: "說明文字",
      choices: [
        { value: "new", label: "替這張卡另建一本", tone: "primary" },
        { value: "replace", label: "整本換掉（共 3 張卡）", tone: "subdued" },
      ],
    });
    await nextTick(); await nextTick();
    document.querySelector<HTMLButtonElement>('[data-choice="replace"]')!.click();
    expect(await p2).toBe("replace");

    const p3 = confirmChoice<"new" | "replace">({
      title: "要怎麼匯入這份世界書？",
      message: "說明文字",
      choices: [
        { value: "new", label: "替這張卡另建一本", tone: "primary" },
        { value: "replace", label: "整本換掉（共 3 張卡）", tone: "subdued" },
      ],
    });
    await nextTick(); await nextTick();
    document.querySelector<HTMLButtonElement>("[data-cancel]")!.click();
    expect(await p3).toBeNull();
  });
});
