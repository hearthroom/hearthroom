<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount } from "vue";
import ModerationDraftHint from "./ModerationDraftHint.vue";
import { draftStore } from "@/lib/moderation-drafts";
import { currentProvider } from "@/lib/provider";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { useSession } from "@/lib/session";
import { useLocalePath } from "@/lib/use-locale";
import { communityRequest } from "@/lib/community";
import { confirmDialog } from "@/lib/confirm";
import { reportCardName } from "@/lib/card-reports";
import { dateTime } from "@/lib/format";
import { REPORT_QUEUE_API, reportErrorKey, type ReportDetail } from "@/lib/card-reports";
import type { CardReportResult } from "../../../shared/card-reports";

const props = defineProps<{ cardId: string; groupId?: string; loadingAction?: boolean; actionState?: unknown; reset?:number }>();
const emit=defineEmits<{busy:[value:boolean];verified:[value:boolean];discard:[key:string];taken:[]}>();
const route = useRoute();
const router = useRouter();
const session = useSession();
const { lp } = useLocalePath();
const { t, locale } = useI18n();
const detail = ref<ReportDetail | null>(null);
const loading = ref(false);
const busy = ref(false);
const error = ref("");
const outcome = ref<CardReportResult | "">("");
const internal = ref("");
const message = ref("");
const page = ref(0);
const restored = ref(false);
const drafts = computed(()=>draftStore(currentProvider()+":"+session.me?.accountNumId));
const draftKey = computed(()=>detail.value ? "rep:"+detail.value.id : "");
const restoring = ref(false);
const canEdit = computed(()=>!readonly.value && !(props.groupId && (!detail.value || loading.value)) && !busy.value);
function restoreForm() {
  restoring.value=true;
  const draft=drafts.value.get(draftKey.value);
  restored.value=!!draft;
  outcome.value=draft?.outcome??"";internal.value=draft?.internal??"";message.value=draft?.message??"";
  restoring.value=false;
}
function discard() {
  drafts.value.put(draftKey.value);
  restoreForm();
  emit("discard",draftKey.value);
}
watch(()=>props.reset,restoreForm);
watch([internal,message,outcome],()=>{
  if(restoring.value || !draftKey.value || !detail.value?.mine)return;
  const reason=drafts.value.get(draftKey.value)?.reason;
  drafts.value.put(draftKey.value,reason||internal.value||message.value||outcome.value?
    {reason,internal:internal.value,message:message.value,outcome:outcome.value}:undefined);
},{flush:"sync"});
watch(busy,value=>emit("busy",value),{flush:"sync"});
const readonly = computed(() => !!detail.value && (!!detail.value.closedAt || detail.value.formerHandler || (detail.value.assigned && !detail.value.mine)));
const returnTo = computed(() => ({
  path: lp("/review/card-reports"),
  query: { q:route.query.reportQ, tab: route.query.reportTab, reason: route.query.reportReason, sort: route.query.reportSort, offset: route.query.reportOffset },
}));
const path = computed(() => props.groupId ? `${REPORT_QUEUE_API}/${encodeURIComponent(props.groupId)}` : `${REPORT_QUEUE_API}/by-card/${encodeURIComponent(props.cardId)}`);
const actionList = computed(() => detail.value?.actions ?? []);
let generation = 0;
onBeforeUnmount(()=>{generation++;});
// The confirmation restores focus to its opener, which must stay enabled until the request starts.
let confirming = false;
let operation: { signature: string; id: string } | null = null;

async function token() {
  const key = await session.accessToken();
  if (!key) throw new Error("session required");
  return key;
}

async function load(offset = page.value) {
  if (!props.cardId) return;
  const run = ++generation;
  loading.value = true;
  error.value = "";
  try {
    const group = await communityRequest<ReportDetail | null>(`${path.value}?offset=${offset}`, await token());
    if (run !== generation) return;
    const oldId=detail.value?.id;
    detail.value = group && String(group.cardId) === props.cardId ? group : null;
    emit("verified",!!detail.value);
    if(oldId!==detail.value?.id)restoreForm();
    page.value = offset;
  } catch (err) {
    if (run === generation && props.groupId) {
      detail.value=null;emit("verified",false);
      error.value = t(reportErrorKey(err, "queueFailed"));
    }
  } finally { if (run === generation) loading.value = false; }
}

watch([() => props.cardId, () => props.groupId, () => session.me?.accountNumId], () => {
  detail.value = null;
  outcome.value = "";
  internal.value = "";
  message.value = "";
  operation = null;
  void load(0);
}, { immediate: true });
watch(() => props.actionState, () => { if (detail.value?.mine) void load(); });

async function claim() {
  const group = detail.value;
  if (!group || busy.value || props.loadingAction || loading.value || (readonly.value && !group.canTakeOver)) return;
  const run = generation;
  if(confirming)return;
  confirming=true;
  try {
    if (group.canTakeOver) {
      const confirmed=await confirmDialog({
        title:t("cardReports.takeoverTitle"), subject:reportCardName(group.names,locale.value),
        message:t("cardReports.takeoverBody"), confirmText:t("cardReports.takeoverConfirm"),
        cancelText:t("moderation.cancel"), danger:true, dangerAppearance:"subdued",
      });
      if(!confirmed || run!==generation)return;
    }
    busy.value=true;
    const access=await token();
    if(run!==generation)return;
    const updated = await communityRequest<ReportDetail>(REPORT_QUEUE_API + `/${group.id}/claim`, access, "POST", {
      operationId: crypto.randomUUID(), ...(group.canTakeOver ? {revision:group.revision} : {}),
    });
    if (run === generation) {
      page.value = 0; detail.value = updated; error.value = "";
      if(group.canTakeOver){ discard();emit("taken"); }
    }
  } catch (err) {
    if (run === generation) {
      await load();
      error.value = group.canTakeOver?t("cardReports.takeoverFailed"):t(reportErrorKey(err, "claimConflict"));
    }
  } finally { confirming=false;busy.value = false; }
}

async function close() {
  const group = detail.value;
  if (!group?.mine || group.closedAt || !outcome.value || !internal.value.trim() || confirming || busy.value || loading.value) return;
  const run = generation;
  confirming = true;
  error.value = "";
  try {
    const confirmed = await confirmDialog({
      title: t("cardReports.confirmTitle"), subject: reportCardName(group.names, locale.value),
      detail: t(`cardReports.result.${outcome.value}`),
      message: t("cardReports.confirmImpact", { count: group.players }, group.players),
      cancelText: t("cardReports.editAgain"), confirmText: t("cardReports.confirm"),
      danger: true, dangerAppearance: "subdued",
    });
    if (!confirmed || run !== generation) return;
    busy.value = true;
    const body = { revision: group.revision, result: outcome.value, note: internal.value.trim(), message: message.value.trim() };
    const signature = JSON.stringify([group.id, body]);
    if (operation?.signature !== signature) operation = { signature, id: crypto.randomUUID() };
    const access=await token();
    if(run!==generation)return;
    const updated = await communityRequest<ReportDetail>(REPORT_QUEUE_API + `/${group.id}/close`, access, "POST", { ...body, operationId: operation.id });
    if (run !== generation) return;
    detail.value = updated;
    discard();
    await router.push(returnTo.value);
  } catch (err) {
    if (run === generation) error.value = t(reportErrorKey(err, "closeFailed"));
  } finally {
    confirming = false;
    busy.value = false;
  }
}
</script>

<template>
 <div class="desk-column">
  <div v-if="(props.groupId || detail) && error" class="notice notice--error" role="alert">
    {{ error }} <button type="button" class="btn btn--sm" :disabled="busy" @click="load()">{{ t("cardReports.reloadCase") }}</button>
  </div>
  <template v-if="detail">
    <div class="notice report-context">
      <span>{{ detail.closedAt ? t("cardReports.caseRecord") : t("cardReports.context", { count: detail.count }, detail.count) }}</span>
      <RouterLink class="link" :to="returnTo">{{ t("cardReports.backQueue") }}</RouterLink>
    </div>
    <section class="report-case" aria-labelledby="report-case-heading" :aria-busy="loading">
      <h3 id="report-case-heading">{{ detail.closedAt ? t("cardReports.caseRecord") : t("cardReports.panel", { count: detail.count }) }}</h3>
      <p class="subtle">{{ t("cardReports.handler") }} {{ detail.assignee || t("cardReports.unassigned") }} · {{ t("cardReports.dueAt") }} {{ dateTime(detail.dueAt) }}</p>
      <p class="subtle">{{ t("cardReports.detailsHint") }}</p>
      <article v-for="item in detail.reports" :key="item.id" class="report-case__receipt">
        <strong>{{ t(`cardReports.reason.${item.reason}`) }}</strong>
        <p class="subtle">{{ t("cardReports.reporterCode") }} <code>{{ item.reporterCode }}</code> · {{ dateTime(item.createdAt) }}</p>
        <p class="subtle">{{ t("cardReports.dueAt") }} {{ dateTime(item.dueAt) }}</p>
        <p class="report-case__note">{{ item.note || t("cardReports.noDetails") }}</p>
      </article>
      <div v-if="page || detail.hasNext" class="report-case__actions">
        <button class="btn" type="button" :disabled="!page || loading" @click="load(page - 30)">{{ t("pager.prev") }}</button>
        <button class="btn" type="button" :disabled="!detail.hasNext || loading" @click="load(page + 30)">{{ t("pager.next") }}</button>
      </div>
    </section>
  </template>
  <details v-if="detail?.content" :open="!!props.groupId" class="report-content">
    <summary>{{ t("cardReports.cardContent") }}</summary>
    <p class="subtle">{{ t("cardReports.cardContentHint") }}</p>
    <strong>{{ reportCardName(detail.content.names,locale) }}</strong>
    <p>{{ detail.content.tags.join(' · ') }}</p>
    <p v-for="(summary,lang) in detail.content.summaries" :key="lang" class="report-case__note">{{summary}}</p>
    <p class="report-case__note">{{detail.content.welcome}}</p>
    <RouterLink :to="lp('/cards/'+props.cardId)" target="_blank" rel="noopener noreferrer" class="link">{{t("cardReports.openCardPage")}}</RouterLink>
  </details>
  <slot name="info" :read-only="!canEdit" />
 </div>
 <div class="desk-column">
  <section v-if="detail" class="report-case" :aria-label="t(detail.closedAt ? 'cardReports.caseRecord' : 'cardReports.close')">
    <template v-if="detail.closedAt">
      <h3>{{ t("cardReports.caseRecord") }}</h3>
      <p>{{ t(`cardReports.result.${detail.result}`) }} · {{ dateTime(detail.closedAt) }} · {{ detail.assignee }}</p>
      <p>{{ t("cardReports.dispositionLabel") }} {{ t(`cardReports.disposition.${detail.disposition}`) }}</p>
      <p v-if="detail.internalNote" class="report-case__note">{{ detail.internalNote }}</p>
      <p v-if="detail.message" class="report-case__note">{{ detail.message }}</p>
    </template>
    <template v-else-if="detail.canTakeOver">
      <p>{{t("cardReports.takeoverNote",{reviewer:detail.assignee||t("cardReports.unassigned"),duration:new Intl.NumberFormat(locale,{style:'unit',unit:'hour',unitDisplay:'short'}).format(Math.max(1,Math.ceil((Date.now()-detail.dueAt)/3600000)))})}}</p>
      <button data-takeover class="btn btn--primary" type="button" :disabled="busy||loading||props.loadingAction" @click="claim">{{t("cardReports.takeover")}}</button>
    </template>
    <p v-else-if="readonly" class="notice">{{ t("cardReports.heldBy", { reviewer: detail.assignee || t("cardReports.unassigned") }) }}</p>
    <button v-else-if="!detail.assigned" type="button" class="btn btn--primary" :disabled="busy" @click="claim">{{ t("cardReports.claim") }}</button>
    <form v-else class="report-case" @submit.prevent="close">
      <h3>{{ t("cardReports.close") }}</h3>
      <div>
        <strong>{{ t("cardReports.actions") }}</strong>
        <p v-if="!actionList.length" class="subtle">{{ t("cardReports.noActions") }}</p>
        <ul v-else><li v-for="action in actionList" :key="action">{{ t(`cardReports.disposition.${action}`) }}</li></ul>
      </div>
      <fieldset :disabled="busy" class="report-case__result">
        <legend>{{ t("cardReports.outcome") }}</legend>
        <label v-for="value in ['upheld', 'dismissed']" :key="value">
          <input v-model="outcome" type="radio" name="card-report-outcome" :value="value" />
          <span><strong>{{ t(`cardReports.close.${value}`) }}</strong><br />{{ t(`cardReports.closeDescription.${value}`) }}</span>
        </label>
      </fieldset>
      <p v-if="outcome === 'upheld' && !actionList.length" class="notice">{{ t("cardReports.noActionWarning") }}</p>
      <label>{{ t("cardReports.internalNote") }} <textarea autocomplete="off" v-model="internal" class="input" rows="3" maxlength="2000" required :disabled="busy" /></label>
      <label>{{ t("cardReports.message") }} <textarea autocomplete="off" v-model="message" class="input" rows="2" maxlength="180" :disabled="busy" /></label>
      <small class="subtle">{{ message.length }} / 180</small>
      <p class="subtle">{{ t("cardReports.messageHint") }} {{ t("cardReports.messageDefault") }}</p>
      <ModerationDraftHint :restored="restored" :dirty="!!drafts.get(draftKey)" :busy="busy||!!props.loadingAction" @clear="discard"/>
      <button type="submit" class="btn btn--primary" :disabled="busy || loading || props.loadingAction || !outcome || !internal.trim()">{{ t("cardReports.close") }}</button>
    </form>
  </section>
  <slot :read-only="!canEdit" />
 </div>
</template>

<style scoped>
.report-content summary {cursor:pointer;font-weight:600;}
.report-case { display: grid; min-width: 0; gap: var(--s-2); padding-block: var(--s-3); }
.report-case h3, .report-case p { margin: 0; overflow-wrap: anywhere; }
.report-case textarea { width: 100%; }
.report-case__receipt { border-top: 1px solid var(--line); padding-block: var(--s-2); display: grid; gap: var(--s-1); }
.report-case__note { white-space: pre-wrap; }
.report-context, .report-case__actions { display: flex; align-items: center; gap: var(--s-2); justify-content: space-between; flex-wrap: wrap; }
.report-case__result { min-width: 0; margin: 0; border: 1px solid var(--line); border-radius: var(--r-sm); padding: var(--s-2); }
.report-case__result label { display: flex; align-items: flex-start; gap: var(--s-2); padding: var(--s-2); }
.report-case > .btn { justify-self: start; }
.report-context .link { display: inline-flex; align-items: center; color: var(--text); min-height: var(--h-sm); }
@media (max-width: 760px) {
  .report-context .link, .report-case .btn { min-height: var(--h-lg); }
}
</style>
