<script setup lang="ts">
/** 設定 › 內容 的封鎖名單。從房間封鎖的人只有暱稱、頭像與在哪張卡遇到，不連到作者頁。 */
import { nextTick, onMounted, ref, watch } from "vue";
import { useSession } from "@/lib/session";
import { useRoomsMessages } from "@/lib/games-messages";
import { fetchBlocks, unblock, type BlockedMember } from "@/lib/rooms";
import RoomRow from "./RoomRow.vue";

const session = useSession();
const ready = useRoomsMessages();
const items = ref<BlockedMember[]>([]);
const more = ref(false);
const loading = ref(true);
const failed = ref(false);
const busyId = ref("");
const actionFailed = ref(false);
const lifted = ref("");

const token = async () => { const value = await session.accessToken(); if (!value) throw new Error("session required"); return value; };
async function load(next = false) {
  loading.value = true;
  failed.value = false;
  try {
    const page = await fetchBlocks(await token(), next ? items.value.length : 0);
    items.value = next ? [...items.value, ...page.items.filter((x) => !items.value.some((y) => y.id === x.id))] : page.items;
    more.value = page.hasNext;
  } catch { failed.value = true; } finally { loading.value = false; }
}
async function lift(item: BlockedMember) {
  if (busyId.value) return;
  busyId.value = item.id;
  actionFailed.value = false;
  lifted.value = "";
  try {
    await unblock(item, await token());
    items.value = items.value.filter((x) => x.id !== item.id);
    lifted.value = item.displayName;
    if (!items.value.length && more.value) await load();
  } catch { actionFailed.value = true; } finally { busyId.value = ""; }
}
onMounted(() => { void load(); });
// 從房間面板帶著 #blocked 進來：設定頁捲動時這一區的文案可能還沒載好，載好再捲一次
watch(ready, async (now) => {
  if (!now || location.hash !== "#blocked") return;
  await nextTick();
  document.getElementById("blocked")?.scrollIntoView({ block: "start" });
}, { immediate: true });
</script>

<template>
  <section v-if="ready" id="blocked" class="panel set-card" :aria-busy="loading">
    <p class="eyebrow set-card__head">{{ $t("rooms.blocks.title") }}</p>
    <p v-if="failed" class="notice notice--error" role="alert">{{ $t("rooms.blocks.loadFailed") }} <button type="button" class="btn btn--sm" @click="load(items.length > 0)">{{ $t("rooms.reload") }}</button></p>
    <p v-else-if="loading && !items.length" class="subtle" role="status">{{ $t("state.loading") }}</p>
    <p v-else-if="!items.length" class="subtle">{{ $t("rooms.blocks.empty") }}</p>
    <template v-if="items.length">
      <p class="subtle">{{ $t("rooms.blocks.hint") }}</p>
      <div class="blocks">
        <RoomRow v-for="item in items" :key="item.id" person :title="item.displayName" :avatar="item.avatarUrl" :note="item.handle ? `@${item.handle}` : item.cardName ? $t('rooms.blocks.metIn', { card: item.cardName }) : ''">
          <button type="button" class="btn blocks__lift" :disabled="busyId === item.id" :aria-label="$t('rooms.blocks.unblockName', { name: item.displayName })" @click="lift(item)">{{ $t("rooms.blocks.unblock") }}</button>
        </RoomRow>
      </div>
      <button v-if="more" type="button" class="btn" :disabled="loading" @click="load(true)">{{ $t("res.more") }}</button>
    </template>
    <p v-if="lifted" class="subtle" role="status">{{ $t("rooms.blocks.unblocked", { name: lifted }) }}</p>
    <p v-if="actionFailed" class="notice notice--error" role="alert">{{ $t("rooms.actionFailed") }}</p>
  </section>
</template>

<style scoped>
.set-card p { margin: 0; }
.blocks { display: grid; margin: 0 calc(-1 * var(--s-2)); }
.blocks__lift { flex: none; }
</style>
