<script setup lang="ts">
/** 作者自己主頁上一張卡的「⋯」：置頂、往前移、往後移、取消置頂。選單往上開，落在封面上。 */
import { nextTick, onBeforeUnmount, ref } from "vue";
import { navigateMenu } from "@/lib/menu-navigation";

export type PinAction = "pin" | "earlier" | "later" | "unpin";

const props = defineProps<{ cardId: string; name: string; actions: PinAction[] }>();
const emit = defineEmits<{ select: [PinAction] }>();

const root = ref<HTMLElement | null>(null), panel = ref<HTMLElement | null>(null), button = ref<HTMLButtonElement | null>(null);
const open = ref(false);
function outside(e: Event) { if (!root.value?.contains(e.target as Node)) close(); }
function close() {
  if (!open.value) return;
  open.value = false;
  document.removeEventListener("pointerdown", outside);
}
async function toggle() {
  if (open.value) return close();
  open.value = true;
  document.addEventListener("pointerdown", outside);
  await nextTick();
  panel.value?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
}
function onKey(e: KeyboardEvent) {
  if (!open.value) return;
  if (e.key === "Tab") return close();
  if (e.key === "Escape") { e.preventDefault(); close(); button.value?.focus(); return; }
  if (panel.value) navigateMenu(e, panel.value);
}
function pick(action: PinAction) {
  close();
  button.value?.focus({ preventScroll: true });
  emit("select", action);
}
onBeforeUnmount(close);
</script>

<template>
  <div ref="root" class="pin-menu" :data-pin-menu="props.cardId" @keydown="onKey">
    <button
      ref="button" type="button" class="btn btn--ghost btn--icon btn--sm pin-menu__btn"
      :aria-label="$t('pins.more', { name })" aria-haspopup="menu" :aria-expanded="open" @click="toggle"
    >
      <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="4.5" cy="10" r="1.5" /><circle cx="10" cy="10" r="1.5" /><circle cx="15.5" cy="10" r="1.5" /></svg>
    </button>
    <div v-if="open" ref="panel" class="pin-menu__list" role="menu">
      <button v-for="action in actions" :key="action" type="button" role="menuitem" class="pin-menu__item" @click="pick(action)">{{ $t(`pins.${action}`) }}</button>
    </div>
  </div>
</template>

<style scoped>
.pin-menu { position: relative; }
.pin-menu__btn { color: var(--text-3); }
.pin-menu__btn svg { width: 16px; height: 16px; fill: currentColor; }
.pin-menu__list {
  position: absolute; right: 0; bottom: calc(100% + 4px); min-width: 124px; padding: 4px; display: grid;
  background: var(--surface); border-radius: var(--r-sm); box-shadow: 0 0 0 1px var(--line), var(--shadow-md);
}
.pin-menu__item {
  height: var(--h-md); padding: 0 var(--s-3); border: 0; border-radius: 6px; background: transparent;
  text-align: left; font: inherit; font-size: 13px; font-weight: 500; color: var(--text); white-space: nowrap; cursor: pointer;
}
.pin-menu__item:hover, .pin-menu__item:focus-visible { background: var(--surface-2); }
/* 手指點的裝置：按鈕與項目撐到 44px，多出來的點擊範圍用負邊距吃回去 */
@media (pointer: coarse) {
  .pin-menu__btn { width: var(--h-lg); height: var(--h-lg); }
  .pin-menu__item { height: var(--h-lg); }
}
</style>
