<script setup lang="ts">
import ModerationSettingsView from '@/components/ModerationSettings.vue';
import type { ModerationSettings } from '../../../shared/moderation-settings';
import CardReportCase from "@/components/CardReportCase.vue";
import { computed, onMounted, onBeforeUnmount, nextTick, ref, watch } from 'vue';
import { useRoute, RouterLink } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { useSession } from '@/lib/session';
import { useReviewer } from '@/lib/review';
import { ApiError, setCardFeatured } from '@/lib/api';
import { currentProvider } from '@/lib/provider';
import { confirmDialog, settleConfirm } from '@/lib/confirm';
import { moderationRequest, type ModerationCase, type ManagedCard, type CardHistory } from '@/lib/moderation';
import { dateTime } from '@/lib/format';
import LookupField, { type LookupValue } from '@/components/LookupField.vue';
import { fetchFandomLookup } from '@/lib/api';
import { pageTitle } from '@/lib/i18n';
import { useLocalePath } from '@/lib/use-locale';
import ReviewLengthExemptionControl from '@/components/ReviewLengthExemptionControl.vue';
import CoverMark from "@/components/CoverMark.vue";
import CoverEye from "@/components/CoverEye.vue";
import type { ReviewerCoverState } from "@/lib/api";
import RatingCorrection from '@/components/RatingCorrection.vue';
import { isRating } from '../../../shared/content-rating';
import { ratingName } from '@/lib/rating';
const {t,locale}=useI18n();const route=useRoute();const session=useSession();const reviewer=useReviewer();const {lp}=useLocalePath();
const featuredQuota=computed(()=>reviewer.featured?.admin&&reviewer.featuredProvider===currentProvider()?reviewer.featured:null);
const tab=computed(() => route.meta.managementTab === 'cards' ? 'cards' : route.meta.managementTab === 'history' ? 'history' : 'cases');const cases=ref<ModerationCase[]>([]);const cards=ref<ManagedCard[]>([]);
const reportGroup = computed(() => typeof route.query.report === "string" ? route.query.report : undefined);
const numericSearch = () => /^[1-9]\d{0,11}$/.test(q.value);
const selected=ref<ModerationCase|null>(null);const history=ref<CardHistory|null>(null);const q=ref(typeof route.query.q==='string'?route.query.q.slice(0,100):'');const offset=ref(0);const hasNext=ref(false);
const loading=ref(false);const busy=ref(false);const error=ref('');const done=ref('');const reason=ref('');
const action=ref('delist');const tagText=ref('');const fandomPick=ref<LookupValue>({label:''});const hours=ref(1);const board=ref('day');
const canFeature=computed(()=>!!session.me && reviewer.reviewer===true && !!reviewer.featured?.admin && reviewer.featuredProvider===currentProvider() && history.value?.card.provider===currentProvider());
const featureFull=computed(()=>!!reviewer.featured && reviewer.featured.featuredUsed>=reviewer.featured.featuredQuota);
const isManager=computed(()=>reviewer.role==='manager'||reviewer.role==='owner');
const exemptionNumber=ref(''),exemptionTarget=ref(''),exemptionAttempt=ref(0);
function findExemption(){exemptionTarget.value=exemptionNumber.value.trim();exemptionAttempt.value++;}
watch(()=>[session.me?.accountNumId,reviewer.canManageLengthExemptions,tab.value],()=>{exemptionTarget.value='';exemptionNumber.value='';});
// 重新審核：已發布、還沒在重審的卡才有；它不是處置案件，送到審核清單（伺服器另一支端點）
const reopenState=computed(()=>history.value?.card.reopen);
const canReopen=computed(()=>reopenState.value?.state==='available');
const canCorrectRating=computed(()=>history.value?.card.canCorrectRating??false);
const reopenChip=computed(()=>reopenState.value?.state==='available'?'available':reopenState.value?.state==='in_progress'?'in_progress':'blocked');
const actions=computed(()=>history.value?[history.value.card.boardHidden?'restore_listing':'delist',history.value.card.publicBlocked?'restore_public':'suspend',...(canReopen.value?['reopen']:[]),...((history.value.card.coverUrl || history.value.card.coverReviewSensitive)?['cover_mark']:[]),...(canCorrectRating.value?['rating']:[])]:[]);
const operation=ref(crypto.randomUUID());
const actionProposal=computed(()=>action.value==='reopen'&&reopenState.value?.frozenOnly?'moderation.proposal.reopenFrozen':`moderation.proposal.${action.value}`);
const identity=()=>`${currentProvider()}:${session.me?.accountNumId??''}`;
let generation=0, selectionGeneration=0, alive=true;
let ownConfirmation=false;
function clearSelection(){selectionGeneration++;selected.value=null;history.value=null;evidence.value=null;settings.value=null;settingsState.value='idle';reason.value='';}
function invalidate(){generation++;clearSelection();cases.value=[];cards.value=[];error.value='';done.value='';busy.value=false;loading.value=false;if(ownConfirmation)settleConfirm(false);}
watch(()=>[session.me?.accountNumId,reviewer.reviewer,reviewer.role],()=>{invalidate();if(session.me&&reviewer.reviewer!==false)void load();},{flush:'sync'});
onBeforeUnmount(()=>{alive=false;invalidate();});
async function token(){const value=await session.accessToken();if(!value)throw new Error(t('auth.expired'));return value;}
async function load(){if(busy.value)return;const gen=++generation,who=identity(),requestTab=tab.value;clearSelection();loading.value=true;error.value='';try{
 const path=requestTab==='cards'?`/cards?q=${encodeURIComponent(q.value)}&lang=${locale.value}&offset=${offset.value}`:`/cases?history=${requestTab==='history'?1:0}&offset=${offset.value}`;
 const access=await token();if(!alive||gen!==generation||who!==identity())return;
 const data=await moderationRequest<{items:ModerationCase[]|ManagedCard[];hasNext:boolean}>(path,access);
 if(!alive||gen!==generation||who!==identity())return;
 if(requestTab==='cards')cards.value=data.items as ManagedCard[];else cases.value=data.items as ModerationCase[];hasNext.value=data.hasNext;
 if(requestTab==='cards' && numericSearch() && offset.value === 0) await selectCard({ id: q.value }, !reportGroup.value);
 }catch(e){if(gen===generation&&who===identity())error.value=e instanceof Error?e.message:t('state.loadFailed');}finally{if(gen===generation)loading.value=false;}}
watch(() => route.query.q, next => { if (tab.value === 'cards' && typeof next === 'string') { q.value = next.slice(0, 100); offset.value = 0; void load(); } });
watch(tab,()=>{invalidate();offset.value=0;document.title=pageTitle(t('moderation.title'));void load();},{flush:'sync'});
function selectCase(item:ModerationCase){if(busy.value)return;clearSelection();selected.value=item;done.value='';}
const evidence=ref<{cardNumber:number;version:string;names:Record<string,string>;summaries:Record<string,string>;tags:string[];welcome:string;searchText:string;avatarUrl:string|null;rating?:string|null}|null>(null);
const settings=ref<ModerationSettings|null>(null);
const settingsState=ref<'idle'|'loading'|'missing'|'failed'>('idle');
const canReadSettings=computed(()=>{
 const item=selected.value;
 return item?.action==='suspend' && ((item.status==='pending' && item.canVote) || (item.status==='disputed' && item.canResolve));
});
async function readSettings(){
 if(!selected.value||!canReadSettings.value||busy.value||settings.value||['loading','missing'].includes(settingsState.value))return;
 const gen=selectionGeneration,who=identity(),{id,version}=selected.value;
 const valid=()=>alive&&gen===selectionGeneration&&who===identity()&&canReadSettings.value;
 settingsState.value='loading';error.value='';
 try{
  const access=await token();if(!valid())return;
  const data=await moderationRequest<ModerationSettings>(`/cases/${id}/settings`,access);
  if(!valid())return;
  if(data.version!==version){settingsState.value='missing';return;}
  settings.value=data;settingsState.value='idle';
 }catch(e){
  if(!valid())return;
  if(e instanceof ApiError && e.status===404)settingsState.value='missing';
  else if(e instanceof ApiError && (e.status===401||e.status===403)){error.value=e.message;settingsState.value='idle';}
  else settingsState.value='failed';
 }
}
async function readEvidence(){if(!selected.value||busy.value)return;const gen=selectionGeneration,who=identity(),id=selected.value.id;error.value='';try{
 const access=await token();if(gen!==selectionGeneration||who!==identity())return;
 const data=await moderationRequest<NonNullable<typeof evidence.value>>(`/cases/${id}/evidence`,access);
 if(alive&&gen===selectionGeneration&&who===identity())evidence.value=data;
 }catch(e){if(gen===selectionGeneration)error.value=e instanceof Error?e.message:t('state.loadFailed');}}
async function selectCard(item:Pick<ManagedCard, "id">, showError = true){if(busy.value)return;clearSelection();const gen=selectionGeneration,who=identity();done.value='';loading.value=true;try{
 const access=await token();if(gen!==selectionGeneration||who!==identity())return;
 const data=await moderationRequest<CardHistory>(`/cards/${item.id}?lang=${locale.value}`,access);
 if(!alive||gen!==selectionGeneration||who!==identity()||!data.card)return;
 history.value=data;tagText.value=data.card.tags.join(', ');fandomPick.value={label:data.card.fandom??'',...(data.card.fandomId?{id:data.card.fandomId}:{})};action.value=data.card.boardHidden?'restore_listing':'delist';operation.value=crypto.randomUUID();
 }catch(e){if(showError&&gen===selectionGeneration)error.value=e instanceof Error?e.message:t('state.loadFailed');}finally{if(gen===selectionGeneration)loading.value=false;}}
async function toggleFeatured(){
 if(busy.value||!canFeature.value||!history.value)return;
 const card=history.value.card, next=!card.featured;
 if(card.provider!==currentProvider())return;
 if(next&&featureFull.value)return;
 const gen=selectionGeneration,who=identity(),provider=currentProvider();busy.value=true;ownConfirmation=true;error.value='';done.value='';
 const valid=()=>alive&&gen===selectionGeneration&&who===identity();
 try{
  const label=t(next?'card.featureAction':'card.unfeatureAction');
  const ok=await confirmDialog({title:label,message:t(next?'card.featureConfirm':'moderation.unfeatureConfirm'),detail:card.name,confirmText:label,cancelText:t('moderation.cancel')});
  if(valid())ownConfirmation=false;
  if(!ok||!valid()||!canFeature.value)return;
  const access=await token();if(!valid()||!canFeature.value)return;
  await setCardFeatured(card.id,next,access,provider);
  if(!valid())return;
  const fresh=await moderationRequest<CardHistory>(`/cards/${card.id}?lang=${locale.value}`,access);
  if(!valid())return;
  history.value=fresh;cards.value=cards.value.map(item=>item.id===card.id?fresh.card:item);
  done.value=t('moderation.featureSaved');await reviewer.refresh();
 }catch(e){
  if(valid()){
   const code=e instanceof ApiError?e.code||e.message:'';
   error.value=t(code.includes('featured_quota_exceeded')?'card.featureQuotaFull':code.includes('not_community_admin')?'card.featureDenied':'moderation.featureFailed');
   if(e instanceof ApiError&&(e.status===403||code.includes('featured_quota_exceeded')))await reviewer.refresh();
  }
 }finally{if(valid()){ownConfirmation=false;busy.value=false;}}
}
// 介紹頁卡牆的人工排除（ui.md §12）：可逆，不另外確認
async function toggleLanding(){
 if(busy.value||!history.value)return;
 const card=history.value.card,next=!card.landingExcluded;
 const gen=selectionGeneration,who=identity();busy.value=true;error.value='';done.value='';
 const valid=()=>alive&&gen===selectionGeneration&&who===identity();
 try{
  const access=await token();if(!valid())return;
  await moderationRequest(`/cards/${card.id}/landing`,access,{excluded:next});
  if(!valid())return;
  const fresh=await moderationRequest<CardHistory>(`/cards/${card.id}?lang=${locale.value}`,access);
  if(!valid())return;
  history.value=fresh;cards.value=cards.value.map(item=>item.id===card.id?{...item,landingExcluded:fresh.card.landingExcluded}:item);
  done.value=t(next?'moderation.landingExcludedDone':'moderation.landingIncludedDone');
 }catch{if(valid())error.value=t('moderation.landingFailed');}
 finally{if(valid())busy.value=false;}
}
async function perform(path:string,body:unknown,label:string,effect:string,options:{expectConfirmedDelist?:boolean;keepCard?:boolean}={}){
 if(busy.value||!reason.value.trim())return;
 const origin=document.activeElement as HTMLElement|null;const who=identity(),gen=selectionGeneration;busy.value=true;ownConfirmation=true;
 try{
 const ok=await confirmDialog({title:label,message:effect,detail:selected.value?.title??history.value?.card.name,confirmText:label,cancelText:t('moderation.cancel'),danger:true});if(alive&&who===identity()&&gen===selectionGeneration)ownConfirmation=false;
 if(!ok||!alive||who!==identity()||gen!==selectionGeneration)return;
 const access=await token();if(!alive||who!==identity()||gen!==selectionGeneration)return;
 error.value='';done.value='';const result=await moderationRequest<ModerationCase|undefined>(path,access,body);
 if(!alive||who!==identity()||gen!==selectionGeneration)return;
 if(options.expectConfirmedDelist&&result?.status!=='confirmed')throw new Error(t('moderation.error.delistRefresh'));
 done.value=t('moderation.saved');operation.value=crypto.randomUUID();
 if(options.keepCard&&history.value){
  const fresh=await moderationRequest<CardHistory>(`/cards/${history.value.card.id}?lang=${locale.value}`,access);
  if(!alive||who!==identity()||gen!==selectionGeneration)return;
  ratingUpdated(fresh);action.value=actions.value[0]??'delist';reason.value='';
  await nextTick();document.getElementById('case-action')?.focus();
 }else{clearSelection();busy.value=false;await load();}
 await reviewer.refresh();
 }catch(e){if(who===identity()&&gen===selectionGeneration)error.value=e instanceof Error?e.message:t('moderation.error.retry');}finally{if(alive&&who===identity()&&gen===selectionGeneration){ownConfirmation=false;busy.value=false;await nextTick();if(alive&&gen===selectionGeneration)origin?.focus();}}}
function vote(vote:'confirm'|'oppose'){if(!selected.value)return;return perform(`/cases/${selected.value.id}/vote`,{vote,reason:reason.value.trim()},t(`moderation.${vote}`),t(vote==='confirm'?`moderation.effect.${selected.value.action}`:'moderation.oppositionEffect'));}
function resolve(decision:'confirm'|'dismiss'){if(!selected.value)return;return perform(`/cases/${selected.value.id}/resolve`,{decision,reason:reason.value.trim()},t(`moderation.${decision}`),t(decision==='confirm'?`moderation.effect.${selected.value.action}`:'moderation.dismissEffect'));}
function propose(){
 if(!history.value)return;
 if(action.value==='reopen'&&canReopen.value)return perform(`/cards/${history.value.card.id}/reopen`,{reason:reason.value.trim()},
  t('moderation.action.reopen'),t(reopenState.value?.frozenOnly?'moderation.proposal.reopenFrozen':'moderation.effect.reopen'),{keepCard:true});
 const delist=action.value==='delist';
 return perform('/cases',{
  cardId:history.value.card.id,action:action.value,reason:reason.value.trim(),operationId:operation.value,
  ...(delist?{confirmImmediateDelist:true}:{}),
 },t(`moderation.action.${action.value}`),t(`moderation.proposal.${action.value}`),{expectConfirmedDelist:delist});
}
function adjust(kind:'tags'|'compensation'|'fandom'){if(!history.value)return;const body=kind==='tags'?{tags:tagText.value.split(/[,，\n]/).map(s=>s.trim()).filter(Boolean)}:kind==='fandom'?{fandom:fandomPick.value.label.trim(),...(fandomPick.value.id?{fandomId:fandomPick.value.id}:{})}:{board:board.value,hours:hours.value};return perform(`/cards/${history.value.card.id}/${kind}`,{reason:reason.value.trim(),operationId:operation.value,...body},t(`moderation.${kind}`),kind==='compensation'?`${t('moderation.compensationEffect')} ${t(`moderation.board.${board.value}`)} · ${t('moderation.hours')}: ${hours.value}`:t(`moderation.${kind}Effect`));}
function page(delta:number){if(busy.value)return;offset.value=Math.max(0,offset.value+delta*30);selected.value=null;history.value=null;void load();}
// 只鎖定分級下限（rating_floor）沒有自己的動作名，用完成卡的標題「分級下限已鎖定」
function reviewHistoryStatus(item: CardHistory['reviews'][number]) {
 if (item.reopenWithdrawn) return t('moderation.status.reopenWithdrawn');
 if (item.flip?.pendingId) return t('review.history.flipPending');
 if (item.flip?.approvedId) return t('review.history.flippedToApproved');
 return t(`moderation.status.${item.status}`);
}
function eventTitle(item:CardHistory['events'][number]){
 if(item.action==='review_manual_handover'||item.action==='review_manual_return')return t(`reviewV2.timeline.event.${item.action}`);
 return t(item.action==='cover_mark'?'coverSensitive.mark':item.action==='rating_floor'?'moderation.ratingCorrection.lockDoneTitle':`moderation.${item.action}`);
}
function eventValue(item:CardHistory['events'][number]){
 // 更正分級的歷程存的是級別代號本身（不是 JSON）；只鎖下限時 before 是原本的下限，空字串＝沒有下限
 const name=(r:string)=>isRating(r)?ratingName(r,String(locale.value)):(r||'—');
 if(item.action==='cover_mark')return t(item.afterValue==='1'?'coverSensitive.marked':'coverSensitive.cleared');
 if(item.action==='landing')return t(item.afterValue==='hidden'?'moderation.landingChip':'moderation.landingEventShown');
 if(item.action==='rating')return `${name(item.beforeValue)} → ${name(item.afterValue)}`;
 if(item.action==='rating_floor')return t('moderation.ratingCorrection.floorChange',{from:item.beforeValue?name(item.beforeValue):t('moderation.ratingCorrection.noFloor'),to:name(item.afterValue)});
 try{const after=JSON.parse(item.afterValue);if(item.action==='fandom')return `${item.beforeValue||'—'} → ${after.fandom||'—'}`;if(item.action==='tags')return `${JSON.parse(item.beforeValue).join(', ')} → ${after.join(', ')}`;return `${t(`moderation.board.${after.board}`)} · ${t('moderation.hours')}: ${after.milliseconds/3600000}`;}catch{return '';}}
// 更正分級完成：換上新的卡片詳情（分級與歷程），清單裡同一張也跟著換，選取不清掉
const coverState = computed(() => ({
 coverAuthorSensitive: !!history.value?.card.coverAuthorSensitive,
 coverReviewSensitive: !!history.value?.card.coverReviewSensitive,
 coverSensitive: !!history.value?.card.coverSensitive,
 coverChanged: !!history.value?.card.coverChanged,
}));
async function setCover(body:{sensitive:boolean;reason:string;operationId:string}){
 const card=history.value?.card;
 if(!card)throw new Error(t('state.loadFailed'));
 const access=await token();
 const state=await moderationRequest<ReviewerCoverState>(`/cards/${card.id}/cover`,access,body);
 if(history.value?.card.id===card.id){
  Object.assign(history.value.card,state);
  void moderationRequest<CardHistory>(`/cards/${card.id}?lang=${locale.value}`,access).then(ratingUpdated).catch(()=>{});
 }
 return state;
}
function ratingUpdated(fresh:CardHistory){if(!history.value||history.value.card.id!==fresh.card.id)return;history.value=fresh;cards.value=cards.value.map(item=>item.id===fresh.card.id?{...item,...fresh.card}:item);}
async function ratingAgain(){action.value=actions.value[0]??'delist';await nextTick();document.getElementById('case-action')?.focus();}
onMounted(()=>{document.title=pageTitle(t('moderation.title'));void reviewer.refresh();void load();});
</script>
<template>
 <section class="moderation" :aria-label="t(`moderation.tab.${tab}`)">
  <p v-if="error" class="notice notice--error" role="alert">{{error}} <button class="btn btn--sm" :disabled="busy" @click="load">{{t('review.refresh')}}</button></p>
  <p v-if="done" class="notice" role="status">{{done}}</p>
  <details v-if="tab==='cards'&&session.me&&reviewer.canManageLengthExemptions" class="panel exemption-search" data-length-exemption-search>
   <summary>{{t('lengthExemption.label')}}</summary>
   <p class="subtle">{{t('lengthExemption.searchHint')}}</p>
   <form class="work-search" @submit.prevent="findExemption"><label class="field"><span>{{t('moderation.cardNumber')}}</span><input v-model="exemptionNumber" class="input" inputmode="numeric" autocomplete="off" maxlength="15" required data-exemption-number /></label><button class="btn" data-exemption-find>{{t('moderation.find')}}</button></form>
   <ReviewLengthExemptionControl v-if="exemptionTarget" :key="exemptionAttempt" :card-number="exemptionTarget" />
  </details>
  <form v-if="tab==='cards'" class="work-search" @submit.prevent="offset=0;load()"><input v-model="q" class="input" type="search" :placeholder="t('moderation.search')" :aria-label="t('moderation.search')"/><button class="btn btn--primary" :disabled="loading||busy">{{t('moderation.find')}}</button><span v-if="featuredQuota" data-featured-entry class="subtle work-search__quota">{{t('card.featureQuota',{used:featuredQuota.featuredUsed,quota:featuredQuota.featuredQuota})}}</span></form>
  <div class="work-grid">
   <section class="work-list" :aria-busy="loading">
    <template v-if="loading"><div v-for="n in 3" :key="n" class="ghost work-ghost"/></template>
    <template v-else-if="tab==='cards'"><button v-for="card in cards" :key="card.id" class="work-item panel" :disabled="busy" @click="selectCard(card)"><strong>{{card.name}}</strong><span v-if="card.featured" class="chip">{{t('card.featured')}}</span><span v-if="card.landingExcluded" class="chip" data-landing-chip>{{t('moderation.landingChip')}}</span><span class="subtle">{{t(card.publicBlocked?'moderation.blocked':card.boardHidden?'moderation.unlisted':'moderation.listed')}}</span></button></template>
    <template v-else><button v-for="item in cases" :key="item.id" :data-case="item.id" :disabled="busy" class="work-item panel" :class="{'work-item--urgent':item.action==='suspend'&&item.status==='pending'}" @click="selectCase(item)"><span class="work-line"><strong>{{item.title}}</strong><span class="chip">{{t(`moderation.status.${item.status}`)}}</span></span><span>{{t(`moderation.action.${item.action}`)}}</span><span class="subtle">{{dateTime(item.createdAt)}}</span></button></template>
    <div v-if="!loading&&!(tab==='cards'?cards.length:cases.length)" class="panel work-empty"><p>{{t(tab==='cards'?'moderation.noCards':'moderation.noCases')}}</p><button class="btn btn--sm" @click="q='';offset=0;load()">{{t('review.refresh')}}</button></div>
    <div class="work-pager"><button class="btn btn--sm" :disabled="offset===0||loading||busy" @click="page(-1)">{{t('moderation.previous')}}</button><button class="btn btn--sm" :disabled="!hasNext||loading||busy" @click="page(1)">{{t('moderation.next')}}</button></div>
   </section>
   <section class="panel work-detail">
    <template v-if="selected">
     <h2>{{selected.title}}</h2><p class="subtle">{{t('moderation.cardNumber')}} {{selected.cardNumber}} · {{t('moderation.version')}} {{selected.version}}</p>
     <div class="work-reads">
      <button class="btn btn--sm" :disabled="busy" @click="readEvidence">{{t('moderation.evidence')}}</button>
      <button v-if="canReadSettings" data-read-settings class="btn btn--sm" :disabled="busy||settingsState==='loading'" @click="readSettings">{{t('moderation.settings')}}</button>
     </div>
     <div v-if="evidence" class="work-evidence"><p class="notice">{{t('moderation.evidenceHint')}}</p><img v-if="evidence.avatarUrl" class="work-art" :src="evidence.avatarUrl" alt=""/><dl><template v-for="(value,key) in evidence.names" :key="`n-${key}`"><dt>{{key}}</dt><dd>{{value}}</dd></template></dl><p v-for="(value,key) in evidence.summaries" :key="key" class="work-reason">{{value}}</p><p>{{evidence.tags.join(', ')}}</p><pre class="work-reason">{{evidence.welcome||evidence.searchText}}</pre></div>
     <div v-if="canReadSettings && (settings || settingsState!=='idle')" class="work-settings" :aria-busy="settingsState==='loading'">
      <template v-if="settingsState==='loading'"><div v-for="n in 3" :key="n" class="ghost work-ghost"/></template>
      <p v-else-if="settingsState==='missing'" class="notice" role="status">{{t('moderation.settingsMissing')}}</p>
      <div v-else-if="settingsState==='failed'" class="work-reads">
       <p class="notice notice--error" role="alert">{{t('moderation.settingsFail')}}</p>
       <button class="btn btn--sm" :disabled="busy" @click="readSettings">{{t('review.refresh')}}</button>
      </div>
      <ModerationSettingsView v-else-if="settings" :settings="settings"/>
     </div>
     <p class="notice">{{t(`moderation.effect.${selected.action}`)}}</p><p class="work-reason">{{selected.reason}}</p>
     <ol class="work-timeline"><li v-for="(v,i) in selected.votes" :key="i"><strong>{{t(`moderation.${v.vote}`)}}</strong> · {{dateTime(v.at)}}<p>{{v.reason}}</p></li></ol>
     <p v-if="selected.resolution" class="work-reason">{{selected.resolution.startsWith('moderation.resolution.')?t(selected.resolution):selected.resolution}}</p>
     <template v-if="selected.canVote||selected.canResolve"><label for="case-reason">{{t('moderation.reason')}}</label><textarea autocomplete="off" id="case-reason" v-model="reason" class="input" rows="4" maxlength="2000" :disabled="busy"/><div class="work-actions"><template v-if="selected.canVote"><button data-vote="oppose" class="btn" :disabled="busy||!reason.trim()" @click="vote('oppose')">{{t('moderation.oppose')}}</button><button data-vote="confirm" class="btn btn--danger" :disabled="busy||!reason.trim()" @click="vote('confirm')">{{t('moderation.confirm')}}</button></template><template v-else><button class="btn" :disabled="busy||!reason.trim()" @click="resolve('dismiss')">{{t('moderation.dismiss')}}</button><button class="btn btn--danger" :disabled="busy||!reason.trim()" @click="resolve('confirm')">{{t('moderation.confirm')}}</button></template></div></template>
     <p v-else class="subtle">{{t('moderation.waitPeer')}}</p>
    </template>
    <template v-else-if="history || (tab === 'cards' && reportGroup && numericSearch())">
     <h2 v-if="history">{{history.card.name}}</h2>
     <CardReportCase :card-id="history?.card.id ?? q" :group-id="reportGroup"
       :action-state="history" :loading-action="busy" v-slot="{ readOnly }">
     <template v-if="history">
     <p class="notice">{{t(history.card.publicBlocked?'moderation.blocked':history.card.boardHidden?'moderation.unlisted':'moderation.listed')}}</p>
     <div v-if="reopenState" class="work-reopen" data-reopen-state>
      <strong>{{t('moderation.action.reopen')}}</strong>
      <span class="chip">{{t(`moderation.reopen.state.${reopenChip}`)}}</span>
      <span class="subtle">{{t(`moderation.reopen.reason.${reopenState.state}`)}}</span>
      <RouterLink v-if="reopenState.pendingId" class="link" :to="lp('/review/'+reopenState.pendingId)">{{t('moderation.reopen.open')}}</RouterLink>
     </div>
     <RouterLink v-if="history.card.authorHandle" data-author-link class="btn btn--sm work-author" :to="lp('/review/members/'+history.card.authorHandle)">{{t('moderation.members.author')}} · @{{history.card.authorHandle}}</RouterLink>
     <template v-if="!readOnly">
     <section v-if="canFeature" class="work-featured" :aria-label="t('moderation.featuredManage')">
      <h3>{{t('moderation.featuredManage')}}</h3>
      <p class="subtle">{{t('moderation.featureIntro')}}</p>
      <p v-if="reviewer.featured" class="subtle">{{t('card.featureQuota',{used:reviewer.featured.featuredUsed,quota:reviewer.featured.featuredQuota})}}</p>
      <button data-feature-card class="btn" :disabled="busy||(!history.card.featured&&featureFull)" @click="toggleFeatured">{{t(history.card.featured?'card.unfeatureAction':'card.featureAction')}}</button>
      <p v-if="!history.card.featured&&featureFull" class="subtle">{{t('card.featureQuotaFull')}}</p>
     </section>
     <section class="work-intro-exclude" data-landing-exclude :aria-label="t('moderation.landing')">
      <h3>{{t('moderation.landing')}}</h3>
      <p class="subtle">{{t(history.card.landingExcluded?'moderation.landingHidden':history.card.landingEligible===false?'moderation.landingIneligible':'moderation.landingShown')}}</p>
      <button data-landing-toggle class="btn" :disabled="busy" @click="toggleLanding">{{t(history.card.landingExcluded?'moderation.landingInclude':'moderation.landingExclude')}}</button>
     </section>
     <label for="case-action">{{t('moderation.chooseAction')}}</label><select id="case-action" v-model="action" class="input" :disabled="busy"><option v-for="value in actions" :key="value" :value="value">{{t(value==='cover_mark'?(history.card.coverReviewSensitive?'coverSensitive.unmark':'coverSensitive.mark'):`moderation.action.${value}`)}}</option></select>
     <CoverMark v-if="action==='cover_mark'" :key="'cover-'+history.card.id" :state="coverState" :cover="history.card.coverUrl ?? null"
       :disabled="!reviewer.reviewer || (!!history.card.authorHandle && history.card.authorHandle===session.profile?.handle)" :submit="setCover" @busy="v=>busy=v" />
     <RatingCorrection v-else-if="action==='rating'&&canCorrectRating" :key="history.card.id" :card="history.card" :token="token" :disabled="busy" @busy="v=>busy=v" @updated="ratingUpdated" @again="ratingAgain" />
     <template v-else>
     <p class="subtle">{{t(actionProposal)}}</p><label for="card-reason">{{t('moderation.reason')}}</label><textarea autocomplete="off" id="card-reason" v-model="reason" class="input" rows="4" maxlength="2000" :disabled="busy"/>
     <button class="btn btn--danger work-submit" :disabled="busy||!reason.trim()" @click="propose">{{t(`moderation.action.${action}`)}}</button>
     </template>
     <details v-if="isManager" class="work-tools"><summary>{{t('moderation.tools')}}</summary><label for="card-tags">{{t('moderation.tagsLabel')}}</label><input id="card-tags" v-model="tagText" class="input" :disabled="busy"/><button class="btn" :disabled="busy||!reason.trim()" @click="adjust('tags')">{{t('moderation.tags')}}</button><label for="card-fandom">{{t('moderation.fandomLabel')}}</label><LookupField v-model="fandomPick" input-id="card-fandom" :lookup="(q)=>fetchFandomLookup(q)" :disabled="busy" :placeholder="t('editor.fandom.placeholder')" /><button class="btn" :disabled="busy||!reason.trim()" @click="adjust('fandom')">{{t('moderation.fandom')}}</button><p class="subtle">{{t('moderation.fandomEffect')}}</p><label for="comp-board">{{t('moderation.board')}}</label><select id="comp-board" v-model="board" class="input"><option v-for="value in ['day','week','month']" :key="value" :value="value">{{t(`moderation.board.${value}`)}}</option></select><label for="comp-hours">{{t('moderation.hours')}}</label><input id="comp-hours" v-model.number="hours" class="input" type="number" min="0.25" max="720" step="0.25"/><button class="btn" :disabled="busy||!reason.trim()||!hours" @click="adjust('compensation')">{{t('moderation.compensation')}}</button><p class="subtle">{{t('moderation.compensationEffect')}}</p></details>
     </template>
     <h3>{{t('moderation.tab.history')}}</h3><ol class="work-timeline"><li v-for="item in history.cases" :key="item.id"><strong>{{t(`moderation.action.${item.action}`)}}</strong> · {{t(`moderation.status.${item.status}`)}}<p>{{item.reason}}</p><time>{{dateTime(item.createdAt)}}</time></li><li v-for="item in history.reviews" :key="item.id" :data-history-review="item.id"><strong>{{t(item.reopen?'moderation.reReview':item.flipOf?'review.flipApprove.detailChip':'moderation.reviewQueue')}}</strong> · {{reviewHistoryStatus(item)}}<p>{{item.note}}</p><time>{{dateTime(item.submittedAt)}}</time>
      <!-- 駁回改判為通過（限管理員）：到審核詳情的結果卡填理由（ui-flip-approve.md） -->
      <RouterLink v-if="item.flip?.canStart" class="btn btn--sm" data-flip-entry :to="lp(`/review/${item.id}?flip=1`)">{{t('review.flipApprove.action')}}</RouterLink></li><li v-for="(item,i) in history.events" :key="i"><strong>{{eventTitle(item)}}</strong><p>{{item.reason}}</p><p class="subtle">{{eventValue(item)}}</p><p v-if="item.actor" class="subtle">{{item.actor}}</p><time>{{dateTime(item.at)}}</time></li></ol><p v-if="!history.cases.length&&!history.reviews.length&&!history.events.length" class="subtle">{{t('moderation.noHistory')}}</p>
     </template>
     </CardReportCase>
    </template>
    <div v-else class="work-empty"><h2>{{t('moderation.select')}}</h2><p class="subtle">{{t('moderation.selectHint')}}</p></div>
   </section>
  </div>
 </section>
</template>
<style scoped>
.work-featured{display:grid;gap:var(--s-3);padding-block:var(--s-3);border-bottom:1px solid var(--line);}.work-featured h3{margin-top:0;}.work-featured .btn{justify-self:start;}
.work-intro-exclude{display:grid;gap:var(--s-3);padding-block:var(--s-3);border-bottom:1px solid var(--line);}.work-intro-exclude h3{margin-top:0;}.work-intro-exclude p{margin:0;}.work-intro-exclude .btn{justify-self:start;}
.work-reopen{display:flex;align-items:center;gap:var(--s-2);flex-wrap:wrap;}.work-reopen .link{min-height:var(--h-sm);display:inline-flex;align-items:center;}
.work-actions,.work-search,.work-pager{display:flex;gap:var(--s-2);flex-wrap:wrap;align-items:center;}
.exemption-search{padding:var(--s-4);margin-bottom:var(--s-4);display:grid;gap:var(--s-3);}
.exemption-search .field{flex:1;min-width:0;margin:0;}
.exemption-search .work-search{align-items:end;}
.work-search{margin-bottom:var(--s-4);}.work-search .input{flex:1;min-width:180px;}.work-search__quota{flex-basis:100%;}.work-author{justify-self:start;}
.work-reads{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-2);}
.work-settings{min-width:0;overflow-wrap:anywhere;}
.work-settings .work-ghost{margin-block:var(--s-2);}
.work-grid{display:grid;grid-template-columns:minmax(240px,0.85fr) minmax(0,1.4fr);gap:var(--s-4);align-items:start;}
.work-list{display:grid;gap:var(--s-3);}.work-item{display:grid;gap:var(--s-2);padding:var(--s-4);width:100%;text-align:start;color:var(--text);font:inherit;cursor:pointer;border:1px solid var(--line);}
.work-item:hover,.work-item:focus-visible{border-color:var(--accent);background:var(--surface-2);}.work-item--urgent{border-inline-start:3px solid var(--danger);}
.work-line{display:flex;gap:var(--s-2);justify-content:space-between;align-items:start;flex-wrap:wrap;}.work-detail{padding:var(--s-5);display:grid;gap:var(--s-3);min-width:0;overflow-wrap:anywhere;}
.work-detail h2{font-size:22px;}.work-detail h3{font-size:17px;margin-top:var(--s-4);}.work-detail label{font-size:13px;font-weight:600;}.work-detail .input{width:100%;}.work-reason{white-space:pre-wrap;}.work-submit{justify-self:start;}
.work-timeline{padding-inline-start:var(--s-5);margin:0;display:grid;gap:var(--s-4);font-size:14px;}.work-timeline p{white-space:pre-wrap;margin:var(--s-1) 0;}.work-timeline time{color:var(--text-3);font-size:12px;}
.work-art{max-width:160px;border-radius:var(--r-md);}.work-evidence{min-width:0;}.work-evidence pre{overflow-wrap:anywhere;font:inherit;}.work-evidence dd{margin:0 0 var(--s-2);}.work-item:disabled{cursor:default;opacity:.6;}.work-empty{padding:var(--s-5);display:grid;gap:var(--s-3);}.work-ghost{height:110px;border-radius:var(--r-md);}.work-tools{border-top:1px solid var(--line);padding-top:var(--s-4);}.work-tools summary{cursor:pointer;font-weight:600;margin-bottom:var(--s-3);}.work-tools[open]>:not(summary){margin-bottom:var(--s-3);}.work-tools label{display:block;}
@media(max-width:760px){.moderation .btn,.moderation input,.moderation select{min-height:44px;}.work-tools summary{min-height:44px;display:flex;align-items:center;}.work-grid{grid-template-columns:minmax(0,1fr);}.work-detail{padding:var(--s-4);}.work-actions .btn{flex:1;}.work-list{max-height:45vh;overflow:auto;padding:2px;}}
</style>
