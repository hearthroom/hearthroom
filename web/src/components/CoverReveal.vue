<script setup lang="ts">
import CoverEye from "./CoverEye.vue";
import type { CoverTone } from "@/lib/cover-tone";

/**
 * 敏感封面上的提示框（規格：studio/tasks/2026-12-01-sensitive-cover-mask/ui.md「定稿規格」）。
 * 整面都是按鈕，但不再蓋暗幕：封面只模糊，看得出大致模樣；字放在一塊玻璃上。
 * 玻璃依封面中央亮度三選一（見 lib/cover-tone）：暗圖深色玻璃、亮圖淺色玻璃＋深字，
 * 未知或混合用加深玻璃——白字在純白底上也有約 4.7:1，取樣前與取不到像素時都用它。
 * 圖片上的玻璃與字色是固定值，不跟主題走：它們壓在封面上，主題色靠不住。
 */
defineProps<{ tone?: CoverTone; alternate?: boolean }>();
const emit = defineEmits<{ reveal: [] }>();
</script>

<template>
  <button
    type="button"
    class="cover-reveal"
    :class="{ 'cover-reveal--light': tone === 'light', 'cover-reveal--dark': tone === 'dark', 'cover-reveal--alternate': alternate }"
    :aria-label="$t(alternate ? 'coverAlternate.reveal' : 'coverSensitive.revealLabel')"
    @click.stop.prevent="emit('reveal')"
  >
    <span v-if="alternate" class="cover-reveal__content cover-reveal__banner" aria-hidden="true">{{ $t('coverAlternate.reveal') }}</span>
    <span v-else class="cover-reveal__content" aria-hidden="true">
      <span class="cover-reveal__label"><CoverEye />{{ $t("coverSensitive.label") }}</span>
      <span class="cover-reveal__pill">{{ $t("coverSensitive.show") }}</span>
    </span>
  </button>
</template>

<style scoped>
.cover-reveal {
  /* 預設＝加深玻璃（未知或混合） */
  --cr-glass: blur(14px) brightness(.45) saturate(1.2);
  --cr-solid: rgba(16, 16, 19, .70);
  --cr-opaque: rgba(16, 16, 19, .85);
  --cr-tint: transparent;
  --cr-edge: rgba(255, 255, 255, .10);
  --cr-ring: 0 0 0 0 transparent;
  --cr-ink: #fff;
  --cr-pill-edge: rgba(255, 255, 255, .55);
  --cr-pill-bg: rgba(255, 255, 255, .06);
  --cr-pill-hover: rgba(255, 255, 255, .16);
  --cr-pill-hover-edge: var(--cr-pill-edge);
  position: absolute; z-index: 1; inset: 0;
  display: grid; place-items: center;
  padding: var(--s-2); border: 0;
  color: var(--cr-ink); background: none;
  font: inherit; cursor: pointer;
}
.cover-reveal--dark { --cr-glass: blur(14px) brightness(.55) saturate(1.2); }
.cover-reveal--light {
  --cr-glass: blur(14px) saturate(1.1);
  --cr-solid: rgba(255, 255, 255, .72);
  --cr-opaque: rgba(255, 255, 255, .90);
  --cr-tint: rgba(255, 255, 255, .40);
  --cr-edge: rgba(255, 255, 255, .55);
  --cr-ring: 0 0 0 1px rgba(28, 28, 34, .10);
  --cr-ink: #1c1c22;
  --cr-pill-edge: rgba(28, 28, 34, .45);
  --cr-pill-bg: rgba(255, 255, 255, .30);
  --cr-pill-hover: rgba(255, 255, 255, .85);
  --cr-pill-hover-edge: rgba(28, 28, 34, .70);
}
.cover-reveal:focus-visible { outline: none; }
.cover-reveal:focus-visible .cover-reveal__content { outline: 2px solid var(--cr-ink); outline-offset: 2px; }
.cover-reveal__content {
  display: grid; justify-items: center; gap: 6px; max-width: 100%;
  padding: 8px 12px; border-radius: 14px;
  background: var(--cr-tint);
  -webkit-backdrop-filter: var(--cr-glass); backdrop-filter: var(--cr-glass);
  box-shadow: inset 0 0 0 1px var(--cr-edge), var(--cr-ring);
}
@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
  .cover-reveal__content { background: var(--cr-solid); }
}
@media (prefers-reduced-transparency: reduce) {
  .cover-reveal__content { background: var(--cr-opaque); -webkit-backdrop-filter: none; backdrop-filter: none; }
}
.cover-reveal__label {
  display: block;
  font-size: 11px; font-weight: 400; text-align: center;
  overflow-wrap: anywhere;
}
/* 圖示是文字塊裡的行內元素：字換兩行時跟著第一行走，兩行一起置中 */
.cover-reveal__label svg { display: inline; width: 13px; height: 13px; vertical-align: -2px; margin-inline-end: 5px; }
.cover-reveal__pill {
  padding: 4px 11px; border: 1px solid var(--cr-pill-edge);
  border-radius: var(--r-pill); background: var(--cr-pill-bg);
  font-size: 12px; line-height: 1.3;
}
.cover-reveal.cover-reveal--alternate { align-items: end; padding: 0; }
.cover-reveal__content.cover-reveal__banner {
  width: 100%; max-width: none; padding: 4px 2px; border-radius: 0;
  white-space: nowrap; font-size: 12px; line-height: 16px; font-weight: 600;
}
@media (hover: hover) {
  .cover-reveal:hover .cover-reveal__pill { background: var(--cr-pill-hover); border-color: var(--cr-pill-hover-edge); }
}
</style>
