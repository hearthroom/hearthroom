<script setup lang="ts">
/**
 * 測試分組功能各頁的門（test-group-design.md）：route.meta.feature 說是哪個功能（games、events、rooms），
 * 那個功能對這個人開著才載入 route.meta.page，否則畫站內一般的找不到頁——網址不變，跟亂打的網址看到的一樣。
 * 頁面程式碼只有成員的瀏覽器會去抓。還在問伺服器時什麼都不畫，避免成員先閃一下找不到頁。
 */
import { computed, defineAsyncComponent, type Component } from "vue";
import { useRoute } from "vue-router";
import { eventsOpen, eventsPending, gamesOpen, gamesPending, roomsOpen, roomsPending } from "@/lib/features";

const NotFoundPage = defineAsyncComponent(() => import("@/pages/NotFoundPage.vue"));
const gates = { games: { open: gamesOpen, pending: gamesPending }, events: { open: eventsOpen, pending: eventsPending }, rooms: { open: roomsOpen, pending: roomsPending } };
const pages = new Map<unknown, Component>();
const route = useRoute();

const view = computed<Component | null>(() => {
  const gate = gates[route.meta.feature as keyof typeof gates];
  const load = route.meta.page as (() => Promise<Component>) | undefined;
  if (!gate || !load) return NotFoundPage;
  if (gate.pending.value) return null;
  if (!gate.open.value) return NotFoundPage;
  let page = pages.get(load);
  if (!page) pages.set(load, page = defineAsyncComponent(load as () => Promise<{ default: Component }>));
  return page;
});
</script>

<template>
  <component :is="view" v-if="view" />
</template>
