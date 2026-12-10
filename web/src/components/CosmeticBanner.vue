<script setup lang="ts">
/**
 * Profile banner from the cosmetic catalog (1440×525 art; the lower left stays clear for the name).
 * Animated banners draw snowfall, or falling stars on the gold satin one, over the same still art.
 */
import {computed} from 'vue';
import {animatedItem} from '@/lib/community-appearance';
import {vPauseOffscreen} from '@/lib/pause-offscreen';
import {cosmetic} from '../../../shared/cosmetics';
const props=defineProps<{item?:string}>();
const art=computed(()=>{const c=cosmetic(props.item);return c?.slot==='banner'?c.asset:'';});
const moves=computed(()=>animatedItem(props.item));
</script>
<template>
 <div v-if="art" v-pause-offscreen="moves" class="cosmetic-banner" :class="{'cosmetic-banner--anim':moves,'cosmetic-banner--stars':moves&&item==='banner_xmas_goldsatin_a'}" aria-hidden="true">
  <img :src="art" alt="" class="cosmetic-banner__art" decoding="async" />
  <span v-if="moves" class="cosmetic-banner__fall" />
 </div>
</template>
<style scoped>
.cosmetic-banner{position:relative;overflow:hidden;isolation:isolate;background:var(--surface-2)}
.cosmetic-banner__art{display:block;width:100%;height:100%;object-fit:cover;object-position:right center}
.cosmetic-banner__fall{position:absolute;inset:0;pointer-events:none;
 background-image:radial-gradient(circle at 12% 20%,rgba(255,255,255,.9) 0 1.5px,transparent 2.5px),radial-gradient(circle at 38% 60%,rgba(255,255,255,.75) 0 1px,transparent 2px),radial-gradient(circle at 63% 35%,rgba(255,255,255,.85) 0 2px,transparent 3px),radial-gradient(circle at 86% 75%,rgba(255,255,255,.7) 0 1.2px,transparent 2.2px),radial-gradient(circle at 74% 8%,rgba(255,255,255,.8) 0 1px,transparent 2px);
 background-size:160px 50%;animation:cosmetic-banner-fall 7s linear infinite}
.cosmetic-banner--stars .cosmetic-banner__fall{background-image:radial-gradient(circle at 12% 20%,rgba(255,236,170,.95) 0 1.5px,transparent 3px),radial-gradient(circle at 38% 60%,rgba(255,214,120,.8) 0 1px,transparent 2.5px),radial-gradient(circle at 63% 35%,rgba(255,246,214,.95) 0 2px,transparent 4px),radial-gradient(circle at 86% 75%,rgba(255,200,110,.75) 0 1.2px,transparent 2.6px);animation-duration:4.5s}
@keyframes cosmetic-banner-fall{from{background-position:0 0}to{background-position:0 100%}}
@media(prefers-reduced-motion:reduce){.cosmetic-banner__fall{display:none}}
</style>
