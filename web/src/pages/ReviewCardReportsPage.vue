<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { useLocalePath } from "@/lib/use-locale";
import { useModerationMode, reviewerName } from "@/lib/moderation-v2";
import ModerationName from "@/components/ModerationName.vue";
import { useSession } from "@/lib/session";
import { communityRequest } from "@/lib/community";
import { currentProvider } from "@/lib/provider";
import { draftStore } from "@/lib/moderation-drafts";
import ModerationSearch from "@/components/ModerationSearch.vue";
import ModerationTile from "@/components/ModerationTile.vue";
import { reportCardName } from "@/lib/card-reports";
import { exportCardReports, reportErrorKey, REPORT_QUEUE_API, type ReportGroup, type ReportStats } from "@/lib/card-reports";
import { CARD_REPORT_REASONS } from "../../../shared/card-reports";
import PresetSheet from "@/components/preset/PresetSheet.vue";

const { t, locale } = useI18n();
const { lp } = useLocalePath();
const route = useRoute();
const router = useRouter();
const session = useSession();
const {mode,v2,check}=useModerationMode();
const tabs = ["open", "mine", "closed", "overdue"] as const;
const reasonKeys = ["minor", ...CARD_REPORT_REASONS.filter(reason => reason !== "minor")];
const sorts = ["priority", "count", "received"];
const tab = computed(() => tabs.find(value => value === route.query.tab) ?? "open");
const reason = computed(() => reasonKeys.find(value => value === route.query.reason) ?? "");
const sort = computed(() => sorts.find(value => value === route.query.sort) ?? "priority");
const offset = computed(() => Math.min(30_000, Math.max(0, Number(route.query.offset) || 0)));
const queue = ref<ReportGroup[]>([]);
const stats = ref<ReportStats | null>(null);
const more = ref(false);
const drafts=computed(()=>draftStore(currentProvider()+":"+session.me?.accountNumId));
const search=computed(()=>typeof route.query.q==="string"?route.query.q.slice(0,100):"");
const counts=computed(()=>({open:stats.value?.pending,mine:stats.value?.mine,closed:stats.value?.closedTotal,overdue:stats.value?.overdue}));
const rangeLabel=computed(()=>queue.value.length?t("moderation.grid.range",{from:offset.value+1,to:offset.value+queue.value.length}):"");
const skeleton=ref(false);
let timer:ReturnType<typeof setTimeout>;
onBeforeUnmount(()=>{generation++;clearTimeout(timer);});
const loading = ref(true);
const error = ref("");
const claiming = ref("");
const canInclude = ref(false);
const exporting = ref(false);
const exportOpen = ref(false);
const exportError = ref("");
const range = ref("30");
const fromDate = ref("");
const toDate = ref("");
const includeCode = ref(false);
const duration = (milliseconds: number) => new Intl.NumberFormat(locale.value, {
  style: "unit", unit: milliseconds >= 3_600_000 ? "hour" : "minute", unitDisplay: "short",
}).format(milliseconds >= 3_600_000 ? Math.ceil(milliseconds / 3_600_000) : Math.max(1, Math.ceil(milliseconds / 60_000)));
const statsRows = computed(() => !stats.value ? [] : [
  [t("cardReports.pending"), stats.value.pending],
  [t("cardReports.priority"), stats.value.priority],
  [t("cardReports.dueSoon"), stats.value.dueSoon],
  [t("cardReports.overdue"), stats.value.overdue],
  [t("cardReports.recentClosed", { days: 7 }, 7), stats.value.closed],
  [t("cardReports.median"), stats.value.medianMs === null ? "—" : duration(stats.value.medianMs)],
]);
function reasonLabel(key: string) {
  return t(key === "minor" ? "cardReports.priority" : key === "cover" ? "cardReports.coverShort" : `cardReports.reason.${key}`);
}
function filter(query: Record<string, string | undefined>) {
  void router.replace({ query: { ...route.query, offset: undefined, ...query } });
}
async function token() {
  const access = await session.accessToken();
  if (!access) throw new Error("session required");
  return access;
}
let generation = 0;
async function load() {
  const run = ++generation;
  clearTimeout(timer);skeleton.value=false;
  timer=setTimeout(()=>skeleton.value=true,200);
  loading.value = true;
  error.value = "";
  const q = new URLSearchParams({ tab: tab.value, sort: sort.value, offset: String(offset.value) });
  if(search.value)q.set("q",search.value);
  if (reason.value) q.set("reason", reason.value);
  try {
    const access = await token();
    const [data, summary, settings] = await Promise.all([
      communityRequest<{ items: ReportGroup[]; hasNext: boolean }>(`${REPORT_QUEUE_API}?${q}`, access),
      communityRequest<ReportStats>(REPORT_QUEUE_API + "/stats", access),
      tab.value === "closed" ? communityRequest<{ canEdit: boolean }>(REPORT_QUEUE_API + "/settings", access).catch(() => null) : null,
    ]);
    if (run !== generation) return;
    queue.value = data.items;
    more.value = data.hasNext;
    stats.value = summary;
    canInclude.value = settings?.canEdit === true;
  } catch {
    if (run === generation) error.value = t("cardReports.queueFailed");
  } finally {
    if (run === generation) {loading.value = false;clearTimeout(timer);skeleton.value=false;}
  }
}
watch([tab, reason, sort, offset, search, () => session.me?.accountNumId], () => {
  queue.value = [];
  stats.value = null;
  more.value = false;
  includeCode.value = false;
  void load();
}, { immediate: true });

async function open(group: ReportGroup) {
  if (claiming.value) return;
  const run=generation;
  claiming.value = group.id;
  error.value = "";
  try {
    if (!v2.value && !group.formerHandler && !group.assigned && !group.closedAt && !group.restricted) {
      await communityRequest(REPORT_QUEUE_API + `/${group.id}/claim`, await token(), "POST", { operationId: crypto.randomUUID() });
    }
    if(run!==generation)return;
    await router.push({ path: lp("/review/cards"), query: {
      q: String(group.cardId), reportQ: search.value||undefined, report: group.id, ...(tab.value !== "open" ? { reportTab: tab.value } : {}),
      ...(reason.value ? { reportReason: reason.value } : {}), ...(sort.value !== "priority" ? { reportSort: sort.value } : {}),
      ...(offset.value ? { reportOffset: String(offset.value) } : {}),
    } });
  } catch {
    await load();
    error.value = t("cardReports.claimConflict");
  } finally { claiming.value = ""; }
}

const cols = computed(() => ["caseNumber", "cardNumber", "reasonLabel", "sort.count", "receivedAt", "claimedAt",
  "handler", "closedAt", "outcome", "dispositionLabel", "missed", ...(includeCode.value && canInclude.value ? ["reporterCode"] : [])]);
function beginExport() {
  includeCode.value = false;
  exportError.value = "";
  range.value = "30";
  exportOpen.value = true;
}
async function download() {
  if (exporting.value) return;
  exporting.value = true;
  exportError.value = "";
  const now = Date.now();
  const from = range.value === "custom" ? new Date(fromDate.value + "T00:00:00").getTime() : now - Number(range.value) * 86_400_000;
  const lastDay = new Date(toDate.value + "T00:00:00");
  lastDay.setDate(lastDay.getDate() + 1);
  const to = range.value === "custom" ? lastDay.getTime() : now + 1;
  try {
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > 31 * 86_400_000) {
      exportError.value = t("cardReports.exportRange");
      return;
    }
    await exportCardReports(await token(), { from, to, includeCode: canInclude.value && includeCode.value });
    exportOpen.value = false;
  } catch (err) { exportError.value = t(reportErrorKey(err, "exportFailed")); }
  finally { exporting.value = false; }
}
</script>

<template>
  <section class="report-queue" :aria-label="t('cardReports.staffTitle')" :aria-busy="loading">
    <ModerationName v-if="v2" />
    <div v-if="mode==='failed'" role="alert" class="notice notice--error">{{ t('state.loadFailed') }} <button class="btn" @click="check">{{ t('review.refresh') }}</button></div>
    <dl v-if="statsRows.length" class="panel report-queue__stats">
      <div v-for="[label, value] in statsRows" :key="label">
        <dt data-pet-avoid>{{ label }}</dt>
        <dd data-pet-avoid>
          <button v-if="label===t('cardReports.overdue')" type="button" class="btn btn--sm" @click="filter({tab:'overdue'})">{{value}}</button>
          <template v-else>{{ value }}</template>
        </dd>
      </div>
    </dl>
    <div class="report-queue__toolbar">
      <div class="seg" role="group" :aria-label="t('cardReports.outcome')">
        <button v-for="item in tabs" :key="item" type="button" class="btn" :aria-pressed="tab === item" @click="filter({ tab: item === 'open' ? undefined : item })">
          {{ t(item === "open" ? "cardReports.pending" : item === "mine" ? "cardReports.mineTab" : item === "overdue" ? "cardReports.overdue" : "cardReports.closed") }}
          <span :class="{'report-queue__critical':item==='overdue'&&counts.overdue}">{{counts[item]??'—'}}</span>
        </button>
      </div>
      <button v-if="tab === 'closed'" class="btn" type="button" @click="beginExport">{{ t("cardReports.export") }}</button>
    </div>
    <p v-if="tab==='overdue'" class="subtle">{{t('cardReports.overdueTabHint')}}</p>
    <ModerationSearch tab="reports" :q="search" :range="rangeLabel" :loading="loading" @apply="value=>filter({q:value||undefined})"/>
    <div class="report-queue__toolbar">
      <div class="report-queue__filters" role="group" :aria-label="t('cardReports.reasonLabel')">
        <button v-for="item in ['', ...reasonKeys]" :key="item" class="btn btn--sm" type="button" :aria-pressed="reason === item" @click="filter({ reason: item || undefined })">
          {{ item ? reasonLabel(item) : t("cardReports.allReasons") }}
        </button>
      </div>
      <label v-if="tab !== 'closed' && tab !== 'overdue'" class="report-queue__sort">{{ t("cardReports.sort") }}
        <select class="input" :value="sort" @change="filter({ sort: ($event.target as HTMLSelectElement).value })">
          <option v-for="item in sorts" :key="item" :value="item">{{ t(`cardReports.sort.${item}`) }}</option>
        </select>
      </label>
    </div>
    <p v-if="error" class="notice notice--error" role="alert">{{ error }} <button type="button" class="btn btn--sm" @click="load">{{ t("review.refresh") }}</button></p>
    <div v-if="loading" class="report-grid"><template v-if="skeleton"><div v-for="n in 6" :key="n" class="ghost"/></template></div>
    <div v-else-if="!queue.length && !error" class="panel report-queue__empty">
      <p>{{ t(reason||search ? "cardReports.empty.filtered" : `cardReports.empty.${tab}`) }}</p>
      <button v-if="reason||search" class="btn btn--primary" @click="filter({q:undefined, reason:undefined, sort:undefined})">{{ t("cardReports.clearFilters") }}</button>
      <button v-else class="btn" @click="load">{{t('review.refresh')}}</button>
    </div>
    <div v-else-if="!error" class="report-grid">
      <ModerationTile v-for="group in queue" :key="group.id" :data-report-group="group.id" :number="group.cardId"
        :draft="!!drafts.get('rep:'+group.id)" :url="group.artwork" :sensitive="group.coverSensitive" :name="group.restricted?'—':reportCardName(group.names,locale)||t('cardReports.cardUnavailable')"
        :urgent="!group.closedAt&&(group.priority||tab==='overdue')" :disabled="!!claiming || mode==='loading' || mode==='failed'" @click="open(group)">
        <template #meta>
          <span v-if="group.result" class="chip">{{t(`cardReports.result.${group.result}`)}}</span>
          <span v-else class="chip" :class="{'report-queue__critical':tab==='overdue'}">{{t(tab==='overdue'?'cardReports.overdueBy':'cardReports.remaining',{duration:duration(Math.abs(group.dueAt-Date.now()))})}}</span>
        </template>
        <span v-if="group.priority" class="chip report-queue__critical">{{t('cardReports.priority')}}</span>
        <span v-for="item in group.reasons.slice(0,2)" :key="item.reason" class="chip">{{ reasonLabel(item.reason) }} · {{ item.count }}</span>
        <span v-if="group.reasons.length>2" class="chip">+{{group.reasons.length-2}}</span>
        <template #footer>
          <span class="report-line subtle">{{t(group.assigned?'cardReports.reportersAssigned':'cardReports.reportersUnassigned',{count:group.players,name:v2?(reviewerName(group.assignee)||t('moderationV2.unset')):group.assignee||'—'},group.players)}}</span>
          <strong class="report-line" :class="{'can-act':!group.closedAt&&!group.restricted&&!group.formerHandler&&(!group.assigned||group.mine||group.canTakeOver)}">
            {{t(group.closedAt?'cardReports.viewClosed':group.canTakeOver?'cardReports.takeover':group.mine?'cardReports.continue':v2||group.formerHandler||group.assigned||group.restricted?'cardReports.view':'cardReports.claim')}}
          </strong>
        </template>
      </ModerationTile>
    </div>
    <div v-if="rangeLabel||offset" class="report-queue__toolbar pager">
      <button class="btn" type="button" :disabled="loading || !offset" @click="filter({ offset: String(offset - 30) })">{{ t("pager.prev") }}</button>
      <span class="subtle">{{rangeLabel}}</span>
      <button class="btn" type="button" :disabled="loading || !more" @click="filter({ offset: String(offset + 30) })">{{ t("pager.next") }}</button>
    </div>
    <PresetSheet v-if="exportOpen" :title="t('cardReports.exportTitle')" testid="card-report-export" @close="!exporting && (exportOpen = false)">
      <form class="report-queue__export" @submit.prevent="download">
        <label>{{ t("cardReports.dateRange") }} <select v-model="range" class="input">
          <option v-for="days in [30, 7]" :key="days" :value="String(days)">{{ t("cardReports.days", { days }, days) }}</option>
          <option value="custom">{{ t("cardReports.custom") }}</option>
        </select></label>
        <template v-if="range === 'custom'">
          <label>{{ t("cardReports.from") }} <input v-model="fromDate" class="input" type="date" required /></label>
          <label>{{ t("cardReports.to") }} <input v-model="toDate" class="input" type="date" required /></label>
        </template>
        <div><strong>{{ t("cardReports.columns") }}</strong><ul><li v-for="column in cols" :key="column">{{ t(`cardReports.${column}`) }}</li></ul></div>
        <label v-if="canInclude"><input v-model="includeCode" type="checkbox" /> {{ t("cardReports.includeCode") }}</label>
        <p class="subtle">{{ t("cardReports.exportHint") }}</p>
        <p v-if="exportError" class="notice notice--error" role="alert">{{ exportError }}</p>
        <button class="btn btn--primary" type="submit" :disabled="exporting">{{ t("cardReports.download") }}</button>
      </form>
    </PresetSheet>
  </section>
</template>

<style scoped>
.report-queue, .report-queue__empty, .report-queue__export { display: grid; gap: var(--s-3); }
.report-queue__toolbar, .report-queue__filters { display: flex; align-items: center; flex-wrap: wrap; gap: var(--s-2); }
.report-queue__toolbar { justify-content: space-between; }
.report-queue__stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(100px, 1fr)); gap: var(--s-3); padding: var(--s-4); margin: 0; }
.report-queue__stats dt { color: var(--text-2); font-size: .875rem; }
.report-queue__stats dd { margin: 0; font-weight: 700; }
.report-queue__sort { white-space:nowrap; display: flex; align-items: center; gap: var(--s-2); }
.report-queue__empty { padding: var(--s-4); }
.report-queue__empty { justify-items: start; }
.report-grid {display:grid;grid-template-columns:repeat(auto-fill,minmax(232px,1fr));gap:var(--s-2);}
.report-grid .ghost {height:156px;}
.report-line {grid-column:1/-1;}
.can-act {color:var(--accent-text);}
.report-queue__critical {color:var(--danger);}
.report-queue__toolbar .seg {max-width:100%;flex-wrap:wrap;height:auto;}
.report-queue__toolbar.pager {justify-content:center;}
.report-queue {grid-template-columns:minmax(0,1fr);}
.report-queue__filters .btn {height:auto;min-height:var(--h-sm);white-space:normal;}
.report-queue__export label:has(select), .report-queue__export label:has(input[type=date]) { display: grid; gap: var(--s-2); }
[aria-pressed="true"] { background: var(--accent-soft); color: var(--accent-text); }
@media (max-width: 760px) {
  .report-grid { grid-template-columns:minmax(0,1fr); }
  .report-queue__stats {grid-template-columns:repeat(3,minmax(0,1fr));padding:var(--s-2);gap:var(--s-2);overflow-wrap:anywhere;}
  .report-queue__stats dt {font-size:12px;}
  .report-queue__filters {flex-wrap:nowrap;overflow-x:auto;max-width:100%;padding-block:var(--s-1);}
  .report-queue__filters .btn {flex:none;}
  .report-queue__toolbar .seg {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));border-radius:var(--r-lg);width:100%;}
  .report-queue__toolbar .seg .btn {padding-inline:var(--s-2);font-size:13px;overflow-wrap:anywhere;}
  .report-queue__sort {font-size:13px;white-space:nowrap;max-width:100%;}
  .report-queue__sort select {min-width:0;min-height:var(--h-lg);}
  .report-queue p {margin:0;}
  .report-queue__toolbar .btn { min-height: var(--h-lg); height: auto; white-space: normal; }
}
</style>
