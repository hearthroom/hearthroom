<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { useI18n } from "vue-i18n";
import { ApiError, decideGameReview, fetchCard, fetchGameReview, type GameReviewRecord } from "@/lib/api";
import type { CommunityCard } from "@/lib/types";
import { pageTitle } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { useLocalePath } from "@/lib/use-locale";
import { gameReviewError } from "@/lib/game-review";
import { useGamesMessages } from "@/lib/games-messages";
import GameMedia from "@/components/GameMedia.vue";
import GameReviewPanel from "@/components/GameReviewPanel.vue";
import ActionToast from "@/components/ActionToast.vue";

/**
 * /review/games/:cardId — 已過審且是公開版的卡，只做遊戲確認（2026-12-16 ui.md §5）。
 * 一般審核詳情對沒審過那一單的審核員回 410，這是另一個入口：不需領取，也沒有卡片裁決區。
 * 這一頁只露公開內容（卡名、封面、公開卡片頁）加上遊戲欄位，不打審核詳情的接口（作者內容防盜，ui.md §5.1）。
 */
const { t, locale } = useI18n();
const { lp } = useLocalePath();
const route = useRoute();
const session = useSession();
const gamesReady = useGamesMessages();
const cardId = computed(() => String(route.params.cardId ?? ""));

const card = ref<CommunityCard | null>(null);
const record = ref<GameReviewRecord | null>(null);
const loading = ref(true);
const failed = ref("");
const busy = ref(false);
const stale = ref(false);
const saveError = ref("");
const toast = ref<{ id: number; text: string } | null>(null);
let toastSeq = 0;

/** 這一頁只看得到試玩步驟的那一版（公開版）；讀不到試玩步驟的版本在這裡沒有可確認的內容 */
const pick = (items: GameReviewRecord[]) => items.find((i) => typeof i.howToPlay === "string" && i.howToPlay !== "") ?? null;

let seq = 0;
async function load() {
  const mine = ++seq;
  failed.value = "";
  stale.value = false;
  saveError.value = "";
  loading.value = !record.value;
  try {
    const token = await session.accessToken();
    if (!token) throw new Error(t("auth.expired"));
    const [items, info] = await Promise.all([fetchGameReview(cardId.value, token), fetchCard(cardId.value, String(locale.value), { quiet: true }).catch(() => null)]);
    if (mine !== seq) return;
    record.value = pick(items);
    card.value = info;
    if (!record.value) failed.value = t("state.notFound");
  } catch (err) {
    if (mine !== seq) return;
    failed.value = err instanceof ApiError && err.status === 403 ? t("review.notReviewer") : t("games.review.queue.err");
  } finally {
    if (mine === seq) loading.value = false;
  }
}

async function decide(input: { action: "confirm" | "deny"; reason: string }) {
  const current = record.value;
  if (!current || busy.value) return;
  busy.value = true;
  saveError.value = "";
  try {
    const token = await session.accessToken();
    if (!token) throw new Error(t("auth.expired"));
    const result = await decideGameReview(cardId.value, { action: input.action, versionId: current.versionId, generation: current.generation, reason: input.reason }, token);
    record.value = { ...current, status: result.status, generation: result.generation };
    toast.value = { id: ++toastSeq, text: t(input.action === "confirm" ? "games.review.done.confirm" : "games.review.done.deny") };
  } catch (err) {
    const why = gameReviewError(err);
    if (why === "stale") stale.value = true;
    else saveError.value = why === "age" ? t("error.ageVerificationRequired") : err instanceof Error && err.message === t("auth.expired") ? err.message : t("games.review.err.save");
  } finally {
    busy.value = false;
  }
}

onMounted(load);
watch(cardId, () => { record.value = null; void load(); });
watch([card, locale, gamesReady], () => { if (gamesReady.value) document.title = pageTitle(card.value ? `${t("games.review.title")} · ${card.value.name}` : t("games.review.title")); }, { immediate: true });
</script>

<template>
  <section v-if="gamesReady" class="review-game">
    <RouterLink class="btn btn--ghost btn--sm review-game__back" :to="lp('/review/games')">← {{ $t("games.review.queue") }}</RouterLink>

    <div v-if="loading" class="ghost review-game__ghost" aria-hidden="true" />
    <p v-else-if="failed" class="notice notice--error" role="alert">{{ failed }}</p>
    <template v-else-if="record">
      <header class="panel review-game__card">
        <div class="review-game__art">
          <img v-if="card?.avatarUrl" :src="card.avatarUrl" alt="" />
        </div>
        <div class="review-game__info">
          <h1>{{ card?.name ?? `#${cardId}` }}</h1>
          <p class="muted">{{ $t("games.review.approvedNote") }}</p>
          <RouterLink class="btn btn--sm" :to="lp(`/cards/${cardId}`)" target="_blank" rel="noopener">{{ $t("cardUpdate.notice.viewCard") }}</RouterLink>
        </div>
      </header>
      <div v-if="record.promoImages?.length" class="panel review-game__media">
        <label>{{ $t("games.card.media.label") }}</label>
        <GameMedia :images="record.promoImages" layout="grid" />
      </div>
      <GameReviewPanel :record="record" primary :busy="busy" :stale="stale" :failed="saveError" @decide="decide" @reload="load" />
    </template>
    <ActionToast v-if="toast" :key="toast.id" :message="toast.text" @dismiss="toast = null" />
  </section>
</template>

<style scoped>
.review-game { display: grid; gap: var(--s-4); max-width: 760px; }
.review-game__back { justify-self: start; }
.review-game__ghost { height: 240px; border-radius: var(--r-lg); }
.review-game__card { display: grid; grid-template-columns: 72px minmax(0, 1fr); gap: var(--s-4); padding: var(--s-4); align-items: start; }
.review-game__art { width: 72px; aspect-ratio: 3 / 4; border-radius: var(--r-sm); overflow: hidden; background: var(--surface-2); }
.review-game__art img { width: 100%; height: 100%; object-fit: cover; display: block; }
.review-game__info { display: grid; gap: var(--s-2); justify-items: start; min-width: 0; }
.review-game__info h1 { margin: 0; font-size: 20px; font-weight: 700; overflow-wrap: anywhere; }
.review-game__info p { margin: 0; }
.review-game__media { display: grid; gap: var(--s-2); padding: var(--s-4); }
.review-game__media label { font-size: 13px; font-weight: 600; }
.notice { margin: 0; }
:lang(ko) .review-game { word-break: keep-all; }
:lang(ja) .review-game { word-break: auto-phrase; }
</style>
