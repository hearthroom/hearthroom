<script setup lang="ts">
/**
 * 根網址分流打開後 `/` 用的頁：會員、App、帶榜單參數的看榜單，其餘訪客看介紹頁（lib/root-view.ts）。
 * 分流關著時路由直接把 `/` 給 BoardPage，這個元件不會出現。
 */
import { computed, defineAsyncComponent } from "vue";
import { useRoute } from "vue-router";
import BoardPage from "./BoardPage.vue";
import { useRootView } from "@/lib/use-root-view";
import { landingLoaded, loadLanding } from "@/lib/landing-module";

const LandingPage = landingLoaded() ?? defineAsyncComponent(loadLanding);
const route = useRoute();
const view = useRootView(computed(() => route.query));
</script>

<template>
  <BoardPage v-if="view === 'board'" />
  <LandingPage v-else at="root" />
</template>
