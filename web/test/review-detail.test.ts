import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {createApp,nextTick,type App} from 'vue';
import {createRouter,createMemoryHistory} from 'vue-router';
import {createPinia} from 'pinia';
import {applyLocale,i18n,LOCALE_CODES} from '../src/lib/i18n';
import {confirmState,settleConfirm} from '../src/lib/confirm';
import {OPENING_SANDBOX,openingSrcdoc,OPENING_MESSAGE_TYPE} from 'stage-common/opening-page';
const api=vi.hoisted(()=>({claimReview:vi.fn(async()=>({})),fetchReviewDetail:vi.fn(),fetchReviewQueue:vi.fn(async()=>({items:[],claimTtlMs:1})),fetchReviewOriginality:vi.fn(),fetchReviewDiff:vi.fn(),releaseReview:vi.fn(),stampReview:vi.fn(),holdReview:vi.fn(),unholdReview:vi.fn(),withdrawReopen:vi.fn(),correctReviewDecision:vi.fn(),updateReviewTags:vi.fn(),fetchReviewAuthorCards:vi.fn(),fetchReviewAuthorActivity:vi.fn(),dropReview:vi.fn(async()=>({caseId:'k1'})),restoreReview:vi.fn(async()=>({restored:true})),markReviewAuthor:vi.fn(),fetchReviewGroup:vi.fn(),dropReviewBatch:vi.fn(),restoreReviewBatch:vi.fn(),ApiError:class extends Error{constructor(readonly status:number,message:string,readonly code='',readonly reviewLength?:unknown){super(message);}}}));
vi.mock('../src/lib/api',()=>api);
const capabilities=vi.hoisted(()=>vi.fn());
vi.mock('../src/lib/community',async original=>({...await original<object>(),communityRequest:capabilities}));
// AI 的建議自己讀網路：這裡 AI 一律還沒審完，決定區照一般流程（無 AI 對照）。AI 那一側由 review-ai.test.ts 管
vi.mock('../src/lib/review-ai-api',async(original)=>({...await original<object>(),fetchReviewAi:async()=>({suggestions:[],inaccurate:false})}));
/** 定案回應：AI 還沒審，記成無 AI 對照 */
const stampSaved=(verdict:'approve'|'reject')=>({id:'s1',status:verdict==='approve'?'approved':'rejected',cardStatus:verdict==='approve'?'approved':'rejected',stamps:{approve:verdict==='approve'?1:0,required:1},finalSource:'human_no_ai'});
vi.mock('../src/lib/session',()=>({useSession:()=>({accessToken:async()=> 'local-reviewer'})}));
import Page from '../src/pages/ReviewDetailPage.vue';
let app:App,el:HTMLElement;
let inactive=false;
beforeEach(async()=>{
 if(inactive)api.fetchReviewDetail.mockRejectedValue(new api.ApiError(410,'review no longer active'));
 else api.fetchReviewDetail.mockRejectedValueOnce(new api.ApiError(409,i18n.global.t('state.requestFailed'),'claim this submission first')).mockRejectedValue(new Error('detail unavailable'));
 el=document.createElement('div');document.body.append(el);const router=createRouter({history:createMemoryHistory(),routes:[{path:'/review/:id',component:Page}]});await router.push('/review/s1');app=createApp(Page).use(createPinia()).use(router).use(i18n);app.mount(el);
});
afterEach(()=>{app.unmount();el.remove();vi.resetAllMocks();});
// 2026-11-02：直接開連結撞到「請先領取」時自動再領一次，不再停在一顆領取鈕前
it('claims automatically after opening an unclaimed submission, then retries its detail',async()=>{
 await vi.waitFor(()=>expect(api.claimReview).toHaveBeenCalledWith('s1','local-reviewer'));
 await vi.waitFor(()=>expect(api.fetchReviewDetail).toHaveBeenCalledTimes(2));
 expect(api.claimReview).toHaveBeenCalledTimes(1);
});

it('explains a submission another reviewer holds and only offers the way back to the queue',async()=>{
 app.unmount();api.claimReview.mockClear();
 api.fetchReviewDetail.mockReset().mockRejectedValue(new api.ApiError(409,'x','claim this submission first'));
 api.claimReview.mockRejectedValueOnce(new api.ApiError(409,'x','claimed by another reviewer'));
 const router=createRouter({history:createMemoryHistory(),routes:[{path:'/review/:id',component:Page},{path:'/review',component:{template:'<p>Queue</p>'}}]});await router.push('/review/s1');app=createApp(Page).use(createPinia()).use(router).use(i18n);app.mount(el);
 await vi.waitFor(()=>expect(el.querySelector('[data-claim-taken]')?.textContent).toContain(i18n.global.t('review.claim.otherNote')));
 expect(el.querySelector('[data-claim-taken] a')?.getAttribute('href')).toBe('/review');
 expect([...el.querySelectorAll('button')].some(b=>b.textContent?.trim()===i18n.global.t('review.action.claim'))).toBe(false);
 expect(api.claimReview).toHaveBeenCalledTimes(1);
});

it('terminal review link explains expiry and returns to the queue',async()=>{
 app.unmount(); inactive=true;api.fetchReviewDetail.mockRejectedValue(new api.ApiError(410,'review no longer active'));
 const router=createRouter({history:createMemoryHistory(),routes:[{path:'/review/:id',component:Page},{path:'/review',component:{template:'<p>Queue</p>'}}]});await router.push('/review/s1');app=createApp(Page).use(createPinia()).use(router).use(i18n);app.mount(el);
 await vi.waitFor(()=>expect(el.textContent).toContain(i18n.global.t('review.inactive')));
 expect(el.querySelector('a')?.getAttribute('href')).toBe('/review');inactive=false;
});

it('explains a Provider-taken-down re-review and leaves a way back to the queue', async () => {
 app.unmount();
 api.claimReview.mockClear();
 const message = i18n.global.t('review.providerReopenPaused');
 api.fetchReviewDetail.mockReset().mockRejectedValue(new api.ApiError(409, message, 'review_reopen_provider_blocked'));
 const router = createRouter({history:createMemoryHistory(),routes:[{path:'/review/:id',component:Page},{path:'/review',component:{template:'<p>Queue</p>'}}]});
 await router.push('/review/s1');
 app = createApp(Page).use(createPinia()).use(router).use(i18n);
 app.mount(el);
 await vi.waitFor(() => expect(el.textContent).toContain(message));
 expect(el.querySelector('a[href="/review"]')).toBeTruthy();
 expect(api.claimReview).not.toHaveBeenCalled();
});

it('a reviewer reopening a card they already decided sees it read-only, without a claim prompt',async()=>{
 app.unmount();
 const empty={personaChars:0,worldbookEntryCount:0,worldbookEnabledCount:0,worldbookConstantCount:0,worldbookChars:0,worldbookConstantChars:0,estimatedConstantTokens:0,estimatedMaxTokens:0};
 api.fetchReviewDetail.mockReset().mockResolvedValue({
  submission:{id:'s1',kind:'first',status:'approved',contentHash:'version:v1',submittedAt:1,rating:null,claimedByMe:false,stampedByMe:true,required:1,stamps:[{verdict:'approve',note:'',at:2}]},
  card:{id:'100001',roleId:'r1'},
  detail:{partial:true,closed:true,document:{roleName:'Night Detective',roleDesc:'',roleAvatar:'',roleBackground:'',roleTag:'[]',userName:'',roleDetailDesc:'',roleType:'',roleSex:'',roleSpeech:'',language:'',talkExample:'',roleOutputContract:''},
   greetings:{welcome:'',alternates:[],prologue:[]},worldbook:null,worldbookAvailable:false,
   authorAsset:{rules:[],mountTrigger:'',mountLayer:'',pageMode:'classic',status:'',version:0},
   hashes:{card:'',welcome:'',worldbook:'',authorAsset:'',content:'version:v1'},costProfile:empty},
 });
 const router=createRouter({history:createMemoryHistory(),routes:[{path:'/review/:id',component:Page}]});await router.push('/review/s1');app=createApp(Page).use(createPinia()).use(router).use(i18n);app.mount(el);
 await vi.waitFor(()=>expect(el.textContent).toContain(i18n.global.t('review.closedPartial')));
 // 回頭看自己審過的單：結果卡，不是可以再填的決定區
 expect(el.querySelector('[data-result-card]')).toBeTruthy();
 expect(el.textContent).toContain(i18n.global.t('review.result.now.approved'));
 expect(el.querySelector('#review-note')).toBeNull();
 expect(el.textContent).not.toContain(i18n.global.t('review.claimFirst'));
 expect([...el.querySelectorAll('button')].some(b=>b.textContent===i18n.global.t('review.action.claim'))).toBe(false);
});

const pendingDetail=(stamps:{verdict:'approve'|'reject';note:string;at:number}[]=[])=>({
 submission:{id:'s1',kind:'re',status:'pending',contentHash:'version:v2',submittedAt:1,rating:null,claimedByMe:true,stampedByMe:false,claimGeneration:'g1',required:1,stamps},
 card:{id:'100001',roleId:'r1',tags:['冒險']},
 detail:{partial:false,document:{roleName:'Night Detective',roleDesc:'',roleAvatar:'',roleBackground:'',roleTag:'["冒險"]',userName:'',roleDetailDesc:'',roleType:'',roleSex:'',roleSpeech:'',language:'zh-Hant',talkExample:'',roleOutputContract:''},
  greetings:{welcome:'',alternates:[],prologue:[]},worldbook:null,worldbookAvailable:false,
  authorAsset:{rules:[],mountTrigger:'',mountLayer:'',pageMode:'classic',status:'',version:0},
  hashes:{card:'',welcome:'',worldbook:'',authorAsset:'',content:'version:v2'},
  costProfile:{personaChars:0,worldbookEntryCount:0,worldbookEnabledCount:0,worldbookConstantCount:0,worldbookChars:0,worldbookConstantChars:0,estimatedConstantTokens:0,estimatedMaxTokens:0}},
});
it('identifies the event on the submission and returns to the entries queue',async()=>{
 const detail=pendingDetail();
 api.fetchReviewDetail.mockReset().mockResolvedValue({...detail,submission:{...detail.submission,event:{id:"cup",title:"Christmas event"}}});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-event-chip]')?.textContent).toContain("Christmas event"));
 expect(el.querySelector('.eyebrow a')?.getAttribute('href')).toContain('/review/entries');
 expect(el.querySelector('[data-decide-choices]')?.textContent).toContain(i18n.global.t('events.review.approveHint'));
 expect(el.querySelector('[data-decide-choices]')?.textContent).not.toContain(i18n.global.t('reviewV2.decide.approveHint'));
});
const remount=async()=>{
 app.unmount();
 const router=createRouter({history:createMemoryHistory(),routes:[{path:'/review/:id',component:Page}]});await router.push('/review/s1');app=createApp(Page).use(createPinia()).use(router).use(i18n);app.mount(el);
};
// 審卡 V2 決定區：三個選項都不預選，選了才展開；送出鈕跟著選項換
type Choice='approve'|'reject'|'drop';
const radio=(value:Choice)=>el.querySelector<HTMLInputElement>(`[data-decide-choices] input[name=decide][value=${value}]`);
const choose=async(value:Choice)=>{
 const input=radio(value);
 expect(input,`radio ${value}`).toBeTruthy();
 expect(input!.disabled,`radio ${value} disabled`).toBe(false);
 input!.click();
 expect(input!.checked).toBe(true);
 await vi.waitFor(()=>expect(el.querySelector(`[data-submit-${value}]`)).toBeTruthy());
};
const submit=(value:Choice)=>el.querySelector<HTMLButtonElement>(`[data-submit-${value}]`);
const reason=(code:string)=>el.querySelector<HTMLInputElement>(`[data-reason-picker] input[data-reason="${code}"]`);
const typeNote=(text:string)=>{const n=el.querySelector<HTMLTextAreaElement>('#review-note')!;n.value=text;n.dispatchEvent(new Event('input'));return n;};

it('reveals a focused review tab before activation without changing the selected section', async () => {
 api.fetchReviewDetail.mockReset().mockResolvedValue(pendingDetail());
 await remount();
 // 九格都在分頁條上（owner 2026-11-02：不收進「更多」；審卡 V2 加了「紀錄」）
 await vi.waitFor(()=>expect(el.querySelectorAll('.tabs button')).toHaveLength(9));
 const tabs=el.querySelectorAll<HTMLButtonElement>('.tabs button');
 const reveal=vi.fn();
 tabs[4].scrollIntoView=reveal;
 tabs[4].focus();
 await vi.waitFor(()=>expect(reveal).toHaveBeenCalledWith({block:'nearest',inline:'nearest'}));
 expect(tabs[0].getAttribute('aria-pressed')).toBe('true');
 expect(tabs[4].getAttribute('aria-pressed')).toBe('false');
});

// 審卡 V2 第二批：更新與駁回後重送多一格「更新內容」，排第一、預設選它，第一次打開才讀差異；首次送審與重新審核沒有這一格
it('an update opens on its changes tab and reads the diff once; a first submission has no changes tab',async()=>{
 const base=pendingDetail();
 api.fetchReviewDiff.mockResolvedValue({state:'no_base'});
 api.fetchReviewDetail.mockReset().mockResolvedValue({...base,submission:{...base.submission,type:'update',attempt:2,previous:{status:'approved',note:'',submittedAt:1,decidedAt:2}}});
 await remount();
 await vi.waitFor(()=>expect(el.querySelectorAll('.tabs button')).toHaveLength(10));
 const tabs=()=>[...el.querySelectorAll<HTMLButtonElement>('.tabs button')];
 expect(tabs()[0].textContent?.trim()).toBe(i18n.global.t('review.section.changes'));
 expect(tabs()[0].getAttribute('aria-pressed')).toBe('true');
 await vi.waitFor(()=>expect(el.querySelector('[data-changes-pane] [data-diff-state="no_base"]')).toBeTruthy());
 expect(api.fetchReviewDiff).toHaveBeenCalledTimes(1);
 expect(api.fetchReviewDiff).toHaveBeenCalledWith('s1','local-reviewer');
 // 切走再切回來不重讀
 tabs()[1].click();
 await vi.waitFor(()=>expect(tabs()[1].getAttribute('aria-pressed')).toBe('true'));
 tabs()[0].click();
 await vi.waitFor(()=>expect(tabs()[0].getAttribute('aria-pressed')).toBe('true'));
 expect(api.fetchReviewDiff).toHaveBeenCalledTimes(1);

 api.fetchReviewDiff.mockClear();
 api.fetchReviewDetail.mockReset().mockResolvedValue({...base,submission:{...base.submission,kind:'first',type:'first',attempt:1,previous:null}});
 await remount();
 await vi.waitFor(()=>expect(el.querySelectorAll('.tabs button')).toHaveLength(9));
 expect(tabs().some(b=>b.textContent?.trim()===i18n.global.t('review.section.changes'))).toBe(false);
 // 新卡照舊先看開場白（對話）
 expect(tabs().find(b=>b.getAttribute('aria-pressed')==='true')?.textContent?.trim()).toBe(i18n.global.t('editor.section.dialogue'));
 expect(el.querySelector('[data-changes-pane]')).toBeNull();
 expect(api.fetchReviewDiff).not.toHaveBeenCalled();

 api.fetchReviewDetail.mockReset().mockResolvedValue({...base,submission:{...base.submission,type:'reopen',reopen:true}});
 await remount();
 await vi.waitFor(()=>expect(el.querySelectorAll('.tabs button')).toHaveLength(9));
 expect(api.fetchReviewDiff).not.toHaveBeenCalled();
});

// AI 為主（ui-ai-first.md）：AI 還沒審完時「AI 審卡」區塊只有一行，決定區照一般流程、不預選，一步定案（無 AI 對照），不跳確認
it('with the AI still reviewing, the AI block is one line and the decision is the usual one-step flow with no preselection',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(pendingDetail());
 api.stampReview.mockResolvedValue(stampSaved('approve'));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-ai-pending]')).toBeTruthy());
 expect(el.querySelector('[data-ai-pending]')!.textContent).toBe(i18n.global.t('reviewAi.first.pending'));
 expect(el.querySelector('[data-steps]')).toBeNull();
 expect(el.querySelector('[data-ai-default]')).toBeNull();
 expect(el.querySelector('[data-ai-option]')).toBeNull();
 expect([...el.querySelectorAll<HTMLInputElement>('[data-decide-choices] input')].some((r)=>r.checked)).toBe(false);
 await choose('approve');
 const approve=()=>submit('approve')!;
 expect(approve().textContent?.trim()).toBe(i18n.global.t('reviewAi.first.submit.approve'));
 expect(el.querySelector('[data-ai-submit-hint]')).toBeNull();
 approve().click();
 await vi.waitFor(()=>expect(api.stampReview).toHaveBeenCalledWith('s1','local-reviewer',{generation:'g1',finalSource:'human_no_ai',verdict:'approve',note:''}));
 expect(confirmState.current).toBeNull();
});

it('clears the old actionable submission immediately while the next route detail is still loading',async()=>{
 app.unmount();
 let release!:(value:any)=>void;
 api.fetchReviewDetail.mockReset().mockImplementation((id:string)=>id==='s1'?Promise.resolve(pendingDetail()):new Promise(resolve=>{release=resolve;}));
 const router=createRouter({history:createMemoryHistory(),routes:[{path:'/review/:id',component:Page}]});
 await router.push('/review/s1');
 app=createApp({template:'<router-view />'}).use(createPinia()).use(router).use(i18n);app.mount(el);
 await vi.waitFor(()=>expect(el.querySelector('[data-decide-choices]')).toBeTruthy());
 await choose('reject');
 await vi.waitFor(()=>expect(el.querySelector('#review-note')).toBeTruthy());
 await router.push('/review/s2');
 await vi.waitFor(()=>expect(api.fetchReviewDetail).toHaveBeenCalledWith('s2','local-reviewer'));
 await vi.waitFor(()=>expect(el.querySelector('[data-decide-choices]')).toBeNull());
 expect(el.querySelector('#review-note')).toBeNull();
 expect(confirmState.current).toBeNull();
 release({...pendingDetail(),submission:{...pendingDetail().submission,id:'s2'}});
});

const correctionFailures=[
 ['review_correction_reward_pending','review.correction.rewardPending'],
 ['review_correction_unknown','review.correction.unknown'],
];
const readFailures=[
 [503,'temporary_failure','state.loadFailed'],
 [502,'unexpected_upstream_reason','state.loadFailed'],
 [0,'private network diagnostic','state.loadFailed'],
 [401,'unauthorized','auth.expired'],
 [403,'reviewer_required','state.forbidden'],
 [403,'age_verification_required','error.ageVerificationRequired'],
 [400,'invalid_arguments','error.invalidArguments'],
 [404,'snapshot not found','state.notFound'],
 [410,'review no longer active','review.inactive'],
 [409,'claim this submission first','review.claimFirst'],
] as const;
it.each(correctionFailures.flatMap(([code,key])=>readFailures.map(([status,readCode,readKey])=>({code,key,status,readCode,readKey}))))('keeps $code and subsequent $readCode read failures localized and actionable',async({code,key,status,readCode,readKey})=>{
 const detail=pendingDetail();
 api.fetchReviewDetail.mockReset().mockResolvedValue({...detail,submission:{...detail.submission,status:'approved',canCorrect:true,claimedByMe:false,stampedByMe:true}});
 api.correctReviewDecision.mockRejectedValue(new api.ApiError(503,'request failed',code));
 await remount();
 const action=()=>[...el.querySelectorAll('button')].find(b=>b.textContent?.trim()===i18n.global.t('review.correction.action'))!;
 await vi.waitFor(()=>expect(action()).toBeTruthy());action().click();
 await vi.waitFor(()=>expect(el.querySelector('#correction-note')).toBeTruthy());
 const input=el.querySelector<HTMLTextAreaElement>('#correction-note')!;
 input.value='The setting needs more detail.';input.dispatchEvent(new Event('input',{bubbles:true}));
 await vi.waitFor(()=>expect([...el.querySelectorAll('button')].filter(b=>b.textContent?.trim()===i18n.global.t('review.correction.action')).at(-1)?.disabled).toBe(false));
 [...el.querySelectorAll('button')].filter(b=>b.textContent?.trim()===i18n.global.t('review.correction.action')).at(-1)!.click();
 await vi.waitFor(()=>expect(confirmState.current).toBeTruthy());
 expect(confirmState.current!.message).toContain(i18n.global.t('review.confirm.row',{label:i18n.global.t('review.correction.reason'),value:'The setting needs more detail.'}));
 settleConfirm(true);
 await vi.waitFor(()=>expect(api.correctReviewDecision).toHaveBeenCalledTimes(1));
 await vi.waitFor(()=>expect(el.querySelector('.verdict [role="alert"]')?.textContent).toContain(i18n.global.t(key)));
 const notice=el.querySelector<HTMLElement>('.verdict [role="alert"]')!;
 await vi.waitFor(()=>expect(document.activeElement).toBe(notice));
 expect(input.value).toBe('The setting needs more detail.');
 api.fetchReviewDetail.mockRejectedValueOnce(status?new api.ApiError(status,'diagnostic ('+readCode+')',readCode):new Error(readCode));
 notice.querySelector('button')!.click();
 await vi.waitFor(()=>expect(el.querySelector('.verdict [role="alert"]')?.textContent).toContain(i18n.global.t(readKey)));
 expect(el.querySelector('.verdict [role="alert"]')!.textContent).not.toContain(readCode);
 await vi.waitFor(()=>expect(document.activeElement).toBe(el.querySelector('.verdict [role="alert"]')));
 expect(api.correctReviewDecision).toHaveBeenCalledTimes(1);
 expect(input.value).toBe('The setting needs more detail.');
 el.querySelector<HTMLButtonElement>('.verdict [role="alert"] button')!.click();
 await vi.waitFor(()=>expect(el.querySelector('.verdict [role="alert"]')).toBeNull());
 expect(api.fetchReviewDetail).toHaveBeenCalledTimes(4);
 expect(api.correctReviewDecision).toHaveBeenCalledTimes(1);
});

it('the reviewer holding the claim fixes a missing tag and the page shows the saved tags',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(pendingDetail());
 api.updateReviewTags.mockResolvedValue({tags:['冒險','倫理']});
 await remount();
 await vi.waitFor(()=>expect(el.textContent).toContain(i18n.global.t('review.tags.edit')));
 [...el.querySelectorAll('button')].find(b=>b.textContent?.trim()===i18n.global.t('review.tags.edit'))!.click();
 await vi.waitFor(()=>expect(el.querySelector('.picker')).toBeTruthy());
 [...el.querySelectorAll<HTMLButtonElement>('.picker button')].find(b=>b.textContent?.trim()==='倫理')!.click();
 await vi.waitFor(()=>expect([...el.querySelectorAll('button')].some(b=>b.textContent?.trim()===i18n.global.t('review.tags.save'))).toBe(true));
 [...el.querySelectorAll('button')].find(b=>b.textContent?.trim()===i18n.global.t('review.tags.save'))!.click();
 await vi.waitFor(()=>expect(api.updateReviewTags).toHaveBeenCalledWith('s1','local-reviewer',{tags:['冒險','倫理'],fandom:'',generation:'g1'}));
 await vi.waitFor(()=>expect(el.textContent).toContain(i18n.global.t('review.tags.author',{tags:'冒險'})));
});

it('a long rejection note sits in its own block instead of a fixed-height chip',async()=>{
 const long='第一點：數值要整數化。\n'.repeat(40);
 const detail=pendingDetail([{verdict:'approve',note:'',at:1,mine:true} as any,{verdict:'reject',note:long,at:2}]);
 api.fetchReviewDetail.mockReset().mockResolvedValue({...detail,submission:{...detail.submission,claimedByMe:false,stampedByMe:true}});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-other-stamps] .record__note')).toBeTruthy());
 expect(el.querySelector('[data-other-stamps] .record__note')!.textContent).toBe(long);
 expect([...el.querySelectorAll('.chip')].some(c=>c.textContent?.includes('第一點'))).toBe(false);
});

// owner 2026-10-10：審核頁加一個分頁看作者自填的分級問卷，對照內容是不是他說的那樣
it('shows the author\'s rating answers in their own tab, including the types the author said are absent',async()=>{
 const detail=pendingDetail();
 api.fetchReviewDetail.mockReset().mockResolvedValue({...detail,submission:{...detail.submission,rating:'PG15',ratingDescriptors:['violence'],ratingAnswers:{version:1,topics:{violence:'violence.bloody',romance:'romance.dating'},other:'other.none'}}});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('.head .rating-chip--PG15')).toBeTruthy());
 [...el.querySelectorAll('.tabs button')].find(b=>b.textContent?.trim()===i18n.global.t('review.section.rating'))!.click();
 await vi.waitFor(()=>expect(el.querySelector('[data-rating-answers] [data-rating-mark] img')?.getAttribute('src')).toBe('/rating/gsrr-PG15.png'));
 const pane=el.querySelector<HTMLElement>('[data-rating-answers]')!;
 expect(pane.textContent).toContain('血腥的攻擊或殺戮，未達殘虐程度');
 expect(pane.textContent).toContain('與角色戀愛、交往或結婚的玩法');
 expect(pane.textContent).toContain(i18n.global.t('review.rating.notPicked'));
});

it('explains that a submission from before the questionnaire only has the general or adult choice',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(pendingDetail());
 await remount();
 await vi.waitFor(()=>expect(el.textContent).toContain(i18n.global.t('review.section.rating')));
 [...el.querySelectorAll('.tabs button')].find(b=>b.textContent?.trim()===i18n.global.t('review.section.rating'))!.click();
 await vi.waitFor(()=>expect(el.querySelector('[data-rating-answers]')?.textContent).toContain(i18n.global.t('review.rating.legacy')));
});

it('shows the two server-calculated parts, strict minimum and informational opening count before the content tabs',async()=>{
 const detail=pendingDetail();
 const length={persona:2000,constantWorldbook:1001,total:3001,required:3001,remaining:0,eligible:true,welcome:99};
 api.fetchReviewDetail.mockReset().mockResolvedValue({...detail,detail:{...detail.detail,reviewLength:length}});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-review-length]')).toBeTruthy());
 const text=el.querySelector('[data-review-length]')!.textContent!;
 expect(text).toContain(i18n.global.t('reviewLength.persona',{persona:'2,000'}));
 expect(text).toContain(i18n.global.t('reviewLength.constantWorldbook',{constantWorldbook:'1,001'}));
 expect(text).toContain(i18n.global.t('reviewLength.total',{total:'3,001',required:'3,001'}));
 expect(text).toContain(i18n.global.t('reviewLength.eligible'));
 expect(text).toContain(i18n.global.t('reviewLength.welcome',{welcome:'99'}));
});

it('shows unknown counts for older or closed reviews without classifying them as insufficient',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(pendingDetail());
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-review-length]')).toBeTruthy());
 const text=el.querySelector('[data-review-length]')!.textContent!;
 expect(text).toContain(i18n.global.t('reviewLength.unavailable'));
 expect(text).not.toContain(i18n.global.t('reviewLength.ineligible'));
});

it('a resubmitted card shows which submission it is and the previous rejection; first submissions show neither',async()=>{
 const base=pendingDetail();
 api.fetchReviewDetail.mockReset().mockResolvedValue({...base,submission:{...base.submission,attempt:3,previous:{status:'rejected',note:'開場白還是空的\n世界書太長',submittedAt:Date.UTC(2026,10,1,8),decidedAt:Date.UTC(2026,10,1,9)}}});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-attempt]')?.textContent?.trim()).toBe(i18n.global.t('review.attempt',{n:3})));
 const previous=el.querySelector('[data-previous-submission]')!;
 expect(previous.querySelector('summary')?.textContent?.trim()).toBe(i18n.global.t('review.previous.rejected',{reason:'開場白還是空的\n世界書太長'}));
 expect(previous.textContent).toContain(i18n.global.t('review.previous.submittedAt',{time:''}).trim());

 api.fetchReviewDetail.mockReset().mockResolvedValue({...base,submission:{...base.submission,attempt:2,previous:{status:'approved',note:'',submittedAt:1,decidedAt:2}}});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-previous-submission]')?.textContent).toContain(i18n.global.t('review.previous.approved')));
 expect(el.querySelector('[data-previous-submission] summary')).toBeNull();

 api.fetchReviewDetail.mockReset().mockResolvedValue({...base,submission:{...base.submission,attempt:1,previous:null}});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-decide-choices]')).toBeTruthy());
 expect(el.querySelector('[data-attempt]')).toBeNull();
 expect(el.querySelector('[data-previous-submission]')).toBeNull();
});

// 審核工具第一批（2026-11-02）：字數門檻、常用理由、盲審、結果卡、讀卡分頁
const withLength=(total:number,extra:Record<string,unknown>={})=>{
 const d=pendingDetail();
 return {...d,submission:{...d.submission,...extra},detail:{...d.detail,reviewLength:{persona:total,constantWorldbook:0,total,required:3001,remaining:Math.max(0,3001-total),eligible:total>=3001,welcome:0}}};
};
const button=(text:string)=>[...el.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.textContent?.trim()===text);

it('3,000 counted characters: approve is disabled with the gap explained; reject stays available',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(withLength(3000));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-approve-blocked]')).toBeTruthy());
 // 「通過」選項與送出鈕都不能按，差額寫在決定區
 expect(radio('approve')!.disabled).toBe(true);
 const approve=submit('approve')!;
 expect(approve.disabled).toBe(true);
 expect(approve.getAttribute('aria-describedby')).toBe('approve-blocked');
 expect(el.querySelector('#approve-blocked')!.textContent).toBe(i18n.global.t('review.decide.approveBlocked',{total:'3,000',gap:'1'}));
 // 駁回照樣可以：「有效字數不足」自動勾著、不能取消，其他理由不必再選
 await choose('reject');
 const count=reason('content.min_length')!;
 expect(count.checked).toBe(true);
 expect(count.disabled).toBe(true);
 count.click();
 expect(count.checked).toBe(true);
 expect(el.querySelector('[data-reason-preview]')?.textContent).toContain(i18n.global.t('review.reasons.content.min_length.name'));
 // 作者會看到的改法帶著實際字數與差額（QA 2026-11-23：曾經漏了差額）
 const fix=i18n.global.t('review.reasons.content.min_length.fixCount',{total:'3,000',gap:'1',required:'3,001'});
 expect(fix).toContain('3,000');
 expect(el.querySelector('[data-reason-preview]')?.textContent).toContain(fix);
 expect(submit('reject')!.disabled).toBe(false);
});

it('3,001 counted characters: approve is enabled and the count reason is not forced',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(withLength(3001));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-decide-choices]')).toBeTruthy());
 expect(el.querySelector('[data-approve-blocked]')).toBeNull();
 await choose('approve');
 expect(submit('approve')!.disabled).toBe(false);
 await choose('reject');
 const count=reason('content.min_length')!;
 expect(count.checked).toBe(false);
 expect(count.disabled).toBe(false);
 expect(el.querySelector('[data-reason-preview]')).toBeNull();
 expect(submit('reject')!.disabled).toBe(true);
});

it('an unknown count does not block approval and says so',async()=>{
 const d=pendingDetail();
 api.fetchReviewDetail.mockReset().mockResolvedValue({...d,detail:{...d.detail,partial:true}});
 await remount();
 await vi.waitFor(()=>expect(el.textContent).toContain(i18n.global.t('review.decide.lengthUnknown')));
 await choose('approve');
 expect(submit('approve')!.disabled).toBe(false);
});

it('the server refusing a short approval shows the count where the decision is made',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(withLength(3600));
 api.stampReview.mockRejectedValue(new api.ApiError(400,'x','review_length_insufficient',{total:3000,required:3001,remaining:1,eligible:false} as any));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-decide-choices]')).toBeTruthy());
 await choose('approve');
 submit('approve')!.click();
 await vi.waitFor(()=>expect(el.querySelector('.verdict [role="alert"]')?.textContent).toContain(i18n.global.t('review.decide.errorLength',{total:'3,000',required:'3,001'})));
 expect(el.querySelector('[data-result-card]')).toBeNull();
});

it('after deciding, the decision area becomes a result card with my decision, the current result and the next card',async()=>{
 const before=withLength(3600);
 api.fetchReviewDetail.mockReset().mockResolvedValueOnce(before)
  .mockResolvedValue({...before,submission:{...before.submission,claimedByMe:false,stampedByMe:true,status:'approved',stamps:[{verdict:'approve',note:'',at:2,mine:true,finalSource:'human_no_ai'}]}});
 api.stampReview.mockResolvedValue(stampSaved('approve'));
 api.stampReview.mockResolvedValue({status:'approved',cardStatus:'approved',finalSource:'human_no_ai'});
 api.fetchReviewQueue.mockResolvedValue({items:[{id:'s9',kind:'first',submittedAt:1,card:{id:'9',roleId:'r9',name:'下一張',summary:'',avatarUrl:null,zone:'zh',tags:[]},stamps:{approve:0,required:1},claim:'free',stampedByMe:false}],claimTtlMs:1});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-decide-choices]')).toBeTruthy());
 await choose('approve');
 submit('approve')!.click();
 // AI 還沒審完：照一般流程一步定案
 await vi.waitFor(()=>expect(api.stampReview).toHaveBeenCalledWith('s1','local-reviewer',{generation:'g1',finalSource:'human_no_ai',verdict:'approve',note:''}));
 expect(confirmState.current).toBeNull();
 await vi.waitFor(()=>expect(el.querySelector('[data-result-card]')).toBeTruthy());
 expect(el.querySelector('[data-final-source]')!.textContent).toBe(i18n.global.t('reviewAi.two.sourceChip',{source:i18n.global.t('reviewAi.two.source.human_no_ai')}));
 expect(el.textContent).toContain(i18n.global.t('review.result.mine.approve'));
 expect(el.textContent).toContain(i18n.global.t('review.result.now.approved'));
 await vi.waitFor(()=>expect(button(i18n.global.t('review.result.next',{n:1}))).toBeTruthy());
 expect(el.querySelector('#review-note')).toBeNull();
 api.claimReview.mockClear();
 button(i18n.global.t('review.result.next',{n:1}))!.click();
 await vi.waitFor(()=>expect(api.claimReview).toHaveBeenCalledWith('s9','local-reviewer'));
});

// owner 2026-11-23：「下一張」留在同一個分頁，那一頁審完了才換另一頁並說一聲
const queueItem=(id:string,kind:'first'|'re')=>({id,kind,submittedAt:1,card:{id:id.slice(1),roleId:'r'+id,name:'卡'+id,summary:'',avatarUrl:null,zone:'zh',tags:[]},stamps:{approve:0,required:1},claim:'free',stampedByMe:false});
const decidedAs=(type:'first'|'update')=>{const d=withLength(3600);return {...d,submission:{...d.submission,kind:type==='first'?'first':'re',type,claimedByMe:false,stampedByMe:true,status:'approved',stamps:[{verdict:'approve',note:'',at:2,mine:true}]}};};
it('next after an update stays on the updates tab while it has cards',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(decidedAs('update'));
 api.fetchReviewQueue.mockReset().mockImplementation(async(_t:string,_l:string,tab?:string)=>({items:tab==='updates'?[queueItem('s7','re')]:[queueItem('s8','first')],claimTtlMs:1}));
 await remount();
 await vi.waitFor(()=>expect(button(i18n.global.t('review.result.next',{n:1}))).toBeTruthy());
 expect(api.fetchReviewQueue.mock.calls.map(c=>c[2])).toEqual(['updates']);
 expect(el.querySelector('[data-next-switched]')).toBeNull();
 api.claimReview.mockClear();
 button(i18n.global.t('review.result.next',{n:1}))!.click();
 await vi.waitFor(()=>expect(api.claimReview).toHaveBeenCalledWith('s7','local-reviewer'));
});
it('next explains a stale listing for a paused re-review and refreshes the queue', async () => {
 api.fetchReviewDetail.mockReset().mockResolvedValue(decidedAs('update'));
 api.fetchReviewQueue.mockReset().mockResolvedValueOnce({items:[queueItem('s7','re')],claimTtlMs:1})
  .mockResolvedValue({items:[],claimTtlMs:1});
 api.claimReview.mockRejectedValueOnce(new api.ApiError(409, 'x', 'review_reopen_provider_blocked'));
 await remount();
 const nextLabel = t('review.result.next', {n:1});
 await vi.waitFor(() => expect(button(nextLabel)).toBeTruthy());
 button(nextLabel)!.click();
 await vi.waitFor(() => expect(el.textContent).toContain(t('review.providerReopenPaused')));
 expect(button(nextLabel)).toBeUndefined();
 expect(el.textContent).not.toContain(t('review.claim.taken'));
});

it('next after a new card stays on new cards; when that tab is empty it moves to updates and says so',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(decidedAs('first'));
 api.fetchReviewQueue.mockReset().mockImplementation(async(_t:string,_l:string,tab?:string)=>({items:tab==='updates'?[queueItem('s7','re')]:[],claimTtlMs:1}));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-next-switched]')).toBeTruthy());
 expect(api.fetchReviewQueue.mock.calls.map(c=>c[2])).toEqual(['new','updates']);
 expect(el.querySelector('[data-next-switched]')!.textContent).toBe(i18n.global.t('reviewV2.decide.nextSwitchedToUpdates'));
 api.claimReview.mockClear();
 button(i18n.global.t('review.result.next',{n:1}))!.click();
 await vi.waitFor(()=>expect(api.claimReview).toHaveBeenCalledWith('s7','local-reviewer'));
});

it('an empty queue after deciding offers only the way back',async()=>{
 const d=withLength(3600);
 api.fetchReviewDetail.mockReset().mockResolvedValue({...d,submission:{...d.submission,claimedByMe:false,stampedByMe:true,status:'rejected',stamps:[{verdict:'reject',note:'設定太少',at:2,mine:true}]}});
 await remount();
 await vi.waitFor(()=>expect(el.textContent).toContain(i18n.global.t('review.result.queueEmpty')));
 expect(el.textContent).toContain(i18n.global.t('review.result.now.rejected'));
 expect(el.textContent).toContain('設定太少');
 expect([...el.querySelectorAll('button')].some(b=>b.textContent?.includes(i18n.global.t('review.result.next',{n:0}).slice(0,3)))).toBe(false);
});

it('every section, including regex/layout and cost, sits directly in the tab bar',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(withLength(3600));
 await remount();
 await vi.waitFor(()=>expect(button(i18n.global.t('review.section.cost'))).toBeTruthy());
 expect(el.querySelector('[data-more]')).toBeNull();
 expect(button(i18n.global.t('review.section.display'))).toBeTruthy();
 button(i18n.global.t('review.section.cost'))!.click();
 await vi.waitFor(()=>expect(button(i18n.global.t('review.section.cost'))!.getAttribute('aria-pressed')).toBe('true'));
 // 內容雜湊是內部識別碼，不給審核員看
 expect(el.textContent).not.toContain('version:v2');
});

it('an adult card the reviewer has not age-verified explains what to do instead of offering a claim that cannot work',async()=>{
 app.unmount();api.claimReview.mockClear();
 api.fetchReviewDetail.mockReset().mockRejectedValue(new api.ApiError(409,'x','claim this submission first'));
 api.claimReview.mockRejectedValueOnce(new api.ApiError(403,'x','age_verification_required'));
 const router=createRouter({history:createMemoryHistory(),routes:[{path:'/review/:id',component:Page},{path:'/review',component:{template:'<p>Queue</p>'}}]});await router.push('/review/s1');app=createApp(Page).use(createPinia()).use(router).use(i18n);app.mount(el);
 await vi.waitFor(()=>expect(el.textContent).toContain(i18n.global.t('error.ageVerificationRequired')));
 expect(button(i18n.global.t('review.action.claim'))).toBeUndefined();
});

it('opening the next card in the same page drops the previous card\'s similarity result',async()=>{
 const decided=withLength(3600,{claimedByMe:false,stampedByMe:true,status:'rejected',stamps:[{verdict:'reject',note:'x',at:2,mine:true}]});
 const next={...withLength(3600),submission:{...withLength(3600).submission,id:'s9'}};
 api.fetchReviewDetail.mockReset().mockImplementation(async(id:string)=>id==='s9'?next:decided);
 api.fetchReviewOriginality.mockReset().mockImplementation((id:string)=>id==='s1'?Promise.resolve({available:true,similarity:0.42,units:1,comparedCards:1,segments:[],sources:[]}):new Promise(()=>{}));
 api.fetchReviewQueue.mockResolvedValue({items:[{id:'s9',kind:'first',submittedAt:1,card:{id:'9',roleId:'r9',name:'下一張',summary:'',avatarUrl:null,zone:'zh',tags:[]},stamps:{approve:0,required:1},claim:'free',stampedByMe:false}],claimTtlMs:1});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('.tabs')?.textContent).toContain('42%'));
 await vi.waitFor(()=>expect(button(i18n.global.t('review.result.next',{n:1}))).toBeTruthy());
 button(i18n.global.t('review.result.next',{n:1}))!.click();
 await vi.waitFor(()=>expect(el.querySelector('[data-decide-choices]')).toBeTruthy());
 expect(el.querySelector('.tabs')!.textContent).not.toContain('42%');
 // 換卡時上一張的選擇也清掉：三個選項回到都不預選
 expect([...el.querySelectorAll<HTMLInputElement>('[data-decide-choices] input')].some(i=>i.checked)).toBe(false);
});

it('the phone bottom bar is for reaching the decision: gone once the card is decided',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(withLength(3600));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('.dock')).toBeTruthy());
 app.unmount();
 const d=withLength(3600,{claimedByMe:false,stampedByMe:true,status:'rejected',stamps:[{verdict:'reject',note:'x',at:2,mine:true}]});
 api.fetchReviewDetail.mockReset().mockResolvedValue(d);
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-result-card]')).toBeTruthy());
 expect(el.querySelector('.dock')).toBeNull();
});

// 確認層的「標籤：值」分隔照語系：改由重新審核與改判上架的確認層驗（第一步不再有確認層）
it('marks the count status so short and eligible look different',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(withLength(3000));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-length-status]')).toBeTruthy());
 expect(el.querySelector('[data-length-status]')!.classList.contains('length-status--short')).toBe(true);
 await choose('reject');
 const note=typeNote('x');
 expect(note.maxLength).toBe(2000);
 await vi.waitFor(()=>expect(submit('reject')!.disabled).toBe(false));
});

// 冷凍並討論（審核員 2026-11-08）
const t=(k:string,p?:Record<string,unknown>)=>i18n.global.t(k,p??{});
const btn=(label:string)=>[...el.querySelectorAll('button')].find(b=>b.textContent?.trim()===label) as HTMLButtonElement|undefined;
const held=(hold:{holder:string;at:number;reason:string;byMe:boolean;canRelease?:boolean},claimedByMe=false)=>{const d=pendingDetail();return {...d,submission:{...d.submission,claimedByMe,hold:{canRelease:true,...hold}}};};

it('a claimed reviewer can hold the card; the page then says nobody can decide, including them',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValueOnce(pendingDetail()).mockResolvedValue(held({holder:'Mika',at:5,reason:'',byMe:true}));
 api.holdReview.mockResolvedValue({hold:{holder:'Mika',at:5,reason:'',byMe:true,canRelease:true}});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-hold]')).toBeTruthy());
 // 平常只有一顆按鈕；按了才展開選填的理由，取消會收起
 expect(el.querySelector('#hold-note')).toBeNull();
 const openHold=async()=>{(el.querySelector('[data-hold]') as HTMLButtonElement).click();await vi.waitFor(()=>expect(document.activeElement?.id).toBe('hold-note'));};
 await openHold();
 (el.querySelector('[data-hold-cancel]') as HTMLButtonElement).click();
 await vi.waitFor(()=>expect(document.activeElement).toBe(el.querySelector('[data-hold]')));
 expect(el.querySelector('#hold-note')).toBeNull();
 await openHold();
 expect(api.holdReview).not.toHaveBeenCalled();
 const why=el.querySelector('#hold-note') as HTMLTextAreaElement;why.value=' 人設疑似取自別張卡 ';why.dispatchEvent(new Event('input'));
 await vi.waitFor(()=>expect((el.querySelector('[data-hold-confirm]') as HTMLButtonElement).disabled).toBe(false));
 (el.querySelector('[data-hold-confirm]') as HTMLButtonElement).click();
 await vi.waitFor(()=>expect(api.holdReview).toHaveBeenCalledWith('s1','local-reviewer','g1','人設疑似取自別張卡'));
 await vi.waitFor(()=>expect(el.querySelector('[data-hold-notice]')?.textContent).toContain(t('review.hold.noticeMine')));
 expect(el.textContent).toContain(t('review.hold.done'));
 expect(submit('approve')?.disabled).toBe(true);
 expect(radio('approve')?.disabled).toBe(true);
 expect(radio('reject')?.disabled).toBe(true);
 expect(radio('drop')?.disabled).toBe(true);
 expect(el.querySelector('[data-hold-blocked]')).toBeTruthy();
 expect(el.querySelector('[data-hold]')).toBeNull();
 expect(el.querySelector('[data-hold-notice] [data-unhold]')).toBeTruthy();
});

it('another reviewer reading a held card sees who holds it and why, and cannot decide',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(held({holder:'Mika',at:5,reason:'人設疑似取自別張卡',byMe:false},true));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-hold-notice]')?.textContent).toContain(t('review.hold.noticeOther',{name:'Mika'})));
 expect(submit('approve')?.disabled).toBe(true);
 expect(radio('approve')?.disabled).toBe(true);
 expect(radio('reject')?.disabled).toBe(true);
 expect(el.querySelector('[data-hold-reason]')?.textContent).toContain('人設疑似取自別張卡');
 expect(el.querySelector('[data-unhold]')).toBeTruthy();
 expect(el.querySelector('[data-hold]')).toBeNull();
 // 手機底部「前往決定」也收起：沒有可以決定的東西
 expect(el.querySelector('.dock')).toBeNull();
});

it('a reviewer whose own card is held by someone else is told who can release it',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(held({holder:'Mika',at:5,reason:'先討論',byMe:false,canRelease:false},true));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-hold-own]')?.textContent).toBe(t('review.hold.ownHeld')));
 expect(el.querySelector('[data-hold-reason]')?.textContent).toContain('先討論');
 expect(el.querySelector('[data-unhold]')).toBeNull();
});

it('releasing someone else\'s hold needs a reason first',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValueOnce(held({holder:'Mika',at:5,reason:'',byMe:false},true)).mockResolvedValue(pendingDetail());
 api.unholdReview.mockResolvedValue({hold:null});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-unhold]')).toBeTruthy());
 (el.querySelector('[data-unhold]') as HTMLButtonElement).click();
 await vi.waitFor(()=>expect(el.querySelector('#hold-reason')).toBeTruthy());
 expect(api.unholdReview).not.toHaveBeenCalled();
 expect((el.querySelector('[data-unhold]') as HTMLButtonElement).disabled).toBe(true);
 const box=el.querySelector('#hold-reason') as HTMLTextAreaElement;box.value='冷凍人已不在審核群';box.dispatchEvent(new Event('input'));
 await vi.waitFor(()=>expect((el.querySelector('[data-unhold]') as HTMLButtonElement).disabled).toBe(false));
 (el.querySelector('[data-unhold]') as HTMLButtonElement).click();
 await vi.waitFor(()=>expect(api.unholdReview).toHaveBeenCalledWith('s1','local-reviewer',5,'冷凍人已不在審核群'));
 await vi.waitFor(()=>expect(el.querySelector('[data-hold-notice]')).toBeNull());
 expect(el.textContent).toContain(t('review.hold.released'));
});

it('says why a release did not happen: someone else released it, or the card was put on hold again',async()=>{
 const mine=held({holder:'Mika',at:5,reason:'',byMe:true},true);
 api.fetchReviewDetail.mockReset().mockResolvedValueOnce(mine).mockResolvedValue(held({holder:'Mika',at:9,reason:'又發現一處',byMe:true},true));
 api.unholdReview.mockReset().mockRejectedValue(new api.ApiError(409,'x','review_hold_changed'));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-unhold]')).toBeTruthy());
 (el.querySelector('[data-unhold]') as HTMLButtonElement).click();
 await vi.waitFor(()=>expect(el.querySelector('[data-hold-notice]')?.textContent).toContain('又發現一處'));
 expect(el.querySelector('[data-hold-notice]')?.textContent).toContain(t('review.hold.changed'));
 api.fetchReviewDetail.mockResolvedValue(pendingDetail());
 api.unholdReview.mockRejectedValue(new api.ApiError(409,'x','review_not_held'));
 (el.querySelector('[data-unhold]') as HTMLButtonElement).click();
 await vi.waitFor(()=>expect(el.querySelector('[data-hold-notice]')).toBeNull());
 expect(el.textContent).toContain(t('review.hold.alreadyReleased'));
});

it('a typed release reason goes to the hold it was opened for; the next press goes to the one now shown',async()=>{
 const other=(at:number,reason:string)=>held({holder:'Mika',at,reason,byMe:false},true);
 api.fetchReviewDetail.mockReset().mockResolvedValueOnce(other(5,'先討論')).mockResolvedValue(other(9,'又發現一處'));
 api.unholdReview.mockReset().mockRejectedValue(new api.ApiError(409,'x','review_hold_changed'));
 await remount();
 const release=()=>el.querySelector('[data-unhold]') as HTMLButtonElement;
 await vi.waitFor(()=>expect(release()).toBeTruthy());
 release().click();
 await vi.waitFor(()=>expect(el.querySelector('#hold-reason')).toBeTruthy());
 const box=()=>el.querySelector('#hold-reason') as HTMLTextAreaElement;
 box().value='對照過了';box().dispatchEvent(new Event('input'));
 await vi.waitFor(()=>expect(release().disabled).toBe(false));
 release().click();
 await vi.waitFor(()=>expect(el.querySelector('[data-hold-notice]')?.textContent).toContain('又發現一處'));
 expect(api.unholdReview).toHaveBeenLastCalledWith('s1','local-reviewer',5,'對照過了');
 expect(box().value).toBe('對照過了');
 await vi.waitFor(()=>expect(release().disabled).toBe(false));
 release().click();
 await vi.waitFor(()=>expect(api.unholdReview).toHaveBeenLastCalledWith('s1','local-reviewer',9,'對照過了'));
});

it('a hold placed just before approving explains itself where the decision is made',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValueOnce(pendingDetail()).mockResolvedValue(held({holder:'Mika',at:5,reason:'',byMe:false},true));
 api.stampReview.mockRejectedValue(new api.ApiError(409,'x','review_held'));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-decide-choices]')).toBeTruthy());
 await choose('approve');
 submit('approve')!.click();
 await vi.waitFor(()=>expect(el.textContent).toContain(t('review.hold.decideBlocked')));
 await vi.waitFor(()=>expect(el.querySelector('[data-hold-notice]')).toBeTruthy());
});

it('after the holder releases a card someone else is reading, the page stops saying it is held',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValueOnce(held({holder:'Mika',at:5,reason:'',byMe:true})).mockRejectedValue(new api.ApiError(409,'x','claim this submission first'));
 api.claimReview.mockRejectedValue(new api.ApiError(409,'x','claimed by another reviewer'));
 api.unholdReview.mockResolvedValue({hold:null});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-hold-notice] [data-unhold]')).toBeTruthy());
 // 冷凍人沒領著：標頭的領取鈕說「領取並查看」，駁回選不了，說明欄也就不會出現
 expect(btn(t('review.action.claimHeld'))).toBeTruthy();
 expect(radio('reject')?.disabled).toBe(true);
 expect(el.querySelector('#review-note')).toBeNull();
 (el.querySelector('[data-unhold]') as HTMLButtonElement).click();
 await vi.waitFor(()=>expect(api.unholdReview).toHaveBeenCalledWith('s1','local-reviewer',5,undefined));
 await vi.waitFor(()=>expect(el.querySelector('[data-hold-notice]')).toBeNull());
 expect(el.textContent).toContain(t('review.hold.released'));
});

// 重新審核
const reopened=(manager:boolean)=>{const d=pendingDetail();return {...d,submission:{...d.submission,reopen:true,reopenReason:'疑似盜用他人設定',manager}};};

it('shows staged re-review tags and lets the reviewer edit only unlocked fields', async () => {
 const base=reopened(false);
 const card={...base.card,tags:['冒險','懸疑'],publicTags:['冒險'],fandom:'Published fandom',publicFandom:'Published fandom',fandomLocked:true};
 api.fetchReviewDetail.mockReset().mockResolvedValue({...base,card});
 api.updateReviewTags.mockResolvedValue({tags:['冒險'],fandom:'Published fandom'});
 await remount();
 const button=(key:string)=>[...el.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.textContent?.trim()===i18n.global.t(key));
 await vi.waitFor(()=>expect(button('review.tags.edit')).toBeTruthy());
 expect(el.textContent).toContain(i18n.global.t('review.tags.publicNow',{tags:'冒險'}));
 button('review.tags.edit')!.click();
 await vi.waitFor(()=>expect(el.textContent).toContain(i18n.global.t('review.tags.hintReopen')));
 expect(el.querySelector<HTMLInputElement>('input[aria-label="'+i18n.global.t('review.fandom')+'"]')?.disabled).toBe(true);
 el.querySelector<HTMLButtonElement>('[aria-label="'+i18n.global.t('review.tags.remove',{tag:'懸疑'})+'"]')!.click();
 button('review.tags.save')!.click();
 await vi.waitFor(()=>expect(api.updateReviewTags).toHaveBeenCalledWith('s1','local-reviewer',{tags:['冒險'],generation:'g1'}));
 await vi.waitFor(()=>expect(el.textContent).not.toContain(i18n.global.t('review.tags.publicNow',{tags:'冒險'})));
});

it('a re-review says the card is published, shows the reason, offers keep-approved and locks rejection for non-managers',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(reopened(false));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-reopen-notice]')?.textContent).toContain(t('review.reopen.notice')));
 expect(el.querySelector('[data-reopen-notice]')?.textContent).toContain('疑似盜用他人設定');
 expect(submit('approve')?.textContent?.trim()).toBe(t('review.action.keep'));
 expect(btn(t('review.action.approve'))).toBeUndefined();
 // 重新審核只有「維持通過」與「駁回」；駁回限管理員，也沒有「不受理」
 expect(radio('reject')?.disabled).toBe(true);
 expect(radio('drop')).toBeNull();
 await choose('approve');
 expect(submit('approve')!.disabled).toBe(false);
 expect(el.querySelector('[data-reject-locked]')?.textContent).toContain(t('review.reopen.rejectManager'));
 expect(el.querySelector('[data-withdraw]')).toBeNull();
});

it('a manager can withdraw a re-review after writing a reason',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValueOnce(reopened(true)).mockResolvedValue({...reopened(true),submission:{...reopened(true).submission,status:'superseded'}});
 api.withdrawReopen=vi.fn(async()=>({status:'superseded'})) as any;
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-withdraw]')).toBeTruthy());
 (el.querySelector('[data-withdraw]') as HTMLButtonElement).click();
 await vi.waitFor(()=>expect(el.querySelector('#withdraw-reason')).toBeTruthy());
 const box=el.querySelector('#withdraw-reason') as HTMLTextAreaElement;box.value='確認是原作者';box.dispatchEvent(new Event('input'));
 await vi.waitFor(()=>expect((el.querySelector('[data-withdraw]') as HTMLButtonElement).disabled).toBe(false));
 (el.querySelector('[data-withdraw]') as HTMLButtonElement).click();
 await vi.waitFor(()=>expect(api.withdrawReopen).toHaveBeenCalledWith('s1','local-reviewer','確認是原作者'));
 await vi.waitFor(()=>expect(el.textContent).toContain(t('review.reopen.withdrawn')));
});

// 審核頁看得到原作者，並能一鍵展開他所有的卡（owner 2026-11-08）
const author={name:'月光',communityName:'小月',handle:'moon',accountNumId:10001,avatar:'',cardCount:4};
const authorCards=[
 {id:'100001',name:'Night Detective',coverUrl:null,adultHidden:false,status:'pending',publicBlocked:false,boardHidden:false,held:false,reReview:false,decided:0,rejected:0,latest:{id:'s1',status:'pending',submittedAt:1,decidedAt:null,reopen:false},current:true},
 {id:'100002',name:'雨城',coverUrl:null,adultHidden:false,status:'approved',publicBlocked:true,boardHidden:false,held:false,reReview:true,decided:2,rejected:1,latest:{id:'s9',status:'pending',submittedAt:5,decidedAt:null,reopen:true},current:false},
 {id:'100003',name:'舊作',coverUrl:null,adultHidden:false,status:'approved',publicBlocked:false,boardHidden:false,held:false,reReview:false,decided:1,rejected:0,latest:{id:'s8',status:'approved',submittedAt:3,decidedAt:4,reopen:false},current:false},
 {id:'100004',name:null,coverUrl:null,adultHidden:true,status:'rejected',publicBlocked:false,boardHidden:false,held:false,reReview:false,decided:1,rejected:1,latest:{id:'s7',status:'rejected',submittedAt:2,decidedAt:3,reopen:false},current:false},
];
it('distinguishes an author withdrawal, moderator takedown and restored private card',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue({...pendingDetail(),author});
 const items=[undefined,'made_private','restored_private'].map((privateAction,i)=>({...authorCards[2],id:String(i+1),status:'unshared',privateAction}));
 api.fetchReviewAuthorCards.mockResolvedValue({items,total:items.length});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-author-cards-toggle]')).toBeTruthy());
 el.querySelector<HTMLButtonElement>('[data-author-cards-toggle]')!.click();
 await vi.waitFor(()=>expect(el.querySelectorAll('[data-author-card-status]')).toHaveLength(3));
 const labels=[...el.querySelectorAll('[data-author-card-status]')].map(e=>e.textContent);
 expect(labels).toEqual(['mine.badge.unshared','cardModeration.action.made_private','cardModeration.action.restored_private'].map(k=>i18n.global.t(k)));
});

it('labels deleted author works once without publishing, ranking or takedown badges',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue({...pendingDetail(),author});
 api.fetchReviewAuthorCards.mockResolvedValue({items:[{...authorCards[2],reviewerDeleted:true,publicBlocked:true,boardHidden:true},{...authorCards[0],publicBlocked:true}],total:2});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-author-cards-toggle]')).toBeTruthy());
 el.querySelector<HTMLButtonElement>('[data-author-cards-toggle]')!.click();
 await vi.waitFor(()=>expect(el.querySelector('[data-author-card]')).toBeTruthy());
 const chips=el.querySelector('[data-author-card="100003"] .item__chips')!;
 expect(chips.textContent?.trim()).toBe(i18n.global.t('moderationV2.deleted'));
 const pending=el.querySelector('[data-author-card="100001"] .item__chips')!;
 expect(pending.textContent).toContain(i18n.global.t('review.author.status.pending'));
 expect(pending.textContent).toContain(i18n.global.t('moderation.blocked'));
});

it('shows the original author and lists every card of the same person on demand',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue({...pendingDetail(),author});
 api.fetchReviewAuthorCards.mockResolvedValue({items:authorCards,total:4});
 await remount();
 const t=(k:string,p?:Record<string,unknown>)=>i18n.global.t(k,p??{});
 await vi.waitFor(()=>expect(el.querySelector('[data-review-author]')).toBeTruthy());
 expect(el.querySelector('[data-author-name]')?.textContent).toBe('月光');
 expect(el.querySelector('[data-author-handle]')?.textContent).toBe('@moon');
 expect(el.querySelector('[data-author-account]')?.textContent).toBe(t('review.author.accountId',{id:10001}));
 expect(el.querySelector('[data-author-nickname]')?.textContent).toBe(t('review.author.nickname',{name:'小月'}));
 // 清單點開才讀
 expect(api.fetchReviewAuthorCards).not.toHaveBeenCalled();
 const toggle=el.querySelector<HTMLButtonElement>('[data-author-cards-toggle]')!;
 expect(el.querySelector(`#${toggle.getAttribute('aria-controls')}`)).toBeTruthy();
 expect(toggle.textContent?.trim()).toBe(t('review.author.showCards',{n:4}));
 expect(toggle.getAttribute('aria-expanded')).toBe('false');
 toggle.click();
 await vi.waitFor(()=>expect(el.querySelectorAll('[data-author-card]')).toHaveLength(4));
 expect(api.fetchReviewAuthorCards).toHaveBeenCalledWith('s1','local-reviewer',expect.any(String));
 expect(toggle.getAttribute('aria-expanded')).toBe('true');
 const card=(id:string)=>el.querySelector(`[data-author-card="${id}"]`)!;
 // 這張：標出來、不給連結
 expect(card('100001').textContent).toContain(t('review.author.current'));
 expect(card('100001').querySelector('a')).toBeNull();
 // 重審中的已發布卡：待審單優先，連到它的審核單；狀態與暫停公開都看得到；開新分頁
 const review=card('100002').querySelector<HTMLAnchorElement>('[data-author-card-review]')!;
 expect(review.getAttribute('href')).toBe('/review/s9');
 expect(review.getAttribute('target')).toBe('_blank');
 expect(card('100002').textContent).toContain(t('mine.badge.reReview'));
 expect(card('100002').textContent).toContain(t('moderation.blocked'));
 expect(card('100002').textContent).toContain(t('review.author.counts',{decided:2,rejected:1}));
 // 已發布、沒有待審：連到作品管理並帶卡號
 expect(card('100003').querySelector('[data-author-card-manage]')?.getAttribute('href')).toBe('/review/cards?q=100003');
 // 成人卡沒驗年齡：只說是成人卡，狀態照列，沒有連結
 expect(card('100004').querySelector('[data-adult-hidden]')?.textContent).toBe(t('review.author.adultHidden'));
 expect(card('100004').querySelector('[data-author-card-status]')?.textContent).toBe(t('review.author.status.rejected'));
 expect(card('100004').querySelector('a')).toBeNull();
 // 收起再展開不重讀
 // aria-controls 收起時也指得到東西
 const panel=el.querySelector<HTMLElement>(`#${toggle.getAttribute('aria-controls')}`)!;
 toggle.click();await vi.waitFor(()=>expect(panel.style.display).toBe('none'));
 expect(el.querySelector(`#${toggle.getAttribute('aria-controls')}`)).toBe(panel);
 toggle.click();await vi.waitFor(()=>expect(panel.style.display).toBe(''));
 expect(api.fetchReviewAuthorCards).toHaveBeenCalledTimes(1);
});

it('says the author has only this card instead of offering an empty list',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue({...pendingDetail(),author:{...author,communityName:null,handle:null,cardCount:1}});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-author-only]')?.textContent).toBe(i18n.global.t('review.author.onlyThis')));
 expect(el.querySelector('[data-author-cards-toggle]')).toBeNull();
 expect(el.querySelector('[data-author-handle]')).toBeNull();
 expect(el.querySelector('[data-author-nickname]')).toBeNull();
});

it('keeps the author list retryable when it cannot load',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue({...pendingDetail(),author});
 api.fetchReviewAuthorCards.mockRejectedValueOnce(new Error('down')).mockResolvedValue({items:authorCards,total:4});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-author-cards-toggle]')).toBeTruthy());
 el.querySelector<HTMLButtonElement>('[data-author-cards-toggle]')!.click();
 await vi.waitFor(()=>expect(el.querySelector('[role="alert"]')?.textContent).toContain(i18n.global.t('review.author.loadFailed')));
 el.querySelector<HTMLButtonElement>('[data-author-cards-retry]')!.click();
 await vi.waitFor(()=>expect(el.querySelectorAll('[data-author-card]')).toHaveLength(4));
});

it('labels the submission type from the server and drops the attempt count on a re-review',async()=>{
 const t=(k:string,p?:Record<string,unknown>)=>i18n.global.t(k,p??{});
 const base=pendingDetail();
 api.fetchReviewDetail.mockReset().mockResolvedValue({...base,submission:{...base.submission,kind:'first',type:'resubmit',attempt:2}});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-type-label]')?.textContent).toBe(t('review.type.resubmit')));
 expect(el.querySelector('[data-attempt]')?.textContent?.trim()).toBe(t('review.attempt',{n:2}));
 api.fetchReviewDetail.mockReset().mockResolvedValue({...base,submission:{...base.submission,type:'reopen',reopen:true,attempt:3}});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-type-label]')?.textContent).toBe(t('review.reopen.chip')));
 expect(el.querySelector('[data-attempt]')).toBeNull();
});

// 審核頁看得到開場網頁（風月卡／開場網頁形式，2026-11-10）
it('shows the opening page preview and expandable source in Dialogue for an opening-page card, and links to Dialogue from Display without duplicating the source',async()=>{
 const html='<div class="fy-intro"><h1>風月角色介紹</h1><p>開局說明</p></div>';
 const detail=pendingDetail();
 api.fetchReviewDetail.mockReset().mockResolvedValue({
  ...detail,
  detail:{
   ...detail.detail,
   greetings:{welcome:'',alternates:[],prologue:['推開房門','在門外聽一會']},
   authorAsset:{...detail.detail.authorAsset,cardFormat:'fengyue',openingPage:html},
  },
 });
 await remount();
 const t=(k:string,p?:Record<string,unknown>)=>i18n.global.t(k,p??{});
 await vi.waitFor(()=>expect(btn(t('editor.section.dialogue'))).toBeTruthy());
 expect(t('editor.section.dialogue')).not.toBe('editor.section.dialogue');
 btn(t('editor.section.dialogue'))!.click();
 const box=await vi.waitFor(()=>{
  const found=el.querySelector<HTMLElement>('[data-opening-page]');
  expect(found).toBeTruthy();
  return found!;
 });
 expect(box.querySelector('label')?.textContent).toBe(t('editor.opening.page'));
 const frame=box.querySelector<HTMLIFrameElement>('[data-opening-preview]')!;
 expect(frame).toBeTruthy();
 expect(frame.getAttribute('sandbox')).toBe(OPENING_SANDBOX);
 expect(frame.getAttribute('srcdoc')).toBe(openingSrcdoc(html));
 // 照視窗寫的頁面（min-height:100vh、position:fixed）回報的高度會跟著框長：框停在上限、在框裡捲，不撐開整頁
 const cap=`${Math.round(window.innerHeight*0.8)}px`;
 await vi.waitFor(()=>expect(frame.style.height).toBe(cap));
 window.dispatchEvent(new MessageEvent('message',{data:{type:OPENING_MESSAGE_TYPE,kind:'height',height:20000},source:frame.contentWindow}));
 await new Promise(r=>setTimeout(r,0));
 expect(frame.style.height).toBe(cap);
 window.dispatchEvent(new MessageEvent('message',{data:{type:OPENING_MESSAGE_TYPE,kind:'height',height:520},source:frame.contentWindow}));
 await vi.waitFor(()=>expect(frame.style.height).toBe('520px'));
 const source=box.querySelector<HTMLDetailsElement>('[data-opening-source]')!;
 expect(source.querySelector('summary')?.textContent).toBe(t('review.openingPage.source',{n:[...html].length}));
 expect(source.querySelector('pre')?.textContent).toBe(html);
 // 開場白空白時不另外畫空的「開場白」格；開場選項照舊列在下面
 expect([...el.querySelectorAll('label')].some(l=>l.textContent===t('editor.welcome'))).toBe(false);
 expect(el.textContent).toContain('推開房門');
 expect(el.textContent).toContain('在門外聽一會');

 // 「顯示」分頁不重複放大段原文，改給指向「對話」分頁的連結
 btn(t('review.section.display'))!.click();
 await vi.waitFor(()=>expect(btn(t('review.section.display'))!.getAttribute('aria-pressed')).toBe('true'));
 const link=el.querySelector<HTMLButtonElement>('[data-opening-page-link]')!;
 expect(link).toBeTruthy();
 expect(link.parentElement?.textContent).toContain(t('review.openingPage',{n:[...html].length}));
 expect([...el.querySelectorAll('pre')].filter(p=>p.textContent===html)).toHaveLength(1);
 link.click();
 await vi.waitFor(()=>expect(btn(t('editor.section.dialogue'))!.getAttribute('aria-pressed')).toBe('true'));
});

it('keeps greeting cards on the opening message field in Dialogue',async()=>{
 const detail=pendingDetail();
 api.fetchReviewDetail.mockReset().mockResolvedValue({
  ...detail,
  detail:{
   ...detail.detail,
   greetings:{welcome:'你好，旅人。',alternates:[],prologue:['點頭致意']},
  },
 });
 await remount();
 const t=(k:string,p?:Record<string,unknown>)=>i18n.global.t(k,p??{});
 await vi.waitFor(()=>expect(btn(t('editor.section.dialogue'))).toBeTruthy());
 btn(t('editor.section.dialogue'))!.click();
 await vi.waitFor(()=>expect(btn(t('editor.section.dialogue'))!.getAttribute('aria-pressed')).toBe('true'));
 expect(el.querySelector('[data-opening-page]')).toBeNull();
 expect([...el.querySelectorAll('label')].some(l=>l.textContent===t('editor.welcome'))).toBe(true);
 expect(el.textContent).toContain('你好，旅人。');
});

it('shows the empty-page note when an opening-page card only has first-line choices',async()=>{
 const detail=pendingDetail();
 api.fetchReviewDetail.mockReset().mockResolvedValue({
  ...detail,
  detail:{
   ...detail.detail,
   greetings:{welcome:'',alternates:[],prologue:['直接開始']},
   authorAsset:{...detail.detail.authorAsset,openingMode:'page',openingPage:''},
  },
 });
 await remount();
 const t=(k:string,p?:Record<string,unknown>)=>i18n.global.t(k,p??{});
 await vi.waitFor(()=>expect(btn(t('editor.section.dialogue'))).toBeTruthy());
 btn(t('editor.section.dialogue'))!.click();
 const box=await vi.waitFor(()=>{
  const found=el.querySelector<HTMLElement>('[data-opening-page]');
  expect(found).toBeTruthy();
  return found!;
 });
 expect(box.textContent).toContain(t('editor.opening.page.empty'));
 expect(box.querySelector('[data-opening-preview]')).toBeNull();
 expect(box.querySelector('[data-opening-source]')).toBeNull();
});

it('translates dialogue tab and opening-page review strings across all 5 locales',async()=>{
 for(const loc of LOCALE_CODES){
  await applyLocale(loc);
  const t=(k:string,p?:Record<string,unknown>)=>i18n.global.t(k,p??{});
  expect(t('editor.section.dialogue'),`${loc} editor.section.dialogue`).not.toBe('editor.section.dialogue');
  expect(t('review.openingPage',{n:128}),`${loc} review.openingPage`).toContain('128');
  expect(t('review.openingPage.source',{n:128}),`${loc} review.openingPage.source`).toContain('128');
  expect(t('review.openingPage.inDialogue'),`${loc} review.openingPage.inDialogue`).not.toBe('review.openingPage.inDialogue');
 }
 await applyLocale('zh-Hant');
});

// 審卡 V2 第一批：決定區（三選一不預選、結構化駁回理由、不受理）
const profile=(tier:'new'|'stable'|'top'|'general'|'unknown')=>({tier,autoTier:tier,batchSuspected:false,autoBatch:false,manual:{},
 basis:{works:1,decidedWorks:0,firstPassRate:null,qualityScore:null,memberSince:1,deviceAccounts:null,deviceRecentWorks:null,dropCases90d:null},pendingSameAuthor:null,pendingSameDevice:null});

it('takes fast reviewers from a page-only opening to the interactive Dialogue preview', async () => {
 const base = pendingDetail();
 api.fetchReviewDetail.mockReset().mockResolvedValue({
  ...base, authorProfile: profile('top'),
  submission: {...base.submission, type:'update'},
  detail: {...base.detail, authorAsset: {...base.detail.authorAsset, openingMode:'page', openingPage:'<button>Open</button>'}},
 });
 await remount();
 const quick = await vi.waitFor(() => {
  const section = el.querySelector<HTMLElement>('[data-key-checks]');
  expect(section).toBeTruthy();
  return section!;
 });
 expect(quick.querySelector('.key-checks__opening')).toBeNull();
 const link = [...quick.querySelectorAll('button')].find(button => button.textContent?.trim() === i18n.global.t('review.openingPage.inDialogue'));
 expect(link).toBeTruthy();
 const openingTitle = el.querySelector<HTMLElement>('[data-opening-page] label')!;
 openingTitle.scrollIntoView = vi.fn();
 link!.click();
 await vi.waitFor(() => expect(document.activeElement).toBe(openingTitle));
 expect(btn(i18n.global.t('editor.section.dialogue'))?.getAttribute('aria-pressed')).toBe('true');
 expect(el.querySelector('[data-opening-preview]')).toBeTruthy();
});

it.each([
 ['pending', true, '/play/100001?review=s1'],
 ['pending', false, null],
 ['rejected', false, null],
] as const)('does not render a truncated opening prefix (%s, claimed: %s)', async (status, claimedByMe, href) => {
 const base = pendingDetail();
 api.fetchReviewDetail.mockReset().mockResolvedValue({
  ...base,
  submission: {...base.submission, status, claimedByMe},
  detail: {...base.detail, authorAsset: {...base.detail.authorAsset, openingMode:'page', openingPage:'<button>Incomplete</button>', openingPageTruncated:true}},
 });
 await remount();
 const opening = await vi.waitFor(() => {
  const section = el.querySelector<HTMLElement>('[data-opening-page]');
  expect(section).toBeTruthy();
  return section!;
 });
 expect(opening.querySelector('[data-opening-preview], [data-opening-source]')).toBeNull();
 const link = opening.querySelector('a');
 expect(link?.getAttribute('href') ?? null).toBe(href);
 expect(el.querySelector('.side__acts a')?.getAttribute('href') ?? null).toBe(href);
 if (href) expect(link?.getAttribute('target')).toBe('_blank');
});

it('nothing is preselected: approve stays disabled until chosen, and the note only appears for a rejection',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(withLength(3600));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-decide-choices]')).toBeTruthy());
 const inputs=[...el.querySelectorAll<HTMLInputElement>('[data-decide-choices] input[name=decide]')];
 expect(inputs.map(i=>i.value)).toEqual(['approve','reject','drop']);
 expect(inputs.some(i=>i.checked)).toBe(false);
 expect(el.querySelector('[data-decide-choices]')!.getAttribute('role')).toBe('radiogroup');
 expect(submit('approve')!.disabled).toBe(true);
 expect(submit('reject')).toBeNull();
 expect(submit('drop')).toBeNull();
 expect(el.querySelector('#review-note')).toBeNull();
 await choose('approve');
 expect(submit('approve')!.disabled).toBe(false);
 expect(el.querySelector('#review-note')).toBeNull();
 expect(el.querySelector('[data-reason-picker]')).toBeNull();
 await choose('reject');
 expect(submit('approve')).toBeNull();
 expect(el.querySelector('#review-note')).toBeTruthy();
 expect(el.querySelector('[data-reason-picker]')).toBeTruthy();
});

it('a rejection needs at least one reason, previews what the author sees, and sends the reason codes',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(withLength(3600));
 api.stampReview.mockResolvedValue(stampSaved('reject'));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-decide-choices]')).toBeTruthy());
 await choose('reject');
 expect(submit('reject')!.disabled).toBe(true);
 expect(el.querySelector('[data-reason-preview]')).toBeNull();
 // 作者不是新人：沒有輔導那一行
 expect(el.querySelector('[data-coaching]')).toBeNull();
 reason('opening.no_reply_hook')!.click();
 await vi.waitFor(()=>expect(submit('reject')!.disabled).toBe(false));
 const preview=el.querySelector('[data-reason-preview]')!;
 expect(preview.textContent).toContain(i18n.global.t('reviewV2.decide.previewTitle'));
 expect(preview.textContent).toContain(i18n.global.t('review.reasons.opening.no_reply_hook.name'));
 expect(preview.textContent).toContain(i18n.global.t('reviewV2.decide.previewOpening'));
 submit('reject')!.click();
 await vi.waitFor(()=>expect(api.stampReview).toHaveBeenCalledWith('s1','local-reviewer',{finalSource:'human_no_ai',verdict:'reject',note:'',generation:'g1',reasons:['opening.no_reply_hook'],coaching:false}));
 expect(confirmState.current).toBeNull();
});

it('a new author gets coaching by default; the reviewer can switch it back to the normal fix',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue({...withLength(3600),authorProfile:profile('new')});
 api.stampReview.mockResolvedValue(stampSaved('reject'));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-author-profile]')).toBeTruthy());
 await choose('reject');
 const coaching=el.querySelector('[data-coaching]')!;
 expect(coaching.textContent).toContain(i18n.global.t('reviewV2.decide.coachingOn'));
 reason('character.setting_thin')!.click();
 await vi.waitFor(()=>expect(submit('reject')!.disabled).toBe(false));
 submit('reject')!.click();
 await vi.waitFor(()=>expect(api.stampReview).toHaveBeenCalledWith('s1','local-reviewer',{finalSource:'human_no_ai',verdict:'reject',note:'',generation:'g1',reasons:['character.setting_thin'],coaching:true}));

 // 改回一般：送出的就是一般版
 api.stampReview.mockClear();
 api.fetchReviewDetail.mockReset().mockResolvedValue({...withLength(3600),authorProfile:profile('new')});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-decide-choices]')).toBeTruthy());
 await choose('reject');
 button(i18n.global.t('reviewV2.decide.coachingOff'))!.click();
 await vi.waitFor(()=>expect(el.querySelector('[data-coaching]')?.textContent).not.toContain(i18n.global.t('reviewV2.decide.coachingOn')));
 reason('character.setting_thin')!.click();
 await vi.waitFor(()=>expect(submit('reject')!.disabled).toBe(false));
 submit('reject')!.click();
 await vi.waitFor(()=>expect(api.stampReview).toHaveBeenCalledWith('s1','local-reviewer',expect.objectContaining({finalSource:'human_no_ai',reasons:['character.setting_thin'],coaching:false})));
});

it('the live preview adds the three ways to offer choices for no reply hook, with the [choices] example in a monospace block',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(withLength(3600));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-decide-choices]')).toBeTruthy());
 await choose('reject');
 reason('character.setting_thin')!.click();
 await vi.waitFor(()=>expect(el.querySelector('[data-reason-preview]')).toBeTruthy());
 // 其他理由沒有這一塊
 expect(el.querySelector('[data-reason-preview] [data-reason-options]')).toBeNull();
 reason('opening.no_reply_hook')!.click();
 await vi.waitFor(()=>expect(el.querySelector('[data-reason-preview] [data-reason-options]')).toBeTruthy());
 const preview=el.querySelector('[data-reason-preview]')!;
 expect(preview.querySelectorAll('[data-reason-options]')).toHaveLength(1);
 const options=preview.querySelector('[data-reason-options]')!;
 expect(options.textContent).toContain(i18n.global.t('review.reasons.opening.no_reply_hook.options.title'));
 expect(preview.textContent).toContain(i18n.global.t('review.reasons.opening.no_reply_hook.fix'));
 const code=options.querySelector('[data-choices-example]')!;
 expect(code.tagName).toBe('PRE');
 expect(code.textContent).toBe('[choices]\n一樓靠窗\n頂樓\n[/choices]');
 expect(preview.querySelector('[data-after-choices]')).toBeNull();
});

it('with coaching, the preview for no reply hook shows before, after (question) and after (choices) and keeps the three ways',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue({...withLength(3600),authorProfile:profile('new')});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-author-profile]')).toBeTruthy());
 await choose('reject');
 reason('opening.no_reply_hook')!.click();
 await vi.waitFor(()=>expect(el.querySelector('[data-reason-preview] [data-after-choices]')).toBeTruthy());
 reason('character.setting_thin')!.click();
 await vi.waitFor(()=>expect(el.querySelectorAll('[data-reason-preview] .preview__item')).toHaveLength(2));
 const items=[...el.querySelectorAll('[data-reason-preview] .preview__item')];
 const hook=items.find((n)=>n.textContent!.includes(i18n.global.t('review.reasons.opening.no_reply_hook.name')))!;
 const setting=items.find((n)=>n.textContent!.includes(i18n.global.t('review.reasons.character.setting_thin.name')))!;
 expect(hook.textContent).toContain(i18n.global.t('review.reasons.opening.no_reply_hook.coachFix'));
 expect(hook.textContent).toContain(i18n.global.t('review.reasons.opening.no_reply_hook.before'));
 expect(hook.querySelector('[data-after] .preview__label')?.textContent).toBe('改後（問題）');
 expect(hook.querySelector('[data-after]')?.textContent).toContain(i18n.global.t('review.reasons.opening.no_reply_hook.after'));
 expect(hook.querySelector('[data-after-choices] .preview__label')?.textContent).toBe('改後（選項）');
 expect(hook.querySelector('[data-after-choices]')?.textContent).toContain(i18n.global.t('review.reasons.opening.no_reply_hook.afterChoices'));
 expect(hook.querySelector('[data-reason-options] [data-choices-example]')?.tagName).toBe('PRE');
 expect(setting.querySelector('[data-after] .preview__label')?.textContent).toBe(i18n.global.t('reviewV2.author.after'));
 expect(setting.querySelector('[data-after-choices]')).toBeNull();
 expect(setting.querySelector('[data-reason-options]')).toBeNull();
});

it('coaching is not offered for authors who are not new',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue({...withLength(3600),authorProfile:profile('stable')});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-author-profile]')).toBeTruthy());
 await choose('reject');
 expect(el.querySelector('[data-coaching]')).toBeNull();
});

it('"other" needs a written note before the rejection can be sent',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(withLength(3600));
 api.stampReview.mockResolvedValue(stampSaved('reject'));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-decide-choices]')).toBeTruthy());
 await choose('reject');
 expect(el.querySelector('label[for=review-note]')!.textContent).toBe(i18n.global.t('reviewV2.decide.noteLabel'));
 reason('other')!.click();
 await vi.waitFor(()=>expect(el.querySelector('label[for=review-note]')!.textContent).toBe(i18n.global.t('reviewV2.decide.noteLabelRequired')));
 expect(el.querySelector('#review-note')!.getAttribute('aria-required')).toBe('true');
 expect(submit('reject')!.disabled).toBe(true);
 typeNote('   ');
 await new Promise(r=>setTimeout(r,0));
 expect(submit('reject')!.disabled).toBe(true);
 typeNote('封面圖是別人的作品');
 await vi.waitFor(()=>expect(submit('reject')!.disabled).toBe(false));
 submit('reject')!.click();
 await vi.waitFor(()=>expect(api.stampReview).toHaveBeenCalledWith('s1','local-reviewer',{finalSource:'human_no_ai',verdict:'reject',note:'封面圖是別人的作品',generation:'g1',reasons:['other'],coaching:false}));
});

it('a short card always carries the locked length reason alongside the reviewer\'s picks',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(withLength(3000));
 api.stampReview.mockResolvedValue(stampSaved('reject'));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-approve-blocked]')).toBeTruthy());
 await choose('reject');
 const count=reason('content.min_length')!;
 expect(count.checked).toBe(true);
 expect(count.disabled).toBe(true);
 expect(count.closest('label')!.textContent).toContain(i18n.global.t('reviewV2.decide.lengthAuto'));
 reason('opening.too_short')!.click();
 await vi.waitFor(()=>expect(reason('opening.too_short')!.checked).toBe(true));
 submit('reject')!.click();
 await vi.waitFor(()=>expect(api.stampReview).toHaveBeenCalledTimes(1));
 const body=api.stampReview.mock.calls[0][2];
 expect(body).toMatchObject({finalSource:'human_no_ai',verdict:'reject',generation:'g1',coaching:false});
 expect([...body.reasons].sort()).toEqual(['content.min_length','opening.too_short']);
});

it('a manager rejecting a re-review writes a note and sends no reason codes',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(reopened(true));
 api.stampReview.mockResolvedValue({status:'rejected',cardStatus:'rejected'});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-decide-choices]')).toBeTruthy());
 expect(radio('drop')).toBeNull();
 await choose('reject');
 expect(el.querySelector('[data-reason-picker]')).toBeNull();
 expect(submit('reject')!.disabled).toBe(true);
 typeNote('確認是盜用');
 await vi.waitFor(()=>expect(submit('reject')!.disabled).toBe(false));
 submit('reject')!.click();
 await vi.waitFor(()=>expect(confirmState.current).toBeTruthy());
 // 重新審核仍是一步、有確認層；列的「標籤：值」用語系的分隔
 expect(confirmState.current!.message).toContain(i18n.global.t('review.confirm.row',{label:i18n.global.t('review.confirm.card'),value:'Night Detective'}));
 settleConfirm(true);
 await vi.waitFor(()=>expect(api.stampReview).toHaveBeenCalledWith('s1','local-reviewer',{verdict:'reject',note:'確認是盜用',generation:'g1'}));
});

it('clears the decision form when a Provider takedown arrives while confirming a re-review', async () => {
 api.fetchReviewDetail.mockReset().mockResolvedValue(reopened(true));
 api.stampReview.mockRejectedValue(new api.ApiError(409, 'x', 'review_reopen_provider_blocked'));
 await remount();
 await vi.waitFor(() => expect(radio('reject')).toBeTruthy());
 await choose('reject');
 typeNote('確認是盜用');
 await vi.waitFor(() => expect(submit('reject')!.disabled).toBe(false));
 submit('reject')!.click();
 await vi.waitFor(() => expect(confirmState.current).toBeTruthy());
 settleConfirm(true);
 await vi.waitFor(() => expect(el.textContent).toContain(t('review.providerReopenPaused')));
 expect(submit('reject')).toBeNull();
 expect(el.textContent).not.toContain(t('review.claimChanged'));
});

// owner 2026-11-23：兩個新駁回理由；審核標記（疑似 AI 原文、疑似搬運）三種決定都能標，作者看不到
it('reviewer flags ride along with any decision; the two new reasons are offered',async()=>{
 const d=withLength(3600,{claimedByMe:false});
 api.fetchReviewDetail.mockReset().mockResolvedValue(d);
 api.dropReview.mockClear();
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-decide-choices]')).toBeTruthy());
 expect(el.querySelector('[data-decision-marks]')).toBeNull();
 await choose('drop');
 const flag=el.querySelector<HTMLInputElement>('[data-decision-mark="suspect_ai_text"]')!;
 expect(flag.closest('label')!.textContent).toContain(i18n.global.t('reviewV2.marks.suspect_ai_text'));
 flag.click();await nextTick();
 submit('drop')!.click();
 await vi.waitFor(()=>expect(api.dropReview).toHaveBeenCalledWith('s1','local-reviewer',['suspect_ai_text']));
});
it('the reject picker offers the unedited-generated and copied-verbatim reasons',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(withLength(3600));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-decide-choices]')).toBeTruthy());
 await choose('reject');
 expect(el.querySelector('[data-reason-group="opening"] [data-reason="opening.unedited_generated"]')).toBeTruthy();
 expect(el.querySelector('[data-reason-group="setting"] [data-reason="character.copied_verbatim"]')).toBeTruthy();
 expect(el.textContent).toContain(i18n.global.t('review.reasons.opening.unedited_generated.name'));
});

// owner 2026-11-23：通過並附改進建議（選了通過才有、預設收合、不列字數與分級、作者看輔導版）
it('approve can carry suggestions; min-length and rating are not offered as suggestions',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(withLength(3600));
 api.stampReview.mockReset().mockResolvedValue(stampSaved('approve'));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-decide-choices]')).toBeTruthy());
 expect(el.querySelector('[data-suggest]')).toBeNull();
 await choose('approve');
 expect(el.querySelector('[data-reason-picker]')).toBeNull();
 el.querySelector<HTMLButtonElement>('[data-suggest-toggle]')!.click();await nextTick();
 expect(el.querySelector('[data-reason="content.min_length"]')).toBeNull();
 expect(el.querySelector('[data-reason="rating.mismatch"]')).toBeNull();
 el.querySelector<HTMLInputElement>('[data-reason="opening.no_reply_hook"]')!.click();await nextTick();
 expect(el.querySelector('[data-reason-preview]')!.textContent).toContain(i18n.global.t('review.reasons.opening.no_reply_hook.coachFix'));
 expect(submit('approve')!.textContent!.trim()).toBe(i18n.global.t('reviewAi.first.submit.approve'));
 submit('approve')!.click();
 await vi.waitFor(()=>expect(api.stampReview).toHaveBeenCalledWith('s1','local-reviewer',{finalSource:'human_no_ai',verdict:'approve',note:'',generation:'g1',suggestions:['opening.no_reply_hook']}));
 expect(confirmState.current).toBeNull();
});

it('drop works without a claim, needs no confirmation, and can be restored from the result',async()=>{
 const d=withLength(3600,{claimedByMe:false});
 api.fetchReviewDetail.mockReset().mockResolvedValue(d);
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-decide-choices]')).toBeTruthy());
 api.claimReview.mockClear();
 // 沒領取：通過、駁回不能選；不受理可以
 expect(radio('approve')!.disabled).toBe(true);
 expect(radio('reject')!.disabled).toBe(true);
 await choose('drop');
 expect(el.querySelector('[data-drop-info]')).toBeTruthy();
 submit('drop')!.click();
 await vi.waitFor(()=>expect(api.dropReview).toHaveBeenCalledWith('s1','local-reviewer',[]));
 expect(confirmState.current).toBeNull();
 await vi.waitFor(()=>expect(el.querySelector('[data-dropped-card]')?.textContent).toBe(i18n.global.t('reviewV2.decide.resultDropped')));
 expect(el.querySelector('[data-decide-choices]')).toBeNull();
 expect(api.claimReview).not.toHaveBeenCalled();
 expect(api.stampReview).not.toHaveBeenCalled();
 const reads=api.fetchReviewDetail.mock.calls.length;
 el.querySelector<HTMLButtonElement>('[data-restore]')!.click();
 await vi.waitFor(()=>expect(api.restoreReview).toHaveBeenCalledWith('s1','local-reviewer'));
 await vi.waitFor(()=>expect(el.querySelector('[data-decide-choices]')).toBeTruthy());
 expect(api.fetchReviewDetail.mock.calls.length).toBeGreaterThan(reads);
 expect(el.querySelector('[data-dropped-card]')).toBeNull();
 expect([...el.querySelectorAll<HTMLInputElement>('[data-decide-choices] input')].some(i=>i.checked)).toBe(false);
});

it('a card opened from the dropped list is read-only until restored',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValueOnce({...withLength(3600),dropped:true}).mockResolvedValue(withLength(3600));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-dropped-card]')).toBeTruthy());
 expect(el.querySelector('[data-dropped-card]')!.textContent).toBe(i18n.global.t('reviewV2.dropped.title'));
 expect(el.textContent).toContain(i18n.global.t('reviewV2.dropped.readonly'));
 expect(el.querySelector('[data-decide-choices]')).toBeNull();
 expect(el.querySelector('#review-note')).toBeNull();
 el.querySelector<HTMLButtonElement>('[data-restore]')!.click();
 await vi.waitFor(()=>expect(api.restoreReview).toHaveBeenCalledWith('s1','local-reviewer'));
 await vi.waitFor(()=>expect(el.querySelector('[data-decide-choices]')).toBeTruthy());
 expect(el.querySelector('[data-dropped-card]')).toBeNull();
});

// 審卡 V2 第二批（ui.md §4.1）：更新改成預設「更新內容」；重新審核沒有差異，仍停在基本資料
it('a first submission opens on the dialogue tab; updates open on what changed; a re-review stays on the basic tab',async()=>{
 const d=withLength(3600);
 api.fetchReviewDiff.mockResolvedValue({state:'no_base'});
 api.fetchReviewDetail.mockReset().mockResolvedValue({...d,submission:{...d.submission,kind:'first',type:'first'}});
 await remount();
 const tab=(s:string)=>button(i18n.global.t(`editor.section.${s}`));
 await vi.waitFor(()=>expect(tab('dialogue')?.getAttribute('aria-pressed')).toBe('true'));
 expect(tab('basic')!.getAttribute('aria-pressed')).toBe('false');
 api.fetchReviewDetail.mockReset().mockResolvedValue({...d,submission:{...d.submission,kind:'re',type:'update'}});
 await remount();
 await vi.waitFor(()=>expect(button(i18n.global.t('review.section.changes'))?.getAttribute('aria-pressed')).toBe('true'));
 expect(tab('basic')!.getAttribute('aria-pressed')).toBe('false');
 expect(tab('dialogue')!.getAttribute('aria-pressed')).toBe('false');
 api.fetchReviewDetail.mockReset().mockResolvedValue({...d,submission:{...d.submission,kind:'re',type:'reopen',reopen:true}});
 await remount();
 await vi.waitFor(()=>expect(tab('basic')?.getAttribute('aria-pressed')).toBe('true'));
 expect(button(i18n.global.t('review.section.changes'))).toBeUndefined();
});

it('shows the author profile to the reviewer when the detail carries one',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue({...withLength(3600),authorProfile:profile('new')});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-author-profile]')).toBeTruthy());
 expect(el.querySelector('[data-profile-tier]')?.textContent).toBe(i18n.global.t('reviewV2.mark.tier.new'));
 api.fetchReviewDetail.mockReset().mockResolvedValue(withLength(3600));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-decide-choices]')).toBeTruthy());
 expect(el.querySelector('[data-author-profile]')).toBeNull();
});

// 作者行為（UI 小稿 ui-author-behavior.md）：掛在作者面板裡、標記之下、依據之上；沒權限時整區不顯示，頁面照常
it('the author panel shows author activity under the marks, above the basis list',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue({...withLength(3600),authorProfile:profile('stable')});
 api.fetchReviewAuthorActivity.mockResolvedValue({anomalies:[{code:'quota_full',value:3}],weekly:{used:3,limit:3,deviceShared:false},submissions7d:3,submissions24h:2,pendingNow:1,avgGapHours:5,minutesSincePrevious:90,recent:[],deviceAccounts:1,priorApproved:2,accountAgeDays:30});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-author-profile] [data-activity-anomalies]')).toBeTruthy());
 expect(api.fetchReviewAuthorActivity).toHaveBeenCalledWith('s1','local-reviewer');
 const activity=el.querySelector('[data-author-profile] [data-author-activity]')!;
 const basis=el.querySelector('[data-author-profile] .profile__basis')!;
 expect(activity.compareDocumentPosition(basis)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
 expect(activity.textContent).toContain('本週 3 / 3，已用完');
});

it('a 403 from author activity hides only that section; the profile and decision still render',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue({...withLength(3600),authorProfile:profile('stable')});
 api.fetchReviewAuthorActivity.mockRejectedValue(new api.ApiError(403,'x'));
 await remount();
 await vi.waitFor(()=>expect(api.fetchReviewAuthorActivity).toHaveBeenCalled());
 await vi.waitFor(()=>expect(el.querySelector('[data-author-profile]')).toBeTruthy());
 await vi.waitFor(()=>expect(el.querySelector('[data-author-activity]')).toBeNull());
 expect(el.querySelector('[data-author-profile] .profile__basis')).toBeTruthy();
 expect(el.querySelector('[data-decide-choices]')).toBeTruthy();
});

// AI 快速通道（任務 2026-11-25-ai-review-fast-track）：系統蓋的章標出來源；管理員沒蓋章也能從結果卡改判（＝撤回）
it('a fast-track approval shows the system stamp and offers a manager the correction without a stamp of their own',async()=>{
 const detail=pendingDetail();
 api.fetchReviewDetail.mockReset().mockResolvedValue({...detail,submission:{...detail.submission,status:'approved',canCorrect:true,manager:true,claimedByMe:false,stampedByMe:false,
  stamps:[{verdict:'approve',note:'',at:2,mine:false,finalSource:'ai_fast_track'}]}});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-other-stamps] [data-final-source="ai_fast_track"]')).toBeTruthy());
 expect(el.querySelector('[data-other-stamps] [data-final-source="ai_fast_track"]')!.textContent!.trim()).toBe(i18n.global.t('reviewAi.two.source.ai_fast_track'));
 const action=[...el.querySelectorAll('button')].find(b=>b.textContent?.trim()===i18n.global.t('review.correction.action'));
 expect(action).toBeTruthy();
 action!.click();
 await vi.waitFor(()=>expect(el.querySelector('#correction-note')).toBeTruthy());
});

it.each([true,false,null])("does not suggest a retired suspension in a public re-review (v2=%s)",async(v2)=>{
 const item=reopened(false);
 capabilities.mockResolvedValue({moderationV2:v2});
 api.fetchReviewDetail.mockReset().mockResolvedValue({...item,submission:{...item.submission,reopenSource:'public'}});
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-reopen-notice]')).toBeTruthy());
 const hint=()=>el.querySelector('[data-reject-locked]')?.textContent??'';
 if(v2===false)await vi.waitFor(()=>expect(hint()).toContain(t('review.reopen.frozenDecide')));
 else{
  if(v2)await vi.waitFor(()=>expect(hint()).toContain(t('moderationV2.make_private')));
  expect(hint()).not.toContain('暫停公開');
 }
 expect(radio('reject')).toBeNull();
});

it('shows a game card\'s promo images in the card info, numbered in the author\'s order',async()=>{
 app.unmount();
 const empty={personaChars:0,worldbookEntryCount:0,worldbookEnabledCount:0,worldbookConstantCount:0,worldbookChars:0,worldbookConstantChars:0,estimatedConstantTokens:0,estimatedMaxTokens:0};
 api.fetchReviewDetail.mockReset().mockResolvedValue({
  submission:{id:'s1',kind:'first',status:'approved',contentHash:'version:v1',submittedAt:1,rating:null,claimedByMe:false,stampedByMe:true,required:1,stamps:[{verdict:'approve',note:'',at:2}]},
  card:{id:'100001',roleId:'r1'},
  detail:{partial:true,closed:true,document:{roleName:'Night Detective',roleDesc:'',roleAvatar:'',roleBackground:'',roleTag:'[]',userName:'',roleDetailDesc:'',roleType:'',roleSex:'',roleSpeech:'',language:'',talkExample:'',roleOutputContract:''},
   greetings:{welcome:'',alternates:[],prologue:[]},worldbook:null,worldbookAvailable:false,
   authorAsset:{rules:[],mountTrigger:'',mountLayer:'',pageMode:'classic',status:'',version:0},
   hashes:{card:'',welcome:'',worldbook:'',authorAsset:'',content:'version:v1'},costProfile:empty,
   promoImages:['https://media.example/a.webp','https://media.example/b.webp']},
 });
 const router=createRouter({history:createMemoryHistory(),routes:[{path:'/review/:id',component:Page}]});await router.push('/review/s1');app=createApp(Page).use(createPinia()).use(router).use(i18n);app.mount(el);
 await vi.waitFor(()=>expect(el.querySelectorAll('.media__cell')).toHaveLength(2));
 const cells=[...el.querySelectorAll('.media__cell')];
 expect(cells.map(c=>c.querySelector('img')?.getAttribute('src'))).toEqual(['https://media.example/a.webp','https://media.example/b.webp']);
 expect(cells.map(c=>c.querySelector('.media__n')?.textContent)).toEqual(['1','2']);
 expect(el.textContent).not.toMatch(/games\.card\.media/);
});

// 遊戲投稿併回卡片審核（2026-12-16 game-review-merge ui.md §4）：遊戲是卡上的標示，跟卡片同一次決定
const gameDetail=()=>{const d=pendingDetail();return {...d,detail:{...d.detail,game:{status:'pending' as const,tags:[19]}}};};
it('shows a game submission read-only and decides it with the card in one approval',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(gameDetail());
 api.stampReview.mockReset().mockResolvedValue(stampSaved('approve'));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-game-info-genres] li')).not.toBeNull());
 const info=el.querySelector('[data-game-info]')!;
 expect(info.textContent).toContain(i18n.global.t('review.game.title'));
 expect(info.textContent).toContain(i18n.global.t('review.game.note'));
 expect(info.querySelector('button, input, textarea')).toBeNull();
 const options=[...el.querySelectorAll<HTMLInputElement>('[data-decide-choices] input[name=decide]')].map((r)=>r.value);
 expect(options.slice(0,2)).toEqual(['approve','skipGame']);
 await choose('approve');
 submit('approve')!.click();
 await vi.waitFor(()=>expect(api.stampReview).toHaveBeenCalledWith('s1','local-reviewer',{generation:'g1',finalSource:'human_no_ai',verdict:'approve',note:''}));
});

it('approves the card without the game only with a reason the author can read',async()=>{
 const skipped=()=>{const d=gameDetail();return {...d,retainUntil:Date.UTC(2026,11,30),submission:{...d.submission,status:'approved',claimedByMe:false,stampedByMe:true,stamps:[{verdict:'approve' as const,note:'',at:2,mine:true,finalSource:'human_no_ai'}]},detail:{...d.detail,game:{status:'denied' as const,tags:[19],reason:'比較像聊天故事'}}};};
 api.fetchReviewDetail.mockReset().mockResolvedValueOnce(gameDetail()).mockResolvedValue(skipped());
 api.stampReview.mockReset().mockResolvedValue(stampSaved('approve'));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-choose-skip-game] input')).not.toBeNull());
 el.querySelector<HTMLInputElement>('[data-choose-skip-game] input')!.click();
 await vi.waitFor(()=>expect(el.querySelector('[data-submit-skip-game]')).not.toBeNull());
 expect(el.querySelector('[data-reason-picker]')).toBeNull();
 expect(el.querySelector('label[for="review-note"]')?.textContent).toBe(i18n.global.t('review.game.skipReason'));
 const send=()=>el.querySelector<HTMLButtonElement>('[data-submit-skip-game]')!;
 expect(send().textContent?.trim()).toBe(i18n.global.t('review.game.skip'));
 send().click();
 await vi.waitFor(()=>expect(el.querySelector('[data-skip-reason-err]')?.textContent).toBe(i18n.global.t('review.game.skipReason.err')));
 expect(document.activeElement?.id).toBe('review-note');
 expect(api.stampReview).not.toHaveBeenCalled();
 const note=el.querySelector<HTMLTextAreaElement>('#review-note')!;
 note.value='  比較像聊天故事  ';note.dispatchEvent(new Event('input'));
 await nextTick();
 expect(el.querySelector('[data-skip-reason-err]')).toBeNull();
 send().click();
 await vi.waitFor(()=>expect(api.stampReview).toHaveBeenCalledWith('s1','local-reviewer',{generation:'g1',finalSource:'human_no_ai',verdict:'approve',note:'',gameSkipReason:'比較像聊天故事'}));
 // 結果卡：遊戲標示留著、成功字在卡裡、說明欄是寫給作者的理由；遊戲資訊區與不收錄選項不再出現
 await vi.waitFor(()=>expect(el.querySelector('[data-game-skip-done]')?.textContent).toBe(i18n.global.t('review.game.skipDone')));
 const result=el.querySelector('[data-result-card]')!.parentElement!;
 expect(result.querySelector('[data-game-chip]')).not.toBeNull();
 expect(result.textContent).toContain('比較像聊天故事');
 expect(el.querySelector('[data-game-info]')).toBeNull();
 expect(el.querySelector('[data-choose-skip-game]')).toBeNull();
});

it('has no game block or game option for an ordinary card',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(pendingDetail());
 await remount();
 await vi.waitFor(()=>expect(radio('approve')).not.toBeNull());
 expect(el.querySelector('[data-game-info]')).toBeNull();
 expect(el.querySelector('[data-choose-skip-game]')).toBeNull();
});

// 核准已記下、還沒公開的卡（多半是壓住的參賽卡）：伺服器狀態仍是 pending，另外帶 decided
const heldDetail=(over:object={})=>{const base=pendingDetail([{verdict:'approve',note:'',at:2}]);return{...base,retainUntil:Date.now()+1000,submission:{...base.submission,type:'update',claimedByMe:false,decided:true,...over}};};
it('a manager reading a held card sees a finished review, and that the event keeps it private',async()=>{
 api.claimReview.mockClear();api.fetchReviewDiff.mockClear();
 api.fetchReviewDetail.mockReset().mockResolvedValue(heldDetail({inEvent:true}));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-result-card]')).toBeTruthy());
 expect(el.querySelector('.result__now')?.textContent).toBe(i18n.global.t('review.result.now.decided'));
 expect(el.querySelector('[data-in-event]')?.textContent).toBe(i18n.global.t('review.result.inEvent'));
 expect(el.querySelector('#review-note')).toBeNull();
 // 沒有領取、沒有更新內容（伺服器已經不給），也不說別人正在審
 const claim=i18n.global.t('review.action.claim');
 expect([...el.querySelectorAll<HTMLButtonElement>('button')].filter(b=>b.textContent?.trim()===claim&&!b.disabled)).toEqual([]);
 expect(el.querySelector('[data-claim-taken]')).toBeNull();
 expect([api.claimReview.mock.calls.length,api.fetchReviewDiff.mock.calls.length]).toEqual([0,0]);
});
it('an approved card still on its way out is finished too, without a word about an event',async()=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(heldDetail());
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('.result__now')?.textContent).toBe(i18n.global.t('review.result.now.decided')));
 expect(el.querySelector('[data-in-event]')).toBeNull();
});
it('a reviewer who cannot read a decided card is told the review is finished, not that someone else has it',async()=>{
 app.unmount();
 api.fetchReviewDetail.mockReset().mockRejectedValue(new api.ApiError(409,'x','claim this submission first'));
 api.claimReview.mockReset().mockRejectedValue(new api.ApiError(409,'x','submission already decided'));
 await remount();
 await vi.waitFor(()=>expect(el.querySelector('[data-claim-taken]')?.textContent).toContain(i18n.global.t('review.claim.decided')));
 expect(el.textContent).not.toContain(i18n.global.t('review.claim.otherNote'));
});
it.each([['event_entry_unmanaged','events.error.event_entry_unmanaged'],['review_approval_unavailable','review.approvalUnavailable']])('an approval refused with %s explains itself',async(code,key)=>{
 api.fetchReviewDetail.mockReset().mockResolvedValue(pendingDetail());
 await remount();
 await vi.waitFor(()=>expect(radio('approve')).toBeTruthy());
 await choose('approve');
 api.stampReview.mockRejectedValue(new api.ApiError(409,'x',code));
 submit('approve')!.click();
 await vi.waitFor(()=>expect(el.textContent).toContain(i18n.global.t(key)));
 expect(i18n.global.te(key)).toBe(true);
 expect(el.textContent).not.toContain(i18n.global.t('review.claimChanged'));
});
