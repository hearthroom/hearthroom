<script setup lang="ts">
import { vBottomBar } from "@/lib/bottom-bar";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { confirmDialog, confirmForm } from "@/lib/confirm";
import { formatReviewLength } from "@/lib/review-length";
import { dateTime } from "@/lib/format";
import { draftStore } from "@/lib/moderation-drafts";
import { caseError, reviewerName, useCaseRequests, type Action, type CaseView, type Proposal } from "@/lib/moderation-v2";
import RatingMark from "./RatingMark.vue";
import ReviewCardInfo from "./ReviewCardInfo.vue";

const props = defineProps<{
  cardId: string; proposal?: Proposal; groupId?: string; reportId?: string; version?: string;
  editable?: boolean; restricted?: boolean; busy?: boolean; revision?: number;
}>();
const emit = defineEmits<{ busy:[value:boolean]; changed:[proposal:Proposal]; denied:[value:boolean] }>();
const { t, locale } = useI18n();
const { identity, owner, request, reset, signal, track } = useCaseRequests();
const view = shallowRef<CaseView>();
const current = shallowRef<Proposal>();
const error = ref("");
const reading = ref(false);
const writing = ref(false);
const action = ref<Action>();
const reason = ref("");
const authorNote = ref("");
const blocked = ref(false);
const pending = computed(() => current.value?.status === "pending");
const detail = computed(() => view.value?.detail);
const allowed = computed(() => !blocked.value && !reading.value && !props.busy && !writing.value);
const failure = computed(() => ({ card_reward_public_locked: "moderationV2.failedReward", work_access_conflict: "moderationV2.failedConflict" })[current.value?.readOnlyReason ?? ""]);
const decisions = computed(() => !reading.value && !!props.proposal && pending.value && !current.value?.createdByMe && !blocked.value);
const approve = computed(() => decisions.value && !!current.value?.canApprove && !!detail.value);
const actions = computed(() => !props.proposal && !current.value && detail.value && !blocked.value &&
  (!props.groupId || props.editable) ? view.value!.actions.filter(a => a === "delete" || a === "make_private") : []);
const effect = (kind:Action) => t(kind === "delete" ? "moderationV2.deleteEffect" : "moderationV2.privateEffect");
const display = (name?:string) => reviewerName(name) || t("moderationV2.unset");
const title = computed(() => detail.value?.document.roleName || current.value?.name || "—");
const version = computed(() => view.value?.version || props.version || current.value?.version);
const unrelated = computed(() => !!props.groupId && !!current.value &&
  (current.value.version !== view.value?.version || current.value.expectedEpoch !== view.value?.expectedEpoch));
const target = computed(() => t("moderationV2.target",{version:version.value || "—"}));
const unavailable = computed(() => t("moderationV2.unavailable"));
const drafts = computed(() => draftStore(owner.value));
const draftKey = computed(() => view.value && !props.proposal
  ? JSON.stringify(["proposal",props.cardId,props.groupId,props.reportId,view.value.version,view.value.expectedEpoch]) : "");
watch([action,reason,authorNote], () => {
  if (!draftKey.value) return;
  drafts.value.put(draftKey.value, action.value ? {action:action.value,reason:reason.value,message:authorNote.value} : undefined);
},{flush:"sync"});
function cancel() {
  action.value=undefined;
  reason.value=authorNote.value="";
}
let timer:ReturnType<typeof setTimeout>;
let attempt:{signature:string;id:string}|undefined;
function clear() {
  clearTimeout(timer);
  reset();
  view.value=undefined;
  current.value=undefined;
  cancel();
  error.value="";
  reading.value=blocked.value=writing.value=false;
}
watch(writing, value => emit("busy",value), {flush:"sync"});
function denied(message:string) {
  current.value=undefined;
  view.value=undefined;
  blocked.value=true;
  error.value=message;
  emit("denied",true);
}
function update(item:Proposal) {
  current.value=item;
  if (item.status !== "pending") view.value=undefined;
  emit("changed",item);
  if (item.status === "applying" && !props.groupId) {
    clearTimeout(timer);
    timer=setTimeout(()=>void refresh(item),4000);
  }
}
async function refresh(item:Proposal) {
  const run=signal();
  try {
    const fresh=await request<Proposal>("/moderation/proposals/"+encodeURIComponent(item.id));
    if (run.aborted) return;
    if (fresh.id!==item.id || fresh.cardId!==item.cardId || fresh.version!==item.version) return denied("moderationV2.conflict");
    update(fresh);
    return fresh;
  } catch (err) { if (!run.aborted) denied(caseError(err)); }
}
async function load(recheck=false) {
  clear();
  const run=signal();
  emit("denied",true);
  if (props.restricted) return denied("moderation.error.age_verification_required");
  if (props.groupId && !props.reportId) return;

  reading.value=true;
  const path=props.groupId
    ? "card-reports/"+encodeURIComponent(props.groupId)+"/reports/"+encodeURIComponent(props.reportId!)
    : props.proposal ? "proposals/"+encodeURIComponent(props.proposal.id) : "cards/"+encodeURIComponent(props.cardId);
  try {
    if (props.proposal && (recheck || props.proposal.createdByMe || props.proposal.status!=="pending" ||
        !(props.proposal.canApprove || props.proposal.canReject))) {
      const fresh=await refresh(props.proposal);
      if (run.aborted || !fresh || fresh.status!=="pending" || fresh.createdByMe || !(fresh.canApprove || fresh.canReject)) return;
    }
    const item=await request<CaseView>("/moderation/"+path+"/detail");
    if (run.aborted) return;
    if (String(item.cardId)!==props.cardId || (props.proposal && item.proposalId!==props.proposal.id) ||
        (props.groupId && (props.groupId!==item.reportGroupId || props.reportId!==item.reportId))) return denied("moderationV2.denied");
    const linked=item.proposal;
    if (linked && linked.cardId!==item.cardId || props.proposal && (!linked || linked.id!==props.proposal.id ||
        linked.version!==props.proposal.version || linked.expectedEpoch!==props.proposal.expectedEpoch)) return denied("moderationV2.conflict");
    if (linked) update(linked);
    // A linked proposal cannot grant or revoke the handler's independent right to close the report.
    if (run.aborted || !props.groupId && linked && linked.status!=="pending") return;
    emit("denied",false);
    if (item.availability!=="available" || !item.detail) { error.value="moderationV2.missing"; return; }
    if (props.proposal && (item.version!==props.proposal.version || item.expectedEpoch!==props.proposal.expectedEpoch)
        || props.groupId && (!props.version || item.version!==props.version)) { error.value="moderationV2.stale"; return; }
    view.value=item;
    const saved=drafts.value.get(draftKey.value);
    if (saved?.action && actions.value.includes(saved.action as Action)) {
      action.value=saved.action as Action; reason.value=saved.reason ?? ""; authorNote.value=saved.message ?? "";
    }
  } catch (err) { if (!run.aborted) denied(caseError(err)); }
  finally { if (!run.aborted) reading.value=false; }
}
watch([identity,()=>props.cardId,()=>props.groupId,()=>props.reportId,()=>props.version,()=>props.revision,
  ()=>props.restricted,()=>props.proposal?.id,()=>props.proposal?.version],()=>{
  current.value=undefined;
  attempt=undefined;
  void load();
},{immediate:true,flush:"sync"});
function visible() {
  if (!props.groupId && !writing.value && document.visibilityState==="visible") void load(true);
}
onMounted(()=>document.addEventListener("visibilitychange",visible));
onBeforeUnmount(()=>{if(writing.value)emit("busy",false);clearTimeout(timer);document.removeEventListener("visibilitychange",visible);});

type Command = "approve" | "reject" | "withdraw" | "send";
async function submit(command:Command) {
  if (!allowed.value) return;
  const item=current.value;
  const creating=command==="send";
  const kind=creating ? action.value : item?.action;
  if (!kind || (creating && (!actions.value.includes(kind) || !reason.value.trim() || reason.value.length>500 || authorNote.value.length>200))) return;
  if (command==="approve" && !approve.value || command==="reject" && !(decisions.value && item?.canReject) ||
      command==="withdraw" && !(pending.value && item?.createdByMe && item.canWithdraw)) return;
  const run=signal();
  const opts={
    title:t("moderationV2."+(creating?kind:command)),subject:title.value+" #"+props.cardId,
    message:[target.value,command==="reject" ? t("moderationV2.rejectEffect") : command==="withdraw" ? t("moderationV2.withdrawn") : effect(kind),
      creating ? reason.value.trim() : item?.reason, creating ? authorNote.value.trim() : item?.authorNote,
      creating ? t("moderationV2.pending") : ""].filter(Boolean).join("\n"),
    focusCancel:true, danger:command==="approve" && kind==="delete", scrollMessage:true, phraseWrap:true,
    confirmText:t("moderationV2."+command),cancelText:t("dialog.cancel"),
  };
  const confirmed=command==="reject"
    ? await track(confirmForm({...opts, field:{label:t("moderationV2.reply"),multiline:true,maxlength:500}}))
    : await track(confirmDialog(opts));
  if (!confirmed || run.aborted || !allowed.value || creating && !actions.value.includes(kind)) return;
  const base=item ?? view.value!;
  const expected={expectedVersion:base.version,expectedEpoch:base.expectedEpoch};
  const body=creating ? {...expected,cardId:base.cardId,action:kind,reason:reason.value.trim(),authorNote:authorNote.value.trim(),
    ...(props.groupId?{reportId:props.reportId,reportGroupId:props.groupId}:{})}
    : command==="withdraw" ? {} : {...expected,decision:command,...(typeof confirmed==="object"?{note:confirmed.text.trim()}:{})};
  const url="/moderation/proposals"+(creating?"":"/"+encodeURIComponent(item!.id)+(command==="withdraw"?"/withdraw":"/decision"));
  const signature=JSON.stringify([url,body]);
  if (attempt?.signature!==signature) attempt={signature,id:crypto.randomUUID()};
  writing.value=true;
  try {
    const result=await request<Proposal>(url,{...body,operationId:attempt.id});
    if (run.aborted) return;
    if (result.cardId!==base.cardId || result.version!==base.version || (item && result.id!==item.id)) return denied("moderationV2.conflict");
    cancel();
    error.value="";
    update(result);
  } catch (err) { if (!run.aborted) denied(caseError(err)); }
  finally { if (!run.aborted) writing.value=false; }
}
</script>
<template>
  <div class="desk-column reader" :aria-busy="reading">
    <div v-if="reading" class="ghost placeholder" />
    <template v-if="detail">
      <header class="summary">
        <h3>{{ title }}</h3>
        <span class="chip">#{{ cardId }}</span>
        <RatingMark v-if="detail.rating" :rating="detail.rating" variant="chip" />
        <span>{{ target }}</span>
        <span v-if="detail.reviewLength">{{ t("reviewLength.total",formatReviewLength(detail.reviewLength,locale)) }}</span>
        <span v-if="detail.authorName">{{ detail.authorName }}</span>
        <time v-if="detail.submittedAt">{{ dateTime(detail.submittedAt) }}</time>
      </header>
      <p class="description">{{ detail.document.roleDesc }}</p>
      <ReviewCardInfo :info="{...detail, unavailable:{history:unavailable,originality:unavailable,worldbook:detail.worldbookAvailable===false?unavailable:undefined}}" />
    </template>
    <p v-else-if="!reading && !error" class="notice">{{ t('moderationV2.readOnly') }}</p>
    <div v-if="error" class="notice notice--error" role="alert">
      {{ t(error) }}
      <button class="btn btn--sm" :disabled="busy || writing" @click="load(true)">{{ t('review.refresh') }}</button>
    </div>
  </div>
  <div class="desk-column controls">
    <slot />
    <p v-if="unrelated" class="notice">{{ t('moderationV2.pending') }}</p>
    <template v-else-if="current">
      <div v-if="current.status==='failed'" class="notice notice--error" role="alert" data-failed>
        <strong>{{ t('moderationV2.failedEffect') }}</strong>
        <p v-if="failure">{{ t(failure) }}</p>
      </div>
      <div class="summary"><span v-if="current.status!=='failed'" class="notice" role="status">{{ t('moderationV2.'+current.status) }}</span><time>{{ dateTime(current.createdAt) }}</time></div>
      <h3>{{ t(current.action==='delete'?'moderationV2.byDelete':'moderationV2.byPrivate',{name:display(current.createdBy)}) }}</h3>
      <p>{{ target }}</p>
      <strong>{{ t('moderationV2.reason') }}</strong><p class="description">{{ current.reason }}</p>
      <p v-if="current.authorNote" class="description">{{ current.authorNote }}</p>
      <p v-if="pending">{{ effect(current.action) }}</p>
      <p v-if="current.status==='applied' && current.action==='delete' && current.expiresAt" class="notice">
        {{ t('moderationV2.expires',{time:new Intl.DateTimeFormat(locale,{timeZone:'Asia/Taipei',dateStyle:'medium',timeStyle:'medium'}).format(current.expiresAt),n:Math.max(0,Math.ceil((current.expiresAt-Date.now())/86400000))}) }}
      </p>
      <p v-if="current.decidedAt">{{ display(current.decidedBy) }} · {{ dateTime(current.decidedAt) }}</p>
      <p v-if="current.decisionNote" class="description">{{ current.decisionNote }}</p>
      <p v-if="current.readOnlyReason && !current.canApprove && pending" class="notice">{{ t(['version_changed','stale','moderation_version_changed'].includes(current.readOnlyReason)?'moderationV2.stale':'moderationV2.readOnly') }}</p>
      <div v-if="decisions && (current.canApprove || current.canReject)" class="decisions" v-bottom-bar>
        <button class="btn btn--lg" data-decision="reject" :disabled="!allowed || !current.canReject" @click="submit('reject')">{{ t('moderationV2.reject') }}</button>
        <button class="btn btn--lg btn--primary" data-decision="approve" :disabled="!allowed || !approve" @click="submit('approve')">{{ t('moderationV2.approve') }}</button>
      </div>
      <button v-else-if="pending && current.createdByMe && current.canWithdraw && (!groupId || editable)" class="btn" :disabled="!allowed" @click="submit('withdraw')">{{ t('moderationV2.withdraw') }}</button>
      <RouterLink v-else-if="!proposal && pending && !groupId && (current.canApprove || current.canReject)" class="btn" :to="{path:'cases',query:{q:String(current.cardId)}}">{{ t('moderationV2.review') }}</RouterLink>
    </template>
    <template v-else-if="actions.length">
      <h3>{{ t('moderationV2.actions') }}</h3>
      <form v-if="action" class="proposal" @submit.prevent="submit('send')">
        <strong>{{ t('moderationV2.'+action) }}</strong>
        <p>{{ t('moderationV2.pending') }}</p>
        <label>{{ t('moderationV2.reason') }}<textarea v-model="reason" class="input" rows="4" maxlength="500" required autocomplete="off" :disabled="writing" /></label>
        <label>{{ t('moderationV2.note') }}<textarea v-model="authorNote" class="input" rows="2" maxlength="200" autocomplete="off" :disabled="writing" /></label>
        <div class="summary"><button type="button" class="btn" :disabled="writing" @click="cancel">{{ t('dialog.cancel') }}</button>
          <button class="btn btn--primary" :disabled="!allowed || !reason.trim()">{{ t('moderationV2.send') }}</button></div>
      </form>
      <div v-else class="summary">
        <button v-for="a in actions" :key="a" class="btn" :data-propose="a" :disabled="!allowed" @click="action=a">{{ t('moderationV2.'+a) }}</button>
      </div>
    </template>
    <button v-else-if="groupId && editable && !detail" class="btn" disabled>{{ t('moderationV2.propose') }}</button>
    <slot v-if="!blocked && !reading" name="tools" />
  </div>
</template>
<style scoped>
.reader,.controls { overflow-wrap:anywhere; }
.reader :deep(.tabs-bar) { top:0; background:var(--surface); }
h3 { font-size:18px; margin:0; }
.controls h3 { color:var(--accent-text); }
.summary,.decisions { display:flex; flex-wrap:wrap; align-items:center; gap:var(--s-2); }
.summary .chip { white-space:normal; height:auto; }
.description { white-space:pre-wrap; }
.placeholder { min-height:var(--s-8); }
.proposal { display:grid; gap:var(--s-3); }
.decisions .btn--primary { flex:1; }
@media(max-width:760px) {
  .reader:not(:has([role=alert])) + .controls { grid-row:1; }
  .reader:has([role=alert]) { grid-row:1; }
  .decisions { position:fixed; bottom:0; inset-inline:0; z-index:15; padding:var(--s-3) var(--s-4) calc(var(--s-3) + env(safe-area-inset-bottom)); background:color-mix(in srgb,var(--bg) 84%,transparent); backdrop-filter:blur(16px) saturate(1.2); border-top:1px solid var(--line); }
  .decisions .btn { white-space:nowrap; }
  .reader:has(+ .controls .decisions) { padding-bottom:calc(var(--s-8) + env(safe-area-inset-bottom)); }
}
</style>
