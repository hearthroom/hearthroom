<script setup lang="ts">
import { computed } from "vue";
import { hueFrom } from "@/lib/format";
import CoverEye from "./CoverEye.vue";
const props = defineProps<{ title: string; url?: string | null; sensitive?: boolean }>();
const initial = computed(() => Array.from(props.title.trim())[0] || "—");
</script>
<template>
  <span class="staff-art" aria-hidden="true" :style="{ '--hue': hueFrom(title) }">
    <CoverEye v-if="sensitive" />
    <img v-else-if="url" :src="url" alt="" loading="lazy" />
    <span v-else>{{ initial }}</span>
  </span>
</template>
<style scoped>
.staff-art { flex:none; display:grid; place-items:center; width:40px; height:53px; overflow:hidden; border-radius:var(--r-sm); font-weight:600; font-size:18px; color:var(--text); background:color-mix(in srgb,hsl(var(--hue) 60% 55%) 18%,var(--surface-2)); }
.staff-art img { width:100%;height:100%;object-fit:cover;min-height:0; }
.staff-art svg { width:20px; }
</style>
