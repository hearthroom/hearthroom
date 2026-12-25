<script setup lang="ts">
/** 進房前一定要看得到的三件事：誰看得到隱藏內容、房間多久結束、聊天留多久（D-20261225-11、-17）。 */
import { ROOM_IDLE_MINUTES, ROOM_MAX_HOURS } from "@/lib/rooms";
defineProps<{ retentionHours?: number | null; /** 這張卡有會改畫面的擴充：第一批房間一律停用，全房才看得到同一個畫面。 */ extensionsOff?: boolean }>();
</script>

<template>
  <ul class="room-notes" :aria-label="$t('rooms.notes.label')">
    <li>{{ $t("rooms.notes.device") }}</li>
    <li>{{ $t("rooms.notes.end", { minutes: ROOM_IDLE_MINUTES, hours: ROOM_MAX_HOURS }) }}</li>
    <li>{{ retentionHours ? $t("rooms.notes.keep", { hours: retentionHours }) : $t("rooms.notes.keepPlain") }}</li>
    <li v-if="extensionsOff">{{ $t("rooms.notes.extensionsOff") }}</li>
  </ul>
</template>

<style scoped>
.room-notes { margin: 0; padding-inline-start: 1.2em; display: grid; gap: var(--s-1); font-size: 13px; line-height: 1.5; color: var(--text-2); }
</style>
