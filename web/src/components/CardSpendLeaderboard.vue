<script setup lang="ts">
import {computed,nextTick,onBeforeUnmount,ref,watch} from 'vue';
import {useI18n} from 'vue-i18n';
import {useSession} from '@/lib/session';
import {useLocalePath} from '@/lib/use-locale';
import {useRoute} from 'vue-router';
import {loginPath} from '@/lib/login-return';
import {wrapTab} from '@/lib/focus-trap';
import {BoardError,fetchSpendBoard,formatCredits,isAnonymous,type SpendBoard} from '@/lib/spend-leaderboard';
import {hourMinute,localDate,monthDayTime} from '@/lib/format';
import SpendPlayer from './SpendPlayer.vue';
import SpendAvatar from './SpendAvatar.vue';
import LeaderboardPrivacy from './LeaderboardPrivacy.vue';
/** summary：不論視窗寬度都畫前三名＋我的名次＋整寬按鈕（對話頁卡片資訊面板裡用，卡片頁照視窗寬度切換）。 */
const props=defineProps<{cardId:string;playUrl?:string;layout?:'auto'|'summary'}>();
const {t,locale}=useI18n(),session=useSession(),{lp}=useLocalePath(),route=useRoute();
const board=ref<SpendBoard|null>(null),loading=ref(false),showLoading=ref(false),error=ref(false),moreError=ref(false);
const open=ref(false),privacy=ref(false),dialog=ref<HTMLElement|null>(null);
const podiumWidth=ref(0),mobileTop=ref<HTMLElement|null>(null),mobileTitle=ref<HTMLElement|null>(null),mobileAvatars=ref(0);
let mobileObserver:ResizeObserver|null=null;
const titleId='spend-board-'+crypto.randomUUID();
let generation=0,opener:HTMLElement|null=null,overflow='',background:HTMLElement|null=null,previousInert=false;
let sheetObserver:ResizeObserver|null=null;
let again:ReturnType<typeof setTimeout>|undefined;
// The board can arrive without the author's own figure when it took too long to read.
const authorUnavailable=computed(()=>board.value?.selfState==='author'&&board.value.authorCredits===undefined);
const mine=computed(()=>{
 if(!board.value)return t('spendBoard.'+(error.value?'shortError':'shortLoading'));
 if(authorUnavailable.value)return t('spendBoard.authorUnavailable');
 const b=board.value;
 return b.self?t('spendBoard.myRank',{rank:b.self.rank}):t('spendBoard.'+({guest:'guest',author:'author',test:'test',ranked:'shortUnranked',unranked:'shortUnranked'}[b.selfState]));
});
// The rank and the on-board row come from the saved board; viewerCredits is the
// viewer's spend right now, so it can be ahead of (or, after a refund, behind) that row.
const liveCredits=computed(()=>board.value&&['ranked','unranked'].includes(board.value.selfState)?board.value.viewerCredits:undefined);
// The author's own spend sits beside the board; it never takes a rank.
const ownCredits=computed(()=>liveCredits.value??board.value?.self?.credits??board.value?.authorCredits);
const pending=computed(()=>!board.value?.self&&liveCredits.value!==undefined&&liveCredits.value!=='0');
// Include the date when the last update was on another day.
const boardTime=computed(()=>{
 const at=board.value?.updatedAt;if(!at)return null;
 void locale.value;
 return localDate(at)===localDate(Date.now())?hourMinute(at):monthDayTime(at);
});
const updateLabel=computed(()=>boardTime.value?t('spendBoard.updated',{time:boardTime.value}):null);
const amount=(credits:string)=>t('spendBoard.'+(credits==='1'?'pointsAmountOne':'pointsAmount'),{points:formatCredits(credits,locale.value)});
const authorSpent=computed(()=>board.value?.authorCredits===undefined?null:t('spendBoard.authorSpent',{amount:amount(board.value.authorCredits)}));
const summaryMine=computed(()=>authorSpent.value??mine.value);
const compactMine=computed(()=>authorSpent.value??(board.value?.selfState==='test'?t('spendBoard.excluded'):mine.value));
function fitMobileAvatars(){
 if(!mobileTop.value||!mobileTitle.value)return;
 const available=mobileTop.value.clientWidth-mobileTitle.value.getBoundingClientRect().width-8;
 mobileAvatars.value=Math.max(0,Math.min(3,Math.floor((available-4)/40)));
}
watch(mobileTop,element=>{mobileObserver?.disconnect();if(element){mobileObserver=new ResizeObserver(fitMobileAvatars);mobileObserver.observe(element);fitMobileAvatars()}});
watch(locale,async()=>{await nextTick();fitMobileAvatars()});
const podium=computed(()=>{
 if(!board.value||board.value.total<3||!dialog.value||!podiumWidth.value)return false;
 const context=document.createElement('canvas').getContext('2d');if(!context)return false;
 context.font=`12px ${getComputedStyle(dialog.value).fontFamily}`;
 const width=(podiumWidth.value-16)/3-8;
 return board.value.list.slice(0,3).every(p=>formatCredits(p.credits,locale.value).length<=16&&context.measureText(t('spendBoard.'+(p.credits==='1'?'pointsAmountOne':'pointsAmount'),{points:formatCredits(p.credits,locale.value)})).width<=width);
});
/**
 * auto：進頁或換卡時自己讀的那一次。失敗就等 5–8 秒再讀一次，期間維持載入中；最多一次，每次重讀都可能讓伺服器重新加總。
 * 等這麼久是因為伺服器超過 5 秒沒算完時，有機會在背景算完並暫存，太早重讀會白等。
 */
async function load(more=false,auto=false){
 const id=props.cardId,current=more?generation:++generation;
 let waiting=false;
 clearTimeout(again);
 if(!more)board.value=null;
 loading.value=true;error.value=false;moreError.value=false;
 const timer=setTimeout(()=>{if(current===generation)showLoading.value=true},200);
 try{
  const value=await fetchSpendBoard(id,await session.accessToken()??undefined,more?board.value?.nextOffset??0:0);
  if(current!==generation||id!==props.cardId)return;
  // A later page may come without the viewer's own figure; the one already shown still stands.
  board.value=more&&board.value?{...value,list:[...board.value.list,...value.list],authorCredits:value.authorCredits??board.value.authorCredits,viewerCredits:value.viewerCredits??board.value.viewerCredits}:value;
 }catch(e){
  if(current!==generation)return;
  if(more)moreError.value=true;
  // 明確的 4xx 再讀也一樣；其餘是伺服器忙或斷線
  else if(auto&&!(e instanceof BoardError&&e.status<500)){waiting=showLoading.value=true;again=setTimeout(()=>void load(),5000+Math.random()*3000);}
  else error.value=true;
 }
 finally{clearTimeout(timer);if(current===generation&&!waiting){loading.value=false;showLoading.value=false;}}
}
async function show(event?:Event){
 opener=event?.currentTarget instanceof HTMLElement?event.currentTarget:document.activeElement instanceof HTMLElement?document.activeElement:null;open.value=true;privacy.value=false;
 document.addEventListener('keydown',keydown);
 overflow=document.documentElement.style.overflow;document.documentElement.style.overflow='hidden';
 background=document.getElementById('app');if(background){previousInert=background.inert;background.inert=true;}
 await nextTick();dialog.value?.querySelector<HTMLButtonElement>('button')?.focus();
 const scroll=dialog.value?.querySelector<HTMLElement>('.spend-sheet__scroll');
 if(scroll){sheetObserver=new ResizeObserver(entries=>{podiumWidth.value=entries[0]?.contentRect.width??0});sheetObserver.observe(scroll);}
 void load();
}
function close(){
 open.value=false;privacy.value=false;document.removeEventListener('keydown',keydown);document.documentElement.style.overflow=overflow;
 sheetObserver?.disconnect();sheetObserver=null;podiumWidth.value=0;
 if(background)background.inert=previousInert;
 opener?.focus();background=null;
}
function keydown(e:KeyboardEvent){
 if(e.defaultPrevented||!open.value)return;
 const modal=e.target instanceof Element?e.target.closest('[aria-modal="true"]'):null;
 if(modal&&modal!==dialog.value)return;
 if(e.key==='Escape'){e.preventDefault();close()}
 else if(e.key==='Tab'&&!dialog.value?.contains(document.activeElement)){e.preventDefault();dialog.value?.querySelector<HTMLButtonElement>('button')?.focus()}
 else wrapTab(e,dialog.value,'button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),[tabindex="0"]');
}
watch(()=>[props.cardId,session.me?.accountNumId],()=>{if(open.value)close();void load(false,true)},{immediate:true});
onBeforeUnmount(()=>{mobileObserver?.disconnect();generation++;clearTimeout(again);if(open.value)close()});
</script>
<template>
 <section class="panel spend-summary" :class="{'spend-summary--always':layout==='summary'}" :aria-label="t('spendBoard.title')">
  <h2>{{ t('spendBoard.title') }}</h2>
  <p v-if="updateLabel" class="spend-updated">{{ updateLabel }}</p>
  <p v-if="showLoading" class="spend-summary__status" role="status">{{ t('spendBoard.load') }}</p>
  <div v-else-if="error" class="notice notice--error spend-summary__error" role="alert"><span>{{ t('spendBoard.shortError') }}</span><button type="button" class="btn btn--sm" @click="load()">{{ t('spendBoard.retry') }}</button></div>
  <ol v-else-if="board?.list.length" class="spend-list"><li v-for="player in board.list.slice(0,3)" :key="player.rank"><SpendPlayer :player="player" /></li></ol>
  <p v-else-if="board">{{ t('spendBoard.shortEmpty') }}</p>
  <p v-if="board" class="spend-summary__mine">{{ summaryMine }}</p>
  <p v-if="liveCredits!==undefined" class="spend-summary__live"><i18n-t keypath="spendBoard.spent" tag="span" scope="global"><template #amount><b>{{ amount(liveCredits) }}</b></template></i18n-t>{{ ' ' }}<span class="spend-live">{{ t('spendBoard.live') }}</span></p>
  <button class="btn btn--lg" type="button" @click="show">{{ t('spendBoard.full') }}</button>
 </section>
 <div v-if="layout!=='summary'" class="spend-mobile">
  <div ref="mobileTop" class="spend-mobile__top"><strong ref="mobileTitle">{{ t('spendBoard.title') }}</strong><span v-if="board?.list.length&&mobileAvatars" class="spend-mobile__avatars" aria-hidden="true"><SpendAvatar v-for="player in board.list.slice(0,mobileAvatars)" :key="player.rank" :player="player" /></span></div>
  <span class="spend-mobile__mine">{{ compactMine }}</span><button type="button" class="btn btn--ghost btn--lg" @click="show">{{ t('spendBoard.view') }}</button>
 </div>
 <Teleport to="body"><div v-if="open" class="spend-backdrop" @click.self="close">
  <section ref="dialog" class="spend-sheet panel" role="dialog" aria-modal="true" :aria-labelledby="titleId">
   <header :class="{'spend-sheet__settings-head':privacy}"><button v-if="privacy" type="button" class="btn btn--ghost btn--lg btn--icon" :aria-label="t('spendBoard.back')" @click="privacy=false"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="m14 6-6 6 6 6"/></svg></button><h2 :id="titleId">{{ t('spendBoard.'+(privacy?'privacySettings':'title')) }}</h2><button type="button" class="btn btn--ghost btn--lg btn--icon" :aria-label="t('spendBoard.'+(privacy?'closePrivacy':'close'))" @click="close"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button></header>
   <div class="spend-sheet__scroll">
    <LeaderboardPrivacy v-if="privacy" :card-id="cardId" @saved="load()" />
    <template v-else>
     <p class="spend-description">{{ t('spendBoard.desc') }} <span>{{ t('spendBoard.totalScope') }}</span></p>
     <p v-if="board" class="spend-meta">{{ t('spendBoard.'+(board.total===1?'countOne':'countMany'),{count:board.total}) }}<span v-if="updateLabel">{{ updateLabel }}</span></p>
     <div v-if="error" class="notice notice--error" role="alert"><p>{{ t('spendBoard.errorTitle') }}</p><button class="btn btn--lg" @click="load()">{{ t('spendBoard.retry') }}</button></div>
     <div v-else-if="showLoading&&!board" class="spend-skeleton" role="status"><span>{{ t('spendBoard.load') }}</span><div v-for="n in 3" :key="n" class="ghost" /></div>
     <template v-else-if="board">
      <ol v-if="podium" class="spend-podium" :aria-label="t('spendBoard.topThree')"><li v-for="player in board.list.slice(0,3)" :key="player.rank"><SpendPlayer :player="player" podium /></li></ol>
      <ol class="spend-list" :start="podium?4:1"><li v-for="player in board.list.slice(podium?3:0)" :key="player.rank"><SpendPlayer :player="player" /></li></ol>
      <div v-if="!board.total" class="spend-empty"><h3>{{ t('spendBoard.emptyTitle') }}</h3><p>{{ t('spendBoard.'+(pending?'pending':'emptyDesc')) }}</p><a v-if="playUrl" class="btn btn--lg" :href="playUrl">{{ t('spendBoard.play') }}</a></div>
      <p v-if="moreError" role="alert">{{ t('spendBoard.errorTitle') }}</p>
      <button v-if="board.nextOffset!==null" type="button" class="btn btn--lg spend-more" :disabled="loading" @click="load(true)">{{ t('spendBoard.'+(loading?'load':moreError?'retry':'more')) }}</button>
     </template>
     <div class="spend-rules"><p>{{ t('spendBoard.pointsSources') }} {{ t('spendBoard.refundRule') }}</p><p>{{ t('spendBoard.rule') }}</p></div>
    </template>
   </div>
   <footer v-if="!privacy" class="spend-mine" :class="{'spend-mine--wide':ownCredits&&formatCredits(ownCredits,locale).length>12}">
    <div><p>{{ mine }}{{ board?.self&&boardTime?' ':'' }}<small v-if="board?.self&&boardTime">{{ t('spendBoard.rankAsOf',{time:boardTime}) }}</small></p><span v-if="liveCredits!==undefined" class="spend-mine__live"><i18n-t keypath="spendBoard.spent" tag="span" scope="global"><template #amount><b>{{ amount(liveCredits) }}</b></template></i18n-t>{{ ' ' }}<span class="spend-live">{{ t('spendBoard.live') }}</span></span><span v-else-if="ownCredits" class="spend-mine__amount">{{ amount(ownCredits) }}</span><span v-if="pending" class="spend-mine__hint">{{ t('spendBoard.pending') }}</span></div>
    <button v-if="board?.privacy" type="button" class="btn btn--ghost btn--lg spend-mine__privacy" :aria-label="t('spendBoard.'+(isAnonymous(board.privacy)?'openPrivacyAnonymous':'openPrivacyPublic'))" @click="privacy=true"><span>{{ t('spendBoard.'+(isAnonymous(board.privacy)?'shortAnonymous':'shortPublic')) }}</span><span>{{ t('spendBoard.privacySettings') }}</span></button>
    <a v-else-if="board?.selfState==='guest'" class="btn btn--lg" :href="lp(loginPath(route?.fullPath??'/cards/'+cardId))">{{ t('spendBoard.signin') }}</a>
   </footer>
  </section>
 </div></Teleport>
</template>
<style scoped>
.spend-summary{padding:var(--s-4);min-width:0}.spend-summary h2{font-size:16px;margin:0 0 var(--s-3)}.spend-summary h2:has(+.spend-updated){margin-bottom:0}.spend-updated{font-size:12px;line-height:1.5;color:var(--text-3);margin:var(--s-1) 0 var(--s-3)}.spend-list,.spend-podium{list-style:none;padding:0;margin:0}.spend-list{display:grid;gap:var(--s-1)}.spend-summary__mine{font-size:13px;line-height:1.6;color:var(--text-2);margin:var(--s-3) 0}.spend-summary__mine:has(+.spend-summary__live){margin-bottom:0}.spend-summary__live{font-size:13px;line-height:1.6;color:var(--text-2);margin:0 0 var(--s-3);font-variant-numeric:tabular-nums}.spend-summary__live b,.spend-mine__live b{font-weight:600;color:var(--text);white-space:nowrap}.spend-live{display:inline-flex;align-items:center;gap:var(--s-1);padding:0 var(--s-2);min-height:20px;border-radius:var(--r-pill);background:var(--success-soft);color:var(--text);font-size:12px;font-weight:600;line-height:1.4;white-space:nowrap;vertical-align:baseline}.spend-live::before{content:"";width:6px;height:6px;border-radius:50%;background:var(--success)}.spend-summary>.btn{width:100%;white-space:normal;height:auto;min-height:var(--h-lg)}.spend-mobile{display:none}.spend-backdrop{position:fixed;inset:0;z-index:100;background:color-mix(in srgb,var(--text) 24%,transparent);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);display:flex;align-items:flex-end;justify-content:center}.spend-sheet{display:grid;grid-template-rows:auto minmax(0,1fr) auto;width:min(100%,640px);max-height:92vh;max-height:92dvh;border-radius:24px 24px 0 0;box-shadow:var(--shadow-md);overflow:hidden;padding-bottom:env(safe-area-inset-bottom)}.spend-sheet header{display:flex;align-items:center;gap:var(--s-2);padding:var(--s-3) var(--s-4);border-bottom:1px solid var(--line)}.spend-sheet header h2{font-size:18px;font-weight:600;flex:1;min-width:0;margin:0;overflow-wrap:anywhere}.spend-sheet .btn--icon{width:var(--h-lg);flex:none}.spend-sheet__scroll{overflow-y:auto;overscroll-behavior:contain;padding:var(--s-4);min-height:0}.spend-description{font-size:14px;line-height:1.6;margin:0 0 var(--s-2)}.spend-description>span{display:block;color:var(--text-2);font-size:13px}.spend-meta{font-size:12px;line-height:1.6;color:var(--text-3);display:flex;flex-wrap:wrap;gap:var(--s-1) var(--s-3);margin:0 0 var(--s-4)}.spend-podium{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:var(--s-2);align-items:end;margin:var(--s-4) 0}.spend-podium>li:first-child{grid-column:2;grid-row:1}.spend-podium>li:nth-child(2){grid-column:1;grid-row:1}.spend-podium>li:nth-child(3){grid-column:3;grid-row:1}.spend-rules{font-size:12px;line-height:1.6;color:var(--text-2);margin-top:var(--s-4)}.spend-rules p{margin:var(--s-2) 0 0}.spend-mine{display:flex;flex-wrap:nowrap;align-items:center;justify-content:space-between;gap:var(--s-3);margin:var(--s-2) var(--s-4);padding:var(--s-1) var(--s-3);border-radius:var(--r-md);background:var(--surface-2);min-height:var(--h-lg)}.spend-mine>div{min-width:0;flex:1 1 0;overflow-wrap:anywhere}.spend-mine p{font-size:14px;font-weight:600;margin:0;line-height:1.5}.spend-mine p small{font-size:12px;font-weight:400;color:var(--text-3);white-space:nowrap}.spend-mine__amount{display:block;white-space:nowrap;font-size:13px;font-variant-numeric:tabular-nums;color:var(--text-2)}.spend-mine__live{display:block;font-size:13px;line-height:1.5;color:var(--text-2);font-variant-numeric:tabular-nums}.spend-mine__hint{display:block;font-size:12px;line-height:1.5;color:var(--text-3)}.spend-mine:lang(ja),.spend-summary:lang(ja){word-break:auto-phrase}.spend-mine:lang(ko),.spend-summary:lang(ko){word-break:keep-all}.spend-mine__privacy{display:flex;flex-direction:column;align-items:flex-end;gap:var(--s-1);flex:none;height:auto;min-height:var(--h-lg);font-size:12px;line-height:1.3;max-width:50%;white-space:normal;text-align:right}.spend-mine__privacy>span:first-child{color:var(--text-2)}.spend-empty{padding:var(--s-5) 0;text-align:center;line-height:1.6}.spend-empty h3{font-size:16px;margin:0}.spend-empty p{color:var(--text-2)}.spend-more{display:flex;margin:var(--s-4) auto 0}.spend-skeleton{display:grid;gap:var(--s-3)}.spend-skeleton .ghost{height:56px;border-radius:var(--r-sm)}
.spend-sheet header.spend-sheet__settings-head{display:grid;grid-template-columns:44px minmax(0,1fr) 44px}.spend-sheet header.spend-sheet__settings-head h2{overflow-wrap:normal;word-break:normal}.spend-mine--wide{display:grid;grid-template-columns:minmax(0,1fr) auto;row-gap:var(--s-1)}.spend-mine--wide>div{display:contents}.spend-mine--wide>div>p{grid-column:1;grid-row:1}.spend-mine--wide>div>span{grid-column:1/-1;grid-row:2}.spend-mine--wide>div>.spend-mine__hint{grid-row:3}.spend-mine--wide .spend-mine__privacy{grid-column:2;grid-row:1;max-width:none}
.spend-summary__status{margin:0 0 var(--s-3)}.spend-summary__error{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:var(--s-2);margin-bottom:var(--s-3)}
@media(max-width:820px){.spend-summary:not(.spend-summary--always){display:none}.spend-mobile{grid-area:spend;display:grid;grid-template-columns:minmax(0,1fr) max-content;grid-template-rows:auto auto;align-items:center;column-gap:var(--s-2);row-gap:0;padding:var(--s-2) var(--s-1) var(--s-2) var(--s-3);border-radius:var(--r-md);background:var(--surface);border:1px solid var(--line);width:100%;max-width:100%;font-size:13px}.spend-mobile__top{grid-column:1;grid-row:1;display:flex;align-items:center;gap:var(--s-2);min-width:0}.spend-mobile__top>strong{font-size:14px;flex:none}.spend-mobile__avatars{display:flex;flex:none;gap:var(--s-3);padding:var(--s-1) var(--s-2)}.spend-mobile__avatars>.spend-avatar{width:28px;height:28px;}.spend-mobile__mine{grid-column:1;grid-row:2;min-width:0;color:var(--text-2);overflow-wrap:anywhere}.spend-mobile>.btn{grid-column:2;grid-row:1/3;font-size:13px;padding-inline:var(--s-2);white-space:nowrap;height:auto;min-height:var(--h-lg)}}
</style>
