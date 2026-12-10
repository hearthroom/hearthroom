<script setup lang="ts">
import {computed} from 'vue';
import OfficialBadge from './OfficialBadge.vue';
import CommunityIcon from './CommunityIcon.vue';
import {vPauseOffscreen} from '@/lib/pause-offscreen';
import {usePublicAppearance,animatedItem,type EffectiveAppearance} from '@/lib/community-appearance';
import {cosmetic} from '../../../shared/cosmetics';
import type {BadgeIcon} from '../../../shared/community-badges';
const props=defineProps<{handle?:string;name:string;appearance?:EffectiveAppearance|null;supporter?:boolean;official?:boolean}>();
const identity=usePublicAppearance(()=>props.appearance===undefined?props.handle:undefined);
const visual=computed(()=>props.appearance??identity.value?.appearance);
const style=computed(()=>visual.value?.nameStyle??'none');
const moves=computed(()=>animatedItem(style.value));
const badge=computed(()=>props.supporter??identity.value?.badges.includes('server_booster'));
/** Title plates are CSS: the plate colour follows the item's rarity, the icon is the matching event badge. */
const TAG_ICONS:Record<string,BadgeIcon>={tag_xmas_season:'xmas-1',tag_xmas_star:'xmas-3',tag_xmas_pick:'xmas-pick'};
const tag=computed(()=>{const item=cosmetic(visual.value?.tag);return item?.slot==='tag'?item:undefined;});
</script>
<template><span class="community-name"><span v-pause-offscreen="moves" :class="['community-name--'+style,{'community-name--anim':moves}]">{{ name }}</span><span v-if="tag" class="community-tag" :class="'community-tag--'+tag.rarity"><CommunityIcon :name="TAG_ICONS[tag.key]??'star'" />{{ $t('cosmetics.tag.'+tag.key) }}</span><span v-if="badge" class="community-name__supporter" :aria-label="$t('community.badges.server_booster')" :title="$t('community.badges.server_booster')" role="img"><CommunityIcon name="flame" /></span><OfficialBadge v-if="official === true" /></span></template>
<style scoped>
.community-name{display:inline-flex;align-items:center;gap:var(--s-1);max-width:100%;min-width:0;vertical-align:baseline}
.community-name>span:first-child{min-width:0;overflow-wrap:anywhere}
.community-name--ember{color:var(--accent-text);background:linear-gradient(110deg,var(--accent-text),var(--text));background-clip:text;-webkit-background-clip:text;-webkit-text-fill-color:transparent}
.community-name--aurora{color:var(--accent-text);background:linear-gradient(110deg,var(--text),var(--accent-text),var(--text));background-clip:text;-webkit-background-clip:text;-webkit-text-fill-color:transparent}
.community-name--glow{color:var(--text);text-shadow:0 0 .4em var(--accent)}
/* Christmas name styles: every stop keeps 4.5:1 on surface, surface-2 and the page colour of its mode */
.community-name--name_xmas_frost,.community-name--name_xmas_holly,.community-name--name_xmas_holly_a,.community-name--name_xmas_radiant_a{background-clip:text;-webkit-background-clip:text;-webkit-text-fill-color:transparent}
.community-name--name_xmas_frost{color:#3e4c63;background-image:linear-gradient(100deg,#3e4c63,#5a6880 50%,#3e4c63)}
.community-name--name_xmas_holly,.community-name--name_xmas_holly_a{color:#b3243a;background-image:linear-gradient(100deg,#b3243a,#8a5f0c 50%,#1d7044)}
.community-name--name_xmas_radiant_a{color:#8a5a00;background-image:linear-gradient(100deg,#8a5a00,#a3460f 25%,#6b4a00 50%,#a3460f 75%,#8a5a00)}
:root[data-mode="dark"] .community-name--name_xmas_frost{color:#f4f8ff;background-image:linear-gradient(100deg,#f4f8ff,#aebdd3 48%,#f4f8ff)}
:root[data-mode="dark"] .community-name--name_xmas_holly,:root[data-mode="dark"] .community-name--name_xmas_holly_a{color:#ff7a7a;background-image:linear-gradient(100deg,#ff7a7a,#f6c86a 50%,#6fd39a)}
:root[data-mode="dark"] .community-name--name_xmas_radiant_a{color:#e3b65c;background-image:linear-gradient(100deg,#e3b65c,#fff3c9 25%,#ffb36b 50%,#fff3c9 75%,#e3b65c)}
/* Animated names: the gradient flows along the text */
.community-name--anim{background-size:300% 100%;animation:community-name-flow 4s linear infinite}
@keyframes community-name-flow{to{background-position:300% 0}}
.community-tag{display:inline-flex;align-items:center;gap:3px;flex:none;height:19px;padding:0 7px 0 3px;border-radius:6px;font-size:11px;font-weight:700;line-height:1;white-space:nowrap;vertical-align:middle}
.community-tag svg{width:13px;height:13px}
.community-tag--common{background:#eef3fb;color:#41526b;box-shadow:inset 0 0 0 1px #cfdaea}
:root[data-mode="dark"] .community-tag--common{background:rgba(214,230,255,.12);color:#dce8ff;box-shadow:inset 0 0 0 1px rgba(200,220,255,.35)}
.community-tag--rare,.community-tag--epic,.community-tag--legendary{background:linear-gradient(180deg,#f8e2a0,#cf9d3e);color:#3b2506;box-shadow:inset 0 0 0 1px rgba(255,246,214,.7)}
.community-tag--unique{background:linear-gradient(120deg,#e9f6ff,#9fd2f5 45%,#f3fbff 70%,#bfe3fb);color:#173451;box-shadow:inset 0 0 0 1px #f0d48a}
.community-name__supporter{display:inline-flex;align-items:center;justify-content:center;flex:none;color:var(--accent-text)}
.community-name__supporter svg{width:1em;height:1em}
@media(prefers-reduced-motion:reduce){.community-name--anim{animation:none}}
@media(forced-colors:active){.community-name--ember,.community-name--aurora,.community-name--name_xmas_frost,.community-name--name_xmas_holly,.community-name--name_xmas_holly_a,.community-name--name_xmas_radiant_a{-webkit-text-fill-color:currentColor;background:none}.community-name--glow{text-shadow:none}}
</style>
