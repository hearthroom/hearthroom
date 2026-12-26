<script setup lang="ts">
import ModerationCaseView from "@/components/ModerationCaseView.vue";
import ModerationName from "@/components/ModerationName.vue";
import ModerationDeleted from "@/components/ModerationDeleted.vue";
import { useModerationMode, useReopenGuidance, reviewerName, type Proposal } from "@/lib/moderation-v2";
import { communityRequest } from "@/lib/community";
import ModerationSettingsView from '@/components/ModerationSettings.vue';
import type { ModerationSettings } from '../../../shared/moderation-settings';
import ModerationDialog from "@/components/ModerationDialog.vue";
import ModerationSearch from "@/components/ModerationSearch.vue";
import ModerationTile from "@/components/ModerationTile.vue";
import ModerationDraftHint from "@/components/ModerationDraftHint.vue";
import { draftStore, type Draft } from "@/lib/moderation-drafts";
import { TAG_CATALOG } from "../../../shared/tag-catalog";
import CardReportCase from "@/components/CardReportCase.vue";
import { computed, onMounted, onBeforeUnmount, nextTick, reactive, ref, watch } from 'vue';
import { useRoute, useRouter, RouterLink } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { useSession } from '@/lib/session';
import { useReviewer } from '@/lib/review';
import { ApiError, setCardFeatured } from '@/lib/api';
import { reportQueueQuery } from '@/lib/card-reports';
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

import type { ReviewerCoverState } from "@/lib/api";
import RatingCorrection from '@/components/RatingCorrection.vue';
import { isRating } from '../../../shared/content-rating';
import { ratingName } from '@/lib/rating';
const {t,locale}=useI18n();const route=useRoute();const router=useRouter();const session=useSession();const reviewer=useReviewer();const {lp}=useLocalePath();
const { mode,v2,check }=useModerationMode();
const proposals=ref<Proposal[]>([]);
const proposal=ref<Proposal>();
const cursors=ref<string[]>([]);
const nextCursor=ref<string>();
const deleted=ref(false);
function changed(fresh:Proposal) {
  if (proposal.value?.id===fresh.id) proposal.value=fresh;
  proposals.value=proposals.value.map(row=>row.id===fresh.id?fresh:row);
}
function openProposal(item:Proposal,origin:HTMLElement|null=null){
  opener=origin;clearSelection();proposal.value=item;
}
const featuredQuota=computed(()=>reviewer.featured?.admin&&reviewer.featuredProvider===currentProvider()?reviewer.featured:null);
const tab=computed(() => route.meta.managementTab === 'cards' ? 'cards' : route.meta.managementTab === 'history' ? 'history' : 'cases');const cases=ref<ModerationCase[]>([]);const cards=ref<ManagedCard[]>([]);
const reportGroup = computed(() => tab.value==='cards' && typeof route.query.q==='string' && /^[1-9]\d{0,11}$/.test(route.query.q) && typeof route.query.report === "string" ? route.query.report : undefined);
const numericSearch = () => /^[1-9]\d{0,11}$/.test(q.value);
const selected=ref<ModerationCase|null>(null);const history=ref<CardHistory|null>(null);const q=computed(()=>typeof route.query.q==='string'?route.query.q.slice(0,100):'');const offset=ref(0);const hasNext=ref(false);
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
const actions=computed(()=>history.value?[...(v2.value?[]:[history.value.card.boardHidden?'restore_listing':'delist',history.value.card.publicBlocked?'restore_public':'suspend']),...(canReopen.value?['reopen']:[]),...((history.value.card.coverUrl || history.value.card.coverReviewSensitive)?['cover_mark']:[]),...(canCorrectRating.value?['rating']:[])]:[]);
const operation=ref(crypto.randomUUID());
const reopenGuidance=useReopenGuidance();
function reopenExplanation(confirming=false) {
 const frozen=reopenState.value?.frozenOnly;
 if(v2.value)return reopenGuidance(frozen?'reopenFrozen':'reopen');
 return t(frozen?'moderation.proposal.reopenFrozen':confirming?'moderation.effect.reopen':'moderation.proposal.reopen');
}
const actionProposal=computed(()=>action.value==='reopen'?reopenExplanation():t(`moderation.proposal.${action.value}`));
const identity=()=>`${currentProvider()}:${session.me?.accountNumId??''}`;
let generation=0, selectionGeneration=0, alive=true;
let ownConfirmation=false;
const tags=computed(()=>TAG_CATALOG.filter(tag=>String(route.query.tag??'').split(',').includes(tag.key)).map(tag=>tag.key));
const range=computed(()=>{
 const count=tab.value==='cards'?cards.value.length:v2.value?proposals.value.length:cases.value.length;
 return count?t('moderation.grid.range',{from:offset.value+1,to:offset.value+count}):'';
});
const searchBox=ref<InstanceType<typeof ModerationSearch>>();
const reportVerified=ref(false);
const staleCases=reactive(new Set<string>());
const openedCases=new WeakSet<ModerationCase>();
const caseCheck=ref<'idle'|'loading'|'failed'>('idle');
const reportOpen=ref(false), reportBusy=ref(false), conflict=ref(false), optionsChanged=ref(false);
const decisionBlocked=computed(()=>conflict.value||caseCheck.value!=='idle');
const dialogOpen=computed(()=>!!(proposal.value||reportOpen.value||selected.value||history.value));
const displayCard=computed(()=>!reportGroup.value||reportVerified.value?history.value?.card:undefined);
const locked=computed(()=>busy.value||reportBusy.value);
const drafts=computed(()=>draftStore(identity()));
const draftKey=ref(''),restored=ref(false),draftReset=ref(0);
const currentDraft=computed(()=>drafts.value.get(draftKey.value));
let opener:HTMLElement|null=null;
function restoreDraft(key:string) {
 draftKey.value='';
 const saved=drafts.value.get(key),card=history.value?.card;
 restored.value=!!saved;
 reason.value=saved?.reason??'';
 const fallback=actions.value[0]??(v2.value?'':'delist');
 optionsChanged.value=!!saved?.action&&!actions.value.includes(saved.action);
 action.value=saved?.action&&!optionsChanged.value?saved.action:fallback;
 tagText.value=saved?.tags??card?.tags.join(', ')??'';
 fandomPick.value=saved?.fandom??{label:card?.fandom??'',...(card?.fandomId?{id:card.fandomId}:{})};
 hours.value=saved?.hours??1;board.value=saved?.board??'day';
 draftKey.value=key;
}
function clearSubmittedDraft(){
 const key=draftKey.value;
 drafts.value.put(key);
 restored.value=false;optionsChanged.value=false;
 draftKey.value='';reason.value='';draftKey.value=key;
 if(key.startsWith('rep:'))draftReset.value++;
}
function discardDraft(){
 drafts.value.put(draftKey.value);
 restoreDraft(draftKey.value);
 if(draftKey.value.startsWith('rep:'))draftReset.value++;
}
watch([reason,action,tagText,fandomPick,hours,board],()=>{
 if(!draftKey.value)return;
 const card=history.value?.card;
 const {internal,message,outcome}=currentDraft.value??{};
 const draft:Draft={internal,message,outcome,reason:reason.value};
 if(card&&!reportGroup.value){

  if(tagText.value!==card.tags.join(', '))draft.tags=tagText.value;
  if(fandomPick.value.label!==(card.fandom??'')||(fandomPick.value.id??null)!==(card.fandomId??null))draft.fandom={...fandomPick.value};
  if(hours.value!==1)draft.hours=hours.value;
  if(board.value!=='day')draft.board=board.value;
 }
 const edited=internal||message||outcome||reason.value||draft.tags!==undefined||draft.fandom||draft.hours!==undefined||draft.board;
 if(card&&!reportGroup.value&&(edited||action.value!==actions.value[0]))draft.action=action.value;
 drafts.value.put(draftKey.value,edited||draft.action?draft:undefined);
},{flush:'sync',deep:true});
function clearSelection(){
 selectionGeneration++;caseCheck.value='idle';proposal.value=undefined;draftKey.value='';selected.value=null;history.value=null;evidence.value=null;settings.value=null;settingsState.value='idle';reason.value='';
 reportVerified.value=false;reportOpen.value=false;reportBusy.value=false;conflict.value=false;optionsChanged.value=false;
}
function focusGrid(){
 const target=opener?.isConnected?opener:document.querySelector<HTMLElement>('.moderation .work-item');
 if(target)target.focus();else searchBox.value?.focus();
}
function dismiss(){
 if(locked.value)return;
 clearSelection();error.value='';
 void nextTick(focusGrid);
}
function filter(value:string,keys:string[]){
 if(value===q.value&&keys.join()===tags.value.join()&&!reportGroup.value){offset.value=0;cursors.value=[];void load();return;}
 void router.replace({query:{q:value||undefined,tag:keys.join(',')||undefined}});
}
let skeletonTimer:ReturnType<typeof setTimeout>;
const skeleton=ref(false);
watch(loading,pending=>{
 clearTimeout(skeletonTimer);skeleton.value=false;
 if(pending)skeletonTimer=setTimeout(()=>skeleton.value=true,200);
});
function invalidate(){generation++;proposals.value=[];cursors.value=[];nextCursor.value=undefined;deleted.value=false;offset.value=0;staleCases.clear();clearSelection();cases.value=[];cards.value=[];error.value='';done.value='';busy.value=false;loading.value=false;if(ownConfirmation)settleConfirm(false);}
watch(()=>[session.me?.accountNumId,reviewer.reviewer,reviewer.role,mode.value],()=>{invalidate();if(session.me&&reviewer.reviewer!==false)void load();},{flush:'sync'});
onBeforeUnmount(()=>{alive=false;clearTimeout(skeletonTimer);invalidate();});
async function token(){const value=await session.accessToken();if(!value)throw new Error(t('auth.expired'));return value;}
async function load(auto=true){if(busy.value||mode.value==='loading'||mode.value==='failed'||reviewer.reviewer===false)return;const gen=++generation,who=identity(),requestTab=tab.value;clearSelection();loading.value=true;error.value='';try{
 if(v2.value && reportGroup.value){
   reportOpen.value=true;
   return;
 }
 const filters='q='+encodeURIComponent(q.value)+'&tag='+encodeURIComponent(tags.value.join(','));
 const path=requestTab==='cards'?`/cards?${filters}&lang=${locale.value}&offset=${offset.value}`:`/cases?history=${requestTab==='history'?1:0}&offset=${offset.value}${q.value||tags.value.length?'&'+filters:''}`;
 const access=await token();if(!alive||gen!==generation||who!==identity())return;
 if(v2.value && requestTab!=='cards'){
  const cursor=cursors.value.at(-1);
  const result=await communityRequest<{items:Proposal[];nextCursor?:string}>(
   '/moderation/proposals?history='+(requestTab==='history'?'1':'0')+'&'+filters+'&lang='+locale.value+(cursor?'&cursor='+encodeURIComponent(cursor):''),access);
  if(!alive||gen!==generation||who!==identity())return;
  proposals.value=result.items;
  nextCursor.value=result.nextCursor;
  hasNext.value=!!result.nextCursor;
  if(auto&&numericSearch()&&!offset.value&&result.items.length===1)openProposal(result.items[0]);
  return;
 }
 const data=await moderationRequest<{items:ModerationCase[]|ManagedCard[];hasNext:boolean}>(path,access);
 if(!alive||gen!==generation||who!==identity())return;
 if(requestTab==='cards')cards.value=data.items as ManagedCard[];else {
  cases.value=data.items as ModerationCase[];
  for(const item of cases.value)staleCases.delete(item.id);
 }hasNext.value=data.hasNext;
 if(auto&&numericSearch()&&offset.value===0){
  if(requestTab==='cards'&&(reportGroup.value||cards.value.length===1)){
   await selectCard({id:q.value},!reportGroup.value);
  }else if(requestTab!=='cards'&&cases.value.length===1)selectCase(cases.value[0]!,null,true);
 }
 }catch{if(gen===generation&&who===identity())error.value=t(requestTab==='cards'?'moderation.grid.loadFailedCards':'moderation.grid.loadFailedCases');}finally{if(gen===generation)loading.value=false;}}
watch([tab,q,()=>route.query.tag,reportGroup],()=>{invalidate();offset.value=0;document.title=pageTitle(t('moderation.title'));void load();});
function selectCase(item:ModerationCase, origin:HTMLElement|null=null,fromListRequest=false){
 if(locked.value)return;
 opener=origin;clearSelection();selected.value=item;done.value='';error.value='';
 restoreDraft('case:'+item.id);
 if(tab.value==='history')return;
 conflict.value=staleCases.has(item.id)||(restored.value&&!item.canVote&&!item.canResolve);
 if(!fromListRequest&&!conflict.value&&(openedCases.has(item)||restored.value))void checkReopenedCase(item);
 openedCases.add(item);
}
// The list can outlive another reviewer's decision. A new proposal for the same card
// must never inherit the old case's draft or decision controls.
async function checkReopenedCase(item:ModerationCase){
 const gen=selectionGeneration,who=identity();
 const current=()=>alive&&gen===selectionGeneration&&who===identity();
 caseCheck.value='loading';
 try{
  const access=await token();
  if(!current())return;
  const {items}=await moderationRequest<{items:ModerationCase[]}>(`/cases?history=0&offset=0&q=${item.cardNumber}`,access);
  if(!current())return;
  const fresh=items.find(row=>row.id===item.id);
  if(!fresh||fresh.status!==item.status||fresh.canVote!==item.canVote||fresh.canResolve!==item.canResolve){
   staleCases.add(item.id);
   conflict.value=true;
  }else selected.value=fresh;
  caseCheck.value='idle';
 }catch{
  if(current())caseCheck.value='failed';
 }
}
async function refreshCase(){
 const id=selected.value?.id;
 await load(false);
 if(error.value||!alive||loading.value)return;
 const fresh=cases.value.find(item=>item.id===id);
 if(fresh)selectCase(fresh,opener,true);else focusGrid();
}
const evidence=ref<{cardNumber:number;version:string;names:Record<string,string>;summaries:Record<string,string>;tags:string[];welcome:string;searchText:string;avatarUrl:string|null;rating?:string|null}|null>(null);
const settings=ref<ModerationSettings|null>(null);
const settingsState=ref<'idle'|'loading'|'missing'|'failed'>('idle');
const canReadSettings=computed(()=>{
 const item=selected.value;
 return !decisionBlocked.value && item?.action==='suspend' && ((item.status==='pending' && item.canVote) || (item.status==='disputed' && item.canResolve));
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
async function selectCard(item:Pick<ManagedCard, "id">, showError = true, origin:HTMLElement|null=null){if(locked.value)return;opener=origin;clearSelection();const gen=selectionGeneration,who=identity();done.value='';error.value='';try{
 const access=await token();if(gen!==selectionGeneration||who!==identity())return;
 const data=await moderationRequest<CardHistory>(`/cards/${item.id}?lang=${locale.value}`,access);
 if(!alive||gen!==selectionGeneration||who!==identity()||!data.card)return;
 history.value=data;operation.value=crypto.randomUUID();
 }catch(e){if(showError&&gen===selectionGeneration)error.value=e instanceof Error?e.message:t('state.loadFailed');}
 finally{
  if(alive&&gen===selectionGeneration&&who===identity()){
   reportOpen.value=!!reportGroup.value;
   if(reportOpen.value||history.value)restoreDraft(reportGroup.value?'rep:'+reportGroup.value:'card:'+item.id);
  }
 }
}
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
 if(busy.value||decisionBlocked.value||!reason.value.trim())return;
 const origin=document.activeElement as HTMLElement|null;const who=identity(),gen=selectionGeneration;busy.value=true;ownConfirmation=true;
 try{
 const ok=await confirmDialog({title:label,message:effect,detail:selected.value?.title??history.value?.card.name,confirmText:label,cancelText:t('moderation.cancel'),danger:true});if(alive&&who===identity()&&gen===selectionGeneration)ownConfirmation=false;
 if(!ok||!alive||who!==identity()||gen!==selectionGeneration)return;
 const access=await token();if(!alive||who!==identity()||gen!==selectionGeneration)return;
 error.value='';done.value='';const result=await moderationRequest<ModerationCase|undefined>(path,access,body);
 if(!alive||who!==identity()||gen!==selectionGeneration)return;
 if(options.expectConfirmedDelist&&result?.status!=='confirmed')throw new Error(t('moderation.error.delistRefresh'));
 discardDraft();done.value=t('moderation.saved');operation.value=crypto.randomUUID();
 if(options.keepCard&&history.value){
  const fresh=await moderationRequest<CardHistory>(`/cards/${history.value.card.id}?lang=${locale.value}`,access);
  if(!alive||who!==identity()||gen!==selectionGeneration)return;
  ratingUpdated(fresh);action.value=actions.value[0]??(v2.value?'':'delist');reason.value='';

 }else{clearSelection();busy.value=false;await load(false);await nextTick();focusGrid();}
 await reviewer.refresh();
 }catch(e){if(who===identity()&&gen===selectionGeneration){
  conflict.value=!!selected.value&&e instanceof ApiError&&e.code==='moderation_conflict';
  if(conflict.value&&selected.value)staleCases.add(selected.value.id);
  else error.value=e instanceof Error?e.message:t('moderation.error.retry');
 }}finally{if(alive&&who===identity()&&gen===selectionGeneration){ownConfirmation=false;busy.value=false;await nextTick();if(alive&&gen===selectionGeneration){
   if(options.keepCard&&done.value)document.getElementById('case-action')?.focus();else origin?.focus();
  }}}}
function vote(vote:'confirm'|'oppose'){if(!selected.value)return;return perform(`/cases/${selected.value.id}/vote`,{vote,reason:reason.value.trim()},t(`moderation.${vote}`),t(vote==='confirm'?`moderation.effect.${selected.value.action}`:'moderation.oppositionEffect'));}
function resolve(decision:'confirm'|'dismiss'){if(!selected.value)return;return perform(`/cases/${selected.value.id}/resolve`,{decision,reason:reason.value.trim()},t(`moderation.${decision}`),t(decision==='confirm'?`moderation.effect.${selected.value.action}`:'moderation.dismissEffect'));}
function propose(){
 if(!history.value)return;
 if(action.value==='reopen'&&canReopen.value)return perform(`/cards/${history.value.card.id}/reopen`,{reason:reason.value.trim()},
  t('moderation.action.reopen'),reopenExplanation(true),{keepCard:true});
 if(v2.value)return;
 const delist=action.value==='delist';
 return perform('/cases',{
  cardId:history.value.card.id,action:action.value,reason:reason.value.trim(),operationId:operation.value,
  ...(delist?{confirmImmediateDelist:true}:{}),
 },t(`moderation.action.${action.value}`),t(`moderation.proposal.${action.value}`),{expectConfirmedDelist:delist});
}
function adjust(kind:'tags'|'compensation'|'fandom'){if(!history.value)return;const body=kind==='tags'?{tags:tagText.value.split(/[,，\n]/).map(s=>s.trim()).filter(Boolean)}:kind==='fandom'?{fandom:fandomPick.value.label.trim(),...(fandomPick.value.id?{fandomId:fandomPick.value.id}:{})}:{board:board.value,hours:hours.value};return perform(`/cards/${history.value.card.id}/${kind}`,{reason:reason.value.trim(),operationId:operation.value,...body},t(`moderation.${kind}`),kind==='compensation'?`${t('moderation.compensationEffect')} ${t(`moderation.board.${board.value}`)} · ${t('moderation.hours')}: ${hours.value}`:t(`moderation.${kind}Effect`));}
function page(delta:number){if(busy.value)return;
 if(v2.value&&tab.value!=='cards'){
   if(delta<0)cursors.value.pop();
   else if(nextCursor.value)cursors.value.push(nextCursor.value);
 }
 offset.value=Math.max(0,offset.value+delta*30);selected.value=null;history.value=null;void load();}
function isMadePrivate(card: ManagedCard) {
 return v2.value && card.status==='unshared';
}
function cardStatus(card: ManagedCard) {
 if(card.reviewerDeleted)return t('moderationV2.deleted');
 if(isMadePrivate(card))return t('visibility.badge.madePrivate');
 return t(card.publicBlocked?'moderation.blocked':card.boardHidden?'moderation.unlisted':'moderation.listed');
}
function caseResolution(value: string) {
 // Automatic resolutions predate localized keys. Leave free-form notes alone.
 if(value==='Superseded by urgent suspension')return t('moderation.resolution.replacedByTakedown');
 return value.startsWith('moderation.resolution.')?t(value):value;
}
function caseStatus(item: ModerationCase) {
 return item.migrated === true ? t('cardModeration.action.migrated_private') : t(`moderation.status.${item.status}`);
}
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
 const gen=selectionGeneration,who=identity();
 const valid=()=>alive&&gen===selectionGeneration&&who===identity()&&history.value?.card.id===card.id;
 const access=await token();
 if(!valid())throw new Error(t('state.loadFailed'));
 const state=await moderationRequest<ReviewerCoverState>(`/cards/${card.id}/cover`,access,body);
 if(valid()&&history.value){
  Object.assign(history.value.card,state);clearSubmittedDraft();
  void moderationRequest<CardHistory>(`/cards/${card.id}?lang=${locale.value}`,access).then(fresh=>{if(valid())ratingUpdated(fresh);}).catch(()=>{});
 }
 return state;
}
function ratingUpdated(fresh:CardHistory){if(!history.value||history.value.card.id!==fresh.card.id)return;history.value=fresh;cards.value=cards.value.map(item=>item.id===fresh.card.id?{...item,...fresh.card}:item);}
async function ratingAgain(){discardDraft();action.value=actions.value[0]??(v2.value?'':'delist');await nextTick();document.getElementById('case-action')?.focus();}
onMounted(()=>{document.title=pageTitle(t('moderation.title'));void reviewer.refresh();void load();});
</script>
<template>
 <section class="moderation" :aria-label="t(`moderation.tab.${tab}`)">
  <div v-if="mode==='failed'" class="notice notice--error" role="alert">{{t('state.loadFailed')}} <button class="btn" @click="check">{{t('review.refresh')}}</button></div>
  <div v-else-if="mode==='loading'" class="ghost work-ghost"/>
  <template v-else>
  <ModerationName v-if="v2"/>
  <div v-if="v2&&tab==='cards'&&!reportGroup" class="work-actions">
    <button class="btn" :aria-pressed="!deleted" @click="deleted=false">{{t('moderation.tab.cards')}}</button>
    <button class="btn" :aria-pressed="deleted" @click="deleted=true">{{t('moderationV2.deleted')}}</button>
  </div>
  <ModerationDeleted v-if="deleted"/>
  <template v-else>
  <p v-if="done&&!dialogOpen" class="notice" role="status">{{done}}</p>
  <div v-if="tab==='cards'" class="desk-extras">
  <details v-if="tab==='cards'&&session.me&&reviewer.canManageLengthExemptions" class="panel exemption-search" data-length-exemption-search>
   <summary>{{t('lengthExemption.label')}}</summary>
   <p class="subtle">{{t('lengthExemption.searchHint')}}</p>
   <form class="work-search" @submit.prevent="findExemption"><label class="field"><span>{{t('moderation.cardNumber')}}</span><input v-model="exemptionNumber" class="input" inputmode="numeric" autocomplete="off" maxlength="15" required data-exemption-number /></label><button class="btn" data-exemption-find>{{t('moderation.find')}}</button></form>
   <ReviewLengthExemptionControl v-if="exemptionTarget" :key="exemptionAttempt" :card-number="exemptionTarget" />
  </details>
   <span v-if="featuredQuota" data-featured-entry class="subtle">{{t('card.featureQuota',{used:featuredQuota.featuredUsed,quota:featuredQuota.featuredQuota})}}</span>
  </div>
  <RouterLink v-if="reportGroup&&!dialogOpen" class="link" :to="{path:lp('/review/card-reports'),query:reportQueueQuery(route.query)}">{{t('cardReports.backQueue')}}</RouterLink>
  <ModerationSearch ref="searchBox" :tab="tab" :q="q" :tags="tags" :loading="loading||locked" :range="range" @apply="filter"/>
  <p v-if="error&&!dialogOpen" class="notice notice--error" role="alert">{{error}} <button class="btn btn--sm" @click="load()">{{t('moderation.grid.reload')}}</button></p>
  <section v-else class="work-list" :aria-busy="loading">
   <template v-if="loading"><template v-if="skeleton"><div v-for="n in 18" :key="n" class="ghost work-ghost"/></template></template>
   <template v-else-if="tab==='cards'">
    <ModerationTile v-for="card in cards" :key="card.id" :number="card.cardNumber" :name="card.name" :url="card.coverUrl" :sensitive="card.coverSensitive"
     :draft="!!drafts.get(reportGroup?'rep:'+reportGroup:'card:'+card.id)" :status="cardStatus(card)"
     @click="selectCard(card,true,$event.currentTarget)">
     <span v-if="card.reviewerDeleted" class="chip danger" aria-hidden="true">{{cardStatus(card)}}</span>
     <span v-else-if="isMadePrivate(card)" class="chip warning" aria-hidden="true">{{cardStatus(card)}}</span>
     <template v-else>
      <span v-if="card.boardHidden" class="chip warning">{{t('moderation.grid.chipDelisted')}}</span>
      <span v-if="card.publicBlocked" class="chip danger">{{t('moderation.grid.chipSuspended')}}</span>
      <span v-if="card.featured" class="chip">{{t('moderation.grid.chipFeatured')}}</span>
      <span v-if="!v2&&card.landingExcluded" class="chip" data-landing-chip>{{t('moderation.landingChip')}}</span>
     </template>
    </ModerationTile>
   </template>
   <template v-else-if="v2">
    <ModerationTile v-for="item in proposals" :key="item.id" :data-case="item.id" :number="item.cardNumber??item.cardId" :name="item.name" :url="item.coverUrl" :sensitive="item.coverSensitive"
      @click="openProposal(item,$event.currentTarget)">
      <template #meta><time>{{dateTime(item.createdAt)}}</time></template>
      <span class="chip">{{ t(item.action==='delete'?'moderationV2.byDelete':'moderationV2.byPrivate',{name:reviewerName(item.createdBy)||t('moderationV2.unset')}) }}</span>
      <span class="chip" :class="{danger:item.status==='failed'}">{{ t('moderationV2.'+item.status) }}</span>
    </ModerationTile>
   </template>
   <template v-else>
    <ModerationTile v-for="item in cases" :key="item.id" :data-case="item.id" :number="item.cardNumber" :name="item.title" :url="item.coverUrl" :sensitive="item.coverSensitive"
     :urgent="item.action==='suspend'&&item.status==='pending'" :draft="!!drafts.get('case:'+item.id)" @click="selectCase(item,$event.currentTarget)">
     <template #meta><time :title="dateTime(item.createdAt)">{{new Date(item.createdAt).toLocaleDateString(locale,{month:'numeric',day:'numeric'})}}</time></template>
     <span class="chip">{{item.migrated===true?caseStatus(item):t(`moderation.action.${item.action}`)}}</span><span v-if="item.migrated!==true&&!staleCases.has(item.id)" class="chip">{{caseStatus(item)}}</span>
    </ModerationTile>
   </template>
   <div v-if="!loading&&!range&&!(v2&&reportGroup)" class="panel work-empty">
    <template v-if="q||tags.length">
     <strong>{{t(tab==='cards'?'moderation.grid.noMatchCards':'moderation.grid.noMatchCases')}}</strong>
     <p>{{t('moderation.grid.noMatchHint')}}</p><button class="btn btn--primary" @click="filter('',[])">{{t('cardReports.clearFilters')}}</button>
    </template>
    <template v-else>
     <p>{{t(tab==='cards'?'moderation.grid.emptyCards':tab==='history'?'moderation.grid.emptyHistory':'moderation.noCases')}}</p>
     <button class="btn" @click="filter(q,tags)">{{t('review.refresh')}}</button>
    </template>
   </div>
  </section>
  <div v-if="range||offset" class="work-pager">
   <button class="btn btn--sm" :disabled="!offset||loading||locked" @click="page(-1)">{{t('moderation.previous')}}</button>
   <span class="subtle">{{range}}</span>
   <button class="btn btn--sm" :disabled="!hasNext||loading||locked" @click="page(1)">{{t('moderation.next')}}</button>
  </div>
  <ModerationDialog v-if="dialogOpen" :reading="v2" :title="proposal?.name??(v2&&reportGroup?t('cardReports.staffTitle'):undefined)??selected?.title??displayCard?.name??'—'" :number="proposal?.cardNumber??proposal?.cardId??selected?.cardNumber??displayCard?.cardNumber??Number(q)"
   :version="proposal?.version??selected?.version??displayCard?.version" :url="selected?.coverUrl??displayCard?.coverUrl" :sensitive="selected?.coverSensitive??displayCard?.coverSensitive" :busy="locked" @close="dismiss">
   <template #status>
    <span v-if="selected&&!decisionBlocked" class="chip">{{caseStatus(selected)}}</span>
    <span v-else-if="displayCard&&(!v2||displayCard.reviewerDeleted||isMadePrivate(displayCard))" class="chip">{{cardStatus(displayCard)}}</span>
   </template>
   <template #notice>
    <div v-if="error||done||optionsChanged||decisionBlocked">
     <p v-if="caseCheck==='loading'" class="ghost case-check" aria-busy="true"></p>
     <p v-else-if="caseCheck==='failed'&&selected" class="notice notice--error" role="alert">
      {{t('moderation.grid.loadFailedCases')}} <button class="btn btn--sm" @click="checkReopenedCase(selected)">{{t('cardReports.reloadCase')}}</button>
     </p>
     <p v-if="error" class="notice notice--error" role="alert">{{error}}</p>
     <p v-if="conflict" class="notice notice--error" role="alert">{{t('moderation.draft.conflict')}} <button class="btn btn--sm" @click="refreshCase">{{t('cardReports.reloadCase')}}</button></p>
     <p v-if="done" class="notice" role="status">{{done}}</p>
     <p v-if="optionsChanged" class="notice">{{t('moderation.draft.optionsChanged')}}</p>
    </div>
   </template>
   <ModerationCaseView v-if="proposal" :card-id="String(proposal.cardId)" :proposal="proposal" @busy="reportBusy=$event" @changed="changed"/>
   <template v-else-if="selected">
    <div class="desk-column">
     <div class="work-reads">
      <button class="btn btn--sm" :disabled="busy" @click="readEvidence">{{t('moderation.evidence')}}</button>
      <button v-if="canReadSettings" data-read-settings class="btn btn--sm" :disabled="busy||settingsState==='loading'" @click="readSettings">{{t('moderation.settings')}}</button>
     </div>
     <div v-if="evidence" class="work-evidence"><p class="notice">{{t('moderation.evidenceHint')}}</p><img v-if="evidence.avatarUrl&&!selected.coverSensitive" class="work-art" :src="evidence.avatarUrl" alt=""/><dl><template v-for="(value,key) in evidence.names" :key="`n-${key}`"><dt>{{key}}</dt><dd>{{value}}</dd></template></dl><p v-for="(value,key) in evidence.summaries" :key="key" class="work-reason">{{value}}</p><p>{{evidence.tags.join(', ')}}</p><pre class="work-reason">{{evidence.welcome||evidence.searchText}}</pre></div>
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
     <p v-if="selected.resolution" class="work-reason">{{caseResolution(selected.resolution)}}</p>
     <p v-if="tab==='history'">{{t('moderation.modal.closedOutcome',{status:caseStatus(selected)})}}</p>
    </div>
    <div v-if="tab!=='history'" class="desk-column">
     <template v-if="selected.canVote||selected.canResolve||restored"><label for="case-reason">{{t('moderation.reason')}}</label><textarea autocomplete="off" id="case-reason" v-model="reason" class="input" rows="4" maxlength="2000" :disabled="busy"/>
      <ModerationDraftHint :restored="restored" :dirty="!!currentDraft" :busy="locked" @clear="discardDraft"/>
      <div v-if="selected.canVote||selected.canResolve" class="work-actions"><template v-if="selected.canVote"><button data-vote="oppose" class="btn" :disabled="busy||decisionBlocked||!reason.trim()" @click="vote('oppose')">{{t('moderation.oppose')}}</button><button data-vote="confirm" class="btn btn--danger" :disabled="busy||decisionBlocked||!reason.trim()" @click="vote('confirm')">{{t('moderation.confirm')}}</button></template><template v-else><button class="btn" :disabled="busy||decisionBlocked||!reason.trim()" @click="resolve('dismiss')">{{t('moderation.dismiss')}}</button><button class="btn btn--danger" :disabled="busy||decisionBlocked||!reason.trim()" @click="resolve('confirm')">{{t('moderation.confirm')}}</button></template></div></template>
     <p v-else class="subtle">{{t('moderation.waitPeer')}}</p>
    </div>
   </template>
   <CardReportCase v-else :v2="v2" :card-id="history?.card.id ?? q" :group-id="reportGroup" :action-state="history" :loading-action="busy"
     :reset="draftReset" @verified="reportVerified=$event" @busy="reportBusy=$event" @discard="key=>{if(key===draftKey)discardDraft()}" @taken="done=t('cardReports.takeoverDone')">
    <template #info="{readOnly}">
     <template v-if="history&&displayCard">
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
     <section v-if="!v2" class="work-intro-exclude" data-landing-exclude :aria-label="t('moderation.landing')">
      <h3>{{t('moderation.landing')}}</h3>
      <p class="subtle">{{t(history.card.landingExcluded?'moderation.landingHidden':history.card.landingEligible===false?'moderation.landingIneligible':'moderation.landingShown')}}</p>
      <button data-landing-toggle class="btn" :disabled="busy" @click="toggleLanding">{{t(history.card.landingExcluded?'moderation.landingInclude':'moderation.landingExclude')}}</button>
     </section>
     </template>
     <h3>{{t('moderation.tab.history')}}</h3><ol class="work-timeline"><li v-for="item in history.cases" :key="item.id"><strong v-if="item.migrated===true">{{caseStatus(item)}}</strong><template v-else><strong>{{t(`moderation.action.${item.action}`)}}</strong> · {{caseStatus(item)}}</template><p>{{item.reason}}</p><time>{{dateTime(item.createdAt)}}</time></li><li v-for="item in history.reviews" :key="item.id" :data-history-review="item.id"><strong>{{t(item.reopen?'moderation.reReview':item.flipOf?'review.flipApprove.detailChip':'moderation.reviewQueue')}}</strong> · {{reviewHistoryStatus(item)}}<p>{{item.note}}</p><time>{{dateTime(item.submittedAt)}}</time>
      <!-- 駁回改判為通過（限管理員）：到審核詳情的結果卡填理由（ui-flip-approve.md） -->
      <RouterLink v-if="item.flip?.canStart" class="btn btn--sm" data-flip-entry :to="lp(`/review/${item.id}?flip=1`)">{{t('review.flipApprove.action')}}</RouterLink></li><li v-for="(item,i) in history.events" :key="i"><strong>{{eventTitle(item)}}</strong><p>{{item.reason}}</p><p class="subtle">{{eventValue(item)}}</p><p v-if="item.actor" class="subtle">{{v2?(reviewerName(item.actor)||t('moderationV2.unset')):item.actor}}</p><time>{{dateTime(item.at)}}</time></li></ol><p v-if="!history.cases.length&&!history.reviews.length&&!history.events.length" class="subtle">{{t('moderation.noHistory')}}</p>
     </template>
    </template>
    <template #default="{readOnly}">
     <template v-if="history&&displayCard&&!readOnly">
     <template v-if="actions.length"><label for="case-action">{{t('moderation.chooseAction')}}</label><select id="case-action" v-model="action" class="input" :disabled="busy"><option v-for="value in actions" :key="value" :value="value">{{t(value==='cover_mark'?(history.card.coverReviewSensitive?'coverSensitive.unmark':'coverSensitive.mark'):`moderation.action.${value}`)}}</option></select></template>
     <ModerationDraftHint v-if="(action==='cover_mark'||action==='rating')&&currentDraft" :restored="restored" :dirty="true" :busy="locked" @clear="discardDraft"/>
     <CoverMark v-if="action==='cover_mark'" :key="'cover-'+history.card.id" :state="coverState" :cover="history.card.coverUrl ?? null"
       :disabled="!reviewer.reviewer || (!!history.card.authorHandle && history.card.authorHandle===session.profile?.handle)" :submit="setCover" @busy="v=>busy=v" />
     <RatingCorrection v-else-if="action==='rating'&&canCorrectRating" :key="history.card.id" :card="history.card" :token="token" :disabled="busy" @busy="v=>busy=v" @saved="clearSubmittedDraft" @updated="ratingUpdated" @again="ratingAgain" />
     <template v-else-if="!v2||action==='reopen'">
     <p class="subtle">{{actionProposal}}</p><label for="card-reason">{{t('moderation.reason')}}</label><textarea autocomplete="off" id="card-reason" v-model="reason" class="input" rows="4" maxlength="2000" :disabled="busy"/>
     <ModerationDraftHint :restored="restored" :dirty="!!currentDraft" :busy="locked" @clear="discardDraft"/>
     <button class="btn btn--danger work-submit" :disabled="locked||!reason.trim()" @click="propose">{{t(`moderation.action.${action}`)}}</button>
     </template>
     <details v-if="isManager" class="work-tools"><summary>{{t('moderation.tools')}}</summary><label v-if="v2&&action!=='reopen'">{{t('moderation.reason')}}<textarea autocomplete="off" class="input" v-model="reason" maxlength="2000" :disabled="locked" /></label><label for="card-tags">{{t('moderation.tagsLabel')}}</label><input id="card-tags" v-model="tagText" class="input" :disabled="busy"/><button class="btn" :disabled="busy||!reason.trim()" @click="adjust('tags')">{{t('moderation.tags')}}</button><label for="card-fandom">{{t('moderation.fandomLabel')}}</label><LookupField v-model="fandomPick" input-id="card-fandom" :lookup="(q)=>fetchFandomLookup(q)" :disabled="busy" :placeholder="t('editor.fandom.placeholder')" /><button class="btn" :disabled="busy||!reason.trim()" @click="adjust('fandom')">{{t('moderation.fandom')}}</button><p class="subtle">{{t('moderation.fandomEffect')}}</p><label for="comp-board">{{t('moderation.board')}}</label><select id="comp-board" v-model="board" class="input"><option v-for="value in ['day','week','month']" :key="value" :value="value">{{t(`moderation.board.${value}`)}}</option></select><label for="comp-hours">{{t('moderation.hours')}}</label><input id="comp-hours" v-model.number="hours" class="input" type="number" min="0.25" max="720" step="0.25"/><button class="btn" :disabled="busy||!reason.trim()||!hours" @click="adjust('compensation')">{{t('moderation.compensation')}}</button><p class="subtle">{{t('moderation.compensationEffect')}}</p></details>
     </template>
    </template>
   </CardReportCase>
  </ModerationDialog>
  </template>
  </template>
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
.case-check{height:1em;margin:0;}
.work-settings .work-ghost{margin-block:var(--s-2);}
.desk-extras {display:flex;align-items:center;justify-content:space-between;gap:var(--s-2);flex-wrap:wrap;}
.work-list {display:grid;gap:var(--s-2);grid-template-columns:repeat(auto-fill,minmax(176px,1fr));margin-block:var(--s-3);}
.work-empty {grid-column:1/-1;justify-items:start;}
.work-pager {justify-content:center;}
.danger {color:var(--danger);}
.warning {color:var(--warning-text);}
.work-detail h3{font-size:17px;margin-top:var(--s-4);}.work-detail label{font-size:13px;font-weight:600;}.work-detail .input{width:100%;}.work-reason{white-space:pre-wrap;}.work-submit{justify-self:start;}
.work-timeline{padding-inline-start:var(--s-5);margin:0;display:grid;gap:var(--s-4);font-size:14px;}.work-timeline p{white-space:pre-wrap;margin:var(--s-1) 0;}.work-timeline time{color:var(--text-3);font-size:12px;}
.work-art{max-width:160px;border-radius:var(--r-md);}.work-evidence{min-width:0;}.work-evidence pre{overflow-wrap:anywhere;font:inherit;}.work-evidence dd{margin:0 0 var(--s-2);}.work-item:disabled{cursor:default;opacity:.6;}.work-empty{padding:var(--s-5);display:grid;gap:var(--s-3);}.work-ghost{height:110px;border-radius:var(--r-md);}.work-tools{border-top:1px solid var(--line);padding-top:var(--s-4);}.work-tools summary{cursor:pointer;font-weight:600;margin-bottom:var(--s-3);}.work-tools[open]>:not(summary){margin-bottom:var(--s-3);}.work-tools label{display:block;}
@media(max-width:760px){.moderation .btn,.moderation input,.moderation select{min-height:44px;}.work-tools summary{min-height:44px;display:flex;align-items:center;}.work-actions .btn{flex:1;}.work-list{grid-template-columns:repeat(2,minmax(0,1fr));}}
</style>
