<script setup lang="ts">
import { watchEffect } from "vue";
import { useI18n } from "vue-i18n";
import { roomAiOpen, roomsOpen } from "@/lib/features";
import { pageTitle } from "@/lib/i18n";
import { ROOM_KEEP_HOURS } from "@/lib/rooms";
const { t } = useI18n();
watchEffect(() => { document.title = pageTitle(t("privacy.analytics.title")); });
</script>

<template>
  <article class="page page--narrow privacy-page">
    <h1>{{ t("privacy.analytics.title") }}</h1>
    <p v-for="n in 7" :key="n">{{ t(`privacy.analytics.p${n}`) }}</p>
    <section v-if="roomsOpen" data-testid="privacy-rooms">
      <h2>{{ t("privacy.rooms.title") }}</h2>
      <p>{{ t("privacy.rooms.p1", { hours: ROOM_KEEP_HOURS }) }}</p>
      <p>{{ t("privacy.rooms.p2") }}</p>
      <p v-if="roomAiOpen" data-testid="privacy-room-ai">{{ t("privacy.rooms.p3") }}</p>
    </section>
  </article>
</template>

<style scoped>
.privacy-page { padding-block: var(--s-6); overflow-wrap: anywhere; }
.privacy-page h1 { font-size: 22px; line-height: 1.4; }
.privacy-page h2 { margin-top: var(--s-7); font-size: 18px; line-height: 1.4; }
.privacy-page p { margin-block: var(--s-5); line-height: 1.8; }
.privacy-page:lang(ko) { word-break: keep-all; }
</style>
