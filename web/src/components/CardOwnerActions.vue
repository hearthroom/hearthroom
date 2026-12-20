<script setup lang="ts">
import { stageAvailable } from "@stage-site";
import { computed, nextTick, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { ApiError, fetchDraftState, type DraftState, fetchRatingDraft, registerCard, saveRatingDraft } from '@/lib/api';
import { accountToken } from '@/lib/connections';
import { confirmDialog,confirmPublication } from '@/lib/confirm';
import { askEvent, eventSubmission } from '@/lib/card-events';
import { askRating } from '@/lib/rating';
import { DEFAULT_PROVIDER, currentProvider, type ProviderId } from '@/lib/provider';
import { platformPath } from '@/lib/distribution';
import { useSession } from '@/lib/session';
import { useLocalePath } from '@/lib/use-locale';
import {useWorkVisibilityCapability} from '@/lib/work-visibility-capability';
import {legacyAuthorStateKey} from '@/lib/legacy-author-state';
import AuthorVisibility from './AuthorVisibility.vue';
import QuotaDeviceHelp from './QuotaDeviceHelp.vue';
import {fetchWorkVisibility,type WorkVisibility} from '@/lib/work-visibility';
import type { CommunityCard } from '@/lib/types';
const props = defineProps<{card: CommunityCard}>();
const emit = defineEmits<{submitted: []}>();
const session = useSession();
const { t } = useI18n();
const { lp } = useLocalePath();
const provider = computed(() => props.card.provider as ProviderId);
const sourceId = computed(() => props.card.sourceRoleId ?? props.card.roleId);
const owner = computed(() => !!provider.value && (
  session.profile?.identities.some(i => i.provider === provider.value && i.externalId === props.card.author.accountNumId)
  || (currentProvider() === provider.value && session.me?.accountNumId === props.card.author.accountNumId)
));
const busy = ref(false);
const error = ref('');
const quotaDeviceBlocked = ref(false);
const visibility=ref<WorkVisibility|null>(null);
const visibilityEnabled=useWorkVisibilityCapability();
const visibilityControl=ref<InstanceType<typeof AuthorVisibility>|null>(null);
const ownerToken=()=>accountToken(provider.value,props.card.author.accountNumId);
const legacyDraft=ref<DraftState|null>(null);
let statusGeneration=0;
watch([owner,visibilityEnabled,sourceId],async([isOwner,enabled])=>{
 const g=++statusGeneration;legacyDraft.value=null;if(!isOwner||enabled)return;
 try{const token=await ownerToken();if(!token)return;const state=await fetchDraftState(sourceId.value,token,provider.value);if(g===statusGeneration)legacyDraft.value=state;}catch{/* Legacy status is read-only and cannot authorize actions. */}
},{immediate:true});
const legacyState=computed(()=>legacyAuthorStateKey(legacyDraft.value,props.card.status));
// 已發布的卡：草稿改了、新版不在審時，可以直接送審更新（跟「我的卡片」的編輯器同一個送審）
const canSubmitUpdate = computed(() => !!visibility.value?.actions.includes('submit_update') && !visibilityControl.value?.contentLocked);
async function submit(expected=visibility.value) {
  if (busy.value || !owner.value || !expected || !expected.actions.some(a=>a==='submit_review'||a==='submit_update')) return;
  const source=sourceId.value,p=provider.value,actor=session.me?.accountNumId;
  const valid=()=>sourceId.value===source&&provider.value===p&&session.me?.accountNumId===actor;
  // 每次送審都附分級問卷：先帶出作者存過的評測讓他確認，沒有就從頭填
  let token: string | null = null;
  try { token = await accountToken(p, props.card.author.accountNumId); } catch { token = null; }
  if(!valid())return;
  if (!token) { quotaDeviceBlocked.value = false; error.value = t('auth.expired'); return; }
  const saved = await fetchRatingDraft(source, token, p).catch(() => null);
  const answers = await askRating(saved?.answers ?? null, saved?.ratingFloor ?? null, saved?.ratingLock ?? null);
  if (!answers||!valid()) return;
  // 公開過的卡不能參賽，不問；不必問時這一步沒有畫面也沒有請求
  const choice=expected.everPublic?{eventId:null}:await askEvent(source,{provider:p,access:expected.access,waiting:on=>{busy.value=on;}});if(!choice||!valid())return;
  const entry=eventSubmission(choice,source,expected);
  const options={
    title: t('mine.consent.title'),
    message: t(p === DEFAULT_PROVIDER ? 'workspace.reviewConsent' : 'mine.consent.message'),
    confirmText: t('mine.consent.confirm'),
    ...entry.confirm,
  };
  let missingPresetTag=false,missingCover=false;
  const send=async(value?:{update:import('../../../shared/card-update').UpdateIntent})=>{
    if(!valid())return;busy.value=true;error.value='';quotaDeviceBlocked.value=false;
    try{
      void saveRatingDraft(source,answers,token!,p).catch(()=>{});
      if(expected.everPublic)await registerCard(source,token!,answers,[],p,undefined,undefined,expected,value?.update);
      else await entry.send(token!,bound=>registerCard(source,token!,answers,[],p,undefined,undefined,bound??expected));
    }catch(e){
      if(valid()&&e instanceof ApiError&&e.code==='cover_required'){missingCover=true;return;}
      if(valid()&&e instanceof ApiError&&e.code==='preset_tag_required'){missingPresetTag=true;return;}
      if(valid()&&e instanceof ApiError&&e.code==='review_length_insufficient')error.value=e.message;
      throw e;
    }finally{if(valid())busy.value=false;}
  };
  try {
    if(expected.everPublic){
      const ok=await confirmPublication({...options,confirmText:t('cardUpdate.update.submit'),cancelText:t('cardUpdate.update.back'),valid,
        publication:{key:`${p}:${actor}:${source}:${expected.approvalRevision}`,nextMajorUpdateAt:expected.nextMajorUpdateAt,updateCooldownExempt:expected.updateCooldownExempt,
          reloadEligibility:async()=>{const state=await fetchWorkVisibility(source,token!,p);if(!valid()||typeof state.workVisibility?.nextMajorUpdateAt!=='number')throw new Error(t('state.actionFailed'));return {nextMajorUpdateAt:state.workVisibility.nextMajorUpdateAt,updateCooldownExempt:state.workVisibility.updateCooldownExempt};}},onConfirm:send});
      if(missingCover){if(valid()){await nextTick();await visibilityControl.value?.showCoverMissing();}return;}
      if(missingPresetTag){if(valid()){await nextTick();await visibilityControl.value?.showPresetTagMissing();}return;}
      if(!ok||!valid())return;
    }else{
      const ok=await confirmDialog({...options,cancelText:t('cardUpdate.update.back'),valid,onConfirm:send});
      if(entry.unfinished&&valid()){error.value=entry.message(error.value);await visibilityControl.value?.reload();}
      if(missingCover){if(valid()){await nextTick();await visibilityControl.value?.showCoverMissing();}return;}
      if(missingPresetTag){if(valid()){await nextTick();await visibilityControl.value?.showPresetTagMissing();}return;}
      if(!ok||!valid())return;
    }
    if(!valid())return;await visibilityControl.value?.reload();if(valid())emit('submitted');
  } catch (err) {
    if (valid()) {
      const deviceBlocked = err instanceof ApiError && err.code === 'weekly_quota_exceeded' && err.reason === 'device_shared';
      quotaDeviceBlocked.value = deviceBlocked;
      error.value = deviceBlocked
        ? t('mine.quota.exceededDevice')
        : err instanceof ApiError && err.code === 'weekly_quota_exceeded'
          ? t('mine.quota.exceeded')
          : err instanceof Error ? err.message : t('state.actionFailed');
    }
  }
}
</script>
<template>
  <div v-if="owner" class="card-owner-actions">
    <p v-if="!visibilityEnabled&&legacyState" class="notice" role="status">{{ t(legacyState) }}</p>
    <AuthorVisibility v-if="visibilityEnabled" ref="visibilityControl" :id="sourceId" :card-id="String(card.num??card.id)" :provider="provider" :actor="String(card.author.accountNumId)" :name="card.name" :token="ownerToken" :disabled="busy" @changed="visibility=$event" @submit="submit" />
    <RouterLink v-if="stageAvailable" class="btn" :to="platformPath(lp(`/cards/${card.num ?? card.id}/edit`), provider)">{{ t('mine.action.edit') }}</RouterLink>
    <!-- 作者試玩自己的草稿（mode=source）；公開的「遊玩」仍開過審那一版，作者也看得到玩家看到的樣子 -->
    <a v-if="stageAvailable" class="btn" :href="platformPath(lp(`/play/${card.num ?? card.id}?mode=source`), provider)">{{ t('card.owner.playDraft') }}</a>
    <button v-if="visibilityEnabled&&canSubmitUpdate" class="btn btn--primary" :disabled="busy" @click="submit()">{{ t('card.owner.submitUpdate') }}</button>
    <div v-if="error" class="notice notice--error card-owner-actions__error" role="alert">
      <span>{{ error }}</span>
      <QuotaDeviceHelp v-if="quotaDeviceBlocked" />
    </div>
  </div>
</template>
<style scoped>
.card-owner-actions { display:flex; flex-wrap:wrap; gap:var(--s-2); grid-column:1 / -1; }
.card-owner-actions .btn { min-height:44px; flex:1; }
.card-owner-actions p, .card-owner-actions__error, .card-owner-actions :deep(.author-visibility) { flex-basis:100%; }
.card-owner-actions__error { display:grid; justify-items:start; gap:2px; }
</style>
