<script setup lang="ts">
/**
 * 自己正在支付：用了多少、上限、停止。按下去就停，不再問一次；細節在「積分說明」。
 *
 * 分攤時多寫誰在分攤、可以改成全由自己付。按了停止仍會付到這一局結束：畫面留著，停止鈕換成重新加入。
 * 別人付了多少、為什麼不在名單上，這裡都不說。
 */
import { computed } from "vue";
import RoomRow from "./RoomRow.vue";
import { monthDayTime, whole } from "@/lib/format";
import { topUpUrl } from "@/lib/topup";
import type { FundingMode, FundingState } from "@/lib/room-funding";

const props = defineProps<{
  mine: NonNullable<FundingState["mine"]>; busy: boolean; /** AI 現在不能用的說明；這時補積分、改上限都沒有用，只留停止。 */ off?: string; aboutHref: string;
  /** 分攤才有。names：現在實際在付的人。alone：只剩自己。going：AI 沒停，別人照付。stalled：沒有人付得出來，AI 停了。 */
  split?: { names: string; alone: boolean; going: boolean; stalled: boolean };
  /** 剛從一人全付退回分攤 */
  restored?: boolean;
  /** 這間房現在能用的支付方式 */
  modes: FundingMode[];
}>();
const emit = defineEmits<{ stop: []; limit: []; pay: [mode: FundingMode] }>();

const stopping = computed(() => props.mine.status === "stopping");
/** 按了停止的人不算在場分攤的人：AI 停了要重新加入才會繼續，只儲值沒有用。 */
const rejoin = computed(() => stopping.value && !props.off && !!props.split?.stalled && props.modes.includes("split"));
const short = computed(() => props.off ? null : props.mine.pauseReason);
const why = computed(() => {
  if (props.off) return props.off;
  if (!short.value || rejoin.value) return "";
  // 按了停止、別人還在付：不用叫他補
  if (props.split?.going) return stopping.value ? "" : short.value === "credits" ? "rooms.pay.splitCredits" : "rooms.pay.splitLimit";
  return short.value === "credits" ? "rooms.pay.creditsShort" : stopping.value ? "" : "rooms.pay.limitShort";
});
/** 按了停止就不能只改上限：伺服器會當成重新加入。沒設過上限的，分攤中不能補設。 */
const canLimit = computed(() => !props.off && (!props.split || (!stopping.value && props.mine.creditLimit !== null)));
</script>

<template>
  <!-- 橫條收起後，原因和能做的事仍在這裡 -->
  <p v-if="stopping" class="muted" data-testid="payment-stopping">{{ $t(restored ? "rooms.pay.restored" : "rooms.pay.stopping") }}</p>
  <p v-if="stopping && !off && split?.stalled" class="muted" data-testid="payment-stalled"><strong>{{ $t("rooms.pay.paused") }}</strong><br />{{ $t("rooms.pay.dropped") }}</p>
  <p v-if="why" class="muted" data-testid="payment-paused">{{ off || $t(why) }}</p>
  <p v-else-if="split?.alone && !stopping" class="muted" data-testid="payment-alone">{{ $t("rooms.pay.onlyYou") }}</p>
  <dl class="room-sum" data-testid="payment-sum">
    <div v-if="split?.names && (!split.alone || stopping)"><dt>{{ $t("rooms.pay.splitNow") }}</dt><dd data-testid="payment-payers">{{ split.names }}</dd></div>
    <div><dt>{{ $t("rooms.pay.spent") }}</dt><dd>{{ mine.spent === null ? $t("rooms.pay.spentLater") : $t("rooms.pay.credits", { n: whole(mine.spent) }) }}</dd></div>
    <div v-if="mine.latestEndAt"><dt>{{ $t("rooms.pay.until") }}</dt><dd>{{ monthDayTime(mine.latestEndAt) }}</dd></div>
  </dl>
  <div class="payment__more">
    <RoomRow :action="canLimit" :disabled="busy" :title="$t('rooms.pay.limit')" :note="mine.creditLimit === null ? $t('rooms.pay.limitNone') : $t('rooms.pay.credits', { n: whole(mine.creditLimit) })" data-testid="payment-limit" @click="canLimit && emit('limit')" />
    <RoomRow v-if="split && modes.includes('host') && short !== 'credits'" action :disabled="busy" :title="$t('rooms.pay.title')" data-testid="payment-takeover" @click="emit('pay', 'host')" />
    <RoomRow :to="aboutHref" :title="$t('rooms.pay.about')" data-testid="payment-about" />
  </div>
  <div v-if="!stopping || short === 'credits' || modes.includes('split')" class="modal__actions">
    <button v-if="!stopping" type="button" class="btn" :disabled="busy" data-testid="payment-stop" @click="emit('stop')">{{ $t(split ? "rooms.pay.stopSplit" : "rooms.pay.stop") }}</button>
    <button v-else-if="modes.includes('split')" type="button" class="btn" :class="{ 'btn--primary': rejoin }" :disabled="busy" data-testid="payment-rejoin" @click="emit('pay', 'split')">{{ $t("rooms.pay.split") }}</button>
    <a v-if="why && short === 'credits'" class="btn btn--primary" :href="topUpUrl()" target="_blank" rel="noopener" data-testid="payment-topup">{{ $t("rooms.pay.topUp") }}</a>
    <button v-else-if="split && short === 'limit' && canLimit" type="button" class="btn btn--primary" :disabled="busy" data-testid="payment-adjust" @click="emit('limit')">{{ $t("rooms.pay.adjust") }}</button>
  </div>
</template>

<style scoped>
p { text-wrap: pretty; }
/* 小手機放不下時只捲上面，按鈕一直看得到 */
.modal__actions { position: sticky; bottom: calc(-1 * var(--s-4)); margin-bottom: calc(-1 * var(--s-4)); padding-bottom: var(--s-4); background: var(--surface); }
.payment__more { display: grid; margin: 0 calc(-1 * var(--s-2)); padding-top: var(--s-2); border-top: 1px solid var(--line); }
</style>
