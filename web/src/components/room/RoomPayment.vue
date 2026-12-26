<script setup lang="ts">
/** 自己正在支付：用了多少、上限、停止。按下去就停，不再問一次；細節在「積分說明」。 */
import RoomRow from "./RoomRow.vue";
import { monthDayTime, whole } from "@/lib/format";
import { topUpUrl } from "@/lib/topup";
import type { FundingState } from "@/lib/room-funding";

defineProps<{ mine: NonNullable<FundingState["mine"]>; busy: boolean; /** AI 現在不能用的說明；這時補積分、改上限都沒有用，只留停止。 */ off?: string; aboutHref: string }>();
const emit = defineEmits<{ stop: []; limit: [] }>();
</script>

<template>
  <!-- 橫條收起後，原因和能做的事仍在這裡 -->
  <p v-if="off || mine.pauseReason" class="muted" data-testid="payment-paused">{{ off || $t(mine.pauseReason === "credits" ? "rooms.pay.creditsShort" : "rooms.pay.limitShort") }}</p>
  <dl class="room-sum" data-testid="payment-sum">
    <div><dt>{{ $t("rooms.pay.spent") }}</dt><dd>{{ mine.spent === null ? $t("rooms.pay.spentLater") : $t("rooms.pay.credits", { n: whole(mine.spent) }) }}</dd></div>
    <div v-if="mine.latestEndAt"><dt>{{ $t("rooms.pay.until") }}</dt><dd>{{ monthDayTime(mine.latestEndAt) }}</dd></div>
  </dl>
  <div class="payment__more">
    <RoomRow :action="!off" :title="$t('rooms.pay.limit')" :note="mine.creditLimit === null ? $t('rooms.pay.limitNone') : $t('rooms.pay.credits', { n: whole(mine.creditLimit) })" data-testid="payment-limit" @click="!off && emit('limit')" />
    <RoomRow :to="aboutHref" :title="$t('rooms.pay.about')" data-testid="payment-about" />
  </div>
  <div class="modal__actions">
    <button type="button" class="btn" :disabled="busy" data-testid="payment-stop" @click="emit('stop')">{{ $t("rooms.pay.stop") }}</button>
    <a v-if="!off && mine.pauseReason === 'credits'" class="btn btn--primary" :href="topUpUrl()" target="_blank" rel="noopener" data-testid="payment-topup">{{ $t("rooms.pay.topUp") }}</a>
  </div>
</template>

<style scoped>
.payment__more { display: grid; margin: 0 calc(-1 * var(--s-2)); padding-top: var(--s-2); border-top: 1px solid var(--line); }
</style>
