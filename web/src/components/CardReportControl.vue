<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { ApiError } from "@/lib/api";
import { REPORTS_PATH, reportOptions, sendCardReport, reportErrorKey, type ReportOptions, type ReportReceipt } from "@/lib/card-reports";
import { dateTime } from "@/lib/format";
import { loginPath } from "@/lib/login-return";
import { useLocalePath } from "@/lib/use-locale";
import { useSession } from "@/lib/session";
import { mainSiteLinks } from "@/lib/site";
import type { CardReportReason } from "../../../shared/card-reports";
import GuestSignInSheet from "@/components/GuestSignInSheet.vue";
import PresetSheet from "@/components/preset/PresetSheet.vue";

const props = defineProps<{ cardId: string; own?: boolean; embedded?: boolean }>();
const route = useRoute();
const router = useRouter();
const session = useSession();
const { t } = useI18n();
const { lp, locale } = useLocalePath();
const options = ref<ReportOptions | null>(null);
const dialog = ref(false);
const signIn = ref(false);
const openOnLogin = computed(() => router.resolve({ path: route.path, query: { ...route.query, reportCardIssue: "1" }, hash: route.hash }).fullPath);
const mine = computed(() => {
  const links = mainSiteLinks({ locale: locale.value, lp });
  return links.origin + links.lp(REPORTS_PATH);
});
const error = ref("");
const busy = ref(false);
const refreshing = ref(false);
const reason = ref<CardReportReason | "">("");
const note = ref("");
const received = ref<ReportReceipt | null>(null);
const receiptAction = ref<HTMLButtonElement | null>(null);
const chooser = ref(false);
const chooserButton = ref<HTMLButtonElement | null>(null);
const noteInput = ref<HTMLTextAreaElement | null>(null);
const active = ref(0);
const reasonList = ref<HTMLElement | null>(null);
const help = ref<{ key: CardReportReason; top: number; left: number } | null>(null);
function showHelp(key: CardReportReason, event: Event) {
  if (!window.matchMedia("(min-width: 970px) and (hover: hover)").matches) return;
  const row = (event.currentTarget as HTMLElement).getBoundingClientRect();
  help.value = { key, top: Math.min(row.top, window.innerHeight - 160), left: row.right + 8 };
}
watch(chooser, open => { if (!open) help.value = null; });

const hidden = ref(false);
const reasons = computed(() => options.value?.reasons ?? []);
const recentByReason = computed(() => new Map(options.value?.reported.map(item => [item.reason, item.createdAt])));
const available = computed(() => reasons.value.filter(item => !recentByReason.value.has(item)));
const lastReport = computed(() => options.value?.reported[0]);
const visible = computed(() => !props.own && !!props.cardId && !hidden.value && !!options.value);
const allReported = computed(() => !!options.value && !available.value.length);
const canSend = computed(() => !refreshing.value && reason.value !== "" && available.value.includes(reason.value)
  && note.value.length <= 500 && (reason.value !== "other" || !!note.value.trim()));
const entryLabel = computed(() => t("cardReports.entry"));
let generation = 0;
let operation: { signature: string; id: string } | null = null;

function reportSignature(cardId: string, selected: CardReportReason, detail: string, versionToken: string) {
  return JSON.stringify([cardId, selected, detail, versionToken]);
}

async function showReceipt(result: ReportReceipt, clearNote: boolean) {
  received.value = result;
  if (clearNote) note.value = "";
  reason.value = "";
  operation = null;
  await nextTick();
  receiptAction.value?.focus();
}

async function reload() {
  const key = ++generation;
  const id = props.cardId;
  if (!id || props.own) { refreshing.value = false; return; }
  refreshing.value = true;
  try {
    const token = session.me ? await session.accessToken() : null;
    const data = await reportOptions(id, token);
    if (key !== generation) return;
    const previousOptions = options.value;
    options.value = data;
    hidden.value = false;
    if (!dialog.value || !previousOptions) return;
    if (previousOptions.versionToken !== data.versionToken) {
      reason.value = "";
      chooser.value = false;
      error.value = t("cardReports.changed");
      return;
    }
    const confirmed = data.reported.find(row => row.reason === reason.value);
    if (confirmed) {
      const sameDraft = operation?.signature === reportSignature(id, confirmed.reason, note.value.trim(), data.versionToken);
      await showReceipt(confirmed, sameDraft);
    }
  } catch (err) {
    if (key !== generation) return;
    hidden.value = err instanceof ApiError && (err.status === 403 || err.status === 404);
    if (!hidden.value) error.value = t(reportErrorKey(err, "loadFailed"));
  } finally { if (key === generation) refreshing.value = false; }
}

function clearReturnFlag() {
  void router.replace({ query: { ...route.query, reportCardIssue: undefined }, hash: route.hash });
}

async function open() {
  if (!visible.value || (!props.embedded && allReported.value)) return;
  if (!session.me) {
    if (props.embedded) signIn.value = true;
    else await router.push(lp(loginPath(openOnLogin.value)));
    return;
  }
  dialog.value = true;
  received.value = null;
  error.value = "";
  await reload();
  if (hidden.value) error.value = t("cardReports.unavailable");
  if (!available.value.includes(reason.value as CardReportReason)) reason.value = "";
  if (dialog.value && !hidden.value && !received.value) await nextTick(() => chooserButton.value?.focus());
}

watch([() => props.cardId, () => props.own, () => session.me?.accountNumId, () => session.ready], async () => {
  options.value = null;
  dialog.value = false;
  error.value = "";
  chooser.value = false;
  reason.value = "";
  note.value = "";
  operation = null;
  hidden.value = false;
  await reload();
  if (route.query.reportCardIssue === "1" && visible.value && session.me) {
    clearReturnFlag();
    await open();
  }
}, { immediate: true });

function choose(value: CardReportReason) {
  if (refreshing.value || !available.value.includes(value)) return;
  reason.value = value;
  chooser.value = false;
  chooserButton.value?.focus();
}

async function move(delta: number) {
  const enabled = available.value;
  if (!enabled.length || refreshing.value) return;
  const old = chooser.value ? enabled.indexOf(reasons.value[active.value]) : -1;
  const index = old < 0 ? (delta > 0 ? 0 : enabled.length - 1) : (old + delta + enabled.length) % enabled.length;
  chooser.value = true;
  active.value = reasons.value.indexOf(enabled[index]);
  await nextTick();
  reasonList.value?.querySelectorAll<HTMLButtonElement>("[role=option]")[active.value]?.focus();
}

function onChooserKey(event: KeyboardEvent) {
  if (refreshing.value) return;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    void move(event.key === "ArrowDown" ? 1 : -1);
  } else if (event.key === "Tab" && chooser.value) {
    event.preventDefault();
    event.stopPropagation();
    chooser.value = false;
    void nextTick(() => (event.shiftKey ? chooserButton.value : noteInput.value)?.focus());
  } else if (event.key === "Escape" && chooser.value) {
    event.preventDefault();
    event.stopPropagation();
    chooser.value = false;
    chooserButton.value?.focus();
  }
}
function outsideChooser(event: PointerEvent) {
  const node = event.target;
  if (node instanceof Node && !reasonList.value?.contains(node) && !chooserButton.value?.contains(node)) chooser.value = false;
}
onMounted(() => document.addEventListener("pointerdown", outsideChooser));
onUnmounted(() => {
  generation++;
  document.removeEventListener("pointerdown", outsideChooser);
});

async function submit() {
  if (!canSend.value || !reason.value || !options.value || busy.value || hidden.value) return;
  const key = generation;
  const id = props.cardId;
  const selected = reason.value, detail = note.value.trim();
  const { versionToken } = options.value;
  const signature = reportSignature(id, selected, detail, versionToken);
  if (operation?.signature !== signature) operation = { signature, id: crypto.randomUUID() };
  const operationId = operation.id;
  busy.value = true;
  error.value = "";
  try {
    const token = await session.accessToken();
    if (!token) throw new Error("session required");
    const result = await sendCardReport(id, token, { reason: selected, note: detail, versionToken, operationId });
    if (key !== generation) return;
    if (options.value) options.value = { ...options.value, reported: [result, ...options.value.reported.filter(row => row.id !== result.id)] };
    await showReceipt(result, true);
  } catch (err) {
    if (key === generation) {
      error.value = t(err instanceof DOMException && err.name === "TimeoutError"
        ? "cardReports.unconfirmed"
        : reportErrorKey(err));
    }
  } finally { busy.value = false; }
}
function close() { if (!busy.value) { dialog.value = false; chooser.value = false; } }

defineExpose({ open, visible, entryLabel });
</script>

<template>
  <span v-if="!embedded && visible" class="card-report-entry">
    <button class="btn btn--sm btn--ghost card-report-entry__button" type="button" data-testid="card-report-entry" :disabled="allReported" @click="open">
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M5 22V3m0 1c5-4 9 4 14 0v12c-5 4-9-4-14 0"/></svg>
      {{ entryLabel }}
    </button>
    <small v-if="lastReport && allReported" class="subtle">{{ t("cardReports.allReported") }} · {{ dateTime(lastReport.createdAt) }} · <a :href="mine">{{ t("cardReports.mine") }}</a></small>
  </span>
  <GuestSignInSheet v-if="signIn" :return-to="openOnLogin" @close="signIn = false" />
  <PresetSheet v-if="dialog" :title="t(received ? 'cardReports.received' : 'cardReports.entry')" testid="card-report-sheet" @close="close">
    <template v-if="received">
      <p class="card-report-receipt-text">{{ t("cardReports.receivedBody") }} <a :href="mine" :target="embedded ? '_blank' : undefined" :rel="embedded ? 'noopener' : undefined">{{ t("cardReports.viewMine") }}</a></p>
      <p class="card-report-receipt-text subtle">{{ dateTime(received.createdAt) }} · {{ t(`cardReports.reason.${received.reason}`) }}</p>
      <button ref="receiptAction" class="btn btn--primary" type="button" data-testid="card-report-receipt-action" @click="close">{{ t(embedded ? "cardReports.returnPlay" : "cardReports.returnCard") }}</button>
    </template>
    <template v-else-if="allReported && !refreshing && !error">
      <p>{{ t("cardReports.allReported") }}</p>
      <p v-if="lastReport" class="subtle">{{ t("cardReports.receivedAt") }} {{ dateTime(lastReport.createdAt) }}</p>
      <a class="btn btn--primary" :href="mine" :target="embedded ? '_blank' : undefined" :rel="embedded ? 'noopener' : undefined">{{ t("cardReports.viewMine") }}</a>
    </template>
    <form v-else class="card-report-form" @submit.prevent="submit">
      <label for="card-report-reason">{{ t("cardReports.reasonLabel") }}</label>
      <div class="reason-picker" @keydown="onChooserKey">
        <button id="card-report-reason" ref="chooserButton" data-autofocus type="button" class="input reason-picker__button"
          aria-haspopup="listbox" :aria-expanded="chooser" aria-controls="card-report-reasons" :disabled="busy || refreshing || hidden || !available.length"
          @click="chooser ? (chooser = false) : move(1)">
          {{ t(reason ? `cardReports.reason.${reason}` : "cardReports.chooseReason") }}
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
        </button>
        <ul v-if="chooser" id="card-report-reasons" ref="reasonList" class="reason-picker__list panel" role="listbox" :aria-label="t('cardReports.reasonLabel')">
          <li v-for="(item, index) in reasons" :key="item" role="presentation" class="reason-picker__row">
            <button class="reason-picker__option" type="button" role="option" :aria-selected="reason === item" :tabindex="active === index ? 0 : -1"
              :disabled="recentByReason.has(item)"
              :aria-describedby="`report-help-${item}`" @focus="active = index; showHelp(item, $event)" @blur="help = null" @pointerenter="showHelp(item, $event)"
              @pointerleave="help = null" @click="choose(item)">
              {{ t(`cardReports.reason.${item}`) }}
              <small v-if="recentByReason.has(item)" class="subtle reason-picker__time">{{ t("cardReports.receivedAt") }} {{ dateTime(recentByReason.get(item)!) }}</small>
            </button>
            <span :id="`report-help-${item}`" class="sr-only">{{ t(recentByReason.has(item) ? "cardReports.duplicate" : `cardReports.description.${item}`) }}</span>
          </li>
        </ul>
        <Teleport to="body"><span v-if="help" class="reason-picker__tooltip panel" role="tooltip" :style="{ top: help.top + 'px', left: help.left + 'px' }">
          {{ t(`cardReports.description.${help.key}`) }}
        </span></Teleport>
      </div>
      <fieldset class="card-report-form__fields" :disabled="chooser" :inert="chooser">
        <p v-if="reason" class="card-report-form__description" role="status">{{ t(`cardReports.description.${reason}`) }}</p>
        <p v-if="lastReport" class="subtle">{{ t(allReported ? "cardReports.allReported" : "cardReports.repeats") }}</p>
        <label for="card-report-note">{{ t(reason === 'other' ? "cardReports.requiredNote" : "cardReports.noteLabel") }}</label>
        <textarea autocomplete="off" id="card-report-note" ref="noteInput" v-model="note" class="input" rows="4" maxlength="500" :placeholder="t('cardReports.notePlaceholder')" :disabled="busy || hidden" :required="reason === 'other'" />
        <small class="subtle card-report-form__count">{{ note.length }} / 500</small>
        <p class="subtle">{{ t("cardReports.privacy") }}</p>
        <p v-if="!lastReport" class="subtle">{{ t("cardReports.repeats") }}</p>
        <p v-if="error" class="card-report-form__error" role="alert">{{ error }}</p>
        <button v-if="error" type="button" class="btn btn--sm" :disabled="busy" @click="error = ''; reload()">{{ t("cardReports.reloadReasons") }}</button>
        <div class="modal__actions card-report-form__actions">
          <button class="btn" type="button" :disabled="busy" @click="close">{{ t("cardReports.cancel") }}</button>
          <button class="btn btn--primary" type="submit" :disabled="busy || hidden || !canSend">{{ t(busy ? "cardReports.sending" : "cardReports.submit") }}</button>
        </div>
      </fieldset>
    </form>
  </PresetSheet>
</template>

<style scoped>
.card-report-entry { display: inline-flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); }
.card-report-entry__button { min-height: var(--h-sm); }
.card-report-form, .card-report-form__fields { display: grid; gap: var(--s-2); min-width: 0; }
.card-report-form__fields { margin: 0; padding: 0; border: 0; }
.card-report-form :is(textarea, .input) { width: 100%; }
.card-report-form__count { justify-self: end; }
.card-report-form__description { background: var(--surface-2); border-radius: var(--r-sm); padding: var(--s-2); }
.card-report-form__error { color: var(--danger); }
.card-report-form__actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--s-2); }
.reason-picker { position: relative; }
.reason-picker__button { min-height: var(--h-lg); height: auto; display: flex; align-items: center; justify-content: space-between; gap: var(--s-2); text-align: start; white-space: normal; overflow-wrap: anywhere; padding-block: var(--s-2); }
.reason-picker__button svg { flex: none; }
.reason-picker__list { position: absolute; z-index: 1; inset: 100% 0 auto; margin: var(--s-1) 0 0; padding: var(--s-1); list-style: none; box-shadow: var(--shadow-md); max-height: min(36dvh, 320px); overflow: auto; }
.reason-picker__row { position: relative; }
.reason-picker__option { display: block; width: 100%; min-height: var(--h-lg); padding: var(--s-2); text-align: start; border: 0; border-radius: var(--r-sm); color: var(--text); background: transparent; font: inherit; appearance: none; cursor: pointer; overflow-wrap: anywhere; }
.reason-picker__time { display: block; }
.reason-picker__option:disabled { color: var(--text-3); cursor: not-allowed; }
.reason-picker__option:hover, .reason-picker__option:focus-visible { background: var(--surface-2); }
.reason-picker__tooltip { position: fixed; z-index: 120; width: 240px; padding: var(--s-3); box-shadow: var(--shadow-md); pointer-events: none; }
:is(.card-report-form, .card-report-receipt-text, .reason-picker__button, .reason-picker__option, .reason-picker__tooltip):lang(ko) {
  word-break: keep-all;
  overflow-wrap: break-word;
}
@media (max-width: 760px), (hover: none) {
  .card-report-entry__button { min-height: var(--h-lg); }
  .reason-picker__list { position: static; max-height: none; }
  .reason-picker__option { min-height: var(--h-lg); }
}
</style>
