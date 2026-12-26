<script setup lang="ts">
/**
 * 由我支付、積分上限：同一個入口，差在畫面上寫什麼。按下去不扣也不凍結，之後 AI 回覆一則扣一則。
 *
 * 「由我支付」只有定稿的那一句說明（docs 2026-12-25-mp-billing/consent-terms.md），不寫估算；細節在「積分說明」。
 */
import { computed, onBeforeUnmount, ref, watchEffect } from "vue";
import { useI18n } from "vue-i18n";
import { FundingError, fundingCode, FUNDING_GONE, startFunding, type FundingState } from "@/lib/room-funding";
import { useSession } from "@/lib/session";
import { topUpUrl } from "@/lib/topup";

const props = defineProps<{ roomId: string; /** 「積分說明」的網址 */ aboutHref: string; /** 有就是改上限（null 是目前沒設），沒有就是開始支付 */ limit?: number | null }>();
const title = defineModel<string>("title", { required: true });
/** done：伺服器收下了。gone：不能由這個人支付（別人先付了、房間沒了），面板收起來重讀狀態；off 是這裡現在不能用 AI。 */
const emit = defineEmits<{ close: []; done: [state: FundingState]; gone: [off: boolean] }>();
const { t } = useI18n();
const session = useSession();

const limiting = computed(() => props.limit !== undefined);
const typed = ref(props.limit ? String(props.limit) : "");
/** undefined：填的不是可以用的數字。 */
const creditLimit = computed(() => { const v = typed.value.trim(); return !v ? null : /^\d{1,9}$/.test(v) && Number(v) > 0 ? Number(v) : undefined; });
const sending = ref(false);
const message = ref<"" | "short" | "terms" | "failed">("");
watchEffect(() => { title.value = t(message.value === "short" ? "rooms.pay.shortTitle" : limiting.value ? "rooms.pay.limit" : "rooms.pay.title"); });

/** 沒收到回應時用同一把鍵重送，不會重複開始；伺服器明確拒絕、或改了內容就換新的。 */
let key = "", keyFor: number | null | undefined, gone = false;
onBeforeUnmount(() => { gone = true; });
const wait = (ms: number) => new Promise((done) => { setTimeout(done, ms); });
async function submit() {
  const wanted = creditLimit.value;
  if (sending.value || wanted === undefined) return;
  sending.value = true;
  message.value = "";
  if (!key || keyFor !== wanted) { key = crypto.randomUUID(); keyFor = wanted; }
  try {
    for (let tries = 0; ; tries++) {
      try {
        const token = await session.accessToken();
        if (!token) throw new FundingError("network");
        const next = await startFunding(token, { roomId: props.roomId, creditLimit: wanted }, key);
        if (!gone) emit("done", next);
        return;
      } catch (err) {
        // 計費伺服器剛收到這間房、或按得太快：自己再試，不用他重按
        if (gone || tries >= 4 || !["room_funding_not_ready", "rate_limited"].includes(fundingCode(err))) throw err;
        await wait(Math.max((err as FundingError).retryAfter * 1000, 1_000));
        if (gone) return;
      }
    }
  } catch (err) {
    if (gone) return;
    const code = fundingCode(err);
    if (err instanceof FundingError && err.status >= 400 && err.status < 500) key = "";
    if (FUNDING_GONE.has(code) || code === "room_funding_taken") emit("gone", FUNDING_GONE.has(code));
    else message.value = code === "insufficient_credits" ? "short" : code === "room_funding_terms_changed" ? "terms" : "failed";
  } finally { sending.value = false; }
}
const reload = () => { location.reload(); };
</script>

<template>
  <template v-if="message === 'short'">
    <p class="muted" role="alert">{{ $t(limiting ? "rooms.pay.creditsShort" : "rooms.pay.shortBody") }}</p>
    <div class="modal__actions">
      <button type="button" class="btn" @click="emit('close')">{{ $t("rooms.pay.close") }}</button>
      <a class="btn btn--primary" :href="topUpUrl()" target="_blank" rel="noopener" data-testid="pay-topup" @click="message = ''">{{ $t("rooms.pay.topUp") }}</a>
    </div>
  </template>
  <template v-else-if="message === 'terms'">
    <p class="muted" role="alert">{{ $t("rooms.pay.termsChanged") }}</p>
    <div class="modal__actions"><button type="button" class="btn btn--primary" @click="reload">{{ $t("rooms.pay.refresh") }}</button></div>
  </template>
  <form v-else class="pay" @submit.prevent="submit">
    <template v-if="limiting">
      <label class="pay__limit">{{ $t("rooms.pay.limitField") }}
        <input v-model="typed" class="input" inputmode="numeric" maxlength="9" autocomplete="off" data-autofocus aria-describedby="room-pay-limit" :aria-invalid="creditLimit === undefined" data-testid="pay-limit" />
      </label>
      <p id="room-pay-limit" class="muted">{{ $t("rooms.pay.limitNote") }}</p>
    </template>
    <template v-else>
      <p class="muted">{{ $t("rooms.pay.body") }}</p>
      <p><a class="link pay__about" :href="aboutHref" target="_blank" rel="noopener" data-testid="pay-about">{{ $t("rooms.pay.about") }}</a></p>
    </template>
    <p v-if="message === 'failed'" class="notice notice--error" role="alert">{{ $t("rooms.actionFailed") }}</p>
    <div class="modal__actions">
      <button type="submit" class="btn btn--primary" :disabled="sending || creditLimit === undefined" :aria-busy="sending" data-testid="pay-submit">{{ $t(limiting ? "rooms.pay.save" : "rooms.pay.title") }}</button>
    </div>
  </form>
</template>

<style scoped>
.pay { display: grid; gap: var(--s-3); }
.pay p { margin: 0; }
/* 字小，上下多留一截好按，不多佔高度 */
.pay__about { display: inline-block; margin-block: -10px; padding-block: 10px; font-size: 14px; }
.pay__limit { display: grid; gap: var(--s-2); font-size: 14px; color: var(--text-2); }
</style>
