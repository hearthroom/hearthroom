<script setup lang="ts">
/** 置頂已滿：列出目前置頂的卡，選一張換掉。整列可按，按了就換。 */
import { nextTick, onMounted, ref } from "vue";
import CoverImg from "@/components/CoverImg.vue";
import { wrapTab } from "@/lib/focus-trap";
import type { PinnedCard } from "@/lib/card-pins";
import { hueFrom } from "@/lib/format";
import { displayName } from "@/lib/display-name";
import { useI18n } from "vue-i18n";

defineProps<{ pins: PinnedCard[]; limit: number; name: string }>();
const emit = defineEmits<{ replace: [string]; cancel: [] }>();

const { locale } = useI18n();
const box = ref<HTMLElement | null>(null);
function onKey(e: KeyboardEvent) {
  if (e.key === "Escape") { e.preventDefault(); emit("cancel"); return; }
  wrapTab(e, box.value);
}
onMounted(async () => {
  await nextTick();
  box.value?.querySelector<HTMLElement>("[data-replace]")?.focus();
});
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop" @click.self="emit('cancel')">
      <div ref="box" class="modal panel pins" role="dialog" aria-modal="true" aria-labelledby="pins-title" aria-describedby="pins-hint" @keydown="onKey">
        <h2 id="pins-title" class="pins__title">{{ $t("pins.fullTitle") }}</h2>
        <p id="pins-hint" class="muted pins__hint">{{ $t("pins.fullHint", { limit, name }) }}</p>
        <ul class="pins__list">
          <li v-for="pin in pins" :key="pin.id">
            <button type="button" class="pins__row" data-replace :aria-label="$t('pins.replaceName', { name: displayName(pin.name, locale) })" @click="emit('replace', pin.id)">
              <CoverImg v-if="pin.avatarUrl" class="pins__art" :src="pin.avatarUrl" aria-hidden="true" />
              <span v-else class="pins__art mono" :style="{ '--h': hueFrom(pin.name) }" aria-hidden="true">{{ [...pin.name][0] ?? "?" }}</span>
              <span class="pins__name">{{ displayName(pin.name, locale) }}</span>
              <span class="pins__do">{{ $t("pins.replace") }}</span>
            </button>
          </li>
        </ul>
        <button type="button" class="btn pins__cancel" @click="emit('cancel')">{{ $t("dialog.cancel") }}</button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.pins { display: grid; gap: var(--s-3); }
.pins__title { margin: 0; font-size: 17px; }
.pins__hint { margin: 0; overflow-wrap: anywhere; }
.pins__list { display: grid; gap: var(--s-2); margin: 0; padding: 0; list-style: none; }
.pins__row {
  display: flex; align-items: center; gap: var(--s-3); width: 100%; min-height: 64px; padding: var(--s-2) var(--s-3);
  border: 1px solid var(--line-strong); border-radius: var(--r-md); background: var(--surface); color: var(--text);
  font: inherit; text-align: left; cursor: pointer;
}
.pins__row:hover { border-color: var(--accent); background: var(--accent-tint); }
.pins__art { display: grid; flex: none; place-items: center; width: 36px; height: 48px; border-radius: var(--r-sm); object-fit: cover; }
.pins__name { flex: 1; min-width: 0; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; font-size: 14px; font-weight: 600; }
.pins__do { flex: none; font-size: 13px; color: var(--accent-text); }
.pins__cancel { justify-self: end; }
@media (max-width: 480px) { .pins__cancel { justify-self: stretch; height: var(--h-lg); } }
</style>
