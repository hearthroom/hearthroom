/**
 * 「加入」一個擴充：工坊列表與擴充詳情共用。
 *
 *   沒登入 → 先去登入，回到原頁（加入是個人的清單，遊客沒有地方存）
 *   分級高於原卡 → 先過年齡確認：沒驗過或聲明是舊版走成人內容聲明窗（AdultConsentDialog，由呼叫端畫），
 *                 已經同意過的只問一次「這個擴充含成人內容」
 *   加入 → toast「已加入「名稱」」；移除另給「復原」
 */
import { onScopeDispose, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { ApiError, fetchSiteMe } from "./api";
import { applyAdultSettings, needsAdultConsent } from "./adult-consent";
import { confirmDialog, confirmState, settleConfirm } from "./confirm";
import { adultUnavailable } from "./country-region";
import { joinExtension, leaveExtension, rejoinExtension, type CardWorkshopState } from "./card-workshop";
import { loginPath } from "./login-return";
import { useSession } from "./session";
import { useLocalePath } from "./use-locale";
import type { ExtensionSummary } from "./workshop";

interface JoinIntent {
  extension: ExtensionSummary;
  target: CardWorkshopState;
  generation: number;
}

export function useExtensionJoin(state: () => CardWorkshopState | null, say: (text: string, undo?: () => void) => void) {
  const session = useSession();
  const router = useRouter();
  const route = useRoute();
  const { lp } = useLocalePath();
  const { t } = useI18n();
  /** 要先填成人內容聲明：呼叫端看到它就畫 AdultConsentDialog，done 時呼叫 adultDone */
  const askingAdult = ref<JoinIntent | null>(null);
  const busy = ref<string | null>(null);
  let generation = 0;
  let pendingConfirm: (() => boolean) | null = null;
  function invalidateIntent() {
    generation++;
    askingAdult.value = null;
    if (pendingConfirm && confirmState.current?.valid === pendingConfirm) settleConfirm(false);
    pendingConfirm = null;
  }
  watch([() => route.fullPath, () => session.me?.accountNumId], invalidateIntent, { flush: "sync" });
  onScopeDispose(invalidateIntent);

  function isCurrent(intent: JoinIntent) {
    return intent.generation === generation;
  }

  async function token(): Promise<string | null> {
    if (!session.me) { await router.push(lp(loginPath(route.fullPath))); return null; }
    const tk = await session.accessToken();
    if (!tk) await router.push(lp(loginPath(route.fullPath)));
    return tk;
  }

  async function doJoin(intent: JoinIntent, consent?: "check" | "saved") {
    if (!isCurrent(intent)) return;
    const tk = await token();
    if (!tk || !isCurrent(intent) || (consent && !canConfirmAdult())) return;
    const { extension, target } = intent;
    busy.value = extension.id;
    try {
      // 頁面可能在另一分頁變更設定後還留著。剛完成聲明時已拿過本次儲存回應。
      if (consent === "check") {
        const profile = await fetchSiteMe(tk);
        if (!isCurrent(intent)) return;
        if (!canConfirmAdult(profile)) {
          applyAdultSettings(session.profile, profile);
          if (adultUnavailable(profile)) say(t("region.unavailable.title"));
          else askingAdult.value = intent;
          return;
        }
      }
      await joinExtension(target, extension.id, tk, consent ? true : undefined);
      if (isCurrent(intent)) say(t("workshop.toast.added", { name: extension.name }));
    } catch (err) {
      if (!isCurrent(intent)) return;
      if (err instanceof ApiError && err.code === "adult_content" && !consent) { askingAdult.value = intent; return; }
      say(err instanceof Error ? err.message : t("state.actionFailed"));
    } finally {
      busy.value = null;
    }
  }

  function canConfirmAdult(profile = session.profile) {
    return !!profile?.showNsfw && !needsAdultConsent(profile) && !adultUnavailable(profile);
  }

  async function joinConfirmed(intent: JoinIntent, consent: "check" | "saved") {
    if (!isCurrent(intent)) return;
    if (!canConfirmAdult()) { say(t("state.actionFailed")); return; }
    // 工坊安裝另存這一件的確認，站台成人開關已開仍須明確送出。
    await doJoin(intent, consent);
  }

  async function join(ext: ExtensionSummary) {
    if (!session.me) { await token(); return; }
    const target = state();
    if (!target) return;
    const intent = { extension: ext, target, generation };
    if (!ext.adult && ext.rating !== "R") { await doJoin(intent); return; }
    if (adultUnavailable(session.profile)) { say(t("region.unavailable.title")); return; }
    if (!canConfirmAdult()) { askingAdult.value = intent; return; }
    if (ext.adult) {
      const valid = () => isCurrent(intent);
      pendingConfirm = valid;
      const ok = await confirmDialog({ title: t("workshop.age.title"), message: t("workshop.age.body"), confirmText: t("workshop.age.confirm"), focusCancel: true, phraseWrap: true, valid });
      if (pendingConfirm === valid) pendingConfirm = null;
      if (!ok) return;
    }
    await joinConfirmed(intent, "check");
  }
  async function adultDone() {
    const intent = askingAdult.value;
    askingAdult.value = null;
    if (intent) await joinConfirmed(intent, "saved");
  }

  async function leave(ext: Pick<ExtensionSummary, "id" | "name">) {
    const s = state();
    const tk = s && (await token());
    if (!s || !tk) return;
    busy.value = ext.id;
    const before = s.selection?.items.slice() ?? [];
    try {
      const started = generation;
      const result = await leaveExtension(s, ext.id, tk, ext.name, () => started === generation && s === state());
      if (result === "cancelled") return;
      if (result === "permanent") {
        say(t("workshop.toast.removed", { name: ext.name }));
        return;
      }
      // 移除可逆：給「復原」，不跳確認框；復原放回原本的位置與開關
      say(t("workshop.toast.removed", { name: ext.name }), () => {
        void (async () => {
          const again = await token();
          if (!again) return;
          try { await rejoinExtension(s, before, ext.id, again); } catch (err) { say(err instanceof Error ? err.message : t("state.actionFailed")); }
        })();
      });
    } catch (err) {
      say(err instanceof Error ? err.message : t("state.actionFailed"));
    } finally {
      busy.value = null;
    }
  }

  return { join, leave, adultDone, askingAdult, busy };
}
