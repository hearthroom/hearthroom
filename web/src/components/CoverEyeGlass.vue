<script setup lang="ts">
import CoverEye from "./CoverEye.vue";
</script>

<!--
  編輯器與審核預覽裡「列表上的樣子」：框太小放不下字，只在封面正中放眼睛圖示。
  玻璃用列表提示框的加深玻璃（白圖示在純白封面上仍清楚），值同 CoverReveal。
-->
<template>
  <span class="cover-eye-glass" aria-hidden="true"><CoverEye /></span>
</template>

<style scoped>
.cover-eye-glass {
  position: absolute; z-index: 1; inset: 0; margin: auto;
  display: grid; place-items: center;
  width: 28px; height: 28px; border-radius: var(--r-pill);
  color: #fff;
  -webkit-backdrop-filter: blur(14px) brightness(.45) saturate(1.2); backdrop-filter: blur(14px) brightness(.45) saturate(1.2);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .10);
}
@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
  .cover-eye-glass { background: rgba(16, 16, 19, .70); }
}
@media (prefers-reduced-transparency: reduce) {
  .cover-eye-glass { background: rgba(16, 16, 19, .85); -webkit-backdrop-filter: none; backdrop-filter: none; }
}
.cover-eye-glass svg { width: 13px; height: 13px; }
</style>
