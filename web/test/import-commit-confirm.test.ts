/**
 * 長對話匯入的「開始匯入並扣點」確認框：送出被伺服器拒絕時，真實 ConfirmDialog 顯示什麼。
 * 匯入暫停（503 import_unavailable）要說「沒有送出、沒有扣積分」且可再按；其他 5xx 才是結果不明，
 * 而且用匯入自己的字，不借送審的「審核提交結果仍待確認」。
 */
import { createApp, nextTick } from "vue";
import { afterEach, expect, it, vi } from "vitest";
import ConfirmDialog from "../src/components/ConfirmDialog.vue";
import { confirmDialog, settleConfirm } from "../src/lib/confirm";
import { i18n } from "../src/lib/i18n";
import { ApiError } from "../src/lib/api";
import { importCommitDialogHandlers, isImportPaused } from "../src/lib/conv-import";

const t = (key: string, params?: Record<string, unknown>) => i18n.global.t(key, params ?? {});
let cleanup = () => {};
afterEach(() => {
  settleConfirm(false);
  cleanup();
  cleanup = () => {};
});

async function submitWith(commitError: unknown) {
  const host = document.createElement("div");
  document.body.append(host);
  const app = createApp(ConfirmDialog).use(i18n);
  app.mount(host);
  cleanup = () => {
    app.unmount();
    host.remove();
  };
  const refresh = vi.fn(async () => {});
  void confirmDialog({
    title: "Import",
    message: "Import and rebuild memory",
    confirmText: t("importChat.confirm.submit"),
    pendingConfirmText: t("importChat.confirm.checkStatus"),
    ...importCommitDialogHandlers(t, async () => {
      throw commitError;
    }, refresh, () => t("importChat.paused.previewKept", { time: "12/22 18:00" })),
  });
  await nextTick();
  await nextTick();
  document.querySelector<HTMLButtonElement>("[data-confirm]")!.click();
  for (let i = 0; i < 5; i++) await nextTick();
  const error = document.querySelector(".dlg__error")?.textContent?.trim() ?? "";
  const confirmButton = document.querySelector<HTMLButtonElement>("[data-confirm]")!;
  return { error, confirmButton, refresh };
}

it("tells the player a paused import was not sent and keeps the commit button usable", async () => {
  const { error, confirmButton } = await submitWith(new ApiError(503, "import unavailable", "import_unavailable"));
  expect(error).toBe(t("importChat.paused.previewKept", { time: "12/22 18:00" }));
  expect(error).toContain("12/22 18:00");
  expect(error).not.toBe(t("cardUpdate.update.resultPending"));
  expect(confirmButton.textContent?.trim()).toBe(t("importChat.confirm.submit"));
  expect(confirmButton.disabled).toBe(false);
});

it("treats other server errors as an unknown import result with import wording", async () => {
  const { error, confirmButton } = await submitWith(new ApiError(502, "bad gateway", "upstream_failed"));
  expect(error).toBe(t("importChat.confirm.resultPending"));
  expect(error).not.toBe(t("cardUpdate.update.resultPending"));
  expect(confirmButton.textContent?.trim()).toBe(t("importChat.confirm.checkStatus"));
});

it("treats a dropped connection as an unknown import result", async () => {
  const { error } = await submitWith(new TypeError("Failed to fetch"));
  expect(error).toBe(t("importChat.confirm.resultPending"));
});

it("refreshes the job instead of showing an error when the balance is short", async () => {
  const { error, refresh } = await submitWith(new ApiError(402, "insufficient", "insufficient_balance"));
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(error).toBe("");
});

it("has import wording for every new message in every locale", async () => {
  const { LOCALE_CODES, applyLocale } = await import("../src/lib/i18n");
  for (const code of LOCALE_CODES) {
    await applyLocale(code);
    for (const key of ["importChat.confirm.resultPending", "importChat.paused.notSent", "importChat.paused.previewKept", "importChat.paused.notCommitted"]) {
      expect(i18n.global.te(key, code), `${code} ${key}`).toBe(true);
    }
  }
});

it("only counts an explicit import_unavailable from the server as paused", () => {
  expect(isImportPaused(new ApiError(503, "x", "import_unavailable"))).toBe(true);
  expect(isImportPaused(new ApiError(503, "x", ""))).toBe(false);
  expect(isImportPaused(new TypeError("Failed to fetch"))).toBe(false);
});
