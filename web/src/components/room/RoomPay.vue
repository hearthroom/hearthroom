<script setup lang="ts">
/**
 * 由我支付、參與分攤、積分上限：同一個入口，差在畫面上寫什麼。按下去不扣也不凍結，之後 AI 回覆一則扣一則。
 *
 * 分攤中途只能調高或取消上限（少付會變成別人多付），所以比原本低的當場就說，不等伺服器退回。
 * 「由我支付」只有定稿的那一句說明（docs 2026-12-25-mp-billing/consent-terms.md），不寫估算；細節在「積分說明」。
 */
import { computed, nextTick, onBeforeUnmount, ref, watch, watchEffect } from "vue";
import { useI18n } from "vue-i18n";
import { fundingTerms, FundingError, fundingCode, fundingRefused, FUNDING_GONE, startFunding, type FundingMode, type FundingState } from "@/lib/room-funding";
import { useSession } from "@/lib/session";
import { topUpUrl } from "@/lib/topup";

const props = defineProps<{
  roomId: string;
  paymentId?: string;
  attempts: Map<string, string>;
  beforePay(mode: FundingMode, paymentId?: string): Promise<boolean>;
  /** 「積分說明」的網址 */
  aboutHref: string;
  /** 可以選的支付方式；兩種都有時並排給他選，先停在第一種 */
  modes: FundingMode[];
  /** 有就是改上限（null 是目前沒設），沒有就是開始支付 */
  limit?: number | null;
  /** 他已經在分攤（或按了停止但還在付）時的上限：重新加入，或改成全由他支付 */
  share?: { limit: number | null; /** 這個上限已經不夠下一則回覆 */ short?: boolean };
}>();
const title = defineModel<string>("title", { required: true });
/** done：伺服器收下了。gone：不能由這個人支付（別人先付了、房間沒了），面板收起來重讀狀態；off 是這裡現在不能用 AI。 */
const emit = defineEmits<{ close: []; done: [state: FundingState]; gone: [off: boolean] }>();
const { t } = useI18n();
const session = useSession();

const limiting = computed(() => props.limit !== undefined);
const mode = ref<FundingMode>(props.modes[0] ?? "host");
const both = computed(() => props.modes.length > 1);
const before = props.limit ?? props.share?.limit ?? null;
const typed = ref(before === null ? "" : String(before));
/** 沒設過上限的人中途不能補設，就不給欄位；全由他支付的上限平常在開始後才設，從分攤改過來時才帶著原本的。 */
const hasLimit = (m: FundingMode) => limiting.value || (props.share ? before !== null : m === "split");
/** undefined：填的不是可以用的數字。 */
const creditLimit = computed(() => { const v = typed.value.trim(); return !v || !hasLimit(mode.value) ? null : /^\d{1,9}$/.test(v) && Number(v) > 0 ? Number(v) : undefined; });
/** 分攤中途填得比原本低。還在打字（位數不夠）時先不說。 */
const floor = computed(() => mode.value === "split" && (limiting.value || props.share) ? before : null);
const tooLow = computed(() => floor.value !== null && typeof creditLimit.value === "number" && creditLimit.value < floor.value);
/** 上限算的是整間房用掉的：分攤時已經不夠，換成一人付帶著同一個數字，下一則就會讓全房停住。 */
const noRoom = computed(() => !!props.share?.short && before !== null && typeof creditLimit.value === "number" && creditLimit.value <= before);
const left = ref(false);
const locked = computed(() => message.value === "locked" || (tooLow.value && (left.value || typed.value.trim().length >= String(floor.value).length)));
const sending = ref(false);
const message = ref<"" | "short" | "terms" | "locked" | "failed">("");
watch([typed, mode], () => { if (message.value) message.value = ""; });
const actionOf = (m: FundingMode) => limiting.value ? "rooms.pay.save" : m === "split" ? "rooms.pay.split" : "rooms.pay.title";
watchEffect(() => { title.value = t(message.value === "short" ? "rooms.pay.shortTitle" : limiting.value ? "rooms.pay.limit" : both.value ? "rooms.pay.method" : actionOf(mode.value)); });

let gone = false;
onBeforeUnmount(() => { gone = true; });
const wait = (ms: number) => new Promise((done) => { setTimeout(done, ms); });
async function submit() {
  const { paymentId } = props;
  const wanted = creditLimit.value, by = mode.value;
  if (sending.value || wanted === undefined || tooLow.value || noRoom.value) return;
  sending.value = true;
  message.value = "";
  const attempt = { roomId: props.roomId, mode: by, creditLimit: wanted, fromSplit: !!props.share };
  const same = JSON.stringify([attempt, fundingTerms(attempt)]);
  let key: string | undefined;
  try {
    for (let tries = 0; ; tries++) {
      try {
        const token = await session.accessToken();
        if (!token) throw new FundingError("network");
        if (!await props.beforePay(by, paymentId)) throw new FundingError("network");
        if (gone) return;
        // 同步期間版本可能前進，第一次送出前才取鍵。自動重試沿用本次請求。
        key ??= props.attempts.get(same) ?? crypto.randomUUID();
        // 重試等待中版次可能前進。若這次仍沒有結果，重按要找得到最後送出的鍵。
        props.attempts.set(same, key);
        const next = await startFunding(token, attempt, key);
        if (props.attempts.get(same) === key) props.attempts.clear();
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
    if (key && props.attempts.get(same) === key && fundingRefused(err)) props.attempts.clear();
    if (gone) return;
    const code = fundingCode(err);
    if (FUNDING_GONE.has(code) || code === "room_funding_taken") emit("gone", FUNDING_GONE.has(code));
    else message.value = code === "insufficient_credits" ? "short" : code === "room_funding_terms_changed" ? "terms" : code === "room_funding_limit_locked" ? "locked" : "failed";
  } finally { sending.value = false; }
}
const reload = () => { location.reload(); };

// 選中的付法現在不能用了：收起來，不換成另一種，免得他剛好按下去付錯。送出途中等伺服器回答
watch([() => props.modes, sending], ([list, busy]) => { if (!busy && !limiting.value && !list.includes(mode.value)) emit("gone", false); });

const picker = ref<HTMLElement | null>(null);
async function pick(next: FundingMode, focus = false) {
  if (sending.value) return;
  mode.value = next;
  if (focus) { await nextTick(); picker.value?.querySelector<HTMLElement>("[aria-checked=true]")?.focus(); }
}
function arrow(e: KeyboardEvent) {
  const step = ["ArrowRight", "ArrowDown"].includes(e.key) ? 1 : ["ArrowLeft", "ArrowUp"].includes(e.key) ? -1 : 0;
  if (!step) return;
  e.preventDefault();
  const list = props.modes;
  void pick(list[(list.indexOf(mode.value) + step + list.length) % list.length]!, true);
}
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
    <div v-if="both" ref="picker" class="seg pay__modes" role="radiogroup" :aria-label="$t('rooms.pay.method')" @keydown="arrow">
      <button
        v-for="m in modes" :key="m" type="button" class="seg__item" :class="{ 'seg__item--on': mode === m }" role="radio" :aria-checked="mode === m" :tabindex="mode === m ? 0 : -1"
        :disabled="sending" :data-testid="`pay-mode-${m}`" @click="pick(m)"
      >{{ $t(m === "split" ? "rooms.pay.modeSplit" : "rooms.pay.modeHost") }}</button>
    </div>
    <!-- 兩種說明疊在同一格，高度取長的那個；按鈕的字也一樣取寬的：切換時關閉鈕和按鈕都不會跳 -->
    <div class="pay__pages">
      <div v-for="m in modes" :key="m" class="pay__page" :class="{ 'pay__page--off': mode !== m }" :inert="mode !== m" :aria-hidden="mode !== m || undefined" :data-testid="`pay-page-${m}`">
        <template v-if="!limiting">
          <template v-if="m === 'split'">
            <p class="muted">{{ $t("rooms.pay.splitBody") }}</p>
            <ul class="pay__rules"><li>{{ $t("rooms.pay.ruleStay") }}</li><li>{{ $t("rooms.pay.ruleMore") }}</li></ul>
          </template>
          <template v-else>
            <p class="muted">{{ $t(share ? "rooms.pay.takeoverBody" : "rooms.pay.body") }}</p>
            <p v-if="share" class="muted">{{ $t("rooms.pay.takeoverNote") }}</p>
          </template>
        </template>
        <div v-if="hasLimit(m)" class="pay__limit">
          <label class="pay__field">{{ $t("rooms.pay.limitField") }}
            <input v-model="typed" class="input" inputmode="numeric" maxlength="9" autocomplete="off" :readonly="sending" :data-autofocus="limiting ? '' : undefined" :aria-describedby="`room-pay-limit-${m}`" :aria-invalid="mode === m && (creditLimit === undefined || locked)" data-testid="pay-limit" @change="left = true" />
          </label>
          <p v-if="m === 'split' && mode === m && locked" :id="`room-pay-limit-${m}`" class="pay__error" role="alert" data-testid="pay-limit-locked">{{ $t("rooms.pay.limitLocked") }}</p>
          <p v-else :id="`room-pay-limit-${m}`" :class="m === 'host' && noRoom ? 'pay__error' : 'muted'">{{ $t(m === "split" ? "rooms.pay.ruleLimit" : noRoom ? "rooms.pay.limitShort" : "rooms.pay.limitNote") }}</p>
        </div>
        <p v-if="!limiting"><a class="link pay__about" :href="aboutHref" target="_blank" rel="noopener" data-testid="pay-about">{{ $t("rooms.pay.about") }}</a></p>
      </div>
    </div>
    <div class="pay__foot">
      <p v-if="message === 'failed'" class="notice notice--error" role="alert">{{ $t("rooms.actionFailed") }}</p>
      <div class="modal__actions">
        <button type="submit" class="btn btn--primary" :disabled="sending || creditLimit === undefined || tooLow || noRoom || message === 'locked'" :aria-busy="sending" data-testid="pay-submit"><span class="pay__go"><span v-for="m in modes" :key="m" :class="{ 'pay__page--off': mode !== m }" :aria-hidden="mode !== m || undefined">{{ $t(actionOf(m)) }}</span></span></button>
      </div>
    </div>
  </form>
</template>

<style scoped>
.pay { display: grid; gap: var(--s-3); }
.pay p { margin: 0; }
/* 字小，上下多留一截好按，不多佔高度 */
.pay__about { display: inline-block; margin-block: -10px; padding-block: 10px; font-size: 14px; }
/* 小手機放不下時只捲上面：為什麼沒成功和主按鈕一直看得到 */
.pay__foot { position: sticky; bottom: calc(-1 * var(--s-4)); display: grid; gap: var(--s-3); margin-bottom: calc(-1 * var(--s-4)); padding-bottom: var(--s-4); background: var(--surface); }
.pay__field { display: grid; gap: var(--s-2); font-size: 14px; color: var(--text-2); }
.pay__limit, .pay__page { display: grid; gap: var(--s-3); align-content: start; }
.pay__limit { gap: var(--s-2); font-size: 14px; }
.pay__pages { display: grid; }
.pay__page { grid-area: 1 / 1; min-width: 0; }
.pay__go { display: grid; }
.pay__go > span { grid-area: 1 / 1; }
.pay__page--off { visibility: hidden; }
.pay__modes { display: flex; }
.pay__modes .seg__item { flex: 1; min-width: 0; height: var(--h-md); }
@media (max-width: 480px) { .pay__modes .seg__item { height: var(--h-lg); font-size: 14px; } }
/* 這三句關係到他會付多少，字色和正文一樣，不用次要的灰 */
.pay__rules { display: grid; gap: 6px; margin: 0; padding-inline-start: 18px; font-size: 14px; }
.pay__rules li::marker { color: var(--text-3); }
.pay__page p, .pay__rules li { text-wrap: pretty; }
.pay__error { color: var(--danger); }
</style>
