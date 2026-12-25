<script setup lang="ts">
/** 這次付款花在哪：總數、退回，以及每一次 AI 回覆扣了多少。不寫是哪個 AI、說了什麼。 */
import { onMounted, ref } from "vue";
import RoomRow from "./RoomRow.vue";
import { monthDayTime, whole } from "@/lib/format";
import { fetchFundingSpending, fundingCode, type FundingResult, type FundingSpending } from "@/lib/room-funding";
import { useSession } from "@/lib/session";

const props = defineProps<{ roomId: string; segmentId: string; result: FundingResult }>();
const session = useSession();
const items = ref<NonNullable<FundingSpending["items"]>>([]);
const next = ref<string | null>(null);
const loading = ref(true);
const later = ref(false);
const failed = ref(false);
const KINDS = new Set(["reply", "retry", "memory"]);

async function load() {
  loading.value = true; failed.value = false;
  try {
    const token = await session.accessToken();
    if (!token) throw new Error("session required");
    const got = await fetchFundingSpending(token, props.roomId, props.segmentId, next.value ?? "");
    later.value = got.items === null;
    items.value = [...items.value, ...(got.items ?? [])];
    next.value = got.nextCursor;
  } catch (err) {
    if (fundingCode(err) === "room_funding_not_visible") later.value = true; else failed.value = true;
  } finally { loading.value = false; }
}
onMounted(load);
</script>

<template>
  <dl class="room-sum" data-testid="spending-sum">
    <div><dt>{{ $t("rooms.spending.total") }}</dt><dd>{{ $t("rooms.pay.credits", { n: whole(result.charged) }) }}</dd></div>
    <template v-for="part in (['returned', 'refunded', 'expired'] as const)" :key="part">
      <div v-if="result[part]"><dt>{{ $t(`rooms.spending.${part}`) }}</dt><dd>{{ $t("rooms.pay.credits", { n: whole(result[part]) }) }}</dd></div>
    </template>
  </dl>
  <p v-if="later" class="muted">{{ $t("rooms.spending.later") }}</p>
  <div v-else-if="items.length" class="spending">
    <RoomRow v-for="(item, i) in items" :key="i" :title="$t(`rooms.spending.${KINDS.has(item.kind) ? item.kind : 'reply'}`)" :note="monthDayTime(item.at)"><strong>{{ whole(item.credits) }}</strong></RoomRow>
  </div>
  <p v-if="failed" class="notice notice--error" role="alert">{{ $t("rooms.spending.failed") }}</p>
  <button v-if="failed || next" type="button" class="btn" :disabled="loading" data-testid="spending-more" @click="load">{{ $t(failed ? "rooms.reload" : "rooms.spending.more") }}</button>
  <p v-else-if="loading" class="subtle" role="status">{{ $t("state.loading") }}</p>
</template>

<style scoped>
.spending { display: grid; margin: 0 calc(-1 * var(--s-2)); max-height: 45vh; overflow-y: auto; }
.spending strong { flex: none; font-weight: 600; font-variant-numeric: tabular-nums; }
</style>
