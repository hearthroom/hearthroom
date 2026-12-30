<script setup lang="ts">
/**
 * 介紹頁（任務 2026-12-11-landing-page，ui.md v8）。
 *
 * 由上而下：首屏（遊玩 6：創作 4）→ 封面牆 → 遊玩場景（釘住）→ 創作標頭 → 創作場景（釘住）→ CLI 與安裝指令
 * → 收尾 → 常見問題 → 最新文章 → 更新紀錄 → 手機固定動作列。
 * 整頁固定「晴空」淺色（[data-tone=sky] 的一組變數只在這裡），不跟系統深色；站台其他頁照舊。
 * 封面牆、文章、更新紀錄各自請求，失敗或為空時只有那一區不輸出。
 */
import { vBottomBar } from "@/lib/bottom-bar";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { useI18n } from "vue-i18n";
import LandingCreateScene from "@/components/landing/LandingCreateScene.vue";
import LandingPlayScene from "@/components/landing/LandingPlayScene.vue";
import LandingUpdates from "@/components/landing/LandingUpdates.vue";
import LandingWall from "@/components/landing/LandingWall.vue";
import { cliSiteUrl } from "@/lib/agent-setup";
import { fetchLandingCards, fetchLandingPosts, fetchLandingUpdates, type LandingCard, type LandingPost, type LandingUpdate } from "@/lib/api";
import { contentLang, defaultZone } from "@/lib/i18n";
import { holdLightPage } from "@/lib/appearance";
import { landingShown } from "@/lib/landing-shown";
import { artVars } from "@/lib/landing-art";
import { arrivedWithShareRef } from "@/lib/share-ref";
import { WALL_MIN } from "@/lib/landing-wall";
import { joinHalves } from "../../../shared/landing-seo";
import { siteLockup, siteName } from "../../../shared/site-name";
import { useSession } from "@/lib/session";
import { signedInGuess } from "@/lib/signin-hint";
import { track } from "@/lib/track";
import { useLocalePath } from "@/lib/use-locale";
import type { LandingDetail } from "../../../shared/landing-events";

const props = withDefaults(defineProps<{ at?: "about" | "root" }>(), { at: "about" });
const { t } = useI18n();
const { lp, locale } = useLocalePath();
// 標題兩半之間：英韓要空格（第二半換行時看不見；上下排法的創作橫帶排成一行時就是詞間空格），與伺服器版首屏相同
const halfGap = computed(() => joinHalves(locale.value, "", ""));
const route = useRoute();
const session = useSession();
const member = computed(() => !!session.me || (!session.ready && signedInGuess()));

/** CLI 的安裝指令與原始碼（取自 cli 站的安裝說明；指令不翻譯） */
const INSTALL = "curl -fsSL https://raw.githubusercontent.com/hearthroom/cli/main/install.sh | sh";
const CLI_REPO = "https://github.com/hearthroom/cli";
const cliUrl = computed(() => cliSiteUrl());

const cards = ref<LandingCard[] | null>(null);
const posts = ref<LandingPost[]>([]);
const updates = ref<LandingUpdate[]>([]);
/** 載入中先當作有牆（骨架佔位），資料回來不足 12 張才收掉 */
const hasWall = computed(() => cards.value === null || cards.value.length >= WALL_MIN);
// 整頁固定晴空淺色：頁首、頁尾跟著淺，離開就還原使用者自己的外觀
holdLightPage(true);
landingShown.value = props.at;
onBeforeUnmount(() => {
  holdLightPage(false);
  landingShown.value = null;
});
// 換語言時同一個頁面元件會被沿用（/about ↔ /ja/about），所以跟著語言重抓；晚回來的舊語言回應丟掉
let loadSeq = 0;
function load(lang: string) {
  const seq = ++loadSeq;
  // 分頁標題與伺服器寫進 <head> 的同一份（src/head.ts landingMeta）
  document.title = `${siteLockup(lang) ?? siteName(lang)} · ${t("landing.meta.title")}`;
  const keep = <T,>(target: { value: T }, value: T) => { if (seq === loadSeq) target.value = value; };
  cards.value = null;
  fetchLandingCards(defaultZone(lang), contentLang(lang)).then((items) => keep(cards, items), () => keep(cards, []));
  fetchLandingPosts(lang).then((items) => keep(posts, items.slice(0, 3)), () => keep(posts, []));
  fetchLandingUpdates(lang).then((items) => keep(updates, items), () => keep(updates, []));
}
watch(locale, load, { immediate: true });

// 「立即啟程」一律去榜單，不帶人去登入（owner 12/11 第十三次意見：先看卡，想玩再登入）。
// 邀請碼進站時已存在這台瀏覽器（lib/share-ref.ts，30 天），之後在榜單或卡片頁註冊照樣綁定，不必帶在網址上。
// 已登入的換成「回到首頁」
const startTo = computed(() => (member.value ? lp("/") : lp("/discover")));
const startLabel = (key: string) => t(member.value ? "landing.home" : key);
// 邀請連結進站：網址上的碼在路由守衛就拿掉了，所以看守衛留下的記號（lib/share-ref.ts）
const invited = computed(() => arrivedWithShareRef() || (typeof route.query.ref === "string" && route.query.ref !== ""));
const tap = (detail: LandingDetail, subject: string = props.at) => track("landing", { detail, subject });
const tapStart = (detail: LandingDetail) => tap(member.value && detail === "start" ? "home" : detail);

const copied = ref(false);
let copiedTimer = 0;
async function copyInstall() {
  tap("copy");
  try {
    await navigator.clipboard.writeText(INSTALL);
    copied.value = true;
    clearTimeout(copiedTimer);
    copiedTimer = window.setTimeout(() => { copied.value = false; }, 2000);
  } catch {
    // 拿不到剪貼簿：指令本身可選取，讀者自己複製
  }
}

const FAQ = [1, 2, 3, 4, 5];
/** 每題只記第一次打開（第一題預設就開著，不算） */
const faqSeen = new Set<number>([1]);
const onFaq = (n: number, e: Event) => {
  if (!(e.target as HTMLDetailsElement).open || faqSeen.has(n)) return;
  faqSeen.add(n);
  tap("faq", String(n));
};
const postDate = (ms: number | null) => (ms ? new Date(ms).toISOString().slice(0, 10) : "");

/** 手機固定動作列：首屏「開始玩」已捲出、收尾還沒進來、兩段釘住場景都不在視窗內；已登入不出現 */
const closing = ref<HTMLElement | null>(null);
const seen = ref({ hero: true, closing: false, scenes: 0 });
const dock = computed(() => !member.value && !seen.value.hero && !seen.value.closing && seen.value.scenes === 0);
let io: IntersectionObserver | null = null;
const inScene = new Set<Element>();
onMounted(() => {
  if (typeof IntersectionObserver !== "function") return;
  io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const key = (e.target as HTMLElement).dataset.dockWatch;
      if (key === "hero") seen.value.hero = e.isIntersecting;
      else if (key === "closing") seen.value.closing = e.isIntersecting;
      else if (e.isIntersecting) inScene.add(e.target);
      else inScene.delete(e.target);
    }
    seen.value.scenes = inScene.size;
  });
  document.querySelectorAll("[data-dock-watch], [data-landing-scene]").forEach((el) => io!.observe(el));
});
onBeforeUnmount(() => {
  io?.disconnect();
  clearTimeout(copiedTimer);
});
</script>

<template>
  <div class="lp" :class="{ 'lp--member': member }" data-tone="sky" data-landing>
    <!-- 1 首屏：遊玩 6、創作 4 -->
    <section class="hero">
      <div class="hero__half hero__half--play">
        <div class="hero__art" :style="artVars('hero-play')" aria-hidden="true" />
        <div class="hero__tint" aria-hidden="true" />
        <div class="hero__body">
          <span v-if="invited" class="lp-pill lp-pill--warm">{{ t("landing.hero.invite") }}</span>
          <span v-else class="lp-pill">{{ t("landing.hero.playPill") }}</span>
          <h1 class="hero__title"><span>{{ t("landing.hero.playTitleA") }}</span>{{ halfGap }}<span class="lp-accent">{{ t("landing.hero.playTitleB") }}</span></h1>
          <p class="hero__lead">{{ t("landing.hero.playLead") }}</p>
          <div class="hero__cta" data-dock-watch="hero">
            <RouterLink :to="startTo" class="btn btn--lg lp-primary hero__start" data-landing-start @click="tapStart('start')">{{ startLabel("landing.hero.playCta") }}</RouterLink>
          </div>
          <p class="hero__tagline">{{ t("landing.hero.tagline") }}</p>
        </div>
      </div>
      <div class="hero__half hero__half--make">
        <div class="hero__art" :style="artVars('hero-create')" aria-hidden="true" />
        <div class="hero__tint" aria-hidden="true" />
        <div class="hero__body">
          <span class="lp-pill">{{ t("landing.hero.makePill") }}</span>
          <h2 class="hero__title hero__title--make"><span>{{ t("landing.hero.makeTitleA") }}</span>{{ halfGap }}<span class="lp-accent">{{ t("landing.hero.makeTitleB") }}</span></h2>
          <p class="hero__lead hero__lead--make">{{ t("landing.hero.makeLead") }}</p>
          <div class="hero__cta">
            <a :href="cliUrl" target="_blank" rel="noopener" class="btn lp-line hero__make" data-landing-make @click="tap('make')">{{ t("landing.hero.makeCta") }}</a>
          </div>
          <!-- 與左半的標語同高，兩顆按鈕才會在同一條線上 -->
          <p class="hero__tagline hero__tagline--spacer" aria-hidden="true">&nbsp;</p>
        </div>
      </div>
      <i class="hero__divider" aria-hidden="true" />
      <!-- 手機：創作縮成一行 -->
      <div class="hero__mline">
        <span>{{ joinHalves(locale, t("landing.hero.makeTitleA"), t("landing.hero.makeTitleB")) }}</span>
        <a :href="cliUrl" target="_blank" rel="noopener" class="btn btn--sm lp-line" @click="tap('make')">{{ t("landing.hero.makeCta") }}</a>
      </div>
    </section>

    <!-- 2 封面牆：牆在上，標題疊在牆的下緣（v9）；封面不足時只留標題 -->
    <section class="wall-sec" :class="{ 'wall-sec--bare': !hasWall }">
      <LandingWall :cards="cards" :lp="lp" @tap="tap('tile')" />
      <header class="sec__head wall-sec__head">
        <span class="lp-pill">{{ t("landing.wall.pill") }}</span>
        <h2 class="lp-h2 lp-h2--big"><span>{{ t("landing.wall.titleA") }}</span><span>{{ t("landing.wall.titleB") }}</span></h2>
        <p class="sec__lead">{{ t("landing.wall.lead") }}</p>
        <RouterLink :to="startTo" class="btn btn--lg lp-primary" @click="tapStart('wall')">{{ startLabel("landing.wall.cta") }}</RouterLink>
      </header>
    </section>

    <!-- 3 遊玩場景 -->
    <LandingPlayScene @seen="tap('seen_play')" />

    <!-- 4 創作標頭 -->
    <section id="make" class="sec make-sec">
      <header class="sec__head">
        <span class="lp-pill">{{ t("landing.make.pill") }}</span>
        <h2 class="lp-h2 lp-h2--big">{{ t("landing.make.title") }}</h2>
        <p class="sec__lead">{{ t("landing.make.lead") }}</p>
      </header>
    </section>

    <!-- 5 創作場景，其下接 CLI -->
    <LandingCreateScene :play-to="startTo" @seen="tap('seen_make')" @play="tapStart('make_play')" />
    <section class="sec cli-sec">
      <div class="cli__btns">
        <a :href="cliUrl" target="_blank" rel="noopener" class="btn btn--lg lp-primary" data-landing-cli @click="tap('cli')">{{ t("landing.make.cli") }}</a>
        <a :href="CLI_REPO" target="_blank" rel="noopener" class="btn btn--lg lp-line" @click="tap('github')">{{ t("landing.make.github") }}</a>
      </div>
      <div class="cli__install">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6l6 6-6 6M12 19h8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
        <code>{{ INSTALL }}</code>
        <button type="button" class="btn btn--sm lp-line" @click="copyInstall"><span aria-live="polite">{{ t(copied ? "landing.make.copied" : "landing.make.copy") }}</span></button>
      </div>
    </section>

    <!-- 6 收尾 -->
    <section ref="closing" class="closing" data-dock-watch="closing">
      <div class="closing__frame" aria-hidden="true"><div class="closing__art" :style="artVars('world-6')" /></div>
      <div class="closing__body">
        <h2 class="closing__title">{{ t("landing.end.title") }}</h2>
        <RouterLink :to="startTo" class="btn btn--lg lp-primary" @click="tapStart('closing')">{{ startLabel("landing.end.cta") }}</RouterLink>
      </div>
    </section>

    <!-- 7 常見問題 -->
    <section class="sec faq">
      <div class="faq__side">
        <span class="lp-pill">{{ t("landing.faq.pill") }}</span>
        <h2 class="lp-h2">{{ t("landing.faq.title") }}</h2>
      </div>
      <div class="faq__list">
        <details v-for="n in FAQ" :key="n" class="faq__item" :open="n === 1" @toggle="onFaq(n, $event)">
          <summary>{{ t(`landing.faq.q${n}`) }}</summary>
          <p>{{ t(`landing.faq.a${n}`) }}</p>
        </details>
      </div>
    </section>

    <!-- 8 最新文章 ＋ 更新紀錄 -->
    <section v-if="posts.length" class="sec posts" data-landing-posts>
      <header class="posts__head">
        <h2 class="lp-h2">{{ t("landing.posts.title") }}</h2>
        <RouterLink :to="lp('/blog')" class="lp-link">{{ t("landing.posts.all") }} →</RouterLink>
      </header>
      <div class="posts__grid">
        <a v-for="(p, i) in posts" :key="p.url" :href="p.url" class="post" @click="tap('post', String(i + 1))">
          <span class="post__cover"><img v-if="p.coverUrl" :src="p.coverUrl" alt="" loading="lazy" decoding="async" /></span>
          <time v-if="p.publishedAt" :datetime="postDate(p.publishedAt)">{{ postDate(p.publishedAt) }}</time>
          <span class="post__title">{{ p.title }}</span>
        </a>
      </div>
    </section>
    <div v-if="updates.length" class="sec">
      <LandingUpdates :items="updates" :lp="lp" @scrolled="tap('updates_scroll')" @arrow="tap('updates_arrow')" />
    </div>

    <!-- 手機固定動作列 -->
    <div class="dock" v-bottom-bar="dock" :class="{ 'dock--on': dock }" :aria-hidden="!dock">
      <RouterLink :to="startTo" class="btn btn--lg lp-primary" :tabindex="dock ? undefined : -1" @click="tap('dock')">{{ t("landing.hero.playCta") }}</RouterLink>
    </div>
  </div>
</template>

<style scoped>
/* 韓文照詞斷行，不在一個詞中間換行 */
.lp:lang(ko) { word-break: keep-all; overflow-wrap: anywhere; }
.lp {
  --lp-bg: #f9f4ea; --lp-cream-2: #f1e8d6;
  --lp-ink: #2a2540; --lp-ink-2: #4a4562; --lp-ink-3: #6a6585;
  --lp-coral: #e0476a; --lp-sky: #2d6bcf; --lp-honey: #ffd98a; --lp-honey-2: #f6b95a; --lp-amber: #b57a10;
  --lp-rel-ally: #f2a516; --lp-rel-foe: #e5486d; --lp-rel-mentor: #3a7be0;
  /* 小字用的「墨色」：線條、圓點用上面的亮色，13～14px 的字壓暗到米白（含膠囊淡底）上 ≥4.5:1 */
  --lp-coral-ink: #b53955; --lp-amber-ink: #8d5f0c;
  --lp-rel-ally-ink: #96650d; --lp-rel-foe-ink: #c23d5c; --lp-rel-mentor-ink: #336dc7;
  --lp-glass: rgba(255, 252, 246, .9); --lp-glass-edge: 0 0 0 1px #fff, 0 8px 20px -10px rgba(60, 80, 140, .5);
  --lp-soft: 0 14px 30px -12px rgba(60, 80, 140, .45);
  --lp-line: rgba(42, 37, 64, .14);
  --lp-serif: "Songti TC", "Noto Serif TC", "Noto Serif CJK TC", "PMingLiU", serif;
  color-scheme: light; color: var(--lp-ink); background: var(--lp-bg); container-type: inline-size; overflow-x: clip;
}
.lp:lang(zh-Hans) { --lp-serif: "Songti SC", "Noto Serif SC", "Noto Serif CJK SC", "SimSun", serif; }
.lp:lang(ja) { --lp-serif: "Hiragino Mincho ProN", "Yu Mincho", "Noto Serif JP", serif; }
.lp:lang(ko) { --lp-serif: "AppleMyungjo", "Noto Serif KR", serif; }
.lp:lang(en) { --lp-serif: Georgia, "Times New Roman", serif; }
.lp :deep(.sr-only) { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

/* 按鈕：主按鈕蜂蜜金、次按鈕墨色線框、玻璃鈕 */
.lp :deep(.lp-primary) {
  background: linear-gradient(180deg, var(--lp-honey), var(--lp-honey-2)); color: #2a1c06; font-weight: 700;
  border: 1px solid rgba(181, 122, 16, .55); box-shadow: 0 6px 16px -8px rgba(181, 122, 16, .6);
}
.lp :deep(.lp-primary:hover) { filter: brightness(1.04); }
.lp :deep(.lp-line) { background: transparent; color: var(--lp-ink); border: 1px solid rgba(42, 37, 64, .4); }
.lp :deep(.lp-line:hover) { background: rgba(42, 37, 64, .05); }
.lp :deep(.lp-glass-btn) { background: var(--lp-glass); color: var(--lp-ink); border: 0; box-shadow: var(--lp-glass-edge); }
.lp :deep(.lp-glass-btn:disabled) { opacity: .4; }
.lp :deep(.lp-primary:focus-visible), .lp :deep(.lp-line:focus-visible), .lp :deep(.lp-glass-btn:focus-visible) { outline: 2px solid var(--lp-sky); outline-offset: 2px; }
.lp :deep(.lp-link) { color: var(--lp-sky); font-weight: 600; text-decoration: none; }
.lp :deep(.lp-link:hover) { text-decoration: underline; }
.lp :deep(.lp-h2) { margin: 0; font: 700 clamp(26px, 3.2cqw, 40px)/1.22 var(--lp-serif); color: var(--lp-ink); text-wrap: balance; }
.lp :deep(.lp-h2 span) { display: inline-block; }
.lp-h2--big { font-size: clamp(30px, 4.2cqw, 54px) !important; }
.lp-pill { justify-self: start; display: inline-block; padding: 5px 12px; border-radius: 999px; font-size: 13px; font-weight: 600; letter-spacing: .06em; color: var(--lp-coral-ink); background: rgba(224, 71, 106, .1); }
.lp-pill--warm { color: var(--lp-amber-ink); background: rgba(246, 185, 90, .2); }
.lp-accent { color: var(--lp-coral); }

/* 1 首屏 */
.hero { position: relative; display: flex; min-height: min(780px, calc(100svh - var(--site-header-h, 60px))); background: var(--lp-bg); }
.hero__half { position: relative; display: flex; align-items: flex-end; overflow: hidden; transition: opacity .4s ease; }
.hero__half--play { flex: 3 1 0; }
.hero__half--make { flex: 2 1 0; }
.hero__art { position: absolute; inset: 0; background: var(--art) 50% 35% / cover no-repeat; transition: transform .4s ease, opacity .4s ease; }
.hero__half--play .hero__art {
  left: 30%; opacity: .95;
  -webkit-mask-image: linear-gradient(90deg, transparent, #000 30%), linear-gradient(#000 62%, transparent); -webkit-mask-composite: source-in;
  mask-image: linear-gradient(90deg, transparent, #000 30%), linear-gradient(#000 62%, transparent); mask-composite: intersect;
}
.hero__half--make .hero__art { opacity: .9; -webkit-mask-image: linear-gradient(#000 60%, transparent); mask-image: linear-gradient(#000 60%, transparent); }
.hero__tint { position: absolute; inset: 0; pointer-events: none; }
.hero__half--play .hero__tint {
  background: linear-gradient(90deg, rgba(249, 244, 234, .82), rgba(249, 244, 234, 0) 62%), radial-gradient(60% 50% at 0% 0%, rgba(255, 190, 140, .35), transparent 70%), linear-gradient(transparent 60%, var(--lp-bg));
}
.hero__half--make .hero__tint { background: radial-gradient(70% 60% at 0% 100%, rgba(255, 170, 190, .35), transparent 70%), linear-gradient(rgba(249, 244, 234, .1), rgba(249, 244, 234, .2) 40%, var(--lp-bg)); }
.hero__body { position: relative; z-index: 1; display: grid; gap: 14px; padding: clamp(24px, 4.5cqw, 72px); max-width: 640px; }
.hero__title { margin: 0; font: 700 clamp(34px, 4.8cqw, 62px)/1.22 var(--lp-serif); color: #231f3a; text-wrap: balance; }
.hero__title span { display: inline-block; }
.hero__title span + span { display: block; }
.hero__title--make { font-size: clamp(22px, 2.7cqw, 34px); }
.hero__lead { margin: 0; font-size: clamp(15px, 1.4cqw, 18px); line-height: 1.6; color: var(--lp-ink-2); text-wrap: balance; max-width: 30em; }
.hero__lead--make { font-size: 14px; }
/* 兩半的按鈕列同高（56）、垂直置中：主按鈕 56、CLI 44，兩顆的中線在同一條水平線（v10.1，取代 v9 的頂底對齊） */
.hero__cta { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; min-height: 56px; margin-top: 6px; }
/* 首屏按鈕下的標語；創作半放同高的空行，兩邊按鈕列才在同一高度（v9） */
.hero__tagline { margin: -2px 0 0; font: 400 14px/1.5 var(--lp-serif); color: var(--lp-ink-2); }
.hero__tagline--spacer { visibility: hidden; }
.hero__make { height: 44px; padding: 0 22px; font-size: 15px; }
/* 首屏主按鈕比其他「立即啟程」大一級（owner 第十三次意見；尺寸照 ui.md v10.1）：手機桌機同為 56 高，五語都不換行 */
.lp :deep(.hero__start) {
  flex: none; height: 56px; min-width: 188px; padding: 0 36px; border-radius: 999px; white-space: nowrap;
  font-size: 17px; font-weight: 700; letter-spacing: .04em;
  border: 1px solid rgba(181, 122, 16, .5); box-shadow: 0 12px 28px -10px rgba(246, 185, 90, .75);
}
.hero__divider { position: absolute; left: 60%; top: 0; bottom: 0; width: 2px; transform: translateX(-50%); pointer-events: none; background: linear-gradient(rgba(42, 37, 64, 0) 5%, rgba(42, 37, 64, .18) 50%, rgba(42, 37, 64, 0) 90%); }
.hero__mline { display: none; }
/* 手機上兩段場景在畫面裡時（含降低動態的不釘住版本），看板娘桌寵淡出讓位（ui.md §9；標記由 lib/use-scene-progress.ts petYield 設） */
@media (max-width: 760px) {
  /* 側邊頁籤與透明接觸區是她的兄弟元素，一起讓：不然看不見的接觸區還會接走點擊 */
  :global(html[data-pet-yield] .suki-pet), :global(html[data-pet-yield] .suki-pet__tab), :global(html[data-pet-yield] .suki-pet__catch) {
    opacity: 0 !important; pointer-events: none !important; transition: opacity 200ms;
  }
  /* 手機待機時她的點擊區、選單自己開了 pointer-events: auto，父層的 none 擋不住，要逐個關 */
  :global(html[data-pet-yield] .suki-pet *) { pointer-events: none !important; }
}
@media (hover: hover) {
  .hero:has(.hero__half--play:hover, .hero__half--play:focus-within) .hero__half--make,
  .hero:has(.hero__half--make:hover, .hero__half--make:focus-within) .hero__half--play { opacity: .6; }
  .hero__half:hover .hero__art, .hero__half:focus-within .hero__art { transform: scale(1.03); }
}
/*
 * 上下排法（ui.md v10 §4.2「v10 覆寫」）：寬 > 760 且 寬 ÷（高 − 60）< 1.5——4:3、5:4、平板、直式大螢幕。
 * 這個比例要減掉頁首，媒體查詢寫不出來，所以由 index.html 開頁腳本在首繪前算好、標在 <html data-hero="stack">
 * （視窗縮放時重算）；伺服器先畫的首屏用同一份樣式，首繪就是這個排法。手機與寬螢幕不受影響。
 */
html[data-hero="stack"] .hero {
  --ht: clamp(560px, min(calc(100svh - var(--site-header-h, 60px)), 95cqw), 960px);
  --hc: clamp(176px, calc(var(--ht) * .25), 236px);
  --gutter: max(0px, calc((100% - 1240px) / 2));
  flex-direction: column; height: var(--ht); min-height: 0;
}
html[data-hero="stack"] .hero__divider { display: none; }
/* 遊玩：內容區最寬 1240 置中；立繪照 3:4 原比例貼內容區右緣，不裁切不拉高；文字欄在左、垂直置中 */
html[data-hero="stack"] .hero__half--play { flex: 1 1 auto; align-items: center; padding: 0 var(--gutter); }
html[data-hero="stack"] .hero__half--play .hero__art {
  inset: 0 var(--gutter) 0 auto; aspect-ratio: 3 / 4;
  /* 圖左緣再疊一層奶油橫向漸層（90%→0，到 58%），亮天空才不會在奶油底上切出一道邊 */
  background: linear-gradient(90deg, rgba(249, 244, 234, .9), rgba(249, 244, 234, 0) 58%), var(--art) 50% 50% / cover no-repeat;
  -webkit-mask-image: linear-gradient(90deg, transparent, #000 30%), linear-gradient(#000 84%, transparent);
  mask-image: linear-gradient(90deg, transparent, #000 30%), linear-gradient(#000 84%, transparent);
}
/* 遊玩區下緣與創作橫帶上緣互相漸隱 */
html[data-hero="stack"] .hero__half--play .hero__tint { background: linear-gradient(transparent 78%, var(--lp-bg)); }
/* 欄寬指的是文字本身（不含內距），英文標題在 768 寬才排得進兩行 */
html[data-hero="stack"] .hero__half--play .hero__body { box-sizing: content-box; max-width: min(54%, 600px); }
html[data-hero="stack"] .hero__half--play .hero__title { font-size: clamp(34px, 5cqw, 64px); }
/* 英文第二半「Enter another world.」在 Georgia 約 10.9em，比其他語言長；照欄寬（54%、≤ 600）縮到一行並留約 8% 給 Android 較寬的
   後備襯線字，整個標題兩行（ui.md v10 驗收⑤）。每半不換行：後備字型再寬也只是貼近立繪漸層，不會變成三行 */
html[lang="en"][data-hero="stack"] .hero__half--play .hero__title { font-size: clamp(34px, min(4.6cqw, 51px), 64px); }
html[lang="en"][data-hero="stack"] .hero__half--play .hero__title span { white-space: nowrap; }
/* 創作：首屏下方約四分之一的橫帶，兩欄——左邊小標、單行標題、一行說明，右邊 CLI 按鈕 */
html[data-hero="stack"] .hero__half--make { flex: none; height: var(--hc); align-items: center; padding: 0 var(--gutter); }
html[data-hero="stack"] .hero__half--make .hero__art {
  background-position: 50% 44%;
  -webkit-mask-image: linear-gradient(90deg, transparent 10%, #000 62%), linear-gradient(transparent, #000 24%, #000 76%, transparent); -webkit-mask-composite: source-in;
  mask-image: linear-gradient(90deg, transparent 10%, #000 62%), linear-gradient(transparent, #000 24%, #000 76%, transparent); mask-composite: intersect;
}
html[data-hero="stack"] .hero__half--make .hero__tint { background: linear-gradient(90deg, rgba(249, 244, 234, .7), rgba(249, 244, 234, 0) 60%); }
html[data-hero="stack"] .hero__half--make .hero__body {
  grid-template-columns: minmax(0, 1fr) auto; column-gap: 32px; row-gap: 6px; align-items: center;
  width: 100%; max-width: none; box-sizing: border-box; padding-block: 0;
}
html[data-hero="stack"] .hero__half--make .hero__body > :not(.hero__cta) { grid-column: 1; justify-self: start; }
html[data-hero="stack"] .hero__half--make .hero__cta { grid-column: 2; grid-row: 1 / span 3; margin: 0; }
html[data-hero="stack"] .hero__half--make .hero__title { font-size: clamp(22px, 2.8cqw, 34px); white-space: nowrap; }
html[data-hero="stack"] .hero__half--make .hero__title span + span { display: inline; }
html[data-hero="stack"] .hero__half--make .hero__lead { max-width: 34em; }
html[data-hero="stack"] .hero__half--make .hero__make { background: rgba(255, 252, 246, .9); border: 1px solid rgba(42, 37, 64, .28); }
html[data-hero="stack"] .hero__tagline--spacer { display: none; }

/* 各節共用 */
.sec { width: min(1040px, calc(100% - 40px)); margin: 0 auto; padding: clamp(64px, 9cqw, 120px) 0 0; }
.sec__head { display: grid; justify-items: center; gap: 16px; text-align: center; max-width: 760px; margin: 0 auto; }
.sec__head .lp-pill { justify-self: center; }
.sec__lead { margin: 0; max-width: 38em; font-size: clamp(15px, 1.4cqw, 18px); line-height: 1.65; color: var(--lp-ink-2); text-wrap: balance; }
.wall-sec { position: relative; height: clamp(720px, 80cqw, 940px); overflow: hidden; }
.wall-sec__head {
  --wall-fade: clamp(150px, 16cqw, 240px);
  position: absolute; left: 0; right: 0; bottom: 0; z-index: 1; max-width: none; padding: var(--wall-fade) 20px clamp(40px, 5cqw, 64px);
  background: linear-gradient(rgba(249, 244, 234, 0), rgba(249, 244, 234, .82) 40%, var(--lp-bg) 70%);
  /* 上段淡出區還看得到封面，點擊要穿過去到封面；從膠囊起的不透明區才擋住後面的磚（::before 是全寬的擋板） */
  pointer-events: none;
}
.wall-sec__head::before { content: ""; position: absolute; inset: var(--wall-fade) 0 0; pointer-events: auto; }
.wall-sec__head > * { position: relative; max-width: 760px; pointer-events: auto; }
.wall-sec--bare { height: auto; padding-top: clamp(64px, 9cqw, 120px); }
.wall-sec--bare .wall-sec__head { position: static; padding-top: 0; background: none; pointer-events: auto; }
.wall-sec--bare .wall-sec__head::before { content: none; }
.make-sec { padding-bottom: clamp(40px, 5cqw, 64px); }

/* 5 CLI */
.cli-sec { display: grid; grid-template-columns: minmax(0, 1fr); justify-items: center; gap: 18px; padding-top: clamp(40px, 5cqw, 64px); }
.cli__btns { display: flex; flex-wrap: wrap; justify-content: center; gap: 12px; }
.cli__install {
  display: flex; align-items: center; gap: 10px; width: min(640px, 100%); padding: 8px 8px 8px 14px; border-radius: 12px;
  background: #fff; border: 1px solid var(--lp-line); color: var(--lp-ink-2);
}
.cli__install svg { flex: none; width: 18px; height: 18px; }
.cli__install code { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 500 13px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--lp-ink); user-select: all; }
.cli__install .btn { flex: none; }

/* 6 收尾 */
.closing { position: relative; display: grid; place-items: center; min-height: clamp(420px, 52cqw, 640px); overflow: hidden; text-align: center; }
/* 滿版圖上下 26% 漸隱到頁面底色，與前後區塊沒有接縫（ui.md v9 §4.6、§5.1）。
   不用 mask：慢推的圖在獨立合成層上，裁切捨入會在區塊邊緣多畫一列圖。圖框上下各縮 2px，
   底色漸層蓋在外層區塊上（蓋得到那 2px） */
.closing__frame { position: absolute; inset: 2px 0; overflow: hidden; }
.closing::before {
  content: ""; position: absolute; inset: 0; z-index: 1; pointer-events: none;
  background: linear-gradient(var(--lp-bg), rgba(249, 244, 234, 0) 26%, rgba(249, 244, 234, 0) 74%, var(--lp-bg));
}
.closing__art {
  position: absolute; inset: 0; background: var(--art) center / cover no-repeat; filter: saturate(1.05) brightness(1.02);
  animation: lp-kenburns 40s ease-in-out infinite alternate;
}
.closing::after { content: ""; position: absolute; inset: 0; z-index: 1; background: radial-gradient(46% 42% at 50% 50%, rgba(249, 244, 234, .72), rgba(249, 244, 234, 0) 100%); pointer-events: none; }
.closing__body { position: relative; z-index: 2; display: grid; justify-items: center; gap: 22px; padding: 0 20px; }
.closing__title { margin: 0; font: 700 clamp(30px, 4.6cqw, 58px)/1.22 var(--lp-serif); color: #231f3a; text-wrap: balance; text-shadow: 0 0 18px rgba(255, 255, 255, .9), 0 0 4px rgba(255, 255, 255, .8); }
@keyframes lp-kenburns { from { transform: scale(1); } to { transform: scale(1.08) translate(-1%, -1%); } }

/* 7 常見問題 */
.faq { display: grid; grid-template-columns: .8fr 1.2fr; gap: 48px; }
.faq__side { display: grid; align-content: start; gap: 14px; }
.faq__item { border-bottom: 1px solid var(--lp-line); }
.faq__item summary { position: relative; list-style: none; cursor: pointer; padding: 18px 36px 18px 0; font-size: 16px; font-weight: 600; color: var(--lp-ink); }
.faq__item summary::-webkit-details-marker { display: none; }
.faq__item summary::after { content: "+"; position: absolute; right: 4px; top: 50%; transform: translateY(-50%); font-size: 22px; font-weight: 400; color: var(--lp-ink-3); }
.faq__item[open] summary::after { content: "–"; color: var(--lp-coral); }
.faq__item summary:focus-visible { outline: 2px solid var(--lp-sky); outline-offset: 2px; border-radius: 4px; }
.faq__item p { margin: 0 0 18px; font-size: 15px; line-height: 1.7; color: var(--lp-ink-2); }

/* 8 最新文章 */
.posts { display: grid; gap: 18px; }
.posts__head { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.posts__grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 18px; }
.post { display: grid; gap: 8px; align-content: start; color: inherit; text-decoration: none; }
.post__cover { display: block; aspect-ratio: 16 / 10; border-radius: 14px; overflow: hidden; background: var(--lp-cream-2); border: 1px solid var(--lp-line); }
.post__cover img { width: 100%; height: 100%; object-fit: cover; display: block; transition: transform .4s ease; }
.post:hover .post__cover img { transform: scale(1.03); }
.post time { font-size: 12px; color: var(--lp-ink-3); }
.post__title { font-size: 16px; font-weight: 600; line-height: 1.45; color: var(--lp-ink); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.post:focus-visible { outline: 2px solid var(--lp-sky); outline-offset: 4px; border-radius: 14px; }
.lp > .sec:last-of-type, .lp > div.sec { padding-bottom: clamp(64px, 9cqw, 120px); }

/* 手機固定動作列 */
.dock { display: none; }

@container (max-width: 1000px) {
  .faq { grid-template-columns: 1fr; gap: 20px; }
}
@container (max-width: 760px) {
  .hero { display: block; min-height: 600px; }
  .hero__half--make, .hero__divider { display: none; }
  .hero__half--play { min-height: 600px; }
  .hero__half--play .hero__art { left: 0; background-image: var(--art-m); background-position: 60% 20%; -webkit-mask-image: linear-gradient(#000 45%, transparent 80%); mask-image: linear-gradient(#000 45%, transparent 80%); }
  .hero__half--play .hero__tint { background: linear-gradient(transparent 30%, rgba(249, 244, 234, .9) 62%, var(--lp-bg)); }
  .hero__body { padding: 0 20px 20px; width: 100%; }
  .hero__cta { display: grid; flex: none; }
  .hero__cta .btn { width: 100%; }
  /* 手機的標語是按鈕上方的引導語 */
  .hero__half--play .hero__body { display: flex; flex-direction: column; }
  .hero__tagline { order: 3; margin: 4px 0 0; font-size: 18px; font-weight: 600; color: var(--lp-ink); }
  .hero__half--play .hero__cta { order: 4; }
  .hero__mline {
    display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 0 20px; padding: 14px 0 24px;
    border-top: 1px solid var(--lp-line); color: var(--lp-ink);
  }
  .hero__mline span { font: 600 15px/1.4 var(--lp-serif); }
  .hero__mline .btn { flex: none; }
  .sec { width: calc(100% - 32px); }
  .wall-sec { height: clamp(560px, 150cqw, 700px); }
  .wall-sec--bare { height: auto; }
  .wall-sec__head { --wall-fade: 140px; padding: var(--wall-fade) 16px 32px; }
  .posts__grid { grid-template-columns: 1fr; }
  .cli__btns { display: grid; width: 100%; }
  .dock {
    display: block; position: fixed; z-index: 30; left: 0; right: 0; bottom: 0; padding: 10px 16px calc(10px + env(safe-area-inset-bottom, 0px));
    background: rgba(249, 244, 234, .9); -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px); border-top: 1px solid var(--lp-line);
    transform: translateY(110%); transition: transform var(--dur, .2s) var(--ease, ease); pointer-events: none;
  }
  .dock--on { transform: none; pointer-events: auto; }
  .dock .btn { width: 100%; }
}
/* 動作列蓋住的那一條高度，讓頁尾最後一行捲得出來 */
@media (max-width: 760px) {
  .lp:not(.lp--member) { padding-bottom: calc(76px + env(safe-area-inset-bottom, 0px)); }
}
@media (prefers-reduced-motion: reduce) {
  .closing__art { animation: none; }
  .hero__art, .hero__half, .post__cover img { transition-duration: 0s; }
  .hero__half:hover .hero__art { transform: none; }
}
:lang(ko) .hero__title, :lang(ko) .hero__lead, :lang(ko) .sec__lead, :lang(ko) .faq__item { word-break: keep-all; }
:lang(ja) .hero__title, :lang(ja) .hero__lead, :lang(ja) .sec__lead, :lang(ja) .faq__item { word-break: auto-phrase; }
</style>
