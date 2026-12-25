<script setup lang="ts">
/**
 * 檢舉一個一起玩的人：表單與送出後的各種結果。放在 PresetSheet 裡用，標題跟著結果換（v-model:title）。
 * 「已收到」與「案件已在處理、這次沒有另外存」是兩件事，不能都說收到了（D-20261225-17）。
 */
import { computed, nextTick, ref, watch, watchEffect } from "vue";
import { useI18n } from "vue-i18n";
import { useSession } from "@/lib/session";
import { dateTime } from "@/lib/format";
import { ROOM_REPORT_NOTE_MAX, ROOM_REPORT_REASONS, reportOperations, submitRoomReport, type RoomReportOutcome, type RoomReportReason, type RoomReportTarget } from "@/lib/rooms";

const props = defineProps<{ target: RoomReportTarget; canBlock?: boolean }>();
const title = defineModel<string>("title", { required: true });
const emit = defineEmits<{ close: []; block: []; sent: [] }>();
const { t } = useI18n();
const session = useSession();

const reason = ref<RoomReportReason | null>(null);
const note = ref("");
const sending = ref(false);
const outcome = ref<RoomReportOutcome | null>(null);
const operationId = reportOperations();
const name = computed(() => props.target.nickname);
const noteRequired = computed(() => reason.value === "other");
const ready = computed(() => !!reason.value && (!noteRequired.value || !!note.value.trim()));
/** 送不出去時留在表單，選的原因與寫的字都還在。 */
const failure = computed(() => outcome.value?.kind === "failed" ? outcome.value.reason : null);
const settled = computed(() => outcome.value && outcome.value.kind !== "failed" ? outcome.value : null);
const actions = ref<HTMLElement | null>(null);

watchEffect(() => {
  const kind = settled.value?.kind;
  title.value = kind === "received" ? t("rooms.report.receivedTitle")
    : kind === "in_progress" ? t("rooms.report.progressTitle")
    : kind === "limit" ? t("rooms.report.limitTitle", { name: name.value })
    : kind === "nothing" || kind === "ai" ? t("rooms.report.nothingTitle")
    : kind === "closed" ? t("rooms.report.closedTitle")
    : t("rooms.report.title", { name: name.value });
});
// 表單換成結果，焦點跟著到結果的按鈕上
watch(settled, async (now) => { if (now) { await nextTick(); actions.value?.querySelector<HTMLElement>("button:last-child")?.focus(); } });

async function send(replaceReportId?: string) {
  if (!ready.value || sending.value) return;
  sending.value = true;
  if (!replaceReportId) outcome.value = null;
  const input = { reason: reason.value!, note: note.value, ...(replaceReportId ? { replaceReportId } : {}) };
  const token = await session.accessToken().catch(() => null);
  outcome.value = token ? await submitRoomReport(props.target, input, operationId(input), token) : { kind: "failed", reason: "retry" };
  sending.value = false;
  if (outcome.value.kind === "received") emit("sent");
}
</script>

<template>
  <template v-if="settled">
    <div role="status">
      <p v-if="settled.kind === 'received'" class="muted">{{ $t("rooms.report.receivedBody") }}</p>
      <p v-else-if="settled.kind === 'in_progress'" class="muted">{{ $t("rooms.report.progressBody") }}</p>
      <p v-else-if="settled.kind === 'limit'" class="muted">{{ settled.oldest ? $t("rooms.report.limitBody") : $t("rooms.report.limitOnly") }}</p>
      <p v-else-if="settled.kind === 'nothing'" class="muted">{{ $t("rooms.report.nothingBody", { name }) }}</p>
      <p v-else-if="settled.kind === 'ai'" class="muted">{{ $t("rooms.report.aiBody") }}</p>
      <p v-else class="muted">{{ $t("rooms.report.closedBody") }}</p>
    </div>
    <template v-if="settled.kind === 'limit' && settled.oldest">
      <dl class="report__compare">
        <div><dt>{{ $t("rooms.report.oldest") }}</dt><dd>{{ $t(`rooms.reason.${settled.oldest.reason}`) }}</dd></div>
        <div><dt>{{ $t("rooms.report.oldestAt") }}</dt><dd>{{ dateTime(settled.oldest.createdAt) }}</dd></div>
        <div><dt>{{ $t("rooms.report.current") }}</dt><dd>{{ $t(`rooms.reason.${reason}`) }}</dd></div>
      </dl>
      <!-- 兩個選擇一樣重：不替人決定換掉哪一份證據 -->
      <div ref="actions" class="modal__actions">
        <button type="button" class="btn" :disabled="sending" data-testid="report-replace" @click="send(settled.oldest.id)">{{ $t("rooms.report.replace") }}</button>
        <button type="button" class="btn" data-testid="report-keep" @click="emit('close')">{{ $t("rooms.report.keep") }}</button>
      </div>
    </template>
    <div v-else ref="actions" class="modal__actions">
      <button v-if="canBlock" type="button" class="btn" data-testid="report-block" @click="emit('block')">{{ $t("rooms.report.block", { name }) }}</button>
      <button type="button" class="btn btn--primary" data-testid="report-done" @click="emit('close')">{{ settled.kind === "received" ? $t("rooms.done") : $t("rooms.ok") }}</button>
    </div>
  </template>

  <form v-else class="report" @submit.prevent="send()">
    <blockquote v-if="target.anchor" class="report__quote"><small>{{ name }}</small>{{ target.anchor.text }}</blockquote>
    <fieldset class="report__reasons">
      <legend class="sr-only">{{ $t("rooms.report.reasons") }}</legend>
      <label v-for="r in ROOM_REPORT_REASONS" :key="r" class="report__reason">
        <input v-model="reason" type="radio" name="room-report-reason" :value="r" />
        <span>{{ $t(`rooms.reason.${r}`) }}</span>
      </label>
    </fieldset>
    <label class="report__note">
      <span class="muted">{{ noteRequired ? $t("rooms.report.noteRequired") : $t("rooms.report.note") }}</span>
      <textarea v-model="note" autocomplete="off" class="input" rows="2" :maxlength="ROOM_REPORT_NOTE_MAX" :required="noteRequired" />
    </label>
    <p class="subtle">{{ $t("rooms.report.scope") }}</p>
    <p v-if="failure" class="notice notice--error" role="alert">{{ failure === "rate" ? $t("rooms.report.rate") : $t("rooms.report.retry") }}</p>
    <div class="modal__actions">
      <!-- 不另外放「取消」：面板右上角就是關閉，小手機上才放得下送出鍵 -->
      <button type="submit" class="btn btn--primary" :disabled="!ready || sending" data-testid="report-send">{{ $t("rooms.report.submit") }}</button>
    </div>
  </form>
</template>

<style scoped>
.report { display: grid; gap: var(--s-3); }
.report__quote { margin: 0; padding: var(--s-2) var(--s-3); border-radius: var(--r-md); background: var(--surface-2); font-size: 14px; line-height: 1.6; overflow-wrap: anywhere; max-height: 7.5em; overflow-y: auto; }
.report__quote small { display: block; font-size: 13px; color: var(--text-2); }
.report__reasons { margin: 0 calc(-1 * var(--s-2)); padding: 0; border: 0; display: grid; }
.report__reason { display: flex; align-items: center; gap: var(--s-3); min-height: 44px; padding: 0 var(--s-2); border-radius: var(--r-sm); font-size: 15px; cursor: pointer; }
.report__reason:hover { background: var(--surface-2); }
.report__reason input { width: 18px; height: 18px; margin: 0; flex: none; accent-color: var(--accent-btn); }
.report__note { display: grid; gap: 6px; font-size: 14px; }
.report__compare { margin: 0; display: grid; }
.report__compare div { display: flex; justify-content: space-between; align-items: baseline; gap: var(--s-4); min-height: 32px; font-size: 14px; }
.report__compare dt { color: var(--text-2); }
.report__compare dd { margin: 0; font-weight: 500; text-align: end; }
</style>
