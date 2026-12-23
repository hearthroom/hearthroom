<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, watchEffect } from "vue";
import { useI18n } from "vue-i18n";
import { fetchCardPlatforms, type CardPlatform } from "@/lib/api";
import {
  accountToken,
  connectedBalance,
  connectAccount,
} from "@/lib/connections";
import { connectionMessage, platformPath } from "@/lib/distribution";
import { DEFAULT_PROVIDER, currentProvider, providerName, type ProviderId } from "@/lib/provider";
import { useSession } from "@/lib/session";
import { useLocalePath } from "@/lib/use-locale";
import { savePlayIntro, type PlayIntro } from "@/lib/play-intro";
import { withShareContext } from "@/lib/play-share";
import { useRoute } from "vue-router";
const props = defineProps<{
  cardId: string;
  provider?: string;
  cardNumber?: number | null;
  /** 卡片頁一進來就先發出去的查詢：不必等卡片畫完才開始找可遊玩的平台。查的是這張卡才用 */
  pending?: { id: string; request: Promise<CardPlatform[]> } | null;
  /** 卡名與封面：跳去對話頁前先交給它，載入畫面第一幀就畫得出這張卡（lib/play-intro） */
  intro?: PlayIntro | null;
  /**
   * 按下開始對話、跳轉之前先問一聲（卡片工坊：常駐放不下時的三選一）。回 false 就不開始；
   * 回一組參數就帶進對話頁的網址（例如 wsCapacity=trigger）。
   */
  beforePlay?: () => Promise<false | Record<string, string>>;
}>();
/** 查到能玩的平台時通知卡片頁（工坊要用玩的那一份的 roleId），不必再查一次 */
const emit = defineEmits<{ platforms: [{ provider: ProviderId; roleId: string; playable: boolean }[]] }>();
const session = useSession();
const { t } = useI18n();
const route = useRoute();
const { lp } = useLocalePath();
const platforms = ref<
  { provider: ProviderId; roleId: string; playable: boolean }[]
>([]);
const selected = ref<ProviderId | null>(null);
const balances = ref<Partial<Record<ProviderId, number | null>>>({});
const error = ref("");
const loading = ref(true);
const busy = ref(false);
const choice = computed(() =>
  platforms.value.find((p) => p.provider === selected.value && p.playable)
);
// 只有一個平台時整個選擇區不顯示：沒有可選的東西，就不該出現「選擇」。
const single = computed(() => platforms.value.length === 1);
const linked = (p: ProviderId) =>
  session.profile?.identities.find((i) => i.provider === p);
let generation = 0;
let prefetched =
  props.pending &&
  (props.pending.id === props.cardId || props.pending.id === String(props.cardNumber ?? ""))
    ? props.pending.request
    : null;
async function load() {
  const request = ++generation;
  loading.value = true;
  error.value = "";
  platforms.value = [];
  selected.value = null;
  try {
    const early = prefetched;
    prefetched = null;
    // 預先發的那一趟可能早於身分載好（成人卡會被擋）：失敗就照常再查一次
    const result = early
      ? await early.catch(() => fetchCardPlatforms(props.cardId))
      : await fetchCardPlatforms(props.cardId);
    if (request !== generation) return;
    platforms.value = result;
    emit("platforms", result);
    // 只有一個能玩的平台就直接選它，不讓人多按一步；多個能玩的才讓使用者自己選。
    const playable = result.filter((p) => p.playable);
    if (playable.length === 1) selected.value = playable[0].provider;
  } catch {
    if (request === generation) error.value = "linked.platformLoadFailed";
  } finally {
    if (request === generation) loading.value = false;
  }
}
watch(() => props.cardId, load, { immediate: true });
// 目前登入的帳號直接沿用頁首的錢包；其他帳號的查詢不必跟著頁首重跑。
const usesSession = (provider: ProviderId, id: number) =>
  provider === DEFAULT_PROVIDER && provider === currentProvider() && session.me?.accountNumId === id;
watchEffect((onCleanup) => {
  balances.value = {};
  if (single.value) return;
  let active = true;
  onCleanup(() => { active = false; });
  for (const { provider, playable } of platforms.value) {
    const identity = linked(provider);
    if (!identity || !playable || usesSession(provider, identity.externalId)) continue;
    void connectedBalance(provider, identity.externalId).then(value => {
      if (active) balances.value[provider] = value;
    });
  }
});
function balanceLabel(provider: ProviderId) {
  const identity = linked(provider);
  if (!identity) return t("linked.notConnected");
  // undefined 是等待回應，null 才是已查詢但無法讀取。0 是有效餘額。
  let amount = balances.value[provider];
  if (usesSession(provider, identity.externalId)) {
    if (session.walletLoading || (!session.ready && !session.wallet)) return t("linked.loading");
    amount = session.wallet ? session.wallet.score + session.wallet.tempScore : null;
  }
  if (amount === undefined) return t("linked.loading");
  return amount === null ? t("linked.balanceUnknown") : t("linked.balance", { amount });
}
// 從對話頁按返回：瀏覽器從往返快取原樣還原這一頁，連同按下時的忙碌狀態，按鈕會一直是灰的。
const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) busy.value = false; };
onMounted(() => window.addEventListener("pageshow", onPageShow));
onBeforeUnmount(() => window.removeEventListener("pageshow", onPageShow));
async function play() {
  if (!choice.value || busy.value) return;
  busy.value = true;
  error.value = "";
  const extra = props.beforePlay ? await props.beforePlay().catch(() => false as const) : {};
  if (extra === false || !choice.value) { busy.value = false; return; }
  if (props.intro) savePlayIntro([props.cardId, props.cardNumber], props.intro);
  // 朋友分享的連結帶著情境碼（?share=，lib/play-share）：跟著進遊玩頁，卡片才讀得到
  let destination = withShareContext(platformPath(
    lp(`/play/${props.cardId}`),
    choice.value.provider
  ), route.query.share);
  if (Object.keys(extra).length) {
    const url = new URL(destination, location.origin);
    for (const [k, v] of Object.entries(extra)) url.searchParams.set(k, v);
    destination = url.origin === location.origin ? url.pathname + url.search + url.hash : url.href;
  }
  try {
    if (
      session.me &&
      (!linked(choice.value.provider) ||
        !(await accountToken(
          choice.value.provider,
          linked(choice.value.provider)?.externalId
        )))
    )
      await connectAccount(choice.value.provider, destination);
    else location.assign(destination);
  } catch (e) {
    error.value = connectionMessage(e);
    busy.value = false;
  }
}
</script>
<template>
  <div class="platforms">
    <p v-if="loading" role="status" class="sr-only">{{ $t("linked.loading") }}</p>
    <p v-if="error" role="alert" class="platforms__error">{{ $te(error) ? $t(error) : error }}</p>
    <fieldset v-if="platforms.length && !single">
      <legend>{{ $t("linked.playWith") }}</legend>
      <label v-for="p in platforms" :key="p.provider" class="platform">
        <input
          v-model="selected"
          type="radio"
          name="play-provider"
          :value="p.provider"
          :disabled="!p.playable"
        />
        <strong>{{ providerName(p.provider) }}</strong>
        <span class="subtle">{{ p.playable ? balanceLabel(p.provider) : $t("linked.storedOnly") }}</span>
      </label>
    </fieldset>
    <p v-else-if="!loading && !error && !choice" class="subtle">
      {{ $t("linked.noPlayable") }}
    </p>
    <p v-if="choice && !single" class="subtle note">{{ $t("linked.playHint") }}</p>
    <button
      v-if="choice"
      class="btn btn--primary btn--lg"
      data-tour="card-play"
      :disabled="busy"
      @click="play"
    >
      {{
        session.me && !linked(choice.provider)
          ? $t("linked.connectPlay")
          : $t("card.play")
      }}
    </button>
    <!-- 查詢中先佔住主按鈕的位置，查到時不跳版；查不到就開始不了，主按鈕是重試 -->
    <button v-else-if="loading" type="button" class="btn btn--primary btn--lg" disabled>{{ $t("linked.loading") }}</button>
    <button v-else-if="error" type="button" class="btn btn--primary btn--lg" @click="load">{{ $t("linked.retry") }}</button>
  </div>
</template>
<style scoped>
.platforms {
  width: 100%;
  display: grid;
  gap: var(--s-3);
}
.platforms__error { margin: 0; font-size: 14px; line-height: 1.5; color: var(--danger); }
fieldset {
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
}
legend {
  font-weight: 600;
  margin-bottom: var(--s-2);
}
.platform {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  flex-wrap: wrap;
  padding: var(--s-2) 0;
  min-height: 44px;
  cursor: pointer;
}
.platform span {
  margin-left: auto;
  font-size: 12px;
}
.note {
  font-size: 12px;
  line-height: 1.5;
  margin: 0;
}
</style>
