<script setup lang="ts">
/**
 * 作者資源入口：「我的卡片」與「建立角色卡」頁首的組件庫、加入 Discord。
 *
 * 手機兩顆並排各半，說明句在各自下面（Discord 在左）。桌機一列放得下時改成圖示加文字、沒有外框，
 * 組件庫在前，說明句只留給滑鼠提示與讀屏（設計稿 2026-12-24-component-library-entry 的「桌機頁首-新版」）。
 * 切換點：我的卡片同一列還有額度與兩顆建卡鈕，看視窗寬；建立角色卡旁邊可能有右欄，看頁首自己的寬（container author-head）。
 *
 * Discord 的邀請連結優先取自 App.vue 提供的 siteLinksKey（同一次 /community/config 請求）；
 * 單獨掛載時才自己讀一次。沒有邀請連結時只剩組件庫一顆，手機上撐滿整列。
 */
import { computed, inject, onMounted, ref } from "vue";
import { RouterLink } from "vue-router";
import CommunityIcon from "@/components/CommunityIcon.vue";
import { communityRequest } from "@/lib/community";
import { COMPONENTS_PATH } from "@/lib/games";
import { siteLinksKey } from "@/lib/site-links";
import { track } from "@/lib/track";
import { useLocalePath } from "@/lib/use-locale";

const props = defineProps<{ where: "my-cards" | "editor" }>();
const { lp } = useLocalePath();

const siteLinks = inject(siteLinksKey, null);
const fallbackInvite = ref<string | null>(null);

const invite = computed(() => {
  const raw = siteLinks ? siteLinks.value.discordInvite : fallbackInvite.value;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
});

const discordHint = computed(() => `author-discord-hint-${props.where}`);
const componentsHint = computed(() => `author-components-hint-${props.where}`);

onMounted(() => {
  if (siteLinks) return;
  communityRequest<{ invite?: string | null }>("/community/config")
    .then((r) => {
      fallbackInvite.value = typeof r?.invite === "string" && r.invite.trim() ? r.invite.trim() : null;
    })
    .catch(() => {});
});
</script>

<template>
  <div class="ares" :class="[`ares--${where}`, { 'ares--one': !invite }]" data-author-resources :data-where="where">
    <div v-if="invite" class="ares__item ares__item--discord" data-author-discord>
      <a
        :href="invite"
        target="_blank"
        rel="noopener noreferrer"
        class="btn btn--discord ares__btn"
        :aria-describedby="discordHint"
        :title="$t('authorDiscord.hint')"
        @click="track('cta', { detail: 'discord', subject: where })"
      >
        <CommunityIcon name="discord" />
        <span>{{ $t("community.join") }}</span>
      </a>
      <p :id="discordHint" class="ares__hint">{{ $t("authorDiscord.hint") }}</p>
    </div>
    <div class="ares__item" data-author-components>
      <!-- 建卡頁開新分頁：寫到一半的表單留在原處 -->
      <RouterLink
        :to="lp(COMPONENTS_PATH)"
        :target="where === 'editor' ? '_blank' : undefined"
        class="btn ares__btn"
        :aria-describedby="componentsHint"
        :title="$t('componentLibrary.hint')"
        @click="track('cta', { detail: 'components', subject: where })"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z" /><path d="m4 7.5 8 4.5 8-4.5M12 12v9" /></svg>
        <span>{{ $t("componentLibrary.title") }}</span>
      </RouterLink>
      <p :id="componentsHint" class="ares__hint">{{ $t("componentLibrary.hint") }}</p>
    </div>
  </div>
</template>

<style scoped>
.ares { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--s-1) var(--s-3); min-width: 0; }
.ares--one { grid-template-columns: minmax(0, 1fr); }
/* 兩欄共用「按鈕、說明」兩列：一顆折成兩行時另一顆跟著一樣高 */
.ares__item { display: grid; grid-template-columns: minmax(0, 1fr); grid-row: span 2; grid-template-rows: subgrid; min-width: 0; }
/* 半欄裝不下長語言的整句按鈕字時折行，不裁字 */
.ares__btn { width: 100%; height: auto; min-height: var(--h-lg); padding: 6px var(--s-2); font-weight: 600; white-space: normal; line-height: 1.25; overflow-wrap: anywhere; }
.ares__btn svg { flex: none; width: 18px; height: 18px; }
.ares__hint { margin: 0; font-size: 13px; line-height: 1.5; color: var(--text-2); overflow-wrap: anywhere; }
:lang(ko) .ares__hint, :lang(ko) .ares__btn { word-break: keep-all; }
:lang(ja) .ares__hint, :lang(ja) .ares__btn { word-break: auto-phrase; }

@media (min-width: 1040px) {
  .ares--my-cards { display: flex; flex: none; gap: var(--s-1); }
  .ares--my-cards .ares__item--discord { order: 1; }
  .ares--my-cards .ares__btn { width: auto; min-height: var(--h-md); padding: 0 var(--s-3); border-color: transparent; background: transparent; font-weight: 500; white-space: nowrap; }
  .ares--my-cards .ares__btn:hover { background: var(--surface-2); }
  .ares--my-cards .ares__hint { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
}
@container author-head (min-width: 640px) {
  .ares--editor { display: flex; flex: none; gap: var(--s-1); }
  .ares--editor .ares__item--discord { order: 1; }
  .ares--editor .ares__btn { width: auto; min-height: var(--h-md); padding: 0 var(--s-3); border-color: transparent; background: transparent; font-weight: 500; white-space: nowrap; }
  .ares--editor .ares__btn:hover { background: var(--surface-2); }
  .ares--editor .ares__hint { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
}
@media (pointer: coarse) { .ares .ares__btn { min-height: var(--h-lg); } }
</style>
