<script setup lang="ts">
/**
 * 頁首花環（樣式在 styles/skins.css）：套著聖誕主題時掛在頁首下緣，手機有第二排分頁時改掛在分頁下面。
 * 擁有動態版時多一層畫布，燈由 SkinFx 照 lib/skin-bulbs 的位置畫。往下捲之後收窄，回到頂端再放下來。
 */
import { onBeforeUnmount, onMounted } from "vue";
import { useAppearance } from "@/lib/appearance";

const { fx } = useAppearance();
const onScroll = () => document.documentElement.classList.toggle("skin-scrolled", scrollY > 40);
onMounted(() => { onScroll(); addEventListener("scroll", onScroll, { passive: true }); });
onBeforeUnmount(() => { removeEventListener("scroll", onScroll); document.documentElement.classList.remove("skin-scrolled"); });
</script>

<template>
  <div class="skin-garland" aria-hidden="true"><canvas v-if="fx" /></div>
</template>
