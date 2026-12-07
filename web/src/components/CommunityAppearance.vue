<script setup lang="ts">
/** 社群設定裡的外觀一節：換頭像框、名字樣式與頭像來源都在外觀頁（/style），這裡只說明並連過去。 */
import {RouterLink} from 'vue-router';
import {useLocalePath} from '@/lib/use-locale';
import type {AppearanceView} from '@/lib/community-appearance';
import CommunityIcon from './CommunityIcon.vue';
defineProps<{appearance:AppearanceView}>();
const {lp}=useLocalePath();
</script>
<template>
 <section class="appearance" aria-labelledby="appearance-heading">
  <div class="appearance-heading"><div><h3 id="appearance-heading"><CommunityIcon name="flame" />{{ $t('communityAppearance.title') }}</h3><p class="muted">{{ $t(appearance.supporter.active?'communityAppearance.active':'communityAppearance.hint') }}</p></div><RouterLink :to="lp('/style')" class="btn" data-action="edit-appearance">{{ $t('style.edit') }}</RouterLink></div>
  <p v-if="appearance.supporter.stale" role="status" class="notice">{{ $t('communityAppearance.stale') }}</p>
 </section>
</template>
<style scoped>
.appearance{border-top:1px solid var(--line);padding-top:var(--s-5);margin-top:var(--s-5)}
.appearance-heading{display:flex;align-items:center;justify-content:space-between;gap:var(--s-4);flex-wrap:wrap}
.appearance h3{display:flex;align-items:center;gap:var(--s-2);margin:0;font-size:1.125rem}.appearance p{margin:var(--s-2) 0;line-height:1.6}.appearance .btn{min-height:44px}
</style>
