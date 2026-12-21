<script setup lang="ts">
import { BOARD_PATH } from "@/lib/board-path";
/**
 * 頁首的聖誕通行證入口：禮物圖示，升了級還沒看就加一顆星星角標。只是角標，對話頁不彈任何東西。
 * 開站與回到首頁時順手同步一次（10 分鐘內同步過就不打），升級提示與角標靠這份結果。
 */
import { computed, onMounted, onUnmounted, watch } from "vue";
import { useRoute } from "vue-router";
import AccountIcon from "@/components/AccountIcon.vue";
import { levelUp, loadPass, passSyncDue, passViewFor, refreshPassProgress } from "@/lib/pass";
import { useSession } from "@/lib/session";
import { useLocalePath } from "@/lib/use-locale";

const route = useRoute();
const session = useSession();
const { lp } = useLocalePath();
const newLevel = computed(() => !!passViewFor(String(session.me?.accountNumId)) && levelUp.value > 0);
watch(() => [session.me?.accountNumId, route.path === lp(BOARD_PATH)] as const, async ([id, home], before) => {
  if (!id || (before && before[0] === id && !home)) return;
  // 遊玩頁沒有站台頁首；回來時即使同步期限還沒到，也要重新讀星級。
  if (before?.[0] !== id && !passSyncDue(String(id))) {
    refreshPassProgress(session, id);
    return;
  }
  const token = await session.accessToken();
  if (token) await loadPass(token, String(id), false, () => session.me?.accountNumId === id).catch(() => {});
}, { immediate: true });

function onPageShow(event: PageTransitionEvent) {
  if (event.persisted) refreshPassProgress(session, session.me?.accountNumId);
}
onMounted(() => window.addEventListener("pageshow", onPageShow));
onUnmounted(() => window.removeEventListener("pageshow", onPageShow));
</script>

<template>
  <RouterLink :to="lp('/pass')" class="gh pass-entry" :aria-label="$t(newLevel ? 'pass.entry.new' : 'pass.entry')" :title="$t('pass.entry')">
    <AccountIcon name="gift" />
    <span v-if="newLevel" class="pass-entry__star" aria-hidden="true">★</span>
  </RouterLink>
</template>

<style scoped>
.pass-entry { position: relative; }
/* 手機上手指點得到：44px（頁首其他圖示維持 34px）。.gh.pass-entry 蓋過 App 的 .gh 尺寸，不看樣式表先後 */
@media (pointer: coarse) { .gh.pass-entry { width: var(--h-lg); height: var(--h-lg); } }
/* 320 寬放不下：首頁多一顆 R18 開關時字標會被截（實測 2026-12-08），360 以上才放；更窄的手機從首頁活動輪播進通行證 */
@media (max-width: 359px) { .gh.pass-entry { display: none; } }
.pass-entry__star {
  position: absolute; top: 1px; right: 0; display: flex; align-items: center; justify-content: center;
  width: 15px; height: 15px; border-radius: var(--r-pill); background: var(--accent-grad); color: var(--on-accent);
  font-size: 9px; line-height: 1; box-shadow: 0 0 0 2px var(--surface);
}
</style>
