<script setup lang="ts">
/**
 * 一件房間檢舉：誰、哪張卡、每份檢舉附的對話，與結案（審核員用，任務 2026-12-25-mp-party-ui）。
 *
 * 讀一次就留一筆查看紀錄，所以開始處理、接手之後只更新手上的資料，不重讀。
 * 結案不能重開、對話會立刻刪掉，所以多問一次；理由先照檢舉原因帶好一句，一般案子按「結案」再確認就完成。
 * 撞到別人先更新（409）時留著選項與理由，請審核員重新載入再決定，不自動蓋過去。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { RouterLink, type RouteLocationRaw } from "vue-router";
import { useI18n } from "vue-i18n";
import RoomCaseCode from "./RoomCaseCode.vue";
import RoomMuteSheet from "./RoomMuteSheet.vue";
import { ApiError } from "@/lib/api";
import { confirmDialog } from "@/lib/confirm";
import { dateTime, hourMinute, monthDayOf, monthDayTime } from "@/lib/format";
import { useReviewer } from "@/lib/review";
import { isManagerRole } from "@/lib/review-ai";
import {
  ROOM_MUTES, ROOM_MUTE_KEYS, ROOM_REASON_MAX, caseCard, caseTarget, claimRoomCase, closeRoomCase, fetchRoomCase, mainReason, muteLabel, muteOf, operations,
  roomModerationError, spanLabel, useMinute, type CloseInput, type EvidenceLine, type RoomCase, type RoomCaseReport, type RoomCaseRow, type RoomDisposition, type RoomResult,
} from "@/lib/room-moderation";
import { useSession } from "@/lib/session";
import { useLocalePath } from "@/lib/use-locale";

const props = defineProps<{ id: string; back: RouteLocationRaw }>();
const emit = defineEmits<{ touched: [change: Partial<RoomCaseRow> & { id: string }]; closed: [] }>();
const { t } = useI18n();
const session = useSession();
const { lp } = useLocalePath();
const reviewer = useReviewer();
const now = useMinute();

const data = ref<RoomCase | null>(null);
const reports = ref<RoomCaseReport[]>([]);
const loading = ref(true);
const loadError = ref("");
const busy = ref(false);
const actionError = ref("");
const muting = ref(false);
const heading = ref<HTMLElement | null>(null);
let alive = true;
onBeforeUnmount(() => { alive = false; });

async function token() {
  const value = await session.accessToken();
  if (!value) throw new Error("session required");
  return value;
}
async function load() {
  loading.value = true; loadError.value = ""; actionError.value = ""; closeError.value = "";
  try {
    const found = await fetchRoomCase(await token(), props.id);
    if (!alive) return;
    data.value = found; reports.value = found.reports;
    prefill();
    emit("touched", { id: found.id, revision: found.revision, mine: found.mine, assignedTo: found.assignedTo, closedAt: found.closedAt, result: found.result, disposition: found.disposition });
    await nextTick();
    heading.value?.focus({ preventScroll: true });
  } catch (err) {
    if (alive) {
      data.value = null;
      loadError.value = err instanceof ApiError && err.reason === "region" ? "region" : roomModerationError(err, "load");
    }
  } finally { if (alive) loading.value = false; }
}
async function loadMore() {
  if (busy.value || !data.value) return;
  busy.value = true; actionError.value = "";
  try {
    const next = await fetchRoomCase(await token(), props.id, reports.value.length);
    if (!alive) return;
    const have = new Set(reports.value.map((r) => r.id));
    reports.value = [...reports.value, ...next.reports.filter((r) => !have.has(r.id))];
    data.value.reportsHasNext = next.reportsHasNext;
  } catch (err) { if (alive) actionError.value = roomModerationError(err, "action"); }
  finally { if (alive) busy.value = false; }
}

const name = computed(() => data.value ? caseTarget(data.value) : "");
const overdue = computed(() => !!data.value && data.value.dueAt <= now.value);
const takeOver = computed(() => !!data.value && !data.value.mine && !!data.value.assignedTo && (data.value.canTakeOver || overdue.value));
const claimOperation = operations();
async function claim() {
  const item = data.value;
  if (!item || busy.value) return;
  busy.value = true; actionError.value = "";
  try {
    const { revision } = await claimRoomCase(await token(), item.id, { revision: item.revision, operationId: claimOperation([item.id, item.revision]) });
    if (!alive) return;
    Object.assign(item, { revision, mine: true, canTakeOver: false });
    emit("touched", { id: item.id, revision, mine: true, canTakeOver: false });
    await nextTick();
    // 按鈕收掉了：焦點放回案件開頭，接下來是看對話
    heading.value?.focus({ preventScroll: true });
  } catch (err) { if (alive) actionError.value = roomModerationError(err, "action"); }
  finally { if (alive) busy.value = false; }
}

/* ---- 對話 ---- */
/** 同一個人可能送了不只一份：照代號編號，不露出帳號 */
const reporterNumbers = computed(() => new Map([...new Set(reports.value.map((r) => r.reporterCode))].map((code, i) => [code, i + 1])));
const reporterOf = (report: RoomCaseReport) => t("roomReview.reporter", { n: reporterNumbers.value.get(report.reporterCode) });
const lines = (report: RoomCaseReport) => report.evidencePurged ? [] : report.evidence?.messages ?? [];
function speaker(line: EvidenceLine, report: RoomCaseReport) {
  if (line.fromAi || line.speakerRole === "ai") return t("roomReview.talk.ai");
  if (line.speakerRole === "target") return t("roomReview.talk.target");
  if (line.speakerRole === "reporter") return reporterOf(report);
  return t("roomReview.talk.other", { n: Number(line.speakerRole.slice("other_".length)) || 0 });
}
const unconfirmed = (line: EvidenceLine) => !line.fromAi && line.confirmedHumanInput !== true;
const isHit = (line: EvidenceLine, report: RoomCaseReport) => report.anchorSeq !== null && line.seq === report.anchorSeq;

/* ---- 結案 ---- */
const result = ref<RoomResult>("upheld");
const penalty = ref<RoomDisposition>("room_mute_1h");
const abusive = ref<string[]>([]);
const reason = ref("");
const closeError = ref("");
/** 預填的那一句：沒有改過才跟著結果換，改過就是審核員自己的字 */
let suggested = "";
function prefill() {
  const next = t(`roomReview.reason.${result.value}.${mainReason(reports.value)}`);
  if (!reason.value.trim() || reason.value === suggested) reason.value = next;
  suggested = next;
}
watch(result, prefill);
const gone = computed(() => !data.value?.targetHandle);
const disposition = computed<RoomDisposition>(() => result.value === "dismissed" || gone.value ? "none" : penalty.value);
const past = computed(() => {
  const history = data.value?.targetMuteHistory;
  if (!history) return "";
  if (!history.count || !history.lastDuration || !history.lastAt) return t("roomReview.close.pastNone");
  return t("roomReview.close.past", { n: history.count, span: muteLabel(history.lastDuration), date: monthDayOf(history.lastAt) }, history.count);
});
const closeOperation = operations();

async function close() {
  const item = data.value;
  const note = reason.value.trim();
  if (!item || busy.value || !note) return;
  const mute = muteOf(disposition.value);
  const span = mute ? muteLabel(mute) : "";
  const longer = mute && item.targetRoomMuteUntil && item.targetRoomMuteUntil > Date.now() + ROOM_MUTES[mute] ? item.targetRoomMuteUntil : null;
  const ok = await confirmDialog({
    title: mute && !longer ? t("roomReview.confirm.muteTitle", { name: name.value, span }) : t("roomReview.confirm.title"),
    message: longer ? t("roomReview.confirm.longer", { name: name.value, time: dateTime(longer), span })
      : mute ? t("roomReview.confirm.mute", { name: name.value, span }) : t("roomReview.confirm.body"),
    confirmText: t("roomReview.close.submit"), cancelText: t("roomReview.confirm.back"), danger: true, dangerAppearance: "subdued",
  });
  if (!ok || !alive || busy.value) return;
  busy.value = true; closeError.value = "";
  const input: CloseInput & { revision: number } = {
    result: result.value, disposition: disposition.value, internalNote: note, revision: item.revision,
    ...(result.value === "dismissed" && abusive.value.length ? { abusiveReportIds: [...abusive.value].sort() } : {}),
  };
  try {
    await closeRoomCase(await token(), item.id, { ...input, operationId: closeOperation(input) });
    if (alive) emit("closed");
  } catch (err) {
    if (!alive) return;
    const kind = roomModerationError(err, "action");
    // 處分現任審核員要主管：伺服器回同一個「沒有權限」，有選處分時就是這個原因
    closeError.value = kind === "forbidden" && err instanceof ApiError && err.code === "moderation_forbidden" && mute ? "staff" : kind === "action" ? "failed" : kind;
  } finally { if (alive) busy.value = false; }
}
const closeMessage = computed(() => ["failed", "conflict"].includes(closeError.value) ? t(`roomReview.close.${closeError.value}`)
  : closeError.value === "staff" ? t("roomReview.close.staff", { name: name.value }) : closeError.value ? t(`roomReview.error.${closeError.value}`) : "");

const canMute = computed(() => isManagerRole(reviewer.role) && !!data.value?.targetHandle);
function muted(until: number | null) {
  if (data.value) data.value.targetRoomMuteUntil = until ?? undefined;
  muting.value = false;
}
const closedOutcome = computed(() => {
  if (data.value?.result !== "upheld") return t("roomReview.outcome.dismissed");
  const mute = muteOf(data.value.disposition);
  return [t("roomReview.outcome.upheld"), mute ? t("roomReview.outcome.mute", { span: muteLabel(mute) }) : t("roomReview.outcome.none")].join(t("roomReview.separator"));
});
onMounted(load);
</script>

<template>
  <article class="case" :aria-busy="loading">
    <RouterLink class="btn btn--ghost case__back" :to="back" data-testid="room-case-back">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
      {{ $t("roomReview.back") }}
    </RouterLink>
    <div v-if="loading && !data" class="case__wait"><div class="ghost" /><div class="ghost" /></div>
    <div v-else-if="loadError === 'age' || loadError === 'region'" class="notice" role="status">
      <p>{{ $t(loadError === "region" ? "roomReview.locked.regionOne" : "roomReview.error.age") }}</p>
      <RouterLink v-if="loadError === 'age'" class="btn btn--sm" :to="lp('/settings/content')">{{ $t("roomReview.locked.action") }}</RouterLink>
    </div>
    <div v-else-if="loadError" class="notice notice--error" role="alert">
      <p>{{ $t(`roomReview.error.${loadError}`) }}</p>
      <button v-if="loadError === 'load'" type="button" class="btn btn--sm" @click="load">{{ $t("roomReview.reload") }}</button>
    </div>
    <template v-else-if="data">
      <header class="case__head">
        <h3 ref="heading" tabindex="-1">{{ name }}<span v-if="data.restricted" class="case__tag">R18</span></h3>
        <p class="muted">{{ [caseCard(data), $t("roomReview.count", { n: data.count }, data.count), data.roomEndedAt ? $t("roomReview.roomEnded") : $t("roomReview.roomOpen")].join($t("roomReview.separator")) }}</p>
        <RoomCaseCode v-if="data.shortCode" :code="data.shortCode" />
        <dl class="case__facts">
          <template v-if="data.closedAt">
            <div><dt>{{ $t("roomReview.fact.closed") }}</dt><dd>{{ dateTime(data.closedAt) }}</dd></div>
            <div><dt>{{ $t("roomReview.fact.outcome") }}</dt><dd>{{ closedOutcome }}</dd></div>
            <div v-if="data.internalNote"><dt>{{ $t("roomReview.fact.reason") }}</dt><dd class="case__text">{{ data.internalNote }}</dd></div>
          </template>
          <div v-else>
            <dt>{{ $t("roomReview.fact.due") }}</dt>
            <dd class="case__due" :class="{ case__late: overdue }">{{ $t("roomReview.due.at", { time: monthDayTime(data.dueAt), span: $t(overdue ? "roomReview.due.late" : "roomReview.due.left", { span: spanLabel(data.dueAt - now) }).replace(/ /g, "\u00a0") }) }}</dd>
          </div>
          <div v-if="!data.closedAt || data.assignedTo"><dt>{{ $t("roomReview.fact.by") }}</dt><dd>{{ data.mine ? $t("roomReview.me") : data.assignedTo ?? $t("roomReview.nobody") }}</dd></div>
          <div>
            <dt>{{ $t("roomReview.fact.mute") }}</dt>
            <dd class="case__mute">{{ data.targetRoomMuteUntil ? $t("roomReview.fact.muteUntil", { time: dateTime(data.targetRoomMuteUntil) }) : $t("roomReview.fact.muteNone") }}
              <button v-if="canMute" type="button" class="btn btn--sm" data-testid="room-mute-open" @click="muting = true">{{ $t("roomReview.mute.open") }}</button>
            </dd>
          </div>
        </dl>
      </header>

      <div v-if="!data.closedAt && !data.mine" class="case__claim">
        <p v-if="data.assignedTo" class="notice">{{ $t(overdue ? "roomReview.overdue" : takeOver ? "roomReview.othersManager" : "roomReview.others", { name: data.assignedTo }) }}</p>
        <button v-if="!data.assignedTo || takeOver" type="button" class="btn btn--primary" :disabled="busy" data-testid="room-case-claim" @click="claim">{{ $t(data.assignedTo ? "roomReview.takeOver" : "roomReview.claim") }}</button>
      </div>
      <div v-if="actionError" class="notice notice--error" role="alert">
        <p>{{ $t(`roomReview.error.${actionError}`) }}</p>
        <button v-if="actionError === 'conflict'" type="button" class="btn btn--sm" @click="load">{{ $t("roomReview.reload") }}</button>
      </div>

      <div class="case__reports">
        <details v-for="(report, i) in reports" :key="report.id" class="case__report" :open="i === 0" :data-report="report.id">
          <summary>
            <strong>{{ reporterOf(report) }}</strong><span>{{ $t(`rooms.reason.${report.reason}`) }}</span><time>{{ monthDayTime(report.createdAt) }}</time>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
          </summary>
          <div class="case__body">
            <p v-if="report.abusiveFlag" class="muted">{{ $t("roomReview.abusiveMarked") }}</p>
            <p v-if="report.note" class="notice case__text"><small>{{ $t("roomReview.reporterNote") }}</small>{{ report.note }}</p>
            <p v-if="!lines(report).length" class="notice">{{ $t("roomReview.purged") }}</p>
            <template v-else>
              <p v-if="report.anchorSeq === null" class="notice">{{ $t("roomReview.noAnchor") }}</p>
              <ol class="talk" data-pet-avoid>
                <li v-for="line in lines(report)" :key="line.seq" :class="{ 'talk--target': line.speakerRole === 'target' && !line.fromAi, 'talk--ai': line.fromAi, 'talk--hit': isHit(line, report) }">
                  <p class="talk__meta">
                    <strong>{{ speaker(line, report) }}</strong>
                    <span v-if="line.asLead && !line.fromAi" class="case__tag">{{ $t("roomReview.talk.lead") }}</span>
                    <span v-if="unconfirmed(line)" class="case__tag">{{ $t("roomReview.talk.unconfirmed") }}</span>
                    <time>{{ hourMinute(line.at) }}</time>
                  </p>
                  <p class="case__text">{{ line.text }}</p>
                  <p v-if="line.truncated" class="subtle">{{ $t("roomReview.talk.cut") }}</p>
                  <p v-if="isHit(line, report)" class="talk__hit">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 21V4h11l-2 4 2 4H6" /></svg>
                    {{ $t("roomReview.talk.hit") }}
                  </p>
                </li>
              </ol>
              <p v-if="lines(report).some(unconfirmed)" class="notice">{{ $t("roomReview.talk.hint") }}</p>
            </template>
          </div>
        </details>
        <button v-if="data.reportsHasNext" type="button" class="btn" :disabled="busy" @click="loadMore">{{ $t("roomReview.moreReports") }}</button>
      </div>

      <form v-if="data.mine && !data.closedAt" class="close" data-pet-avoid data-testid="room-case-close" @submit.prevent="close">
        <h4>{{ $t("roomReview.close.title") }}</h4>
        <fieldset>
          <legend>{{ $t("roomReview.close.result") }}</legend>
          <label v-for="key in (['upheld', 'dismissed'] as const)" :key="key" class="pickbox">
            <input v-model="result" type="radio" name="room-result" :value="key" />
            <span>{{ $t(`roomReview.outcome.${key}`) }}<small>{{ $t(`roomReview.close.${key}Hint`) }}</small></span>
          </label>
        </fieldset>
        <p v-if="result === 'upheld' && gone" class="notice">{{ $t("roomReview.close.goneHint") }}</p>
        <fieldset v-else-if="result === 'upheld'" data-testid="room-penalty">
          <legend>{{ $t("roomReview.close.penalty") }}</legend>
          <p v-if="past" class="close__past">{{ past }}</p>
          <div class="close__lengths">
            <label class="pickbox"><input v-model="penalty" type="radio" name="room-penalty" value="none" /><span>{{ $t("roomReview.outcome.none") }}</span></label>
            <label v-for="key in ROOM_MUTE_KEYS" :key="key" class="pickbox"><input v-model="penalty" type="radio" name="room-penalty" :value="`room_mute_${key}`" /><span>{{ muteLabel(key) }}</span></label>
          </div>
          <p class="subtle">{{ $t("roomReview.close.penaltyHint") }}</p>
        </fieldset>
        <fieldset v-else data-testid="room-abusive">
          <legend>{{ $t("roomReview.close.abusive") }}</legend>
          <label v-for="report in reports" :key="report.id" class="pickbox">
            <input v-model="abusive" type="checkbox" :value="report.id" />
            <span>{{ reporterOf(report) }}<small>{{ $t(`rooms.reason.${report.reason}`) }}{{ $t("roomReview.separator") }}{{ monthDayTime(report.createdAt) }}</small></span>
          </label>
        </fieldset>
        <label class="close__reason"><span>{{ $t("roomReview.fact.reason") }}</span>
          <textarea v-model="reason" class="input" rows="3" autocomplete="off" required :maxlength="ROOM_REASON_MAX" />
        </label>
        <p class="notice">{{ $t("roomReview.close.reasonHint") }}</p>
        <div v-if="closeMessage" class="notice notice--error" role="alert">
          <p>{{ closeMessage }}</p>
          <button v-if="closeError === 'conflict'" type="button" class="btn btn--sm" data-testid="room-case-reload" @click="load">{{ $t("roomReview.reload") }}</button>
        </div>
        <button type="submit" class="btn btn--primary" :disabled="busy || !reason.trim()" data-testid="room-case-submit">{{ $t("roomReview.close.submit") }}</button>
      </form>
      <RoomMuteSheet v-if="muting && data.targetHandle" :handle="data.targetHandle" :name="name" :until="data.targetRoomMuteUntil ?? null" @close="muting = false" @changed="muted" />
    </template>
  </article>
</template>

<style scoped src="./pickbox.css"></style>
<style scoped>
.case { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--s-4); padding: var(--s-5); }
.case p { margin: 0; }
.case__back { display: none; justify-self: start; margin: calc(-1 * var(--s-2)) 0 calc(-1 * var(--s-2)) calc(-1 * var(--s-3)); }
.case__wait { display: grid; gap: var(--s-3); }
.case__wait .ghost { height: 120px; border-radius: var(--r-md); }
.case .notice { display: grid; gap: var(--s-2); justify-items: start; line-height: 1.6; }
.case__head { display: grid; gap: var(--s-1); }
.case__head h3 { margin: 0; display: flex; align-items: center; gap: var(--s-2); font-size: 20px; font-weight: 700; overflow-wrap: anywhere; outline: none; }
.case__facts { display: grid; gap: var(--s-1); margin: var(--s-2) 0 0; font-size: 14px; }
.case__facts > div { display: grid; grid-template-columns: 9em minmax(0, 1fr); gap: var(--s-3); align-items: baseline; }
.case__facts dt { color: var(--text-2); }
.case__facts dd { margin: 0; overflow-wrap: anywhere; }
.case__mute { display: flex; align-items: center; flex-wrap: wrap; gap: var(--s-2) var(--s-3); }
.case__due { word-break: keep-all; }
.case__late { color: var(--danger); font-weight: 600; }
.case__tag { flex: none; padding: 0 8px; border-radius: var(--r-sm); background: var(--surface-2); color: var(--text-2); font-size: 12px; font-weight: 500; line-height: 1.7; }
.case__claim { display: grid; gap: var(--s-3); justify-items: start; }
.case__text { white-space: pre-wrap; overflow-wrap: anywhere; }
.case__report { border-top: 1px solid var(--line); }
.case__report summary { display: flex; align-items: center; gap: var(--s-3); min-height: 48px; font-size: 14px; cursor: pointer; list-style: none; }
.case__report summary::-webkit-details-marker { display: none; }
.case__report summary strong { font-weight: 600; }
.case__report summary span { flex: 1; min-width: 0; }
.case__report summary time { color: var(--text-2); font-size: 13px; }
.case__report summary svg { flex: none; }
.case__report[open] summary svg { transform: rotate(180deg); }
.case__body { display: grid; gap: var(--s-3); padding-bottom: var(--s-4); }
.case__body small { display: block; font-size: 13px; color: var(--text-2); }
.talk { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--s-3); font-size: 15px; line-height: 1.6; }
.talk__meta { display: flex; align-items: center; flex-wrap: wrap; gap: 2px var(--s-2); font-size: 13px; color: var(--text-2); }
.talk__meta strong { font-weight: 600; }
.talk__meta time { margin-inline-start: auto; }
.talk--target .talk__meta strong { color: var(--text); }
.talk--ai { color: var(--text-2); }
.talk--hit { padding: var(--s-3); border-radius: var(--r-md); box-shadow: 0 0 0 2px var(--danger); }
.talk__hit { display: flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600; color: var(--danger); }
.close { display: grid; gap: var(--s-4); padding-top: var(--s-4); border-top: 1px solid var(--line); }
.close h4 { margin: 0; font-size: 17px; font-weight: 600; }
.close fieldset { display: grid; gap: var(--s-2); margin: 0; padding: 0; border: 0; min-width: 0; }
.close legend { padding: 0; margin-bottom: var(--s-2); font-size: 14px; font-weight: 600; }
.close__past { font-size: 14px; }
.close__lengths { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--s-2); }
.close__reason { display: grid; gap: 6px; font-size: 14px; font-weight: 600; }
.close__reason textarea { font-weight: 400; }
.close > .btn { justify-self: end; min-width: 120px; }
@media (max-width: 480px) { .close__lengths { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 860px) {
  .case { padding: var(--s-4); }
  .case__back { display: inline-flex; height: var(--h-lg); }
  .case__claim .btn--primary, .close > .btn { justify-self: stretch; height: var(--h-lg); }
  .case__mute .btn { height: var(--h-lg); }
  .case__facts > div { grid-template-columns: 7.5em minmax(0, 1fr); }
}
</style>
