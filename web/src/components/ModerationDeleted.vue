<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { confirmDialog } from "@/lib/confirm";
import { caseError, useCaseRequests, type Removal } from "@/lib/moderation-v2";

const { t, locale } = useI18n();
const { request, identity, reset, signal, track } = useCaseRequests();
const rows = ref<Removal[]>([]);
const after = ref<number>();
const error = ref("");
const busy = ref(false);
const now = ref(Date.now());
const date = computed(() => new Intl.DateTimeFormat(locale.value, {timeZone:"Asia/Taipei", dateStyle:"medium", timeStyle:"medium"}));
const operations = new Map<string,string>();
const tick = setInterval(()=>{ now.value=Date.now(); },1000);
onBeforeUnmount(()=>clearInterval(tick));
const expired = (item:Removal) => item.expiresAt!=null && now.value>=item.expiresAt;
async function load(cursor?:number) {
  reset();
  const run=signal();
  busy.value=true;
  error.value="";
  try {
    const data=await request<{items:Removal[];nextAfter?:number}>("/review/cards/deleted?lang="+locale.value+(cursor?"&after="+cursor:""));
    if(run.aborted)return;
    rows.value=cursor?[...rows.value,...data.items]:data.items;
    after.value=data.nextAfter;
  } catch(err) {
    if(!run.aborted) { error.value=caseError(err); rows.value=[];after.value=undefined; }
  } finally { if(!run.aborted)busy.value=false; }
}
watch(identity,()=>{ rows.value=[];operations.clear();void load(); },{immediate:true,flush:"sync"});
async function restore(item:Removal) {
  if(busy.value || item.state!=="hidden" || !item.canRestore || !item.expiresAt)return;
  const run=signal();
  if(!await track(confirmDialog({
    subject:item.name+" #"+item.cardNumber, title:t("moderationV2.restore"),
    message:t("moderationV2.restoreEffect"),focusCancel:true,confirmText:t("moderationV2.restore"),cancelText:t("dialog.cancel"),
  })) || run.aborted)return;
  now.value=Date.now();
  if(expired(item)){ error.value="moderationV2.expired";return; }
  busy.value=true;
  error.value="";
  const operationId=operations.get(item.removalId) ?? crypto.randomUUID();
  operations.set(item.removalId,operationId);
  try {
    const updated=await request<Removal & {access?:string}>("/review/cards/"+item.cardNumber+"/restore",{removalId:item.removalId,operationId});
    if(run.aborted)return;
    if(updated.removalId!==item.removalId || updated.cardNumber!==item.cardNumber ||
       updated.state==="restored" && updated.access!=="private") throw new Error("restore mismatch");
    Object.assign(item,updated);
  } catch(err) {
    if(!run.aborted) {
      error.value=caseError(err);
      if(error.value==="moderationV2.expired")item.state="purging";
      else if(error.value!=="moderation.error.retry")rows.value=[];
    }
  } finally { if(!run.aborted)busy.value=false; }
}
</script>
<template>
  <section class="deleted" :aria-busy="busy">
    <button class="btn" :disabled="busy" @click="load()">{{ t("review.refresh") }}</button>
    <p v-if="error" class="notice notice--error" role="alert">{{ t(error) }}</p>
    <p v-else-if="!rows.length && !busy" class="notice">{{ t("moderationV2.empty") }}</p>
    <article v-for="item in rows" :key="item.removalId" class="panel removal">
      <strong>#{{ item.cardNumber }} · {{ item.name }}</strong>
      <span v-if="item.hiddenAt">{{ t("moderationV2.deleted") }} · {{ date.format(item.hiddenAt) }}</span>
      <p>{{ item.reason }}</p>
      <p v-if="item.expiresAt">{{ t("moderationV2.expires",{time:date.format(item.expiresAt),n:Math.max(0,Math.ceil((item.expiresAt-now)/86400000))}) }}</p>
      <p v-if="item.state==='restored'||item.state==='restoring'" role="status">{{ t("moderationV2."+item.state) }}</p>
      <p v-else-if="expired(item) || item.state==='purging'" class="notice">{{ t("moderationV2.expired") }}</p>
      <button v-else-if="item.state==='hidden' && item.canRestore && item.expiresAt" data-restore class="btn btn--lg" :disabled="busy" @click="restore(item)">{{ t("moderationV2.restore") }}</button>
      <p v-else class="notice">{{ t("moderationV2.readOnly") }}</p>
    </article>
    <button v-if="after" class="btn" :disabled="busy" @click="load(after)">{{ t("pager.next") }}</button>
  </section>
</template>
<style scoped>
.deleted,.removal { display:grid; gap:var(--s-3); grid-template-columns:minmax(0,1fr); overflow-wrap:anywhere; }
.removal { padding:var(--s-4); }
p { margin:0; }
.btn { justify-self:start; }
</style>
