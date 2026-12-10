<script setup lang="ts">
import {computed,ref,watch} from 'vue';
import {usePublicAppearance,animatedItem,type EffectiveAppearance} from '@/lib/community-appearance';
import {hueFrom} from '@/lib/format';
import {vPauseOffscreen} from '@/lib/pause-offscreen';
import {cosmetic} from '../../../shared/cosmetics';
const props=defineProps<{handle?:string;src?:string|null;name?:string;appearance?:EffectiveAppearance|null}>();
const identity=usePublicAppearance(()=>props.appearance===undefined?props.handle:undefined);
const visual=computed(()=>props.appearance??identity.value?.appearance);
const failed=ref<string[]>([]),decorationFailed=ref('');
/** A catalog avatar replaces the uploaded or Discord picture; a broken file falls back the same way. */
const drawn=computed(()=>cosmetic(visual.value?.avatar)?.asset||'');
const source=computed(()=>[drawn.value,visual.value?.avatarUrl,props.src].find(url=>url&&!failed.value.includes(url))??'');
watch(()=>[props.src,visual.value?.avatarUrl,drawn.value],()=>{failed.value=[];});
const discordShown=computed(()=>visual.value?.frame==='discord'&&!!visual.value.decorationUrl&&decorationFailed.value!==visual.value.decorationUrl);
/** A Discord decoration that cannot load shows the hearth ring, as before. */
const frameKey=computed(()=>visual.value?.frame==='discord'?(discordShown.value?'':'hearth'):visual.value?.frame);
const frameArt=computed(()=>cosmetic(frameKey.value)?.asset||'');
const frameMoves=computed(()=>animatedItem(frameKey.value));
const avatarMoves=computed(()=>!!drawn.value&&source.value===drawn.value&&animatedItem(visual.value?.avatar));
</script>
<template>
 <span v-pause-offscreen="frameMoves||avatarMoves" class="community-avatar" :class="{'community-avatar--hearth':frameKey==='hearth','community-avatar--anim':frameMoves||avatarMoves}">
  <img v-if="source" :src="source" alt="" class="community-avatar__image" @error="failed.push(source)" />
  <span v-else class="community-avatar__initial mono" :style="{'--h':hueFrom(name||'?')}" aria-hidden="true">{{ [...(name||'?')][0] }}</span>
  <span v-if="avatarMoves" class="community-avatar__snow" aria-hidden="true" />
  <img v-if="discordShown" :src="visual!.decorationUrl!" alt="" class="community-avatar__decoration" aria-hidden="true" @error="decorationFailed=visual!.decorationUrl!" />
  <img v-else-if="frameArt" :src="frameArt" alt="" class="community-avatar__frame" aria-hidden="true" />
  <span v-if="frameArt&&frameMoves" class="community-avatar__sweep" aria-hidden="true" />
 </span>
</template>
<style scoped>
.community-avatar{display:inline-flex;align-items:center;justify-content:center;position:relative;isolation:isolate;width:2rem;height:2rem;flex:none;border-radius:var(--r-pill);background:var(--surface-2);vertical-align:middle;overflow:visible}
.community-avatar__image,.community-avatar__initial{display:block;width:100%;height:100%;border-radius:inherit;object-fit:cover}
.community-avatar__initial{display:flex;align-items:center;justify-content:center}
.community-avatar__decoration{position:absolute;width:120%;height:120%;max-width:none;inset:-10%;object-fit:contain;pointer-events:none;z-index:1}
/* Catalog frames: 256² art whose clear centre is 76%; drawn slightly larger than the face so the ring sits outside it */
.community-avatar__frame,.community-avatar__sweep{position:absolute;width:125%;height:125%;max-width:none;inset:-12.5%;pointer-events:none;z-index:1}
.community-avatar__frame{object-fit:contain}
/* Animated frame: a short arc of light travels round the ring */
.community-avatar__sweep{z-index:2;border-radius:50%;background:conic-gradient(from 0deg,transparent 0 78%,rgba(255,244,214,.95) 86%,transparent 94%);
 -webkit-mask:radial-gradient(closest-side,transparent 80%,#000 83%,#000 96%,transparent 100%);mask:radial-gradient(closest-side,transparent 80%,#000 83%,#000 96%,transparent 100%);
 mix-blend-mode:screen;animation:community-avatar-sweep 3.6s linear infinite}
.community-avatar--anim .community-avatar__frame{animation:community-avatar-glint 4s ease-in-out infinite}
/* Animated avatar: snow drifting over the picture */
.community-avatar__snow{position:absolute;inset:0;border-radius:inherit;pointer-events:none;
 background-image:radial-gradient(circle at 20% 30%,rgba(255,255,255,.9) 0 1.5%,transparent 2.5%),radial-gradient(circle at 70% 10%,rgba(255,255,255,.8) 0 1.2%,transparent 2.2%),radial-gradient(circle at 45% 65%,rgba(255,255,255,.85) 0 1.4%,transparent 2.4%),radial-gradient(circle at 85% 55%,rgba(255,255,255,.7) 0 1%,transparent 2%);
 background-size:100% 50%;animation:community-avatar-snow 6s linear infinite}
@keyframes community-avatar-sweep{to{transform:rotate(1turn)}}
@keyframes community-avatar-glint{0%,100%{filter:brightness(1)}50%{filter:brightness(1.16) drop-shadow(0 0 4px rgba(255,214,120,.55))}}
@keyframes community-avatar-snow{from{background-position:0 0}to{background-position:0 100%}}
@media(prefers-reduced-motion:reduce){.community-avatar__decoration,.community-avatar__sweep,.community-avatar__snow{display:none}.community-avatar__frame{animation:none!important}.community-avatar:has(.community-avatar__decoration){outline:2px solid var(--accent-text);outline-offset:2px}}
@media(forced-colors:active){.community-avatar__sweep,.community-avatar__snow{display:none}}
</style>
