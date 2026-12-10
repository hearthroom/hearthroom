<script setup lang="ts">
/** 外觀頁的六個類別分頁：左右鍵、Home、End 換分頁（同 PlayInfoPanel 的分頁）。 */
import { nextTick } from "vue";
import type { Slot } from "../../../../shared/cosmetics";
/** 桌寵的聖誕裝不用選：領到就自動穿，不在這裡 */
type Equip = Exclude<Slot, "pet">;
const SLOTS: Equip[] = ["theme", "frame", "avatar", "banner", "name", "tag"];
const slot = defineModel<Equip>({ required: true });
function onKey(e: KeyboardEvent) {
  const at = SLOTS.indexOf(slot.value);
  const next = e.key === "ArrowRight" ? SLOTS[(at + 1) % SLOTS.length]
    : e.key === "ArrowLeft" ? SLOTS[(at - 1 + SLOTS.length) % SLOTS.length]
    : e.key === "Home" ? SLOTS[0] : e.key === "End" ? SLOTS[SLOTS.length - 1] : null;
  if (!next) return;
  e.preventDefault();
  slot.value = next;
  const list = e.currentTarget as HTMLElement;
  void nextTick(() => list.querySelector<HTMLElement>(`[data-slot="${next}"]`)?.focus());
}
</script>
<template>
  <div class="seg slot-tabs" role="tablist" :aria-label="$t('style.slots')" @keydown="onKey">
    <button
      v-for="s in SLOTS"
      :id="`style-tab-${s}`"
      :key="s"
      type="button"
      role="tab"
      class="seg__item"
      :class="{ 'seg__item--on': slot === s }"
      :data-slot="s"
      :aria-selected="slot === s"
      aria-controls="style-panel"
      :tabindex="slot === s ? 0 : -1"
      @click="slot = s"
    >{{ $t(`style.slot.${s}`) }}</button>
  </div>
</template>
<style scoped>
.slot-tabs { display: flex; max-width: 100%; overflow-x: auto; scrollbar-width: none; }
.slot-tabs::-webkit-scrollbar { display: none; }
.slot-tabs .seg__item { flex: none; min-height: 40px; }
</style>
