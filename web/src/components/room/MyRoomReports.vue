<script setup lang="ts">
/**
 * 「我的投訴」裡的房間檢舉：紀錄，以及離開房間後再檢舉的入口（被移出、房間結束後，期限內都可以）。
 * 只說有沒有成立，不說怎麼處分；挑人時只有暱稱與頭像。
 */
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRoomsMessages } from "@/lib/games-messages";
import { dateTime } from "@/lib/format";
import { fetchMyRoomReports, fetchRecentRooms, type MyRoomReport, type RecentRoom, type RoomPeer } from "@/lib/rooms";
import PresetSheet from "@/components/preset/PresetSheet.vue";
import RoomReport from "./RoomReport.vue";
import RoomRow from "./RoomRow.vue";

const props = withDefaults(defineProps<{
  canReportRecent?: boolean;
  initialReports?: { items: MyRoomReport[]; hasNext: boolean } | null;
}>(), {
  canReportRecent: true,
  initialReports: null,
});

const { t } = useI18n();
const session = useSession();
const ready = useRoomsMessages();
const items = ref<MyRoomReport[]>(props.initialReports ? [...props.initialReports.items] : []);
const more = ref(Boolean(props.initialReports?.hasNext));
const loading = ref(!props.initialReports);
const failed = ref(false);
let generation = 0;
let usedInitial = Boolean(props.initialReports);
const token = async () => { const value = await session.accessToken(); if (!value) throw new Error("session required"); return value; };

async function load(next = false) {
  const run = ++generation;
  loading.value = true;
  failed.value = false;
  try {
    const page = await fetchMyRoomReports(await token(), next ? items.value.length : 0);
    if (run !== generation) return;
    items.value = next ? [...items.value, ...page.items.filter((x) => !items.value.some((y) => y.id === x.id))] : page.items;
    more.value = page.hasNext;
  } catch { if (run === generation) failed.value = true; } finally { if (run === generation) loading.value = false; }
}
watch(() => session.me?.accountNumId, (id) => {
  generation++;
  if (id && usedInitial) {
    usedInitial = false;
    return;
  }
  items.value = [];
  if (id) void load();
}, { immediate: true });

// ---- 離開後再檢舉 ----
const picking = ref(false);
const rooms = ref<RecentRoom[]>([]);
const roomsState = ref<"loading" | "failed" | "ready">("loading");
const opened = ref("");
const target = ref<{ room: RecentRoom; peer: RoomPeer } | null>(null);
const reportTitle = ref("");
const title = computed(() => target.value ? reportTitle.value : t("rooms.recent.title"));
async function pick() {
  picking.value = true;
  target.value = null;
  roomsState.value = "loading";
  try {
    rooms.value = await fetchRecentRooms(await token());
    opened.value = rooms.value.length === 1 ? rooms.value[0]!.roomCode : "";
    roomsState.value = "ready";
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      rooms.value = [];
      roomsState.value = "ready";
    } else {
      roomsState.value = "failed";
    }
  }
}
function close() {
  if (target.value) { target.value = null; return; }
  picking.value = false;
}
function finish() { target.value = null; picking.value = false; }
</script>

<template>
  <section v-if="ready" class="room-reports" :aria-label="$t('rooms.myReports.title')" :aria-busy="loading">
    <header class="room-reports__head">
      <h2>{{ $t("rooms.myReports.title") }}</h2>
      <button v-if="props.canReportRecent" type="button" class="btn" data-testid="recent-open" @click="pick">{{ $t("rooms.recent.title") }}</button>
    </header>
    <p v-if="failed" class="notice notice--error" role="alert">{{ $t("rooms.myReports.loadFailed") }} <button type="button" class="btn btn--sm" @click="load(items.length > 0)">{{ $t("rooms.reload") }}</button></p>
    <p v-else-if="loading && !items.length" class="subtle" role="status">{{ $t("state.loading") }}</p>
    <p v-else-if="!items.length" class="subtle">{{ $t("rooms.myReports.empty") }}</p>
    <ul v-if="items.length" class="panel room-reports__list">
      <li v-for="item in items" :key="item.id">
        <div>
          <strong>{{ $t(`rooms.reason.${item.reason}`) }}</strong>
          <p class="subtle"><template v-if="item.cardName">{{ item.cardName }}{{ $t("rooms.members.separator") }}</template><time :datetime="new Date(item.createdAt).toISOString()">{{ dateTime(item.createdAt) }}</time></p>
        </div>
        <span class="chip room-reports__result" :class="{ 'room-reports__result--pending': !item.result, 'room-reports__result--upheld': item.result === 'upheld' }">{{ $t(`rooms.myReports.result.${item.result ?? "pending"}`) }}</span>
      </li>
    </ul>
    <button v-if="more" type="button" class="btn room-reports__more" :disabled="loading" @click="load(true)">{{ $t("res.more") }}</button>

    <PresetSheet v-if="picking" :title="title" testid="recent-sheet" @close="close">
      <RoomReport v-if="target" :key="target.peer.reportTarget" v-model:title="reportTitle" :target="{ roomCode: target.room.roomCode, reportTarget: target.peer.reportTarget, nickname: target.peer.nickname, avatarUrl: target.peer.avatarUrl }" @close="finish" @sent="load()" />
      <p v-else-if="roomsState === 'loading'" class="subtle" role="status">{{ $t("state.loading") }}</p>
      <p v-else-if="roomsState === 'failed'" class="notice notice--error" role="alert">{{ $t("rooms.recent.loadFailed") }} <button type="button" class="btn btn--sm" @click="pick">{{ $t("rooms.reload") }}</button></p>
      <p v-else-if="!rooms.length" class="muted">{{ $t("rooms.recent.empty") }}</p>
      <template v-else>
        <p class="muted">{{ $t("rooms.recent.pickRoom") }}</p>
        <div v-for="room in rooms" :key="room.roomCode" class="room-reports__room">
          <RoomRow action :expanded="opened === room.roomCode" :title="room.cardName" :note="$t('rooms.recent.until', { time: dateTime(room.reportUntil) })" @click="opened = opened === room.roomCode ? '' : room.roomCode" />
          <div v-if="opened === room.roomCode" class="room-reports__peers">
            <RoomRow v-for="peer in room.peers" :key="peer.reportTarget" person action :title="peer.nickname" :avatar="peer.avatarUrl" @click="target = { room, peer }" />
            <p v-if="!room.peers?.length" class="subtle">{{ $t("rooms.recent.nobody") }}</p>
          </div>
        </div>
      </template>
    </PresetSheet>
  </section>
</template>

<style scoped>
.room-reports { display: grid; gap: var(--s-3); margin-top: var(--s-6); }
.room-reports p { margin: 0; }
.room-reports__head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--s-2); }
.room-reports__head h2 { margin: 0; font-size: 1.15rem; }
.room-reports__list { margin: 0; padding: 0 var(--s-4); list-style: none; }
.room-reports__list li { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); padding: var(--s-3) 0; overflow-wrap: anywhere; }
.room-reports__list li + li { border-top: 1px solid var(--line); }
.room-reports__result { flex: none; cursor: default; }
.room-reports__result--upheld { color: var(--success); background: var(--success-soft); }
.room-reports__result--pending { color: var(--warning-text); }
.room-reports__more { justify-self: start; }
.room-reports__peers { padding-inline-start: var(--s-4); }
</style>
