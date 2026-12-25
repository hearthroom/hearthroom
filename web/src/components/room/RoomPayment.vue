<script setup lang="ts">
/** 自己正在付的這一段：上限、花了多少、停止與加額度。停止的後果寫在按鈕上方，按下去就停，不再問一次。 */
import { monthDayTime, whole } from "@/lib/format";
import type { FundingState } from "@/lib/room-funding";

defineProps<{ mine: NonNullable<FundingState["mine"]>; busy: boolean }>();
const emit = defineEmits<{ stop: []; raise: [] }>();
</script>

<template>
  <dl class="room-sum" data-testid="payment-sum">
    <div><dt>{{ $t("rooms.pay.limit") }}</dt><dd>{{ $t("rooms.pay.credits", { n: whole(mine.limits.shared.totalLimit) }) }}</dd></div>
    <div><dt>{{ $t("rooms.pay.spent") }}</dt><dd>{{ mine.spent === null ? $t("rooms.pay.spentLater") : $t("rooms.pay.credits", { n: whole(mine.spent) }) }}</dd></div>
    <div v-if="mine.latestEndAt"><dt>{{ $t("rooms.pay.until") }}</dt><dd>{{ monthDayTime(mine.latestEndAt) }}</dd></div>
  </dl>
  <p v-if="mine.status === 'closing'" class="muted" role="status">{{ $t("rooms.pay.settling") }}</p>
  <template v-else>
    <p class="muted">{{ $t("rooms.pay.stopNote") }}</p>
    <div class="modal__actions">
      <button type="button" class="btn" :disabled="busy" data-testid="payment-stop" @click="emit('stop')">{{ $t("rooms.pay.stop") }}</button>
      <button type="button" class="btn btn--primary" :disabled="busy" data-testid="payment-raise" @click="emit('raise')">{{ $t("rooms.pay.raise") }}</button>
    </div>
  </template>
</template>
