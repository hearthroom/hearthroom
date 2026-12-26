<script setup lang="ts">
/**
 * 多人房間的 AI 積分說明：房間面板的「積分說明」連到這裡，另開分頁，不離開房間。
 *
 * 不登入、不在測試分組也打得開。內容的意思改了，FUNDING_TERMS 要和計費伺服器一起換，日期跟著它顯示。
 */
import { watchEffect } from "vue";
import { useI18n } from "vue-i18n";
import { dateOnly } from "@/lib/format";
import { useRoomsMessages } from "@/lib/games-messages";
import { pageTitle } from "@/lib/i18n";
import { FUNDING_TERMS } from "@/lib/room-funding";

const { t } = useI18n();
const ready = useRoomsMessages();
const SECTIONS = [["charge", 2], ["who", 3], ["split", 5], ["stop", 3], ["pause", 3], ["spent", 2]] as const;
/** 句子裡提到的按鈕與標題直接用面板上的字，兩邊不會寫成兩個名字。 */
const names = () => ({
  pay: t("rooms.pay.title"),
  split: t("rooms.pay.split"),
  stop: t("rooms.pay.stop"),
  stopSplit: t("rooms.pay.stopSplit"),
  credits: t("rooms.pay.method"),
  detail: t("rooms.spending.title"),
  records: t("wallet.records"),
});
const termsDate = FUNDING_TERMS.slice(0, 10);
// 當地中午：只寫日期，不因時區差一天
const updated = Date.parse(`${termsDate}T12:00:00`) / 1000;
watchEffect(() => { if (ready.value) document.title = pageTitle(t("rooms.credits.title")); });
</script>

<template>
  <article v-if="ready" class="page page--narrow room-credits" data-testid="room-credits">
    <h1>{{ $t("rooms.credits.title") }}</h1>
    <p class="muted room-credits__date"><time :datetime="termsDate">{{ $t("rooms.credits.updated", { date: dateOnly(updated) }) }}</time></p>
    <section v-for="[id, count] in SECTIONS" :key="id">
      <h2>{{ $t(`rooms.credits.${id}.title`) }}</h2>
      <p v-for="n in count" :key="n">{{ $t(`rooms.credits.${id}.p${n}`, names()) }}</p>
    </section>
  </article>
</template>

<style scoped>
.room-credits { padding-block: var(--s-6); overflow-wrap: anywhere; }
.room-credits h1 { font-size: 22px; line-height: 1.4; }
.room-credits h2 { margin-top: var(--s-7); font-size: 18px; line-height: 1.4; }
.room-credits p { margin-block: var(--s-3); line-height: 1.8; }
.room-credits .room-credits__date { font-size: 14px; }
.room-credits:lang(ko) { word-break: keep-all; }
</style>
