<script setup lang="ts">
/**
 * 社群管理的「房間檢舉」分頁 /review/rooms：聯機房間裡的檢舉（任務 2026-12-25-mp-party-ui）。
 *
 * 桌機左邊列表、右邊案件；手機一次看一個，選了哪一件寫在網址（?case=），返回鍵就回列表。
 * 照處理期限排序，快到期的在上面。跟自己有關的房間不會出現在列表裡，由服務端判。
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import RoomCaseCode from "@/components/room/RoomCaseCode.vue";
import RoomReportCase from "@/components/room/RoomReportCase.vue";
import { useRoomModerationMessages } from "@/lib/games-messages";
import { ROOM_QUEUE_PAGE, caseCard, caseTarget, fetchRoomQueue, muteLabel, muteOf, roomModerationError, spanLabel, useMinute, type RoomCaseRow } from "@/lib/room-moderation";
import { monthDayTime } from "@/lib/format";
import { useSession } from "@/lib/session";
import { useLocalePath } from "@/lib/use-locale";

const { t } = useI18n();
const ready = useRoomModerationMessages();
const route = useRoute();
const router = useRouter();
const session = useSession();
const { lp } = useLocalePath();
const now = useMinute();

const tab = computed<"open" | "closed">(() => route.query.tab === "closed" ? "closed" : "open");
const offset = computed(() => Math.min(30_000, Math.max(0, Math.floor(Number(route.query.offset)) || 0)));
const selected = computed(() => typeof route.query.case === "string" ? route.query.case : "");
const query = (next: Record<string, string | undefined>) => ({ query: { ...route.query, ...next } });

const items = ref<RoomCaseRow[]>([]);
const total = ref<number | null>(null);
const blocked = ref(0);
const byRegion = ref(false);
const more = ref(false);
const loading = ref(true);
const error = ref("");
const done = ref(false);
const doneBox = ref<HTMLElement | null>(null);
let generation = 0;
onBeforeUnmount(() => { generation++; });

async function load() {
  const run = ++generation;
  loading.value = true; error.value = ""; blocked.value = 0;
  try {
    const token = await session.accessToken();
    if (!token) throw new Error("session required");
    const queue = await fetchRoomQueue(token, tab.value, offset.value);
    if (run !== generation) return;
    items.value = queue.items;
    more.value = queue.hasNext;
    blocked.value = tab.value === "open" ? queue.blockedCount ?? 0 : 0;
    byRegion.value = queue.blockedReason === "region";
    total.value = queue.total === undefined ? null : queue.total + blocked.value;
  } catch (err) {
    if (run === generation) { items.value = []; error.value = roomModerationError(err, "load"); }
  } finally { if (run === generation) loading.value = false; }
}
watch([tab, offset, () => session.me?.accountNumId], () => { items.value = []; total.value = null; more.value = false; void load(); }, { immediate: true });
// 換一件就收掉「已結案」；結案後回到列表的那一次要留著
watch(selected, (id) => { if (id) done.value = false; });

const handler = (row: RoomCaseRow) => row.mine ? t("roomReview.by.mine") : row.assignedTo ? t("roomReview.by.other", { name: row.assignedTo }) : t("roomReview.by.none");
const due = (row: RoomCaseRow) => t(row.dueAt <= now.value ? "roomReview.due.late" : "roomReview.due.left", { span: spanLabel(row.dueAt - now.value) });
function outcome(row: RoomCaseRow) {
  if (row.result !== "upheld") return t("roomReview.outcome.dismissed");
  const mute = muteOf(row.disposition);
  return [t("roomReview.outcome.upheld"), mute ? t("roomReview.outcome.mute", { span: muteLabel(mute) }) : t("roomReview.outcome.none")].join(t("roomReview.separator"));
}
/** 案件自己更新過（開始處理、接手）：只改列表上那一列，不為此重讀。 */
function touched(change: Partial<RoomCaseRow> & { id: string }) {
  items.value = items.value.map((row) => row.id === change.id ? { ...row, ...change } : row);
}
/** 結案後回到列表：那一件離開待處理，焦點落在「已結案」上。 */
async function closed() {
  done.value = true;
  await router.replace(query({ case: undefined }));
  void load();
  await nextTick();
  doneBox.value?.focus();
}
</script>

<template>
  <section v-if="ready" class="rooms" :class="{ 'rooms--case': selected }" :aria-label="$t('moderation.tab.roomReports')">
    <div class="rooms__list panel" :aria-busy="loading">
      <h2 class="sr-only">{{ $t("moderation.tab.roomReports") }}</h2>
      <div class="rooms__tabs">
        <nav class="seg" :aria-label="$t('moderation.tab.roomReports')">
          <RouterLink v-for="key in (['open', 'closed'] as const)" :key="key" class="seg__item" :class="{ 'seg__item--on': tab === key }" :aria-current="tab === key ? 'page' : undefined"
            :to="query({ tab: key === 'open' ? undefined : key, offset: undefined, case: undefined })" :data-testid="`rooms-tab-${key}`">
            {{ $t(`roomReview.tab.${key}`) }}<span v-if="tab === key && total !== null" class="rooms__n">{{ total }}</span>
          </RouterLink>
        </nav>
      </div>
      <p v-if="done" ref="doneBox" class="notice rooms__note" role="status" tabindex="-1">{{ $t("roomReview.close.done") }}</p>
      <div v-if="blocked > 0" class="notice rooms__note" role="status">
        <p>{{ $t(byRegion ? "roomReview.locked.region" : "roomReview.locked.age", { n: blocked }, blocked) }}</p>
        <RouterLink v-if="!byRegion" class="btn btn--sm" :to="lp('/settings/content')">{{ $t("roomReview.locked.action") }}</RouterLink>
      </div>
      <div v-if="error" class="notice notice--error rooms__note" role="alert">
        <p>{{ $t(`roomReview.error.${error}`) }}</p>
        <button v-if="error === 'load'" type="button" class="btn btn--sm" @click="load">{{ $t("roomReview.reload") }}</button>
      </div>
      <div v-else-if="loading && !items.length" class="rooms__wait"><div v-for="n in 4" :key="n" class="ghost" /></div>
      <div v-else-if="!items.length && !blocked" class="rooms__empty">
        <strong>{{ $t(`roomReview.empty.${tab}`) }}</strong>
        <p v-if="tab === 'open'" class="muted">{{ $t("roomReview.empty.openBody") }}</p>
      </div>
      <ul v-else-if="items.length" class="rooms__rows">
        <li v-for="row in items" :key="row.id" class="rooms__item" :class="{ 'rooms__item--on': row.id === selected }">
          <RouterLink class="rooms__row" :to="query({ case: row.id })" :aria-current="row.id === selected ? 'true' : undefined" :data-case="row.id">
            <span class="rooms__who"><strong>{{ caseTarget(row) }}</strong><span v-if="row.restricted" class="rooms__tag">R18</span></span>
            <span v-if="row.closedAt" class="rooms__side">{{ monthDayTime(row.closedAt) }}</span>
            <span v-else class="rooms__side" :class="{ 'rooms__late': row.dueAt <= now }">{{ due(row) }}</span>
            <span class="rooms__meta">{{ caseCard(row) }}{{ $t("roomReview.separator") }}{{ $t("roomReview.count", { n: row.count }, row.count) }}</span>
            <span class="rooms__meta rooms__state">{{ row.closedAt ? outcome(row) : handler(row) }}</span>
          </RouterLink>
          <RoomCaseCode v-if="row.shortCode" class="rooms__code" :code="row.shortCode" />
        </li>
      </ul>
      <div v-if="offset || more" class="rooms__pager">
        <RouterLink v-if="offset" class="btn btn--sm" :to="query({ offset: offset > ROOM_QUEUE_PAGE ? String(offset - ROOM_QUEUE_PAGE) : undefined, case: undefined })">{{ $t("pager.prev") }}</RouterLink>
        <span class="subtle">{{ $t("pager.page", { n: Math.floor(offset / ROOM_QUEUE_PAGE) + 1 }) }}</span>
        <RouterLink v-if="more" class="btn btn--sm" :to="query({ offset: String(offset + ROOM_QUEUE_PAGE), case: undefined })">{{ $t("pager.next") }}</RouterLink>
      </div>
    </div>
    <div class="rooms__case panel">
      <RoomReportCase v-if="selected" :id="selected" :key="`${selected}:${session.me?.accountNumId}`" :back="query({ case: undefined })" @touched="touched" @closed="closed" />
      <p v-else class="rooms__pick muted">{{ $t("roomReview.pick") }}</p>
    </div>
  </section>
</template>

<style scoped>
.rooms { display: grid; grid-template-columns: minmax(300px, 380px) minmax(0, 1fr); gap: var(--s-4); align-items: start; }
.rooms__list { overflow: hidden; }
.rooms__tabs { padding: var(--s-3) var(--s-4); }
.rooms__tabs .seg__item { display: inline-flex; align-items: center; gap: 6px; text-decoration: none; }
.rooms__n { color: var(--text-2); font-variant-numeric: tabular-nums; }
.rooms__note { margin: 0 var(--s-4) var(--s-3); display: grid; gap: var(--s-2); justify-items: start; }
.rooms__note p { margin: 0; }
.rooms__wait { display: grid; gap: var(--s-2); padding: 0 var(--s-4) var(--s-4); }
.rooms__wait .ghost { height: 56px; border-radius: var(--r-sm); }
.rooms__empty { display: grid; gap: var(--s-1); justify-items: center; text-align: center; padding: var(--s-7) var(--s-5) var(--s-8); }
.rooms__empty p { margin: 0; font-size: 14px; }
.rooms__rows { list-style: none; margin: 0; padding: 0; }
.rooms__row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px var(--s-3); padding: var(--s-3) var(--s-4); color: var(--text); text-decoration: none; }
.rooms__item { border-top: 1px solid var(--line); }
.rooms__item:hover { background: var(--surface-2); }
.rooms__item--on, .rooms__item--on:hover { background: var(--accent-soft); }
/* 編號自己是一顆按鈕，不放在連結裡面；貼著上一行 */
.rooms__code { padding: 0 var(--s-4) var(--s-2); margin-top: calc(-1 * var(--s-2)); }
.rooms__row:focus-visible { outline-offset: -2px; }
.rooms__who { display: flex; align-items: center; gap: var(--s-2); min-width: 0; }
.rooms__who strong { font-weight: 600; overflow-wrap: anywhere; }
.rooms__tag { flex: none; padding: 0 6px; border-radius: var(--r-sm); background: var(--surface-2); color: var(--text-2); font-size: 12px; line-height: 1.6; }
.rooms__side { font-size: 14px; text-align: end; }
.rooms__meta { font-size: 13px; color: var(--text-2); overflow-wrap: anywhere; }
.rooms__state { text-align: end; max-width: 13em; justify-self: end; }
.rooms__late { color: var(--danger); font-weight: 600; }
.rooms__pager { display: flex; align-items: center; justify-content: center; gap: var(--s-3); padding: var(--s-3) var(--s-4); border-top: 1px solid var(--line); }
.rooms__pick { margin: 0; padding: var(--s-8) var(--s-5); text-align: center; }
@media (max-width: 860px) {
  .rooms { grid-template-columns: minmax(0, 1fr); }
  .rooms__case { display: none; }
  .rooms--case .rooms__case { display: block; }
  .rooms--case .rooms__list { display: none; }
  .rooms__tabs .seg { display: flex; }
  .rooms__tabs .seg__item { flex: 1; justify-content: center; height: var(--h-lg); }
  .rooms__pager .btn { height: var(--h-lg); }
}
</style>
