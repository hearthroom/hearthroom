<script setup lang="ts">
import { computed,nextTick,onBeforeUnmount,ref,shallowRef,watch } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { useLocalePath } from '@/lib/use-locale';
import { platformPath } from '@/lib/distribution';
import { ownReferralCode,withShareRef } from '@/lib/share-ref';
import { communityRequest,type CommunityView } from '@/lib/community';
import { fetchMyCards } from '@/lib/api';
import { remaining } from '@/lib/quota';
import { wrapTab } from '@/lib/focus-trap';
import { createVisibilityController } from '@/lib/visibility-controller';
import { visibilityStateKey } from '@/lib/visibility-presentation';
import { requiresFirstRegistration,type WorkAccess,type WorkVisibility } from '@/lib/work-visibility';
import { DEFAULT_PROVIDER,type ProviderId } from '@/lib/provider';
import { enteredEvent,type EnteredEvent } from '@/lib/card-events';
import { eventsOpen,eventsPending } from '@/lib/features';
import {useWorkVisibilityCapability} from '@/lib/work-visibility-capability';
import VisibilityPicker from './VisibilityPicker.vue';
import CreatorSeasonEntry from './CreatorSeasonEntry.vue';
const props=withDefaults(defineProps<{id:string;provider:ProviderId;actor:string;name:string;token:()=>Promise<string|null>;cardId?:string;inline?:boolean;editor?:boolean;editorEvent?:EnteredEvent|null;/** 編輯頁的參賽狀態還沒讀到 */editorEventPending?:boolean;dirty?:boolean;missing?:string;previewMissing?:boolean;quotaFull?:boolean;quotaShared?:boolean;disabled?:boolean;dialogOnly?:boolean}>(),{inline:false,editor:false,quotaFull:undefined,quotaShared:undefined});
const visibilityEnabled=useWorkVisibilityCapability();
const emit=defineEmits<{reloadEvents:[];changed:[value:WorkVisibility];submit:[value:WorkVisibility];missing:[reason?:'presetTag'|'roleBackground'];cover:[];busy:[value:boolean]}>();
const {t}=useI18n(),{lp}=useLocalePath(),router=useRouter();
const controller=shallowRef<ReturnType<typeof createVisibilityController>|null>(null);
const value=computed(()=>controller.value?.value.value??null),phase=computed(()=>controller.value?.phase.value??'ready');
const openDialog=ref(false),box=ref<HTMLElement|null>(null),shareDone=ref(false),refCode=ref<string|null>(null),invite=ref('');
const serverMissingCover=ref(false);
const serverMissingPresetTag=ref(false),presetTagPromptSeq=ref(0);
const effectiveMissing=computed(()=>props.missing||(!props.editor?[...(serverMissingCover.value?[t('editor.required.roleBackground')]:[]),...(serverMissingPresetTag.value?[t('editor.required.presetTag')]:[])].join(t('mascot.pet.listSep')):''));
let previous:HTMLElement|null=null;let generation=0;const localQuotaFull=ref(false);const localQuotaShared=ref(false);
const fullQuota=computed(()=>props.quotaFull??localQuotaFull.value);
const sharedQuota=computed(()=>props.quotaShared??localQuotaShared.value);
async function readQuota(){
 if((props.quotaFull!==undefined&&props.quotaShared!==undefined)||!value.value||!requiresFirstRegistration(value.value))return;
 const g=generation;
 try{
  const token=await props.token();if(!token||g!==generation)return;
  const {quota}=await fetchMyCards(token,{provider:props.provider,page:1,pageSize:1});
  if(g!==generation)return;
  localQuotaFull.value=!!quota&&remaining(quota)===0&&(quota.packRemaining??0)===0;
  localQuotaShared.value=!!quota?.deviceShared;
 }catch{/* Mutations still enforce quota on the server. */}
}
/** 這張卡正在參加的賽事：參賽期間不能分享，先在畫面上說，不等伺服器拒絕。沒開功能的人不會有請求 */
const fetchedEvent=shallowRef<EnteredEvent|null>(null);
const event=computed(()=>props.editor ? props.editorEvent : fetchedEvent.value);
/** 參賽狀態第一次讀到之前，不能先說名額用完要下週再來：等額度的參賽卡會自動送審。讀不到也算讀完；活動功能開沒開還沒問到，一樣算還沒讀到。 */
const eventReads=ref(0),eventKnown=ref(false);
const eventPending=computed(()=>props.provider===DEFAULT_PROVIDER&&eventsPending.value||(props.editor ? !!props.editorEventPending : !eventKnown.value&&eventReads.value>0));
async function readEvent(){
 if(props.editor||!eventsOpen.value||props.provider!==DEFAULT_PROVIDER||!visibilityEnabled.value||!props.id||!props.actor)return;
 const g=generation;eventReads.value++;
 try{const token=await props.token();if(!token)return;const found=await enteredEvent(props.id,token);if(g===generation){fetchedEvent.value=found;eventKnown.value=true;}}catch{/* 讀不到就照原樣，伺服器仍會擋下並說明原因。 */}
 finally{if(g===generation)eventReads.value--;}
}
watch(eventsOpen,()=>void readEvent());
watch(()=>[props.id,props.provider,props.actor,visibilityEnabled.value] as const,async()=>{
 const g=++generation;controller.value=null;fetchedEvent.value=null;eventReads.value=0;eventKnown.value=false;void readEvent();refCode.value=null;invite.value='';serverMissingPresetTag.value=false;serverMissingCover.value=false;presetTagPromptSeq.value=0;
 localQuotaFull.value=false;localQuotaShared.value=false;
 if(!visibilityEnabled.value||!props.id||!props.actor)return;
 const c=createVisibilityController({id:props.id,provider:props.provider,actor:props.actor,token:props.token});controller.value=c;await c.load();
 if(g!==generation)return;
 if(props.inline)void readQuota();
 if(c.value.value&&(c.value.value.requiresReview||c.value.value.restriction!=='none'))try{const token=await props.token();if(token){const data=await communityRequest<CommunityView>('/me/community',token);if(g===generation)invite.value=data.invite??'';}}catch{/* The community page remains available. */}
},{immediate:true});
watch([value,phase],([v,p])=>{if(v?.access!=='unlisted'||p!=='ready')shareDone.value=false;if(v)emit('changed',p==='ready'?v:{...v,syncState:p==='unknown'||p==='retryable'||p==='error'?'unavailable':'changing'});});
const busy=computed(()=>['loading','saving','checking'].includes(phase.value)||!!props.disabled);
const locked=computed(()=>!['ready','error'].includes(phase.value));
watch(locked,b=>emit('busy',b));
let poll:ReturnType<typeof setTimeout>|undefined;let attempts=0;
watch(phase,p=>{clearTimeout(poll);if(p==='pending'){if(attempts++<5)poll=setTimeout(()=>void controller.value?.check(),1200);else if(controller.value)controller.value.phase.value='unknown';}else if(p==='ready'||p==='error')attempts=0;});
let appInert=false;watch(openDialog,on=>{const app=document.getElementById('app');if(!app)return;if(on){appInert=app.inert;app.inert=true;}else app.inert=appInert;});
const shareUrl=computed(()=>withShareRef(new URL(platformPath(lp(`/cards/${props.cardId??props.id}`),props.provider),location.origin).href,refCode.value));
const label=computed(()=>phase.value!=='ready'?t('visibility.title'):value.value?.review==='pending'?t(event.value?.heldApproval?'events.editor.pre':'mine.badge.pending'):value.value?.requiresReview&&!value.value.restoredPrivate?t('visibility.badge.madePrivate'):value.value?t(`visibility.short.${value.value.access}`):t('visibility.title'));
const state=computed(()=>{if(phase.value!=='ready')return t(phase.value==='error'?'visibility.loadFailed':phase.value==='unknown'||phase.value==='retryable'?'visibility.operation.unknown':phase.value==='saving'?'visibility.operation.updating':'visibility.operation.checking');const v=value.value;if(!v)return '';if(v.review==='pending'&&v.restriction==='none'&&event.value?.heldApproval)return t(event.value.rehearsal?'events.mine.approved.trial':'events.mine.approved');const text=t(visibilityStateKey(v,props.editor),{note:v.reviewNote??'',reason:v.restrictionNote??''});return !v.requiresReview&&v.access!=='public'&&v.everPublic&&v.restriction==='none'&&v.review==='none'?text+' '+t(v.actions.includes('restore_public')?'visibility.state.restoreReady':v.revisionState==='changed'?'visibility.state.reviewChanged':'visibility.state.reviewUnknown'):text;});
function focusDialog(){const el=(serverMissingPresetTag.value?box.value?.querySelector('.visibility-missing'):null)??box.value?.querySelector('input:checked:not(:disabled)')??box.value?.querySelector('button:not(:disabled)')??box.value;(el as HTMLElement|null)?.focus();}
watch([value,phase,shareDone],()=>{if(openDialog.value&&document.activeElement===document.body)focusDialog();},{flush:'post'});
async function open(){if(!visibilityEnabled.value)return;if(props.actor)void ownReferralCode(props.actor,props.token,props.provider).then(code=>{refCode.value=code;});previous=document.activeElement as HTMLElement;shareDone.value=false;openDialog.value=true;void readEvent();if(!locked.value)await controller.value?.load();await readQuota();await nextTick();focusDialog();}
function dismiss(){const opener=previous;openDialog.value=false;void nextTick(()=>{if(!openDialog.value&&opener?.isConnected)opener.focus();});}
function close(){if(busy.value)return;dismiss();}
function keyboard(e:KeyboardEvent){if(e.key==='Escape'){e.preventDefault();close();}else wrapTab(e,box.value);}
async function apply(access:WorkAccess){
 shareDone.value=false;
 const was=value.value?.access;await controller.value?.apply(access);
 if(controller.value?.message.value==='cover_required'){
  if(props.editor){if(openDialog.value)dismiss();emit('missing','roleBackground');return;}
  await showCoverMissing();return;
 }
 if(controller.value?.message.value==='preset_tag_required'){
  if(props.editor){if(openDialog.value)dismiss();emit('missing','presetTag');return;}
  serverMissingPresetTag.value=true;presetTagPromptSeq.value++;await nextTick();focusDialog();return;
 }
 if(controller.value?.message.value==='review_required'&&value.value){submit();return;}
 if(controller.value?.message.value==='success'&&access==='unlisted'&&was==='private'){shareDone.value=true;}
}
async function showPresetTagMissing(){
 serverMissingPresetTag.value=true;
 if(!openDialog.value)await open();
 presetTagPromptSeq.value++;
 await nextTick();focusDialog();
}
async function showCoverMissing(){
 serverMissingCover.value=true;
 if(!openDialog.value)await open();
 presetTagPromptSeq.value++;
 await nextTick();focusDialog();
}
function onCover(){if(openDialog.value)dismiss();if(props.editor){emit('cover');return;}void router.push(platformPath(lp(`/cards/${props.cardId??props.id}/edit?section=basic&focus=cover`),props.provider));}
function onMissing(){
 if(openDialog.value)dismiss();
 if(props.editor){emit('missing',serverMissingCover.value?'roleBackground':undefined);return;}
 void router.push(platformPath(lp(`/cards/${props.cardId??props.id}/edit?section=basic&focus=${serverMissingCover.value?'cover':'tags'}`),props.provider));
}
function submit(){if(!value.value)return;if(openDialog.value)dismiss();emit('submit',value.value);}
/** 內容截止後不能再送審 */
const contentLocked=computed(()=>!!event.value?.contentLocked);
async function reload(){if(props.editor)emit("reloadEvents");else void readEvent();await controller.value?.load();}
defineExpose({open,reload,value,contentLocked,showPresetTagMissing,showCoverMissing});
onBeforeUnmount(()=>{generation++;clearTimeout(poll);if(openDialog.value){const app=document.getElementById('app');if(app)app.inert=appInert;}});
</script>
<template>
 <div v-if="visibilityEnabled" class="author-visibility" :class="{'author-visibility--inline':inline}">
  <template v-if="inline"><h2>{{ t('visibility.title') }}</h2>
   <VisibilityPicker :value="value" :event="event" :event-pending="eventPending" :wait-noted="editor" :resume-action="controller?.resumeAction.value" :phase="disabled?'saving':phase" :new-card="!id" :dirty="dirty" :missing="effectiveMissing" :preview-missing="previewMissing" @cover="onCover" :select-public="presetTagPromptSeq" :quota-full="fullQuota" :quota-shared="sharedQuota" :share-url="shareUrl" :share-role="id" :appeal-url="invite||lp('/me/community')" @apply="apply" @submit="submit" @cancel-review="controller?.cancelReview()" @check="controller?.check()" @resume="controller?.resume()" @reload="reload" @missing="onMissing"><CreatorSeasonEntry v-if="value&&!value.everPublic" where="editor" /></VisibilityPicker>
  </template>
  <template v-else-if="!dialogOnly"><p v-if="value" class="muted author-visibility__state" role="status">{{ state }}</p><button type="button" class="btn" :disabled="disabled||!id" :aria-label="`${t('visibility.title')}: ${label}`" @click="open">{{ t('visibility.title') }} <span v-if="value" class="author-visibility__short">{{ label }}</span></button></template>
  <p v-if="controller?.message.value==='conflict'" class="notice" role="status">{{ t('visibility.conflict') }}</p>
  <p v-if="controller?.message.value==='denied'" class="notice notice--error" role="alert">{{ t('state.forbidden') }}</p>
  <p v-if="!openDialog&&controller?.message.value==='event_entry_locked'" class="notice notice--error" role="alert">{{ t('events.error.event_entry_locked') }}</p>
  <p v-if="!openDialog&&controller?.message.value==='publication_fields_required'" class="notice notice--error" role="alert">{{ t('error.publicationFieldsRequired') }}</p>
  <Teleport to="body"><div v-if="openDialog" class="modal-backdrop visibility-backdrop" @click.self="close" @keydown="keyboard"><section ref="box" class="modal panel visibility-dialog" role="dialog" tabindex="-1" aria-modal="true" aria-labelledby="visibility-dialog-title">
   <header><h2 id="visibility-dialog-title">{{ t(shareDone?'visibility.share.title':'visibility.title') }}</h2><button type="button" class="btn btn--icon" :disabled="busy" :aria-label="t('visibility.close')" @click="close">×</button></header><p class="visibility-dialog__name" :title="name">{{ name }}</p>
   <p v-if="shareDone" class="muted" role="status">{{ t('visibility.share.hint') }}</p>
   <p v-if="controller?.message.value==='event_entry_locked'" class="notice notice--error" role="alert">{{ t('events.error.event_entry_locked') }}</p>
   <p v-if="controller?.message.value==='publication_fields_required'" class="notice notice--error" role="alert">{{ t('error.publicationFieldsRequired') }}</p>
   <VisibilityPicker :value="value" :event="event" :event-pending="eventPending" :resume-action="controller?.resumeAction.value" :phase="disabled?'saving':phase" :dirty="dirty" :missing="effectiveMissing" :preview-missing="previewMissing" @cover="onCover" :select-public="presetTagPromptSeq" :quota-full="fullQuota" :quota-shared="sharedQuota" :share-url="shareUrl" :share-role="id" :appeal-url="invite||lp('/me/community')" primary @apply="apply" @submit="submit" @cancel-review="controller?.cancelReview()" @check="controller?.check()" @resume="controller?.resume()" @reload="reload" @missing="onMissing"><CreatorSeasonEntry v-if="value&&!value.everPublic" where="editor" /></VisibilityPicker>
   <div class="modal__actions"><button type="button" class="btn" :disabled="busy" @click="close">{{ t(shareDone?'visibility.done':'visibility.close') }}</button></div>
  </section></div></Teleport>
 </div>
</template>
<style scoped>
.author-visibility{display:flex;align-items:center;gap:var(--s-3);flex-wrap:wrap}.author-visibility__state{flex:1;min-width:0}.author-visibility--inline{display:block}.author-visibility--inline h2{margin-bottom:var(--s-3)}.author-visibility__short{font-size:12px;color:var(--text-2)}
.visibility-backdrop{z-index:105}.visibility-dialog{max-height:80dvh;overflow-y:auto;width:100%;max-width:420px}.visibility-dialog header{display:flex;align-items:center;justify-content:space-between;gap:var(--s-3)}.visibility-dialog__name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text-2);margin-bottom:var(--s-4)}
@media(max-width:480px){.visibility-dialog header .btn--icon{width:var(--h-lg);height:var(--h-lg)}.author-visibility:not(.author-visibility--inline)>.btn{width:100%;min-height:var(--h-lg)}.author-visibility__state{flex-basis:100%}}
</style>
