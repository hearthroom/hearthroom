<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useSession } from "@/lib/session";
import { communityRequest } from "@/lib/community";
import { dateTime } from "@/lib/format";
import { reportCardName } from "@/lib/card-reports";
import type { MyReport } from "@/lib/card-reports";
import { roomsOpen, roomsPending } from "@/lib/features";
import { fetchMyRoomReports, fetchRecentRooms, type MyRoomReport } from "@/lib/rooms";
import MyRoomReports from "@/components/room/MyRoomReports.vue";

const { t, locale } = useI18n();
const session = useSession();
const items = ref<MyReport[]>([]);
const page = ref(0);
const more = ref(false);
const loading = ref(true);
const failed = ref(false);
let generation = 0;

// 聯機總開關關著時，只對「仍有可檢舉房間」或「有既有房間檢舉紀錄」的成員顯示房間檢舉區，不對非成員顯示任何錯誤。
const gateOffReports = ref<{ items: MyRoomReport[]; hasNext: boolean } | null>(null);
const gateOffHasRecent = ref(false);
let roomProbeGen = 0;

const showRoomReports = computed(() =>
  roomsOpen.value || gateOffHasRecent.value || (gateOffReports.value?.items.length ?? 0) > 0,
);
const canReportRecentRooms = computed(() => roomsOpen.value || gateOffHasRecent.value);

async function probeRoomReportsWhenGateOff() {
  const run = ++roomProbeGen;
  gateOffReports.value = null;
  gateOffHasRecent.value = false;
  if (roomsOpen.value || roomsPending.value || !session.me?.accountNumId) return;
  try {
    const token = await session.accessToken();
    if (!token || run !== roomProbeGen) return;
    const reports = await fetchMyRoomReports(token, 0);
    if (run !== roomProbeGen) return;
    gateOffReports.value = reports;
    try {
      const recent = await fetchRecentRooms(token);
      if (run !== roomProbeGen) return;
      gateOffHasRecent.value = recent.length > 0;
    } catch {
      if (run === roomProbeGen) gateOffHasRecent.value = false;
    }
  } catch {
    // 404 或非成員：整塊不顯示、不出現錯誤訊息
  }
}

async function load(offset = 0) {
  const run = ++generation;
  loading.value = true;
  failed.value = false;
  try {
    const token = await session.accessToken();
    if (!token) throw new Error("session required");
    const result = await communityRequest<{ items: MyReport[]; hasNext: boolean }>(`/me/card-reports?offset=${offset}`, token);
    if (run !== generation) return;
    items.value = result.items;
    more.value = result.hasNext;
    page.value = offset;
  } catch {
    if (run === generation) failed.value = true;
  } finally {
    if (run === generation) loading.value = false;
  }
}

watch(() => session.me?.accountNumId, id => {
  generation++;
  items.value = [];
  if (id) void load();
}, { immediate: true });

watch(() => [session.me?.accountNumId ?? null, roomsOpen.value, roomsPending.value] as const, () => {
  void probeRoomReportsWhenGateOff();
}, { immediate: true });
</script>

<template>
  <section class="mine-reports" :aria-label="t('cardReports.mine')" :aria-busy="loading">
    <p v-if="failed" class="notice notice--error" role="alert">
      {{ t("cardReports.loadFailed") }} <button type="button" class="btn btn--sm" @click="load(page)">{{ t("cardReports.reloadMine") }}</button>
    </p>
    <p v-else-if="loading" class="subtle" role="status">{{ t("state.loading") }}</p>
    <div v-else-if="!items.length" class="panel mine-reports__row">
      <h2>{{ t("cardReports.noReports") }}</h2><p>{{ t("cardReports.noReportsBody") }}</p>
    </div>
    <article v-for="item in items" :key="item.id" class="panel mine-reports__row">
      <header>
        <h2>{{ reportCardName(item.names, locale) || t("cardReports.cardUnavailable") }}</h2>
        <span class="chip" :class="{ 'mine-reports__upheld': item.result === 'upheld', 'mine-reports__pending': !item.result }">{{ t(`cardReports.result.${item.result ?? 'pending'}`) }}</span>
      </header>
      <p>{{ t(`cardReports.reason.${item.reason}`) }}</p>
      <p class="subtle">{{ t("cardReports.submittedAt") }} <time :datetime="new Date(item.createdAt).toISOString()">{{ dateTime(item.createdAt) }}</time></p>
      <p v-if="item.result"><strong>{{ t("cardReports.outcome") }}</strong> {{ item.message || t(`cardReports.resultBody.${item.result}`) }}</p>
      <p v-if="item.closedAt" class="subtle">{{ t("cardReports.closedAt") }} <time :datetime="new Date(item.closedAt).toISOString()">{{ dateTime(item.closedAt) }}</time></p>
    </article>
    <nav v-if="page || more" class="mine-reports__pager" :aria-label="t('cardReports.mine')">
      <button class="btn" type="button" :disabled="loading || !page" @click="load(page - 30)">{{ t("pager.prev") }}</button>
      <button class="btn" type="button" :disabled="loading || !more" @click="load(page + 30)">{{ t("pager.next") }}</button>
    </nav>
    <MyRoomReports
      v-if="showRoomReports"
      :can-report-recent="canReportRecentRooms"
      :initial-reports="roomsOpen ? null : gateOffReports"
    />
  </section>
</template>

<style scoped>
.mine-reports { display: grid; gap: var(--s-3); }
.mine-reports__row { display: grid; gap: var(--s-2); padding: var(--s-4); overflow-wrap: anywhere; }
.mine-reports__row header { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: var(--s-2); }
.mine-reports__row h2, .mine-reports__row p { margin: 0; }
.mine-reports__row h2 { font-size: 1.15rem; }
.mine-reports__upheld { color: var(--success); background: var(--success-soft); }
.mine-reports__pending { color: var(--warning-text); }
.mine-reports__pager { display: flex; justify-content: space-between; }
</style>
