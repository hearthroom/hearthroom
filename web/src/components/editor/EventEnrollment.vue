<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import EventEntryDialog from "@/components/EventEntryDialog.vue";
import { enterEvent, entryStatus, fetchEvents, myEvents, quotaWaitNote, resubmitNote, uncertain, withdrawEvent, type MyEvent } from "@/lib/card-events";
import { confirmDialog } from "@/lib/confirm";
import { monthDayTime } from "@/lib/format";
import { DEFAULT_PROVIDER } from "@/lib/provider";
import { useSession } from "@/lib/session";
import { switchToPrivate } from "@/lib/visibility-controller";
import type { WorkVisibility } from "@/lib/work-visibility";

const props = defineProps<{
  roleId: string; name: string; visibility: WorkVisibility | null; busy: boolean;
  /** 和頁面上公開範圍控制同一個身分：未完成的可見度指令只有一份，兩邊看得到同一份 */
  actor: string;
  createPrivate: () => Promise<string | null>;
}>();
const emit = defineEmits<{ changed: []; busy: [boolean] }>();
const { t, locale } = useI18n();
const session = useSession();
const list = ref<MyEvent[]>([]);
const failed = ref(false);
/** 這張卡的參賽狀態讀過了（讀不到也算） */
const read = ref(false);
const error = ref("");
const reason = ref("");
const writing = ref(false);
const swapping = ref<MyEvent | null>(null);
// 報名（含先改為僅自己）進行中，頁面上的公開範圍控制先停用，免得兩邊同時改同一張卡
watch(writing, (on) => emit("busy", on));
const current = computed(() => list.value.find(m => m.entries.some(e => e.roleId === props.roleId && !e.removed)));
const entry = computed(() => current.value?.entries.find(e => e.roleId === props.roleId));
const now = ref(0);
const entered = computed(() => entryStatus(current.value, props.roleId, now.value));
const pending = computed(() => !read.value);
const hint = computed(() => {
  const event = entered.value;
  if (!event) return "";
  if (event.contentLocked) return t("events.editor.locked") + (event.contentResumeAt ? " " + t("events.editor.resume", { time: monthDayTime(event.contentResumeAt) }) : "");
  if (quotaWaitNote(event)) return quotaWaitNote(event);
  if (event.autoStatus === "failed") return t("events.auto.failed");
  const resubmit = resubmitNote(event, entry.value);
  if (resubmit) return resubmit;
  if (event.contentResumeAt && now.value >= event.contentResumeAt) return t("events.editor.resumed");
  if (event.updateCredits && event.contentUntil && now.value >= event.contentUntil) return t("events.editor.credits", { n: event.updateCredits });
  if (event.rehearsal) return t("events.trial");
  if (event.phase !== "signup") return t("events.editor.fixed") + (event.contentUntil ? " " + t("events.editor.untilLock", { time: monthDayTime(event.contentUntil) }) : "");
  const group = event.groups.find(g => g.no === entry.value?.group);
  if (event.heldApproval && group) return t("events.editor.start", { time: monthDayTime(group.releaseAt) });
  return t("events.editor.rules");
});
/** 從未公開過、現在是「有連結的人」：可以報名，確認時先改為僅自己（裁決 D-20261221-01，規則不放寬） */
const linked = computed(() => !!props.roleId && props.visibility?.access === "unlisted" && !props.visibility.everPublic);
const options = computed(() => list.value.filter(m => m.event.phase === "signup").map(m => {
  const full = m.entries.filter(e => !e.removed).length >= m.limit;
  const blocked = m.entries.some(e => e.roleId === props.roleId && e.removed) ? t("events.enter.removed")
    : full ? t("events.ask.full", { n: m.limit }, m.limit)
    : props.visibility?.everPublic ? t("events.enter.public")
    : props.roleId && props.visibility?.access !== "private" && !linked.value ? t("events.enter.shared") : "";
  return { event: m.event, blocked };
}));

let generation = 0, timer: ReturnType<typeof setTimeout> | undefined;
async function load() {
  const id = ++generation;
  clearTimeout(timer);
  reason.value = "";
  try {
    const token = await session.accessToken();
    if (!token) throw new Error();
    const events = await fetchEvents();
    const mine = await myEvents(events.items, token);
    if (id !== generation) return;
    now.value = events.now;
    list.value = mine;
    failed.value = false;
    read.value = true;
    if (events.nextAt !== null) timer = setTimeout(load, Math.min(2 ** 31 - 1, events.nextAt - events.now + 500));
  } catch {
    if (id === generation) failed.value = read.value = true;
  }
}
watch([() => props.roleId, () => session.me?.accountNumId, locale], () => {
  list.value = []; read.value = false; error.value = ""; swapping.value = null; void load();
}, { immediate: true });
onBeforeUnmount(() => { generation++; clearTimeout(timer); });
defineExpose({ entered, pending, load });

async function change(eventId: string, title: string, leave = false) {
  if (writing.value || props.busy) return;
  const account = session.me?.accountNumId, source = props.roleId;
  const event = list.value.find(m => m.event.id === eventId)?.event;
  if (event?.phase !== "signup") return;
  const name = props.name || t("review.originality.untitled");
  const switching = !leave && linked.value;
  const ok = await confirmDialog(leave ? {
    title: t("events.mine.withdraw.title", { name, title }), message: t("events.mine.withdraw.message"),
    confirmText: t("events.mine.withdraw.confirm"), cancelText: t("events.mine.withdraw.keep"), danger: true, focusCancel: true,
  } : {
    title: t("events.ask.enter", { title }), message: t(event.rehearsal ? "events.ask.trial" : "events.editor.rules"),
    ...(switching ? { consequences: [t("events.enter.linkNote")] } : {}),
    confirmText: t(switching ? "events.enter.switchConfirm" : source ? "events.enter.confirm" : "events.editor.create"),
  });
  if (!ok || account !== session.me?.accountNumId || source !== props.roleId || props.busy) return;
  writing.value = true;
  error.value = "";
  let switched = false;
  try {
    const role = source || await props.createPrivate();
    if (!role) return;
    const token = await session.accessToken();
    if (account !== session.me?.accountNumId || role !== props.roleId) return;
    if (!token) { failed.value = true; return; }
    if (switching) {
      // 先改為僅自己、確定改好才報名；沒改成就不報名
      const result = await switchToPrivate({ id: role, provider: DEFAULT_PROVIDER, actor: props.actor, token: async () => token });
      if (result.state !== "done") { error.value = t(result.state === "unsure" ? "events.enter.switchUnsure" : "events.enter.switchFailed"); return; }
      switched = true;
    }
    if (leave) await withdrawEvent(eventId, role, token);
    else await enterEvent(eventId, role, token);
  } catch (e) {
    error.value = switched
      ? (uncertain(e) ? t("events.enter.switchedUnsure") : t("events.enter.switchedNotEntered", { reason: (e as Error).message }))
      : uncertain(e) ? t("events.unsure") : (e as Error).message;
  } finally {
    writing.value = false;
    emit("changed");
  }
}
</script>

<template>
  <section v-if="failed || error || current || options.length" class="enrollment panel" data-editor-events aria-labelledby="editor-events-heading">
    <h3 id="editor-events-heading">{{ t("events.editor.title") }}</h3>
    <p v-if="error" class="notice notice--error" role="alert">{{ error }}</p>
    <p v-if="failed" class="notice notice--error" role="alert">{{ t("events.mine.failed") }} <button type="button" class="link" @click="load">{{ t("home.retry") }}</button></p>
    <template v-else-if="current && entered && entry">
      <div class="enrollment__row">
        <strong>{{ entered.title }}</strong>
        <span class="chip">{{ visibility?.everPublic ? t("mine.badge.listed") : t("events.editor.pre") }}</span>
        <span v-if="!visibility?.everPublic">{{ t(entry.review === "approved" ? (entered.rehearsal ? "events.mine.approved.trial" : "events.mine.approved") : entry.review === "none" ? "events.mine.none" : entry.review === "pending" ? "mine.badge.pending" : "mine.badge.rejected") }}</span>
      </div>
      <p class="subtle" :class="{ 'enroll-act': hint && entered && hint === resubmitNote(entered, entry) }">{{ hint }}</p>
      <div v-if="entered.phase === 'signup'" class="enrollment__row">
        <button type="button" class="btn" :disabled="busy || writing" data-editor-replace @click="swapping = current">{{ t("events.mine.replace") }}</button>
        <button type="button" class="btn btn--ghost" :disabled="busy || writing" data-editor-withdraw @click="change(entered.id, entered.title, true)">{{ t("events.mine.withdraw") }}</button>
      </div>
    </template>
    <template v-else>
      <button v-for="{ event, blocked } in options" :key="event.id" type="button" class="enrollment__option"
        :data-enter-event="event.id" :aria-disabled="!!blocked" :title="blocked || undefined"
        :disabled="busy || writing || (!!roleId && !visibility)"
        @mouseenter="reason = blocked" @focus="reason = blocked" @mouseleave="reason = ''" @blur="reason = ''"
        @click="blocked ? reason = blocked : change(event.id, event.title)">
        <span><strong>{{ event.title }}</strong><small v-if="event.signupUntil">{{ t("events.editor.until", { time: monthDayTime(event.signupUntil) }) }}</small></span>
        <span>{{ t(event.rehearsal ? "events.trial" : "events.enter.confirm") }}</span>
      </button>
      <p v-if="reason" role="status" class="subtle" data-event-reason>{{ reason }}</p>
      <p v-else class="subtle">{{ t(roleId ? "events.enter.rules" : "events.editor.new") }}</p>
    </template>
    <EventEntryDialog v-if="swapping" :event="swapping.event" :entries="swapping.entries"
      :replace="{ roleId, name, cover: '' }" @changed="emit('changed')" @close="swapping = null" />
  </section>
</template>

<style scoped>
.subtle.enroll-act { color: var(--danger); }
.enrollment { display: grid; gap: var(--s-3); padding: var(--s-4); }
.enrollment h3, .enrollment p { margin: 0; }
.enrollment h3 { font-size: 16px; }
.enrollment__row, .enrollment__option { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); overflow-wrap: anywhere; }
.enrollment__option { padding: var(--s-3); justify-content: space-between; border: 1px solid var(--border); border-radius: var(--r-md); color: var(--text); text-align: start; background: var(--surface-2); }
.enrollment__option small { display: block; color: var(--text-2); margin-top: var(--s-1); }
.enrollment__option span:last-child { color: var(--accent-text); font-weight: 600; }
.enrollment__option[aria-disabled="false"]:hover { border-color: var(--accent); }
.enrollment__option[aria-disabled="true"] { cursor: not-allowed; filter: grayscale(1); opacity: .65; }
</style>
