<script setup lang="ts">
/**
 * 房間邀請頁（/r/:code）：朋友點連結後看到的第一頁。
 *
 * 進房前一定看得到房間須知（RoomNotes）與會用什麼名字進去。小手機放不下時縮的是封面，須知不縮。
 * 進不去的原因只在資格上說清楚（成人內容、地區、這張卡沒有開放），房間那一側一律同一句，不說是哪一種。
 * 看不到內容的三種畫面都不寫卡名、封面與房裡有誰。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink } from "vue-router";
import AdultGate from "@/components/AdultGate.vue";
import RegionUnavailable from "@/components/RegionUnavailable.vue";
import RoomExtensions from "@/components/room/RoomExtensions.vue";
import RoomNotes from "@/components/room/RoomNotes.vue";
import { hueFrom } from "@/lib/format";
import { useRoomsMessages } from "@/lib/games-messages";
import { pageTitle } from "@/lib/i18n";
import { roomErrorCode, type RoomInvite, type RoomInviteSource } from "@/lib/rooms";
import { useSession } from "@/lib/session";
import { dateTime } from "@/lib/format";
import { useLocalePath } from "@/lib/use-locale";
import { pageAway } from "@/pet/enabled";

const props = defineProps<{ code: string; source: RoomInviteSource }>();
const { t, locale } = useI18n();
const { lp } = useLocalePath();
const session = useSession();
const ready = useRoomsMessages();

const invite = ref<RoomInvite | null>(null);
const failed = ref(false);
const loading = ref(false);
const entering = ref(false);
const enterFailed = ref(false);
let generation = 0;
// 桌寵會壓到須知；進房前一定要看得到的字不能被擋
onMounted(() => { pageAway.value++; });
onBeforeUnmount(() => { pageAway.value--; });

async function load() {
  const run = ++generation;
  loading.value = true;
  failed.value = false;
  try {
    const token = await session.accessToken();
    if (!token) throw new Error("session required");
    const next = await props.source.load(props.code, token);
    if (run === generation) invite.value = next;
  } catch { if (run === generation) { invite.value = null; failed.value = true; } } finally { if (run === generation) loading.value = false; }
}
watch(() => props.code, () => { invite.value = null; void load(); }, { immediate: true });

const open = computed(() => invite.value?.kind === "open" ? invite.value : null);
const extensions = computed(() => open.value?.extensions ?? []);
/** 不能用的擴充。全房要用同一組，所以有一個就不能加入，連觀戰也是。 */
const blocked = computed(() => extensions.value.filter((x) => x.usable === false));
/** 只差沒開成人內容：自己確認完就能進，不用麻煩房主。 */
const onlyAdult = computed(() => blocked.value.length > 0 && blocked.value.every((x) => x.reason === "adult_content"));
const blockedNames = computed(() => new Intl.ListFormat(locale.value, { type: "conjunction" }).format(blocked.value.map((x) => t("rooms.extensions.quoted", { name: x.name }))));
const heading = computed(() => !ready.value ? "" : open.value ? t("rooms.page.title", { host: open.value.hostName, card: open.value.cardName }) : invite.value?.kind === "unavailable" ? t("rooms.page.goneTitle") : invite.value?.kind === "card_closed" ? t("rooms.page.closedTitle") : invite.value?.kind === "restricted" ? t("rooms.restricted.title") : "");
watch([heading, ready], () => { if (ready.value && heading.value) document.title = pageTitle(heading.value); });

async function enter(spectator: boolean) {
  if (entering.value) return;
  entering.value = true;
  enterFailed.value = false;
  try {
    await props.source.enter(props.code, { spectator });
  } catch (err) {
    // 看頁面的這段時間裡坐滿了、鎖了、結束了或自己被處分：重讀就會換成對的那一頁
    if (["ROOM_FULL", "ROOM_UNAVAILABLE", "NOT_ALLOWED"].includes(roomErrorCode(err))) {
      await load();
      // 重讀後看起來還是進得去，就不能什麼都不說
      enterFailed.value = roomErrorCode(err) !== "ROOM_FULL" && !!open.value;
    } else enterFailed.value = true;
  } finally {
    entering.value = false;
  }
}
</script>

<template>
  <RegionUnavailable v-if="invite?.kind === 'region'" />
  <div v-else-if="ready" class="room-invite" :class="{ 'room-invite--plain': !open }">
    <div v-if="failed" class="page room-invite__message">
      <p class="muted" role="alert">{{ $t("rooms.page.loadFailed") }}</p>
      <button type="button" class="btn btn--primary btn--lg" @click="load">{{ $t("rooms.reload") }}</button>
    </div>
    <p v-else-if="!invite" class="page subtle room-invite__message" role="status">{{ $t("state.loading") }}</p>

    <div v-else-if="invite.kind === 'adult'" class="page room-invite__gate">
      <p class="muted">{{ $t("rooms.page.adultLead") }}</p>
      <AdultGate @enabled="load" />
    </div>

    <article v-else-if="open" class="room-invite__card" data-testid="room-invite">
      <div class="room-invite__cover" :style="open.coverUrl ? { backgroundImage: `url(${JSON.stringify(open.coverUrl)})` } : {}" />
      <div class="room-invite__body">
        <div class="room-invite__faces" aria-hidden="true">
          <template v-for="(m, i) in open.members.slice(0, 5)" :key="i">
            <img v-if="m.avatarUrl" :src="m.avatarUrl" alt="" /><span v-else :style="{ '--h': hueFrom(m.name || '?') }">{{ [...(m.name || "?")][0] }}</span>
          </template>
          <small v-if="open.memberCount > 5">+{{ open.memberCount - 5 }}</small>
        </div>
        <h1 class="room-invite__title">{{ heading }}</h1>
        <p>{{ open.seatsLeft > 0 ? $t("rooms.page.people", { n: open.memberCount, seats: open.seatsLeft }) : $t(open.canSpectate ? "rooms.page.fullWatch" : "rooms.page.full") }}</p>
        <p v-if="!blocked.length && (open.seatsLeft > 0 || open.canSpectate)" class="room-invite__self">{{ $t("rooms.page.as", { name: open.self.name }) }}</p>
        <RoomExtensions :items="extensions" />
        <p v-if="blocked.length" class="notice" role="status" data-testid="room-ext-blocked">{{ $t(onlyAdult ? "rooms.extensions.adult" : "rooms.extensions.blocked", { names: blockedNames, host: open.hostName }, blocked.length) }}</p>
        <RoomNotes v-else class="room-invite__notes" :retention-hours="open.retentionHours" />
        <p v-if="enterFailed" class="notice notice--error" role="alert">{{ $t("rooms.page.joinFailed") }}</p>
        <AdultGate v-if="onlyAdult" class="room-invite__adult" @enabled="load" />
        <div v-else-if="blocked.length" class="room-invite__actions"><RouterLink class="btn btn--primary btn--lg" :to="lp('/')">{{ $t("notFound.back") }}</RouterLink></div>
        <div v-else class="room-invite__actions">
          <button v-if="open.canSpectate" type="button" class="btn btn--lg" :class="{ 'btn--primary': open.seatsLeft <= 0 }" :disabled="entering" data-testid="room-watch" @click="enter(true)">{{ $t("rooms.page.watch") }}</button>
          <button v-if="open.seatsLeft > 0" type="button" class="btn btn--primary btn--lg" :disabled="entering" data-testid="room-join" @click="enter(false)">{{ $t("rooms.page.join") }}</button>
          <button v-else-if="!open.canSpectate" type="button" class="btn btn--primary btn--lg" :disabled="loading" @click="load">{{ $t("rooms.page.check") }}</button>
        </div>
      </div>
    </article>

    <div v-else class="page room-invite__message">
      <h1 class="room-invite__title">{{ heading }}</h1>
      <p v-if="invite.kind === 'restricted'" class="muted">{{ $t("rooms.restricted.body", { time: dateTime(invite.until) }) }}</p>
      <p v-else class="muted">{{ $t(invite.kind === "card_closed" ? "rooms.page.closedBody" : "rooms.page.goneBody") }}</p>
      <RouterLink v-if="invite.kind === 'unavailable' && invite.card" class="btn btn--primary btn--lg" :to="lp(`/cards/${encodeURIComponent(String(invite.card.id))}`)">{{ $t("rooms.page.goneCard", { card: invite.card.name }) }}</RouterLink>
      <RouterLink v-else class="btn btn--primary btn--lg" :to="lp('/')">{{ $t("notFound.back") }}</RouterLink>
    </div>
  </div>
</template>

<style scoped>
.room-invite p { margin: 0; }
.room-invite__message { max-width: 460px; min-height: 60vh; display: grid; align-content: center; justify-items: center; gap: var(--s-4); text-align: center; }
.room-invite__message p, .room-invite__title { text-wrap: pretty; }
.room-invite__message .btn { max-width: 100%; height: auto; min-height: var(--h-lg); padding-block: var(--s-2); white-space: normal; }
.room-invite__title { margin: 0; font-size: 22px; font-weight: 700; line-height: 1.35; overflow-wrap: anywhere; }
.room-invite__gate { display: grid; gap: var(--s-4); justify-items: center; padding-top: var(--s-7); text-align: center; }
.room-invite__gate :deep(.gate) { margin-block: 0; }

.room-invite__card { max-width: 920px; margin: var(--s-6) auto; display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 6fr); min-height: 460px; overflow: hidden; background: var(--surface); border-radius: var(--r-lg); box-shadow: 0 0 0 1px var(--line), var(--shadow-sm); }
.room-invite__cover { background: var(--surface-2) center / cover no-repeat; }
.room-invite__body { display: flex; flex-direction: column; justify-content: center; gap: var(--s-3); padding: var(--s-6) var(--s-5); line-height: 1.5; }
.room-invite__adult { width: 100%; margin: 0; padding: var(--s-4); }
.room-invite__self { font-size: 14px; color: var(--text-2); }
.room-invite__faces { display: flex; align-items: center; }
.room-invite__faces img, .room-invite__faces span { width: 36px; height: 36px; margin-inline-end: -8px; border-radius: 50%; object-fit: cover; box-shadow: 0 0 0 2px var(--surface); }
.room-invite__faces span { display: grid; place-items: center; font-weight: 600; font-size: 14px; color: hsl(var(--h) 45% 30%); background: hsl(var(--h) 55% 86%); }
.room-invite__faces small { margin-inline-start: 16px; font-size: 13px; color: var(--text-2); }
.room-invite__actions { display: flex; gap: var(--s-2); margin-top: var(--s-2); }
.room-invite__actions .btn { flex: 1 1 0; min-width: 0; height: auto; min-height: var(--h-lg); padding-block: var(--s-2); white-space: normal; }

/* 手機：封面吃剩下的高度，放不下就縮到看不見，文字與按鈕不縮 */
@media (max-width: 760px) {
  .room-invite:not(.room-invite--plain) { height: calc(100dvh - var(--site-header-h, var(--header-h))); min-height: min-content; display: flex; flex-direction: column; }
  .room-invite__card { flex: 1; width: 100%; min-height: 0; margin: 0; display: flex; flex-direction: column; border-radius: 0; box-shadow: none; background: none; }
  .room-invite__cover { flex: 1 1 0; min-height: 0; max-height: 300px; }
  .room-invite__body { flex: none; justify-content: flex-start; gap: var(--s-2); padding: var(--s-3) var(--s-4) calc(var(--s-3) + env(safe-area-inset-bottom)); }
  .room-invite__title { font-size: 20px; }
}
</style>
