<script setup lang="ts">
/**
 * 成人內容聲明窗（owner 2026-09-26）：首頁 R18、卡片頁的門、設定頁與工坊加入共用。
 *   - 只有工坊加入分級高於原卡的擴充時加上提示，提示不屬於聲明條款。
 *   - 一定要勾「我已年滿 18 歲並同意」才能送；聲明文字對應 shared/adult-consent.ts 的版本，改文字要加版本。
 *   - 年齡沒驗過才問出生日期（伺服器只看一眼、不存）；驗過但聲明是舊版，只要重新勾同意。
 *   - 送出就是「打開成人內容」：成功後寫回 session.profile 並 emit done；取消什麼都不送。
 * 已經驗過也同意過的人不會走到這裡——呼叫端用 needsAdultConsent 判斷，直接一鍵打開。
 * 填過未滿 18 歲的裝置在 UNDERAGE_LOCK_MS 內不能再送：直接說明、送出鍵不能按。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { ApiError } from "@/lib/api";
import { saveAdult, underageLocked, viewerAdult } from "@/lib/adult-consent";
import { useSession } from "@/lib/session";
import { ADULT_CONSENT_VERSION } from "../../../shared/adult-consent";

defineProps<{ higherRatedExtension?: boolean }>();
const emit = defineEmits<{ (e: "close"): void; (e: "done"): void; (e: "submit"): void }>();
const session = useSession();
const { t } = useI18n();

const verified = computed(() => !!viewerAdult(session)?.ageVerified);
const locked = ref(!verified.value && underageLocked());
const agreed = ref(false);
const birthYear = ref("");
const birthMonth = ref("");
const birthDay = ref("");
const busy = ref(false);
const error = ref(locked.value ? t("error.underage") : "");
const today = new Date().toISOString().slice(0, 10);
const birthdate = computed(() => {
  if (!/^\d{4}$/.test(birthYear.value) || !/^\d{1,2}$/.test(birthMonth.value) || !/^\d{1,2}$/.test(birthDay.value)) return "";
  const year = Number(birthYear.value), month = Number(birthMonth.value), day = Number(birthDay.value);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return "";
  const iso = `${birthYear.value}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return iso <= today ? iso : "";
});
const invalidDate = computed(() => !!birthYear.value && !!birthMonth.value && !!birthDay.value && !birthdate.value);
const box = ref<HTMLFormElement | null>(null);
const ready = computed(() => !locked.value && agreed.value && (verified.value || !!birthdate.value));

async function submit() {
  if (busy.value || !ready.value) return;
  busy.value = true;
  emit("submit");
  error.value = "";
  try {
    await saveAdult(session, { showNsfw: true, ...(verified.value ? {} : { birthdate: birthdate.value }), consentVersion: ADULT_CONSENT_VERSION });
    emit("done");
  } catch (err) {
    if (err instanceof ApiError && err.code === "underage") locked.value = true;
    error.value = err instanceof ApiError || err instanceof Error ? err.message : t("state.saveFailed");
  } finally {
    busy.value = false;
  }
}

function cancel() {
  if (!busy.value) emit("close");
}

/** 開啟前的焦點：關掉時還回去 */
let restore: HTMLElement | null = null;
function onKey(e: KeyboardEvent) {
  if (e.key === "Escape") { e.preventDefault(); cancel(); }
}
onMounted(async () => {
  restore = document.activeElement as HTMLElement | null;
  document.addEventListener("keydown", onKey);
  await nextTick();
  box.value?.querySelector<HTMLElement>(verified.value ? 'input[type="checkbox"]' : 'input[autocomplete="bday-year"]')?.focus();
});
onBeforeUnmount(() => {
  document.removeEventListener("keydown", onKey);
  restore?.focus?.();
});
</script>

<template>
  <Teleport to="body">
    <div class="dlg-backdrop" @click.self="cancel">
      <form ref="box" class="dlg panel" role="dialog" aria-modal="true" aria-labelledby="adult-consent-title" @submit.prevent="submit">
        <h2 id="adult-consent-title" class="dlg__title">{{ $t("adultConsent.title") }}</h2>
        <p v-if="higherRatedExtension" class="dlg__msg">{{ $t("workshop.age.gateNote") }}</p>
        <p class="dlg__msg">{{ $t(verified ? "adultConsent.reconfirm" : "adultConsent.intro") }}</p>
        <ul class="dlg__terms">
          <li>{{ $t("adultConsent.offensive") }}</li>
          <li>{{ $t("adultConsent.noMinors") }}</li>
        </ul>
        <fieldset v-if="!verified" class="dlg__field" aria-describedby="birthdate-hint">
          <legend>{{ $t("settings.content.birthdate") }}</legend>
          <div class="dlg__date">
            <label>
              <span>{{ $t("settings.content.birthYear") }}</span>
              <input v-model.trim="birthYear" type="text" inputmode="numeric" autocomplete="bday-year" maxlength="4" pattern="[0-9]{4}" class="input" :aria-invalid="invalidDate || undefined" required />
            </label>
            <label>
              <span>{{ $t("settings.content.birthMonth") }}</span>
              <input v-model.trim="birthMonth" type="text" inputmode="numeric" autocomplete="bday-month" maxlength="2" pattern="[0-9]{1,2}" class="input" :aria-invalid="invalidDate || undefined" required />
            </label>
            <label>
              <span>{{ $t("settings.content.birthDay") }}</span>
              <input v-model.trim="birthDay" type="text" inputmode="numeric" autocomplete="bday-day" maxlength="2" pattern="[0-9]{1,2}" class="input" :aria-invalid="invalidDate || undefined" required />
            </label>
          </div>
          <p id="birthdate-hint" class="subtle dlg__hint">{{ $t("settings.content.birthdateHint") }}</p>
          <p v-if="invalidDate" class="notice notice--error dlg__hint" role="alert">{{ $t("error.invalidBirthdate") }}</p>
        </fieldset>
        <label class="dlg__agree">
          <input v-model="agreed" type="checkbox" />
          <span>{{ $t("adultConsent.agree") }}</span>
        </label>
        <p v-if="error" class="notice notice--error" role="alert">{{ error }}</p>
        <div class="dlg__actions">
          <button type="button" class="btn" :disabled="busy" @click="cancel">{{ $t("dialog.cancel") }}</button>
          <button type="submit" class="btn btn--primary" :disabled="busy || !ready">{{ $t("adultConsent.confirm") }}</button>
        </div>
      </form>
    </div>
  </Teleport>
</template>

<style scoped>
.dlg-backdrop {
  position: fixed; inset: 0; z-index: 100;
  display: grid; place-items: center; padding: var(--s-5);
  background: rgba(16, 16, 24, 0.45);
  backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px);
}
.dlg { width: min(420px, 100%); max-height: calc(100dvh - 2 * var(--s-5)); overflow-y: auto; padding: var(--s-5) var(--s-5) var(--s-4); display: grid; gap: var(--s-3); box-shadow: 0 0 0 1px var(--line), var(--shadow-md); text-align: left; }
.dlg__title { font-size: 16px; font-weight: 600; line-height: 1.4; margin: 0; }
.dlg__msg { margin: 0; font-size: 14px; line-height: 1.6; color: var(--text-2); }
.dlg__terms { margin: 0; padding-left: 1.2em; display: grid; gap: 4px; font-size: 14px; line-height: 1.6; color: var(--text-2); }
.dlg__field { min-width: 0; margin: 0; padding: 0; border: 0; display: grid; gap: var(--s-2); font-size: 13px; color: var(--text-2); }
.dlg__field legend { margin-bottom: var(--s-2); padding: 0; }
.dlg__date { display: grid; grid-template-columns: 1.5fr 1fr 1fr; gap: var(--s-2); }
.dlg__date label { min-width: 0; display: grid; gap: var(--s-1); }
.dlg__date .input { min-width: 0; height: var(--h-lg); font-size: 16px; text-align: center; font-variant-numeric: tabular-nums; }
.dlg__field .input { width: 100%; }
.dlg__hint { margin: 0; }
.dlg__agree { display: flex; align-items: flex-start; gap: var(--s-2); font-size: 14px; line-height: 1.5; color: var(--text); cursor: pointer; }
.dlg__agree input { margin-top: 3px; flex: none; width: 16px; height: 16px; accent-color: var(--danger); }
.dlg__actions { display: flex; justify-content: flex-end; gap: var(--s-2); margin-top: var(--s-1); }

@media (max-width: 480px) {
  .dlg-backdrop { place-items: end center; padding: var(--s-3); padding-bottom: calc(var(--s-3) + env(safe-area-inset-bottom)); }
  .dlg { max-height: calc(100dvh - 2 * var(--s-3)); }
  .dlg__actions { flex-direction: column-reverse; }
  .dlg__actions .btn { width: 100%; height: var(--h-lg); }
}
</style>
