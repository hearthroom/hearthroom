<script setup lang="ts">
/**
 * 這張卡不能再玩、房間要結束時，畫面上方的一條：倒數，然後說已經結束。
 *
 * 這段時間照常玩，玩家正要去存檔，所以不能擋住卡片的操作：下緣多半是輸入框，最上面多半是頁首的按鈕，
 * 橫條放在頁首下面，也可以收成一小顆。
 * 秒數每次都拿結束時間減現在重算，不自己遞減；分頁在背景時計時器會慢，回到前景馬上重算一次。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

/** closingAt 是 null 就是已經結束。now 用房間的時間，裝置的時鐘可能不準。 */
const props = defineProps<{ closingAt: number | null; now: () => number; hasSaves: boolean }>();
const emit = defineEmits<{ dismiss: [] }>();
const { t } = useI18n();

const seconds = ref(0);
const small = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
function tick() {
  clearTimeout(timer);
  if (props.closingAt === null) return;
  const left = Math.max(0, props.closingAt - props.now());
  seconds.value = Math.ceil(left / 1000);
  // 等到下一次換秒；到 0 就停在 0，結束由平台說
  if (left > 0) timer = setTimeout(tick, (left % 1000) || 1000);
}
const line = () => props.closingAt === null ? t("rooms.closing.ended") : t(props.hasSaves ? "rooms.closing.save" : "rooms.closing.plain", { n: seconds.value }, seconds.value);
const text = computed(line);
/** 讀屏聽的那一份不跟著秒數變，不然每秒念一次。元素一直在，掛上之後才填字，讀屏才會念。 */
const spoken = ref("");
const visible = () => { if (!document.hidden) tick(); };
watch(() => props.closingAt, () => { small.value = false; tick(); }, { immediate: true });
onMounted(() => {
  document.addEventListener("visibilitychange", visible);
  watch(() => props.closingAt, () => { void nextTick(() => { spoken.value = line(); }); }, { immediate: true });
});
onBeforeUnmount(() => { clearTimeout(timer); document.removeEventListener("visibilitychange", visible); });
</script>

<template>
  <span class="sr-only" role="status" data-testid="room-closing-spoken">{{ spoken }}</span>
  <button v-if="small" type="button" class="room-closing room-closing--small" data-testid="room-closing-open" @click="small = false">{{ $t("rooms.closing.short", { n: seconds }, seconds) }}</button>
  <section v-else class="room-closing" data-testid="room-closing">
    <p>{{ text }}</p>
    <button v-if="closingAt === null" type="button" class="btn btn--icon btn--ghost" :aria-label="$t('dialog.close')" data-testid="room-closing-dismiss" @click="emit('dismiss')">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
    </button>
    <button v-else type="button" class="btn btn--icon btn--ghost" :aria-label="$t('rooms.paused.hide')" data-testid="room-closing-hide" @click="small = true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6" /></svg>
    </button>
  </section>
</template>

<style scoped>
.room-closing {
  position: fixed; z-index: 96; left: 50%; top: calc(60px + env(safe-area-inset-top)); transform: translateX(-50%);
  width: min(560px, calc(100vw - 2 * var(--s-3))); padding: var(--s-2) var(--s-2) var(--s-2) var(--s-4);
  display: flex; align-items: center; gap: var(--s-2);
  background: var(--surface); color: var(--text); border-radius: var(--r-lg); box-shadow: 0 0 0 1px var(--line), var(--shadow-md);
}
.room-closing p { flex: 1; min-width: 0; margin: 0; font-size: 14px; line-height: 1.5; font-variant-numeric: tabular-nums; }
.room-closing .btn { flex: none; width: var(--h-lg); height: var(--h-lg); }
.room-closing--small {
  display: block; width: auto; min-height: 44px; padding: var(--s-2) var(--s-4); border: 0; border-radius: var(--r-pill);
  font: inherit; font-size: 14px; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; cursor: pointer;
}
</style>
