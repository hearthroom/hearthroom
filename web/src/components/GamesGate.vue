<script setup lang="ts">
/**
 * /games 底下各頁的門（test-group-design.md）：遊戲專區對這個人開著才載入那一頁，
 * 否則畫站內一般的找不到頁——網址不變，跟亂打的網址看到的一樣。頁面程式碼只有成員的瀏覽器會去抓。
 * 還在問伺服器時什麼都不畫，避免成員先閃一下找不到頁。
 */
import { computed, defineAsyncComponent, type Component } from "vue";
import { useRoute } from "vue-router";
import { gamesOpen, gamesPending } from "@/lib/features";

const NotFoundPage = defineAsyncComponent(() => import("@/pages/NotFoundPage.vue"));
const pages = new Map<unknown, Component>();
const route = useRoute();

const view = computed<Component | null>(() => {
  if (gamesPending.value) return null;
  if (!gamesOpen.value) return NotFoundPage;
  const load = route.meta.gamesPage as (() => Promise<Component>) | undefined;
  if (!load) return NotFoundPage;
  let page = pages.get(load);
  if (!page) pages.set(load, page = defineAsyncComponent(load as () => Promise<{ default: Component }>));
  return page;
});
</script>

<template>
  <component :is="view" v-if="view" />
</template>
