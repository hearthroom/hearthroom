<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { confirmDialog, confirmState, confirmTextMatches, settleConfirm, publicationDrafts } from "@/lib/confirm";
import LookupField, { type LookupValue } from "./LookupField.vue";
import PublicationUpdateFields from './PublicationUpdateFields.vue';
import QuotaDeviceHelp from "./QuotaDeviceHelp.vue";
import { parseUpdateIntent, type UpdateIntent } from '../../../shared/card-update';
import { useI18n } from 'vue-i18n';
import { ratingState } from "@/lib/rating";
import { wrapTab } from "@/lib/focus-trap";
import { useLocalePath } from "@/lib/use-locale";

const {t}=useI18n();
const {lp}=useLocalePath();
const box = ref<HTMLElement | null>(null);
const update=ref<UpdateIntent>({updateKind:'minor',updateNote:''});
const busy=ref(false),pending=ref(false),submitError=ref(''),submitQuotaDevice=ref(false),now=ref(Date.now());
const submissionNotSent=ref(false);
const submissionLocked=computed(()=>busy.value||pending.value||submissionNotSent.value);
let cooldownTimer:ReturnType<typeof setTimeout>|undefined;
function changeUpdate(value:UpdateIntent){
 update.value=value;
 const key=confirmState.current?.publication?.key;if(key)publicationDrafts.set(key,{...value});
}
function validUpdate(){
 if(!confirmState.current?.publication)return true;
 if(update.value.updateKind==='minor')return true;
 const next=confirmState.current.publication.nextMajorUpdateAt;
 if(next===undefined||next>now.value)return false;
 try{parseUpdateIntent(update.value);return true;}catch{return false;}
}
async function retryEligibility(){
 const cur=confirmState.current;if(!cur?.publication?.reloadEligibility)return;
 try{const value=await cur.publication.reloadEligibility();if(confirmState.current===cur)Object.assign(cur.publication,value);}catch{if(confirmState.current===cur)cur.publication.nextMajorUpdateAt=undefined;}
}
/** 要照打的字：每次開新彈窗清空 */
const typed = ref("");
/** 選填的那一格：開新彈窗時填上預設值；有 lookup 的那種還帶著對上的編號 */
const fieldText = ref("");
const fieldPick = ref<LookupValue>({ label: "" });
/** 日期欄位：開新彈窗時填上預設值 */
const day = ref("");
/** 勾選框：開新彈窗時回到預設值 */
const checked = ref(false);
const typedOk = computed(() => !!confirmState.current && (!confirmState.current.date || !!day.value) && confirmTextMatches(confirmState.current, typed.value) && validUpdate() && !busy.value && (!confirmState.current.field?.required || !!(confirmState.current.field.lookup?fieldPick.value.label:fieldText.value).trim()));
/** 低權重的危險確認：只在 danger 時生效，非危險確認忽略這個選項。 */
const subdued = computed(() => !!confirmState.current?.danger && confirmState.current.dangerAppearance === "subdued");
async function confirm() {
  const cur = confirmState.current;
  if (!cur || cur.cancelOnly || !typedOk.value || busy.value) return;
  if(cur.valid&&!cur.valid()){settleConfirm(false);return;}
  const text=cur.field?.lookup?fieldPick.value.label:fieldText.value;
  const id=cur.field?.lookup?fieldPick.value.id:undefined;
  const intent=cur.publication?parseUpdateIntent(update.value.updateKind==='major'?update.value:{updateKind:'minor'}):{updateKind:'minor' as const,updateNote:''};
  if(cur.onConfirm){
   busy.value=true;submitError.value='';submitQuotaDevice.value=false;
   try{
    if(pending.value&&cur.onPending){await cur.onPending();return;}
    await cur.onConfirm({text:text.trim(),...(id?{id}:{}),...(cur.date?{date:day.value}:{}),update:intent});
    if(confirmState.current!==cur)return;
    if(cur.valid&&!cur.valid()){settleConfirm(false);return;}
    if(cur.publication)publicationDrafts.delete(cur.publication.key);
   }catch(error){
    if(confirmState.current!==cur)return;
    const e=error as {status?:number;code?:string;reason?:string;message?:string};
    submissionNotSent.value=e.status===503&&e.code==='visibility_sync_pending'&&e.reason==='submission_not_sent';
    pending.value=!submissionNotSent.value&&(error instanceof TypeError||!!e.status&&e.status>=500);
    if(cur.publication)publicationDrafts.set(cur.publication.key,{...update.value,pending:pending.value});
    const quotaExceeded=!pending.value&&e.code==='weekly_quota_exceeded';
    const quotaDevice=quotaExceeded&&e.reason==='device_shared';
    submitQuotaDevice.value=quotaDevice;
    submitError.value=submissionNotSent.value?t('cardUpdate.update.notSent'):pending.value?(cur.pendingText??t('cardUpdate.update.resultPending')):quotaDevice?t('mine.quota.exceededDevice'):quotaExceeded?t('mine.quota.exceeded'):e.code==='update_notification_cooldown'?t('cardUpdate.update.noticeLimit'):cur.failureText??(e.message||t('cardUpdate.update.submitFailed'));
    if(e.code==='update_notification_cooldown')await retryEligibility();
    return;
   }finally{if(confirmState.current===cur)busy.value=false;}
  }
  settleConfirm(true,typed.value,text,id,cur.check?checked.value:undefined,cur.publication?intent:undefined);
}
/** 開啟前的焦點：關掉時還回去，鍵盤使用者不會掉到頁面開頭 */
let restore: HTMLElement | null = null;

watch(() => confirmState.current, async (cur) => {
  if (!cur) { restore?.focus?.(); restore = null; return; }
  restore = document.activeElement as HTMLElement | null;
  submissionNotSent.value=false;
  busy.value=false;pending.value=!!(cur.publication&&publicationDrafts.get(cur.publication.key)?.pending);submitError.value=pending.value?t('cardUpdate.update.resultPending'):'';submitQuotaDevice.value=false;
  update.value=cur.publication?{...(publicationDrafts.get(cur.publication.key)??{updateKind:'minor',updateNote:''})}:{updateKind:'minor',updateNote:''};
  typed.value = "";
  fieldText.value = cur.field?.initial ?? "";
  checked.value = cur.check?.initial ?? false;
  day.value = cur.date?.initial ?? "";
  fieldPick.value = { label: cur.field?.initial ?? "", ...(cur.field?.initialId ? { id: cur.field.initialId } : {}) };
  await nextTick();
  // 要照打的字：焦點直接進打字框；多選一直排焦點落在安全主按鈕（絕不落在 subdued 破壞動作）；其他破壞性動作先站在取消鍵上
  const pick = cur.choices?.length
    ? (cur.choices.some((c) => c.tone === "primary") ? "[data-choice-tone='primary']" : "[data-cancel]")
    : cur.publication
      ? "[data-update-choice=minor]"
      : cur.requireText
        ? "[data-typed]"
        : (cur.danger || cur.focusCancel) && !cur.single
          ? "[data-cancel]"
          : "[data-confirm]";
  box.value?.querySelector<HTMLElement>(pick)?.focus();
});

watch(()=>confirmState.current?.publication?.nextMajorUpdateAt,(next)=>{
 if(cooldownTimer)clearTimeout(cooldownTimer);now.value=Date.now();
 if(next&&next>now.value)cooldownTimer=setTimeout(()=>{now.value=Date.now();},next-now.value);
});
function onKey(e: KeyboardEvent) {
  if (!confirmState.current || ratingState.current) return;
  if (e.key === "Escape") { e.preventDefault(); if(!busy.value)settleConfirm(false); return; }
  // 焦點只在彈窗裡繞（沿用原本的範圍，並含求助連結 a[href]）
  wrapTab(e, box.value, "a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex='0']");
}
onMounted(() => {
  document.addEventListener("keydown", onKey);
  if (import.meta.env.DEV) (window as unknown as { __confirmDialog: typeof confirmDialog }).__confirmDialog = confirmDialog;
});
onBeforeUnmount(() => { document.removeEventListener("keydown", onKey);if(cooldownTimer)clearTimeout(cooldownTimer); });
</script>

<template>
  <Teleport to="body">
    <div v-if="confirmState.current" v-show="!(busy && ratingState.current)" class="dlg-backdrop" @click.self="!busy && settleConfirm(false)">
      <div ref="box" class="dlg panel" :class="{ 'dlg--danger-subdued': subdued, 'dlg--choices': !!confirmState.current.choices?.length, 'dlg--publication': !!confirmState.current.publication,'dlg--scroll-message':confirmState.current.scrollMessage,'dlg--phrase-wrap':confirmState.current.phraseWrap }" role="alertdialog" aria-modal="true" aria-labelledby="dlg-title" aria-describedby="dlg-msg">
        <h2 id="dlg-title" class="dlg__title">{{ confirmState.current.title ?? confirmState.current.message }}</h2>
        <p v-if="confirmState.current.subject" class="dlg__subject">{{confirmState.current.subject}}</p>
        <p v-if="confirmState.current.lead" class="dlg__msg">{{confirmState.current.lead}}</p>
        <div v-if="confirmState.current.consequences" class="dlg__scope">
          <p id="dlg-msg" class="dlg__msg">{{confirmState.current.message}}</p>
          <ul class="dlg__consequences"><li v-for="item in confirmState.current.consequences" :key="item">{{item}}</li></ul>
        </div>
        <p v-else-if="confirmState.current.title" id="dlg-msg" class="dlg__msg" :tabindex="confirmState.current.scrollMessage?0:undefined">{{ confirmState.current.message }}</p>
        <p v-if="confirmState.current.warning"><strong>{{confirmState.current.warning}}</strong></p>
        <ul v-if="confirmState.current.items?.length" class="dlg__items" :class="{ 'dlg__items--long': confirmState.current.items.length > 5 }"><li v-for="(item,index) in confirmState.current.items" :key="index"><img v-if="item.image" :src="item.image" alt="" /><span>{{ item.name }}<small v-if="item.note">{{ item.note }}</small></span><a v-if="item.link" class="btn btn--sm dlg__item-link" :href="lp(item.link.to)" target="_blank" :aria-label="`${item.link.text} ${item.name}`">{{ item.link.text }}</a></li><li v-if="confirmState.current.moreText" class="subtle">{{ confirmState.current.moreText }}</li></ul>
        <p v-if="confirmState.current.hint" class="subtle">{{confirmState.current.hint}}</p>
        <PublicationUpdateFields v-if="confirmState.current.publication" :model-value="update" @update:model-value="changeUpdate" :next-major-update-at="confirmState.current.publication.nextMajorUpdateAt" :update-cooldown-exempt="confirmState.current.publication.updateCooldownExempt" :now="now" :disabled="submissionLocked" @retry="retryEligibility" />
        <div v-if="submitError" class="notice notice--error dlg__error" role="alert">
          <span>{{ submitError }}</span>
          <QuotaDeviceHelp v-if="submitQuotaDevice" />
        </div>
        <!-- 要讓人複製的東西：一整塊可全選，點一下就選起來 -->
        <code v-if="confirmState.current.detail" class="dlg__detail" tabindex="0" @click="($event.target as HTMLElement).ownerDocument.getSelection()?.selectAllChildren($event.target as Node)">{{ confirmState.current.detail }}</code>
        <!-- 要照打的字：打對了確認鍵才亮；Enter 也只在打對時算數 -->
        <label v-if="confirmState.current.requireText" class="dlg__typed">
          <span class="dlg__typed-hint">{{ $t("dialog.typeToConfirm", { text: confirmState.current.requireText }) }}</span>
          <input v-model="typed" :disabled="busy || confirmState.current.cancelOnly" class="input" type="text" autocomplete="off" spellcheck="false" data-typed
                 :placeholder="confirmState.current.placeholder ?? confirmState.current.requireText"
                 @keydown.enter.prevent="confirm" />
        </label>
        <label v-if="confirmState.current.date" class="dlg__field" :inert="submissionLocked">
          <span class="dlg__field-label">{{ confirmState.current.date.label }}</span>
          <input v-model="day" class="input" type="date" required data-date />
          <span v-if="confirmState.current.date.hint" class="subtle">{{ confirmState.current.date.hint }}</span>
        </label>
        <!-- 選填的一格字（例如原作）：Enter 不送出，送出仍要按確認鍵 -->
        <label v-if="confirmState.current.field" class="dlg__field" :inert="submissionLocked">
          <span class="dlg__field-label">{{ confirmState.current.field.label }}</span>
          <LookupField v-if="confirmState.current.field.lookup" v-model="fieldPick" :lookup="confirmState.current.field.lookup" :placeholder="confirmState.current.field.placeholder" :maxlength="confirmState.current.field.maxlength" :label="confirmState.current.field.label" />
          <textarea v-else-if="confirmState.current.field.multiline" v-model="fieldText" class="input" rows="4" autocomplete="off" data-field :required="confirmState.current.field.required" :placeholder="confirmState.current.field.placeholder" :maxlength="confirmState.current.field.maxlength" />
          <input v-else v-model="fieldText" class="input" type="text" autocomplete="off" data-field
                 :placeholder="confirmState.current.field.placeholder" :maxlength="confirmState.current.field.maxlength" @keydown.enter.prevent="confirm" />
          <span v-if="confirmState.current.field.hint" class="subtle">{{ confirmState.current.field.hint }}</span>
        </label>
        <label v-if="confirmState.current.check" class="dlg__check">
          <input v-model="checked" type="checkbox" data-check />
          <span class="dlg__check-text">{{ confirmState.current.check.label }}<span v-if="confirmState.current.check.hint" class="dlg__check-hint">{{ confirmState.current.check.hint }}</span></span>
        </label>
        <div v-if="confirmState.current.choices?.length" class="dlg__actions dlg__actions--stack">
          <button v-for="choice in confirmState.current.choices" :key="choice.value" type="button" class="btn"
                  :class="choice.tone === 'primary' ? 'btn--primary' : choice.tone === 'subdued' ? 'dlg__subdued' : ''"
                  :data-choice="choice.value" :data-choice-tone="choice.tone ?? 'default'"
                  :disabled="busy" @click="settleConfirm(true, '', choice.value)">
            {{ choice.label }}
          </button>
          <button v-if="!confirmState.current.single" type="button" class="btn" data-cancel :disabled="busy" @click="settleConfirm(false)">
            {{ confirmState.current.cancelText ?? $t("dialog.cancel") }}
          </button>
        </div>
        <div v-else class="dlg__actions">
          <button v-if="!confirmState.current.single" class="btn" data-cancel :disabled="busy" @click="settleConfirm(false)">
            {{ confirmState.current.cancelText ?? $t("dialog.cancel") }}
          </button>
          <button v-if="!confirmState.current.cancelOnly" class="btn" :class="subdued ? 'dlg__subdued' : confirmState.current.danger ? 'btn--danger-solid' : confirmState.current.plain ? '' : 'btn--primary'" data-confirm
                  :disabled="!typedOk" @click="confirm">
            <span v-if="busy && confirmState.current.busyText" class="dlg__spinner" aria-hidden="true" />{{ pending && confirmState.current.onPending ? confirmState.current.pendingConfirmText ?? t("cardUpdate.update.checkResult") : busy && confirmState.current.busyText ? confirmState.current.busyText : pending ? confirmState.current.pendingConfirmText ?? t("cardUpdate.update.checkResult") : submitError && confirmState.current.retryText ? confirmState.current.retryText : confirmState.current.confirmText ?? $t("dialog.confirm") }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* 110 而不是 100：確認框是從別的全頁浮層（世界書條目、正則規則、素材庫，都是 100）裡叫出來的。
   同為 100 時誰後掛到 body 誰在上，而這個元件掛在 App 一開始，永遠輸給後開的浮層。 */
.dlg-backdrop {
  position: fixed; inset: 0; z-index: 110;
  display: grid; place-items: center; padding: var(--s-5);
  background: rgba(16, 16, 24, 0.45);
  backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px);
  animation: fade var(--dur) var(--ease);
}
.dlg {
  width: min(400px, 100%);
  grid-template-columns: minmax(0, 1fr);
  padding: var(--s-5) var(--s-5) var(--s-4);
  display: grid; gap: var(--s-3);
  box-shadow: 0 0 0 1px var(--line), var(--shadow-md);
  animation: pop var(--dur-slow) var(--ease);
}
/* 標題與內文可能帶使用者或作者給的長字（卡名、項目 key）：不斷行會把框撐得比畫面還寬 */
.dlg > * { min-width: 0; }
.dlg--publication { width:min(420px,100%); max-height:calc(100dvh - var(--s-6)); overflow-y:auto; }
.dlg--publication .dlg__actions { min-width:0; }
.dlg__title { font-size: 16px; font-weight: 600; line-height: 1.4; overflow-wrap: anywhere; }
.dlg__msg { font-size: 14px; line-height: 1.6; color: var(--text-2); overflow-wrap: anywhere; }
.dlg__items { display:grid; gap:var(--s-2); list-style:none; padding:0; max-height:max(160px,calc(100dvh - 400px)); overflow-y:auto; overscroll-behavior:contain; }
.dlg__items--long { border-block:1px solid var(--line); padding-block:var(--s-2); }
.dlg__items li { display:flex; align-items:center; gap:var(--s-3); min-width:0; }
.dlg__items img { width:28px; height:36px; object-fit:cover; border-radius:var(--r-sm); flex:none; }
.dlg__items span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.dlg__item-link { flex:none; margin-inline-start:auto; }
.dlg__items small { display:block; color:var(--text-2); font-size:13px; line-height:1.5; white-space:normal; overflow-wrap:anywhere; }
.dlg__spinner { width:14px; height:14px; border:2px solid currentColor; border-right-color:transparent; border-radius:var(--r-pill); animation:dlg-spin var(--dur-slow) linear infinite; }
@keyframes dlg-spin { to { transform:rotate(360deg); } }
@media(prefers-reduced-motion:reduce) { .dlg__spinner { animation:none; } }
.dlg--scroll-message { max-height:calc(100dvh - var(--s-6)); }
.dlg--scroll-message .dlg__msg { max-height:max(120px,calc(100dvh - 300px));overflow-y:auto;overscroll-behavior:contain;white-space:pre-wrap; }
.dlg__detail {
  display: block; padding: 10px 12px;
  border-radius: var(--r-sm); background: var(--surface-2);
  font: 12.5px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--text);
  overflow-wrap: anywhere; user-select: all; cursor: text;
}
.dlg__subject{padding:var(--s-3);background:var(--surface-2);border-radius:var(--r-sm);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.dlg__scope{display:grid;gap:var(--s-2)}
.dlg__consequences{margin:0;padding-left:var(--s-5);font-size:14px;line-height:1.7}
.dlg__typed { display: grid; gap: 6px; }
.dlg__typed-hint { font-size: 12.5px; color: var(--text-3); }
.dlg__typed .input { width: 100%; }
.dlg__actions { display: flex; justify-content: flex-end; gap: var(--s-2); margin-top: var(--s-1); }
.dlg__actions--stack { flex-direction: column; justify-content: flex-start; }
.dlg__actions--stack .btn {
  width: 100%;
  white-space: normal;
  line-height: 1.3;
  min-height: var(--h-md);
  height: auto;
  padding: 8px 16px;
  text-align: center;
}

@keyframes fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes pop { from { opacity: 0; transform: translateY(8px) scale(0.98); } to { opacity: 1; transform: none; } }

@media (max-width: 480px) {
  .dlg-backdrop { place-items: end center; padding: var(--s-3); padding-bottom: calc(var(--s-3) + env(safe-area-inset-bottom)); }
  .dlg { width: 100%; }
  .dlg__item-link { height: var(--h-lg); }
  .dlg__actions { flex-direction: column-reverse; }
  .dlg__actions .btn { width: 100%; height: var(--h-lg); }
  /* 低權重的危險確認：取消在上、破壞動作在下，不讓它成為最上方最醒目的按鈕 */
  .dlg--danger-subdued .dlg__actions { flex-direction: column; }
  /* 多選一直排：保持主安全按鈕在最上、次要破壞動作在中、取消在最下 */
  .dlg__actions--stack { flex-direction: column; }
  .dlg__actions--stack .btn { min-height: var(--h-lg); height: auto; padding: 10px 16px; font-size: 14.5px; }
}
/* 危險確認與多選確認按語言換行；多選說明文字不用 text-wrap: pretty，讓內文用滿框寬。 */
.dlg--danger-subdued:lang(ko), .dlg--choices:lang(ko) { word-break: keep-all; }
.dlg--danger-subdued:lang(ja), .dlg--choices:lang(ja) { word-break: auto-phrase; }
.dlg--danger-subdued:lang(ko) .dlg__title, .dlg--danger-subdued:lang(ko) .dlg__msg,
.dlg--choices:lang(ko) .dlg__title, .dlg--choices:lang(ko) .dlg__msg { word-break: keep-all; }
.dlg--phrase-wrap:lang(ko) :is(.dlg__title, .dlg__msg, .dlg__items, .subtle) { word-break: keep-all; }
.dlg--phrase-wrap:lang(ja) :is(.dlg__title, .dlg__msg, .dlg__items, .subtle) { word-break: auto-phrase; }
.dlg--phrase-wrap .dlg__msg { text-wrap: pretty; }
/* 低權重的破壞動作：透明底、警示色字與細框；hover 只加淡色，不變實心紅 */
.dlg__subdued { background: transparent; color: var(--danger); border-color: color-mix(in srgb, var(--danger) 55%, transparent); }
.dlg__subdued:hover:not(:disabled) { background: color-mix(in srgb, var(--danger) 10%, transparent); color: var(--danger); border-color: var(--danger); }
.dlg__field { display: grid; gap: 6px; text-align: left; }
.dlg__check { display: flex; align-items: flex-start; gap: var(--s-2); min-height: var(--h-sm); font-size: 14px; line-height: 1.5; cursor: pointer; }
.dlg__check input { flex: none; width: 18px; height: 18px; margin: 2px 0 0; accent-color: var(--accent-btn); }
.dlg__check-text { display: grid; gap: 2px; }
.dlg__check-hint { font-size: 12px; color: var(--text-3); white-space: pre-line; }
.dlg__field-label { font-size: 13px; color: var(--text-2); }
.dlg__error { display: grid; justify-items: start; gap: 2px; }
.dlg__error:lang(ko) { word-break: keep-all; }
.dlg__error:lang(ja) { word-break: auto-phrase; }
</style>
