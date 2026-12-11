<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { useLocalePath } from "@/lib/use-locale";
import { useSession } from "@/lib/session";
import { communityRequest } from "@/lib/community";
import { dateTime } from "@/lib/format";
import { reportCardName } from "@/lib/card-reports";
import { exportCardReports, reportErrorKey, REPORT_QUEUE_API, type ReportGroup, type ReportStats } from "@/lib/card-reports";
import { CARD_REPORT_REASONS } from "../../../shared/card-reports";
import PresetSheet from "@/components/preset/PresetSheet.vue";

const { t, locale } = useI18n();
const { lp } = useLocalePath();
const route = useRoute();
const router = useRouter();
const session = useSession();
const tabs = ["open", "mine", "closed"] as const;
const reasonKeys = ["minor", ...CARD_REPORT_REASONS.filter(reason => reason !== "minor")];
const sorts = ["priority", "count", "received"];
const tab = computed(() => tabs.find(value => value === route.query.tab) ?? "open");
const reason = computed(() => reasonKeys.find(value => value === route.query.reason) ?? "");
const sort = computed(() => sorts.find(value => value === route.query.sort) ?? "priority");
const offset = computed(() => Math.min(30_000, Math.max(0, Number(route.query.offset) || 0)));
const queue = ref<ReportGroup[]>([]);
const stats = ref<ReportStats | null>(null);
const more = ref(false);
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
  loading.value = true;
  error.value = "";
  const q = new URLSearchParams({ tab: tab.value, sort: sort.value, offset: String(offset.value) });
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
    if (run === generation) loading.value = false;
  }
}
watch([tab, reason, sort, offset, () => session.me?.accountNumId], () => {
  queue.value = [];
  stats.value = null;
  more.value = false;
  includeCode.value = false;
  void load();
}, { immediate: true });

async function open(group: ReportGroup) {
  if (claiming.value) return;
  claiming.value = group.id;
  error.value = "";
  try {
    if (!group.assigned && !group.closedAt && !group.restricted) {
      await communityRequest(REPORT_QUEUE_API + `/${group.id}/claim`, await token(), "POST", { operationId: crypto.randomUUID() });
    }
    await router.push({ path: lp("/review/cards"), query: {
      q: String(group.cardId), report: group.id, ...(tab.value !== "open" ? { reportTab: tab.value } : {}),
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
    <dl v-if="statsRows.length" class="panel report-queue__stats">
      <div v-for="[label, value] in statsRows" :key="label"><dt>{{ label }}</dt><dd>{{ value }}</dd></div>
    </dl>
    <div class="report-queue__toolbar">
      <div class="seg" role="group" :aria-label="t('cardReports.outcome')">
        <button v-for="item in tabs" :key="item" type="button" class="btn" :aria-pressed="tab === item" @click="filter({ tab: item === 'open' ? undefined : item })">
          {{ t(item === "open" ? "cardReports.pending" : item === "mine" ? "cardReports.mineTab" : "cardReports.closed") }}
        </button>
      </div>
      <button v-if="tab === 'closed'" class="btn" type="button" @click="beginExport">{{ t("cardReports.export") }}</button>
    </div>
    <div class="report-queue__toolbar">
      <div class="report-queue__filters" role="group" :aria-label="t('cardReports.reasonLabel')">
        <button v-for="item in ['', ...reasonKeys]" :key="item" class="btn btn--sm" type="button" :aria-pressed="reason === item" @click="filter({ reason: item || undefined })">
          {{ item ? reasonLabel(item) : t("cardReports.allReasons") }}
        </button>
      </div>
      <label v-if="tab !== 'closed'" class="report-queue__sort">{{ t("cardReports.sort") }}
        <select class="input" :value="sort" @change="filter({ sort: ($event.target as HTMLSelectElement).value })">
          <option v-for="item in sorts" :key="item" :value="item">{{ t(`cardReports.sort.${item}`) }}</option>
        </select>
      </label>
    </div>
    <p v-if="error" class="notice notice--error" role="alert">{{ error }} <button type="button" class="btn btn--sm" @click="load">{{ t("review.refresh") }}</button></p>
    <div v-if="loading" class="report-queue__skeleton"><div v-for="n in 3" :key="n" class="ghost" /></div>
    <div v-else-if="!queue.length && !error" class="panel report-queue__empty">
      <p>{{ t(reason ? "cardReports.empty.filtered" : `cardReports.empty.${tab}`) }}</p>
      <button v-if="reason" class="btn" @click="filter({ reason: undefined, sort: undefined })">{{ t("cardReports.clearFilters") }}</button>
      <button v-else-if="tab === 'open'" class="btn" @click="filter({ tab: 'closed' })">{{ t("cardReports.viewClosedList") }}</button>
    </div>
    <article v-for="group in queue" :key="group.id" class="panel report-queue__row"
      :class="{ 'report-queue__row--urgent': !group.closedAt && (group.priority || group.dueAt <= Date.now()) }" :data-report-group="group.id">
      <img v-if="group.artwork" :src="group.artwork" alt="" loading="lazy" class="report-queue__art" />
      <div class="report-queue__body">
        <h2>{{ reportCardName(group.names, locale) || t("cardReports.cardUnavailable") }} <span class="subtle">#{{ group.cardId }}</span></h2>
        <div class="report-queue__filters">
          <span v-for="item in group.reasons" :key="item.reason" class="chip" :class="{ 'report-queue__critical': item.reason === 'minor' }">{{ reasonLabel(item.reason) }} · {{ item.count }}</span>
          <span v-if="group.result" class="chip">{{ t(`cardReports.result.${group.result}`) }}</span>
          <span v-if="group.disposition" class="chip">{{ t(`cardReports.disposition.${group.disposition}`) }}</span>
        </div>
        <p class="subtle">{{ t("cardReports.players", { count: group.players }, group.players) }} · {{ t("cardReports.handler") }} {{ group.assignee || t("cardReports.unassigned") }}</p>
        <p class="subtle">{{ group.closedAt ? t("cardReports.closedAt") : t("cardReports.earliest") }} {{ dateTime(group.closedAt || group.createdAt) }}</p>
      </div>
      <div class="report-queue__actions">
        <span v-if="group.priority && !group.closedAt" class="chip report-queue__critical">{{ t("cardReports.urgent") }}</span>
        <span v-if="!group.closedAt" class="chip" :class="{ 'report-queue__critical': group.dueAt <= Date.now() }">
          {{ group.dueAt <= Date.now() ? t("cardReports.overdue") : t("cardReports.remaining", { duration: duration(group.dueAt - Date.now()) }) }}
        </span>
        <button type="button" class="btn" :class="{ 'btn--primary': !group.closedAt && !group.restricted && (!group.assigned || group.mine) }" :disabled="!!claiming" @click="open(group)">
          {{ t(group.closedAt ? "cardReports.viewClosed" : group.mine ? "cardReports.continue" : group.assigned || group.restricted ? "cardReports.view" : "cardReports.claim") }}
        </button>
      </div>
    </article>
    <div v-if="offset || more" class="report-queue__toolbar">
      <button class="btn" type="button" :disabled="loading || !offset" @click="filter({ offset: String(offset - 30) })">{{ t("pager.prev") }}</button>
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
.report-queue, .report-queue__body, .report-queue__empty, .report-queue__export { display: grid; gap: var(--s-3); }
.report-queue__toolbar, .report-queue__filters { display: flex; align-items: center; flex-wrap: wrap; gap: var(--s-2); }
.report-queue__toolbar { justify-content: space-between; }
.report-queue__stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(100px, 1fr)); gap: var(--s-3); padding: var(--s-4); margin: 0; }
.report-queue__stats dt { color: var(--text-2); font-size: .875rem; }
.report-queue__stats dd { margin: 0; font-weight: 700; }
.report-queue__sort { display: flex; align-items: center; gap: var(--s-2); }
.report-queue__empty, .report-queue__row { padding: var(--s-4); }
.report-queue__empty { justify-items: start; }
.report-queue__row { display: flex; align-items: flex-start; gap: var(--s-3); }
.report-queue__row--urgent { border-inline-start: 3px solid var(--danger); }
.report-queue__body { min-width: 0; flex: 1; overflow-wrap: anywhere; gap: var(--s-2); }
.report-queue__body h2, .report-queue__body p { margin: 0; }
.report-queue__body h2 { font-size: 1.1rem; }
.report-queue__art { width: 44px; aspect-ratio: 2 / 3; object-fit: cover; border-radius: var(--r-sm); }
.report-queue__actions { display: flex; gap: var(--s-2); flex-wrap: wrap; align-items: center; }
.report-queue__critical { color: var(--danger); }
.report-queue__skeleton { display: grid; gap: var(--s-3); }
.report-queue__skeleton .ghost { height: 84px; }
.report-queue__export label:has(select), .report-queue__export label:has(input[type=date]) { display: grid; gap: var(--s-2); }
[aria-pressed="true"] { background: var(--accent-soft); color: var(--accent-text); }
@media (max-width: 760px) {
  .report-queue__row { flex-wrap: wrap; }
  .report-queue__actions { width: 100%; }
  .report-queue__toolbar .btn { min-height: var(--h-lg); height: auto; white-space: normal; }
}
</style>
