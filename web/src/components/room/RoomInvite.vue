<script setup lang="ts">
/** 邀請朋友：QR Code、連結、系統分享，以及這間房用到的擴充。房間鎖著時連結沒有用，先給重新開放的按鈕（只有房主按得到）。 */
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { shareQr } from "@/lib/play-share";
import { roomInvite } from "@/lib/room-invite";
import type { RoomExtension } from "@/lib/rooms";
import { useSession } from "@/lib/session";
import RoomExtensions from "./RoomExtensions.vue";

const props = defineProps<{ code: string; url: string | null; cardName: string; locked: boolean; canUnlock: boolean; busy: boolean }>();
const emit = defineEmits<{ unlock: [] }>();
const { t } = useI18n();
const session = useSession();

/** 朋友會問用了什麼才看得到；讀不到就不出現這一行。 */
const extensions = ref<readonly RoomExtension[]>([]);
watch(() => props.code, async (code) => {
  extensions.value = [];
  try {
    const token = await session.accessToken();
    const found = token ? await roomInvite(code, token) : null;
    if (code === props.code && found?.kind === "open") extensions.value = found.extensions ?? [];
  } catch { /* 邀請照樣能用 */ }
}, { immediate: true });

const qr = ref<{ size: number; path: string } | null>(null);
watch(() => props.url, async (url) => {
  qr.value = null;
  if (!url) return;
  const made = await shareQr(url).catch(() => null);
  if (url === props.url) qr.value = made;
}, { immediate: true });

/** 畫面上不印 https://；複製與分享用完整的網址。 */
const shown = computed(() => props.url?.replace(/^https?:\/\//, "") ?? "");
const copied = ref(false);
const copyFailed = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
async function copy() {
  if (!props.url) return;
  try {
    await navigator.clipboard.writeText(props.url);
    copyFailed.value = false;
    copied.value = true;
    clearTimeout(timer);
    timer = setTimeout(() => { copied.value = false; }, 2000);
  } catch { copyFailed.value = true; }
}
onBeforeUnmount(() => clearTimeout(timer));

const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
function share() {
  // 玩家自己關掉分享面板也會丟錯，不當失敗
  void navigator.share({ title: props.cardName, text: t("rooms.invite.shareText", { card: props.cardName }), url: props.url! }).catch(() => {});
}
</script>

<template>
  <template v-if="locked">
    <p class="muted">{{ $t("rooms.invite.locked") }}</p>
    <button v-if="canUnlock" type="button" class="btn btn--primary btn--lg" :disabled="busy" data-testid="room-unlock" @click="emit('unlock')">{{ $t("rooms.invite.unlock") }}</button>
  </template>
  <p v-else-if="!url" class="muted" role="status">{{ $t("rooms.invite.noLink") }}</p>
  <template v-else>
    <!-- QR 要白底黑格才掃得到，深色模式也一樣 -->
    <div class="invite__qr"><svg v-if="qr" :viewBox="`-2 -2 ${qr.size + 4} ${qr.size + 4}`" role="img" :aria-label="$t('rooms.invite.qr')" shape-rendering="crispEdges"><path :d="qr.path" /></svg></div>
    <p class="muted">{{ $t("rooms.invite.body") }}</p>
    <div class="invite__link">
      <span data-testid="room-link">{{ shown }}</span>
      <button type="button" class="btn btn--primary" data-testid="room-copy" @click="copy">{{ copied ? $t("rooms.invite.copied") : $t("rooms.invite.copy") }}</button>
    </div>
    <p v-if="copyFailed" class="notice" role="alert">{{ $t("rooms.invite.copyFailed") }}</p>
    <button v-if="canShare" type="button" class="btn btn--lg" data-testid="room-share" @click="share">{{ $t("rooms.invite.share") }}</button>
    <RoomExtensions :items="extensions" />
  </template>
</template>

<style scoped>
.invite__qr { justify-self: center; width: 188px; aspect-ratio: 1; padding: var(--s-2); border-radius: var(--r-md); background: #fff; box-shadow: 0 0 0 1px var(--line); }
.invite__qr svg { display: block; width: 100%; height: 100%; fill: #000; }
.invite__link { display: flex; align-items: center; gap: var(--s-2); padding: var(--s-1) var(--s-1) var(--s-1) var(--s-3); border-radius: var(--r-md); background: var(--surface-2); }
.invite__link span { flex: 1; min-width: 0; font-size: 14px; line-height: 1.4; overflow-wrap: anywhere; user-select: all; }
.invite__link .btn { flex: none; min-width: 5em; height: var(--h-lg); }
</style>
