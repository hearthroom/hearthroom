<script setup lang="ts">
/**
 * 介紹頁（任務 2026-12-11-landing-page）。
 *
 * 目前只有外殼：標題、說明、兩顆行動鈕與展示卡資料。各區塊的視覺（卡牆、聊天場景、CLI、收尾、頁尾）
 * 等 v3 規格定版後再畫，不要在這裡先補。
 */
import { computed, onMounted, ref } from "vue";
import { RouterLink } from "vue-router";
import { useI18n } from "vue-i18n";
import { fetchLandingCards, type LandingCard } from "@/lib/api";
import { BOARD_PATH } from "@/lib/board-path";
import { cardStill } from "@/lib/card-thumb";
import { contentLang, defaultZone } from "@/lib/i18n";
import { loginPath } from "@/lib/login-return";
import { useSession } from "@/lib/session";
import { signedInGuess } from "@/lib/signin-hint";
import { track } from "@/lib/track";
import { useLocalePath } from "@/lib/use-locale";

const props = withDefaults(defineProps<{ at?: "about" | "root" }>(), { at: "about" });
const { t } = useI18n();
const { lp, locale } = useLocalePath();
const session = useSession();
const member = computed(() => !!session.me || (!session.ready && signedInGuess()));

const cards = ref<LandingCard[]>([]);
onMounted(() => {
  fetchLandingCards(defaultZone(locale.value), contentLang(locale.value))
    .then((items) => { cards.value = items; })
    .catch(() => { cards.value = []; });
});
/** 少於 4 張不畫卡牆（ui.md §5：不足時換備援畫面） */
const wall = computed(() => (cards.value.length >= 4 ? cards.value : []));

// 從介紹頁登入一律落在登入後首頁
const startTo = computed(() => (member.value ? lp("/") : lp(loginPath("/"))));
const tap = (detail: "start" | "browse" | "home") => track("landing", { detail, subject: props.at });
</script>

<template>
  <section class="landing" data-landing>
    <div class="landing__hero">
      <h1 class="landing__title"><span>{{ t("landing.hero.titleA") }}</span> <span>{{ t("landing.hero.titleB") }}</span></h1>
      <p class="landing__lead">{{ t("landing.hero.lead") }}</p>
      <div class="landing__actions">
        <RouterLink :to="startTo" class="btn btn--primary btn--lg" data-landing-start @click="tap(member ? 'home' : 'start')">{{ t(member ? "landing.home" : "landing.start") }}</RouterLink>
        <RouterLink :to="lp(BOARD_PATH)" class="btn btn--lg" data-landing-browse @click="tap('browse')">{{ t("landing.browse") }}</RouterLink>
      </div>
    </div>
    <ul v-if="wall.length" class="landing__wall" data-landing-wall>
      <li v-for="card in wall" :key="card.id">
        <RouterLink :to="lp(`/cards/${card.id}`)" :aria-label="card.name">
          <img :src="cardStill(card.cover, 300)" alt="" loading="lazy" decoding="async" />
        </RouterLink>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.landing { max-width: var(--page); margin: 0 auto; padding: var(--s-6) var(--s-4); display: grid; gap: var(--s-6); }
.landing__title { margin: 0; font-size: clamp(32px, 6vw, 56px); line-height: 1.1; text-wrap: balance; }
.landing__title span { display: inline-block; }
.landing__lead { margin: var(--s-3) 0 0; color: var(--text-2); max-width: 30em; }
.landing__actions { margin-top: var(--s-5); display: flex; flex-wrap: wrap; gap: var(--s-3); }
.landing__wall { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: var(--s-3); }
.landing__wall a { display: block; aspect-ratio: 3 / 4; border-radius: var(--r-md); overflow: hidden; background: var(--surface-2); }
.landing__wall img { width: 100%; height: 100%; object-fit: cover; display: block; }
:lang(ko) .landing__title, :lang(ko) .landing__lead { word-break: keep-all; }
:lang(ja) .landing__title, :lang(ja) .landing__lead { word-break: auto-phrase; }
</style>
