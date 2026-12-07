<script setup lang="ts">
/**
 * 頁首的聖誕通行證入口：禮物圖示，升了級還沒看就加一顆星星角標。只是角標，對話頁不彈任何東西。
 * 開站與回到首頁時順手同步一次（10 分鐘內同步過就不打），升級提示與角標靠這份結果。
 */
import { watch } from "vue";
import { useRoute } from "vue-router";
import AccountIcon from "@/components/AccountIcon.vue";
import { levelUp, loadPass } from "@/lib/pass";
import { useSession } from "@/lib/session";
import { useLocalePath } from "@/lib/use-locale";

/** compact：頁首擠的時候（手機、窄桌機）不放圖示，跟外觀、語言一樣；同步與升級提示照常 */
defineProps<{ compact?: boolean }>();
const route = useRoute();
const session = useSession();
const { lp } = useLocalePath();
watch(() => [session.me?.accountNumId, route.path === lp("/")] as const, async ([id, home], before) => {
  if (!id || (before && before[0] === id && !home)) return;
  const token = await session.accessToken();
  if (token) await loadPass(token, String(id), false).catch(() => {});
}, { immediate: true });
</script>

<template>
  <RouterLink v-if="!compact" :to="lp('/pass')" class="gh pass-entry" :aria-label="$t(levelUp ? 'pass.entry.new' : 'pass.entry')" :title="$t('pass.entry')">
    <AccountIcon name="gift" />
    <span v-if="levelUp" class="pass-entry__star" aria-hidden="true">★</span>
  </RouterLink>
</template>

<style scoped>
.pass-entry { position: relative; }
.pass-entry__star {
  position: absolute; top: 1px; right: 0; display: flex; align-items: center; justify-content: center;
  width: 15px; height: 15px; border-radius: var(--r-pill); background: var(--accent-grad); color: var(--on-accent);
  font-size: 9px; line-height: 1; box-shadow: 0 0 0 2px var(--surface);
}
</style>
