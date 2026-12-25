<script setup lang="ts">
/**
 * 付款與加額度：選一個上限，照伺服器的報價寫清楚最多付多少、什麼時候停，按下去才保留積分。
 *
 * 文字照 docs 2026-12-25-mp-billing/consent-terms.md 的定稿，少一句都不行。按鈕只在「手上的報價就是這個上限的」時按得下去：
 * 到期的積分跟著上限變，拿舊的報價去同意等於沒看到。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch, watchEffect } from "vue";
import { useI18n } from "vue-i18n";
import { fetchFundingQuote, FundingError, fundingCode, FUNDING_GONE, raiseFunding, startFunding, type FundingQuote, type FundingState, type RoomFundingLink } from "@/lib/room-funding";
import { monthDayTime, whole } from "@/lib/format";
import { currentProvider, legalPage } from "@/lib/provider";
import { useSession } from "@/lib/session";
import { topUpUrl } from "@/lib/topup";

const props = defineProps<{ link: RoomFundingLink; /** 有就是加額度，沒有就是開始付款 */ segmentId?: string }>();
const title = defineModel<string>("title", { required: true });
/** done：伺服器收下了。gone：不能由這個人付（別人先付了、房間沒了），面板收起來重讀狀態。 */
const emit = defineEmits<{ close: []; done: [state: FundingState]; gone: [] }>();
const { t, locale } = useI18n();
const session = useSession();

const raising = computed(() => props.segmentId !== undefined);
const quote = ref<FundingQuote | null>(null);
/** 手上的報價是哪一個上限的。 */
const quotedFor = ref<number | null>(null);
const choice = ref<number | "own" | null>(null);
const own = ref("");
const loading = ref(false);
const sending = ref(false);
const message = ref("");

const options = computed(() => quote.value?.options.filter((o) => ["one_round", "one_and_half_rounds", "suggested", "raise"].includes(o.kind) && o.affordable) ?? []);
const total = computed(() => {
  if (choice.value !== "own") return choice.value;
  const n = /^\d{1,9}$/.test(own.value.trim()) ? Number(own.value) : NaN;
  return quote.value && n >= quote.value.minTotalLimit && n <= Math.max(quote.value.maxTotalLimit, quote.value.previousTotalLimit ?? 0) ? n : null;
});
const range = computed(() => quote.value ? t("rooms.pay.range", { min: whole(quote.value.minTotalLimit), max: whole(quote.value.maxTotalLimit) }) : "");
const badOwn = computed(() => choice.value === "own" && !!own.value.trim() && (total.value === null || quote.value?.status === "over_available"));
const short = computed(() => quote.value?.status === "insufficient");
const few = computed(() => { const q = quote.value; return !raising.value && !!q?.roundCredits && q.status === "ready" && q.available < q.roundCredits; });
const rounds = (n: number) => { const one = quote.value?.roundCredits; return one ? new Intl.NumberFormat(String(locale.value), { maximumFractionDigits: 1 }).format(n / one) : ""; };
/** 英文的單複數看畫面上寫的那個數字。 */
const oneRound = (n: number) => rounds(n) === rounds(quote.value?.roundCredits ?? 0) ? 1 : 2;
const expiring = computed(() => {
  const q = quote.value;
  if (!q || quotedFor.value !== total.value) return null;
  return q.selected?.totalLimit === total.value ? q.selected.expiring : q.options.find((o) => o.totalLimit === total.value)?.expiring ?? null;
});
const canPay = computed(() => !!quote.value && quote.value.status === "ready" && total.value !== null && quotedFor.value === total.value && !loading.value && !sending.value);

watchEffect(() => { title.value = short.value ? t("rooms.pay.shortTitle") : raising.value ? t("rooms.pay.raise") : t("rooms.pay.title"); });

let run = 0, timer: ReturnType<typeof setTimeout> | undefined, tries = 0;
const later = (ms: number, act: () => void) => { clearTimeout(timer); timer = setTimeout(act, ms); };
function take(next: FundingQuote, asked: number | undefined) {
  const first = !quote.value;
  quote.value = next;
  if (first) {
    const last = next.previousTotalLimit ?? null, usual = last ?? next.defaultTotalLimit;
    if (last === null && options.value.some((o) => o.totalLimit === usual)) choice.value = usual;
    else if (usual !== null) { choice.value = "own"; own.value = String(usual); }
  }
  quotedFor.value = asked ?? next.selected?.totalLimit ?? next.defaultTotalLimit;
  if (next.status === "waiting_settlement") later(next.pollAfterMs ?? 3_000, () => { if (document.hidden) document.addEventListener("visibilitychange", () => { void load(); }, { once: true }); else void load(); });
}
async function load(): Promise<void> {
  const mine = ++run, asked = total.value ?? undefined;
  clearTimeout(timer);
  loading.value = true;
  try {
    const token = await session.accessToken();
    if (!token) throw new FundingError("network");
    const limit = asked === undefined ? {} : { totalLimit: asked };
    const next = await fetchFundingQuote(token, props.segmentId !== undefined
      ? { purpose: "raise", roomId: props.link.roomId, segmentId: props.segmentId, ...limit }
      : { purpose: "start", roomId: props.link.roomId, previousRoomId: props.link.previousRoomId, ...limit });
    if (mine !== run) return;
    tries = 0;
    if (message.value === "retry") message.value = "";
    take(next, asked);
  } catch (err) {
    if (mine === run) refused(err);
  } finally { if (mine === run) loading.value = false; }
}
/** 報價與付款共用：能自己接著做的就自己做，做不了才說。 */
function refused(err: unknown) {
  const code = fundingCode(err), { retryAfter = 0, detail = {} } = err instanceof FundingError ? err : {};
  if (FUNDING_GONE.has(code) || code === "room_funding_taken" || code === "room_funding_segment_closed") return emit("gone");
  if (code === "room_funding_refund_pending") { message.value = "refund"; return; }
  if (code === "room_funding_terms_changed" && detail.quote) { take(detail.quote, detail.quote.selected?.totalLimit === total.value ? total.value ?? undefined : undefined); message.value = "changed"; if (quotedFor.value !== total.value) void load(); return; }
  if (["insufficient_credits", "room_funding_settling", "room_funding_limit_too_low"].includes(code) && tries++ < 1) { void load(); return; }
  if (["rate_limited", "room_funding_not_ready"].includes(code) && tries++ < 5) { later(Math.max(retryAfter * 1000, 1_000), () => { void load(); }); return; }
  message.value = "retry";
}
watch(total, (now) => {
  message.value = "";
  if (now === null || now === quotedFor.value || !quote.value) return;
  // 舊的回應不能蓋掉新選的
  run++;
  later(choice.value === "own" ? 400 : 0, () => { void load(); });
});
onMounted(load);
onBeforeUnmount(() => { run++; clearTimeout(timer); });

/** 同樣的內容用同一把鍵重送，只會保留一次；改了內容或伺服器明確拒絕就換新的。 */
let key = "", keyFor = "";
async function submit() {
  const q = quote.value;
  if (!canPay.value || !q) return;
  sending.value = true;
  message.value = "";
  const agreed = { totalLimit: total.value!, perCallLimit: q.perCallLimit, termsHash: q.termsHash };
  const same = JSON.stringify(agreed);
  if (same !== keyFor) { key = crypto.randomUUID(); keyFor = same; }
  try {
    const token = await session.accessToken();
    if (!token) throw new FundingError("network");
    emit("done", props.segmentId !== undefined
      ? await raiseFunding(token, { roomId: props.link.roomId, segmentId: props.segmentId, ...agreed })
      : await startFunding(token, { roomId: props.link.roomId, previousRoomId: props.link.previousRoomId, mode: q.mode, ...agreed }, key));
  } catch (err) {
    if (err instanceof FundingError && err.status >= 400 && err.status < 500) keyFor = "";
    refused(err);
  } finally { sending.value = false; }
}
</script>

<template>
  <template v-if="short && quote">
    <dl class="room-sum">
      <div><dt>{{ $t("rooms.pay.need") }}</dt><dd>{{ $t("rooms.pay.credits", { n: whole(quote.minTotalLimit) }) }}</dd></div>
      <div><dt>{{ $t("rooms.pay.have") }}</dt><dd>{{ $t("rooms.pay.credits", { n: whole(quote.available) }) }}</dd></div>
    </dl>
    <p v-if="!raising" class="muted">{{ $t("rooms.pay.shortBody") }}</p>
    <div class="modal__actions">
      <button type="button" class="btn" @click="emit('close')">{{ $t("rooms.pay.close") }}</button>
      <a class="btn btn--primary" :href="topUpUrl()" target="_blank" rel="noopener" data-testid="pay-topup">{{ $t("rooms.pay.topUp") }}</a>
    </div>
  </template>

  <template v-else-if="message === 'refund'">
    <p class="muted" role="alert">{{ $t("rooms.pay.refund") }}</p>
    <div class="modal__actions"><button type="button" class="btn btn--primary" data-autofocus @click="emit('close')">{{ $t("rooms.ok") }}</button></div>
  </template>

  <template v-else>
    <p v-if="!quote && message !== 'retry'" class="subtle" role="status">{{ $t("state.loading") }}</p>
    <template v-if="quote">
      <p v-if="quote.status === 'waiting_settlement'" class="notice" role="status" data-testid="pay-waiting">{{ $t(quote.waitingFor === "this_room" ? "rooms.pay.settlingRoom" : "rooms.pay.settlingLast") }}</p>
      <p v-else-if="few" class="muted">{{ $t("rooms.pay.few", { have: whole(quote.available), rounds: rounds(quote.available) }, oneRound(quote.available)) }}</p>
      <fieldset class="pay" :disabled="sending">
        <legend class="sr-only">{{ $t("rooms.pay.limit") }}</legend>
        <label v-for="o in options" :key="o.totalLimit" class="pay__row">
          <input v-model="choice" type="radio" name="room-pay" :value="o.totalLimit" />
          <span>{{ $t(`rooms.pay.option.${o.kind}`) }}<small v-if="o.additional !== undefined">{{ $t("rooms.pay.additional", { n: whole(o.additional) }) }}</small></span>
          <strong>{{ $t("rooms.pay.credits", { n: whole(o.totalLimit) }) }}</strong>
        </label>
        <label class="pay__row">
          <input v-model="choice" type="radio" name="room-pay" value="own" />
          <span>{{ $t("rooms.pay.own") }}<small id="room-pay-range" :class="{ 'pay__bad': badOwn }">{{ quote.previousTotalLimit && own === String(quote.previousTotalLimit) && !badOwn ? $t("rooms.pay.last") : range }}</small></span>
          <input v-model="own" class="input pay__own" inputmode="numeric" maxlength="9" :aria-label="$t('rooms.pay.own')" aria-describedby="room-pay-range" :aria-invalid="badOwn" data-testid="pay-own" @focus="choice = 'own'" />
        </label>
      </fieldset>
      <dl v-if="raising" class="room-sum">
        <div><dt>{{ $t("rooms.pay.current") }}</dt><dd>{{ $t("rooms.pay.credits", { n: whole(quote.currentTotalLimit ?? 0) }) }}</dd></div>
        <div><dt>{{ $t("rooms.pay.have") }}</dt><dd>{{ $t("rooms.pay.credits", { n: whole(quote.available) }) }}</dd></div>
      </dl>
      <ul class="pay__terms" data-testid="pay-terms">
        <template v-if="!raising">
          <li v-if="total !== null">{{ quote.roundCredits ? $t("rooms.pay.most", { total: whole(total), rounds: rounds(total), call: whole(quote.perCallLimit) }, oneRound(total)) : $t("rooms.pay.mostPlain", { total: whole(total), call: whole(quote.perCallLimit) }) }}</li>
          <li>{{ $t("rooms.pay.hold") }}<template v-if="expiring"> {{ $t("rooms.pay.expiring", { n: whole(expiring.credits), time: monthDayTime(expiring.earliestAt) }) }}</template></li>
          <li>{{ $t("rooms.pay.scope", { hours: whole((quote.maxDurationSeconds ?? 21_600) / 3600) }) }}</li>
          <li>{{ $t("rooms.pay.leave") }}</li>
          <li v-if="quote.spendingShown !== 'each_call'">{{ $t("rooms.pay.hidden") }}</li>
        </template>
        <li v-else-if="expiring">{{ $t("rooms.pay.expiring", { n: whole(expiring.credits), time: monthDayTime(expiring.earliestAt) }) }}</li>
      </ul>
      <p v-if="!raising"><a class="pay__link" :href="legalPage(currentProvider(), 'terms', String(locale))" target="_blank" rel="noopener">{{ $t("rooms.pay.terms") }}</a></p>
      <p v-if="message === 'changed'" class="notice" role="alert">{{ $t("rooms.pay.changed") }}</p>
    </template>
    <p v-if="message === 'retry'" class="notice notice--error" role="alert">{{ $t("rooms.actionFailed") }}</p>
    <!-- 不另外放「取消」：右上角就是關閉。說明長，按鈕固定在面板底部，小手機上不用捲才找得到 -->
    <div class="modal__actions pay__actions">
      <button v-if="!quote && message === 'retry'" type="button" class="btn btn--primary" @click="message = ''; load()">{{ $t("rooms.reload") }}</button>
      <button v-else type="button" class="btn btn--primary" :disabled="!canPay" :aria-busy="sending" data-testid="pay-submit" @click="submit">{{ total === null ? $t(raising ? "rooms.pay.raise" : "rooms.pay.title") : $t(raising ? "rooms.pay.raiseTo" : "rooms.pay.submit", { n: whole(total) }) }}</button>
    </div>
  </template>
</template>

<style scoped>
.pay { display: grid; gap: var(--s-2); margin: 0; padding: 0; border: 0; min-width: 0; }
.pay__row { display: flex; align-items: center; gap: var(--s-3); min-height: 56px; padding: var(--s-2) var(--s-3); border: 1px solid var(--line); border-radius: var(--r-md); cursor: pointer; }
.pay__row:has(input[type="radio"]:checked) { border-color: var(--accent); }
.pay__row input[type="radio"] { width: 20px; height: 20px; flex: none; margin: 0; accent-color: var(--accent-btn); }
.pay__row span { flex: 1; min-width: 0; display: grid; gap: 1px; font-size: 15px; }
.pay__row small { font-size: 13px; line-height: 1.45; color: var(--text-2); }
.pay__row small.pay__bad { color: var(--danger); }
.pay__row strong { flex: none; font-weight: 600; font-size: 15px; font-variant-numeric: tabular-nums; }
.pay__own { flex: none; width: 7em; text-align: end; font-variant-numeric: tabular-nums; }
.pay__terms { display: grid; gap: var(--s-1); margin: 0; padding-inline-start: 1.2em; font-size: 14px; line-height: 1.55; color: var(--text-2); }
.pay__terms:empty { display: none; }
.pay__terms li:first-child { color: var(--text); }
/* 貼齊彈層的邊，不是內距的邊：不然捲動時字會從按鈕下面露出來 */
.pay__actions { position: sticky; bottom: calc(-1 * var(--s-4)); margin-bottom: calc(-1 * var(--s-4)); padding-block: var(--s-2) var(--s-4); background: var(--surface); }
.pay__link { font-size: 14px; color: var(--text-2); text-decoration: underline; }
</style>
