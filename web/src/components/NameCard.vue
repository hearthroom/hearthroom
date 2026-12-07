<script lang="ts">
import {communityRequest} from '@/lib/community';
import {publicIdentity} from '@/lib/community-appearance';
import type {BadgeCollection} from '../../../shared/community-badges';
type Card={identity:Awaited<ReturnType<typeof publicIdentity>>;badges:BadgeCollection|null};
const cache=new Map<string,{expires:number;promise:Promise<Card>}>();
/** The card reads the existing public identity and public badge collection, kept 5 minutes per handle. */
function loadCard(handle:string):Promise<Card>{
 const hit=cache.get(handle);if(hit&&hit.expires>Date.now())return hit.promise;
 let failed=false;
 const promise:Promise<Card>=Promise.all([
  publicIdentity(handle).catch(()=>{failed=true;return {badges:[]};}),
  communityRequest<BadgeCollection>(`/community/members/${encodeURIComponent(handle)}/badges`).catch(()=>{failed=true;return null;}),
 ]).then(([identity,badges])=>{
  // A failed read shows what loaded now and is tried again on the next open, not kept for 5 minutes.
  if(failed&&cache.get(handle)?.promise===promise)cache.delete(handle);
  return {identity,badges};
 });
 cache.set(handle,{expires:Date.now()+300000,promise});
 if(cache.size>100)cache.delete(cache.keys().next().value!);
 return promise;
}
export function clearNameCards(){cache.clear();}
</script>
<script setup lang="ts">
/**
 * Name card: opens from a commenter's avatar or name and shows their public look — banner, framed
 * avatar, styled name with title plate, three featured badges and the Christmas pass row they reached.
 * Desktop anchors it under the opener; phones get a bottom sheet.
 */
import {computed,nextTick,onBeforeUnmount,onMounted,ref,watch} from 'vue';
import {RouterLink} from 'vue-router';
import {useI18n} from 'vue-i18n';
import {useLocalePath} from '@/lib/use-locale';
import {wrapTab} from '@/lib/focus-trap';
import {passTier} from '@/lib/community-appearance';
import {badgeText} from '../../../shared/community-badges';
import CommunityAvatar from './CommunityAvatar.vue';
import CommunityName from './CommunityName.vue';
import CommunityBadgeList from './CommunityBadgeList.vue';
import CosmeticBanner from './CosmeticBanner.vue';
const props=defineProps<{handle:string;name:string;src?:string|null;anchor:HTMLElement}>();
const emit=defineEmits<{close:[]}>();
const {t,locale}=useI18n(),{lp}=useLocalePath();
const card=ref<Card|null>(null);
let generation=0;
watch(()=>props.handle,async handle=>{const n=++generation;card.value=null;const result=await loadCard(handle);if(n===generation)card.value=result;},{immediate:true});
const look=computed(()=>card.value?.identity.appearance??null);
const earned=computed(()=>card.value?.badges?.items.filter(b=>b.state==='earned')??[]);
const three=computed(()=>(card.value?.badges?.featured??[]).map(k=>earned.value.find(b=>b.key===k)).filter(b=>!!b).slice(0,3));
const tier=computed(()=>passTier(look.value,earned.value.map(b=>b.key)));
/** Rarest of the three shown badges, worded like the badge wall. */
const share=computed(()=>{
 const rare=three.value.filter(b=>b.share!==undefined).sort((a,b)=>a.share!-b.share!)[0];if(!rare)return '';
 const badge=badgeText(rare.titles,locale.value);
 return rare.share!<0.1?t('nameCard.shareTiny',{badge}):t('nameCard.share',{badge,pct:new Intl.NumberFormat(locale.value,{maximumFractionDigits:1}).format(rare.share!)});
});
const sheet=typeof matchMedia==='function'&&matchMedia('(max-width: 480px)').matches;
const box=props.anchor.getBoundingClientRect();
const layer=ref<HTMLElement|null>(null);
const place=ref<{top:string;left:string}|undefined>(sheet?undefined:{top:`${box.bottom+8}px`,left:`${Math.max(12,box.left)}px`});
/** Below the opener when it fits, otherwise above it; always kept 12px inside the viewport. Re-run once the card's content loads. */
function position(){
 const el=layer.value;if(sheet||!el)return;
 const h=el.offsetHeight,w=el.offsetWidth||300,gap=12;
 let top=box.bottom+8;
 if(top+h>innerHeight-gap)top=box.top-8-h;
 top=Math.max(gap,Math.min(top,innerHeight-gap-h));
 place.value={top:`${top}px`,left:`${Math.max(gap,Math.min(box.left,document.documentElement.clientWidth-w-gap))}px`};
}
watch(card,()=>nextTick(position),{flush:'post'});
function close(){emit('close');if(props.anchor.isConnected)props.anchor.focus({preventScroll:true});}
const STOPS='a[href],button:not(:disabled)';
function onKey(e:KeyboardEvent){if(e.key==='Escape')close();else if(sheet)wrapTab(e,layer.value,STOPS);}
function onScroll(){if(!sheet)close();}
onMounted(()=>{
 document.addEventListener('keydown',onKey);addEventListener('scroll',onScroll,{passive:true});position();
 // The phone sheet is modal: focus starts on its link so Tab stays inside; the desktop popover focuses itself.
 void nextTick(()=>((sheet&&layer.value?.querySelector<HTMLElement>(STOPS))||layer.value)?.focus({preventScroll:true}));
});
onBeforeUnmount(()=>{document.removeEventListener('keydown',onKey);removeEventListener('scroll',onScroll);});
</script>
<template>
 <Teleport to="body">
  <div class="name-card-catcher" :class="{'name-card-catcher--sheet':sheet}" @click="close" />
  <div ref="layer" class="name-card panel" :class="{'name-card--sheet':sheet}" :style="place" role="dialog" :aria-modal="sheet||undefined" :aria-label="t('nameCard.label',{name})" tabindex="-1">
   <CosmeticBanner v-if="look?.banner" :item="look.banner" class="name-card__banner" />
   <div v-else class="name-card__banner" />
   <div class="name-card__body">
    <CommunityAvatar :src="src" :name="name" :appearance="look" class="name-card__face" />
    <span v-if="tier" class="name-card__pass" data-pass-tier>{{ t('nameCard.pass.'+tier) }}</span>
    <strong class="name-card__name"><CommunityName :name="name" :appearance="look" /></strong>
    <span class="subtle">@{{ handle }}</span>
    <CommunityBadgeList v-if="three.length" :badges="three.map(b=>b.key)" :items="three" class="name-card__badges" />
    <p v-if="share" class="name-card__share subtle">{{ share }}</p>
    <RouterLink class="btn name-card__link" :to="lp(`/authors/${handle}`)" @click="emit('close')">{{ t('nameCard.profile') }}</RouterLink>
   </div>
  </div>
 </Teleport>
</template>
<style scoped>
.name-card-catcher{position:fixed;inset:0;z-index:39}
.name-card-catcher--sheet{z-index:100;background:var(--modal-scrim)}
.name-card{position:fixed;z-index:40;width:300px;max-height:80dvh;overflow:hidden auto;padding:0;border-radius:var(--r-md);box-shadow:0 0 0 1px var(--line),var(--shadow-md)}
.name-card:focus{outline:none}
.name-card--sheet{z-index:101;left:0;right:0;bottom:0;top:auto;width:auto;border-radius:24px 24px 0 0;padding-bottom:env(safe-area-inset-bottom)}
.name-card__banner{display:block;height:92px;background:var(--accent-tint)}
.name-card--sheet .name-card__banner{height:120px}
.name-card__body{position:relative;display:grid;justify-items:start;gap:var(--s-1);padding:0 var(--s-4) var(--s-4)}
.name-card__face{width:64px;height:64px;margin-top:-32px;font-size:24px;box-shadow:0 0 0 3px var(--surface)}
.name-card__pass{position:absolute;right:var(--s-3);top:var(--s-2);padding:2px 8px;border-radius:var(--r-pill);font-size:11px;font-weight:700;background:linear-gradient(180deg,#f8e2a0,#cf9d3e);color:#3b2506}
.name-card__name{margin-top:var(--s-1);font-size:18px;font-weight:700;max-width:100%}
.name-card__badges{margin-top:var(--s-1)}
.name-card__share{margin:0}
.name-card__link{margin-top:var(--s-2)}
@media(prefers-reduced-motion:no-preference){.name-card--sheet{animation:settle var(--dur-slow) var(--ease)}}
</style>
