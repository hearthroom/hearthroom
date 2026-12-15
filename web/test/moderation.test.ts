import { ApiError } from "../src/lib/api";
import { clearModerationDrafts } from "../src/lib/moderation-drafts";
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { createApp, nextTick, reactive, type App } from 'vue';
import { createPinia } from 'pinia';
import { createRouter, createMemoryHistory, type Router } from 'vue-router';
import { i18n } from '../src/lib/i18n';
const mock=vi.hoisted(()=>({request:vi.fn(),confirm:vi.fn(async()=>true)}));
vi.mock('../src/lib/moderation',()=>({moderationRequest:mock.request}));
vi.mock('../src/lib/community',async original=>({...await original<object>(),communityRequest:async(path:string)=>path==='/moderation/capabilities'?{moderationV2:false}:null}));
let session:ReturnType<typeof reactive<{me:{accountNumId:number}|null;accessToken:()=>Promise<string>}>>;
vi.mock('../src/lib/session',()=>({useSession:()=>session}));
vi.mock('../src/lib/review',()=>({useReviewer:()=>({refresh:vi.fn(),reviewer:true,role:'reviewer',pending:1})}));
vi.mock('../src/lib/confirm',()=>({confirmDialog:mock.confirm,settleConfirm:vi.fn()}));
import Page from '../src/pages/ModerationPage.vue';
let app:App,el:HTMLElement,router:Router;
beforeEach(async()=>{
 clearModerationDrafts();
 session=reactive({accessToken:async()=>'reviewer',me:{accountNumId:2}});
 mock.request.mockReset().mockImplementation(async(path:string)=>path.startsWith('/cases')?{items:[{id:'case1',cardNumber:100624,version:'v1',title:'Sample work',action:'suspend',status:'pending',reason:'Specific issue',createdAt:Date.now(),canVote:true,canResolve:false,votes:[{vote:'confirm',reason:'Specific issue',at:Date.now()}]}],hasNext:false}:{items:[],hasNext:false});
 el=document.createElement('div');document.body.append(el);
 router=createRouter({history:createMemoryHistory(),routes:['cases','cards','history'].map(tab=>({path:`/review/${tab}`,component:Page,meta:{managementTab:tab}}))});await router.push('/review/cases');
 app=createApp(Page).use(createPinia()).use(router).use(i18n);app.mount(el);await nextTick();
 await vi.waitFor(()=>expect(document.body.textContent).toContain('Sample work'));
});
afterEach(()=>{app?.unmount();el?.remove();vi.clearAllMocks();});
it('requires an independent reason and confirmation before voting, then refreshes durable state',async()=>{
 const open=document.querySelector<HTMLButtonElement>('[data-case="case1"]')!;open.click();await nextTick();
 const vote=document.querySelector<HTMLButtonElement>('[data-vote="confirm"]')!;expect(vote.disabled).toBe(true);
 const reason=document.querySelector<HTMLTextAreaElement>('#case-reason')!;reason.value='Confirmed after reading';reason.dispatchEvent(new Event('input'));await nextTick();
 vote.click();await vi.waitFor(()=>expect(mock.confirm).toHaveBeenCalled());
 await vi.waitFor(()=>expect(mock.request).toHaveBeenCalledWith('/cases/case1/vote','reviewer',{vote:'confirm',reason:'Confirmed after reading'}));
});
it('does not mutate when the confirmation is cancelled',async()=>{
 mock.confirm.mockResolvedValueOnce(false);document.querySelector<HTMLButtonElement>('[data-case="case1"]')!.click();await nextTick();
 const reason=document.querySelector<HTMLTextAreaElement>('#case-reason')!;reason.value='Reason';reason.dispatchEvent(new Event('input'));await nextTick();
 document.querySelector<HTMLButtonElement>('[data-vote="confirm"]')!.click();await nextTick();await nextTick();
 expect(mock.request.mock.calls.some(c=>c[0].endsWith('/vote'))).toBe(false);
});
it('invalidates a pending confirmation when the account changes',async()=>{
 let confirm!:(ok:boolean)=>void;mock.confirm.mockImplementationOnce(()=>new Promise<boolean>(r=>{confirm=r;}));
 document.querySelector<HTMLButtonElement>('[data-case="case1"]')!.click();await nextTick();
 const reason=document.querySelector<HTMLTextAreaElement>('#case-reason')!;reason.value='Old account';reason.dispatchEvent(new Event('input'));await nextTick();
 document.querySelector<HTMLButtonElement>('[data-vote="confirm"]')!.click();await nextTick();
 session.me={accountNumId:99};await nextTick();confirm(true);await nextTick();await nextTick();
 expect(mock.request.mock.calls.some(c=>c[0].endsWith('/vote'))).toBe(false);
 expect(document.querySelector('#case-reason')).toBeNull();
});
it('discards a delayed card response after changing tabs',async()=>{
 let finish!:(data:unknown)=>void;
 mock.request.mockImplementation(async(path:string)=>path.startsWith('/cards?')?{items:[{id:'card1',name:'Card one'}]}:path.startsWith('/cards/card1')?new Promise(r=>{finish=r;}):{items:[]});
 await router.push('/review/cards');await vi.waitFor(()=>expect(document.body.textContent).toContain('Card one'));
 document.querySelector<HTMLButtonElement>('.work-item')!.click();await vi.waitFor(()=>expect(finish).toBeDefined());await router.push('/review/cases');await nextTick();
 finish({card:{id:'card1',name:'Stale card',tags:[]},cases:[],events:[],reviews:[]});await nextTick();await nextTick();
 expect(document.body.textContent).not.toContain('Stale card');
});
it.each(['confirmed','pending'])('delist confirms the immediate action and only reports success for a confirmed case (%s)',async status=>{
 mock.request.mockImplementation(async(path:string)=>{
  if(path.startsWith('/cards?'))return {items:[{id:'card1',name:'Card one'}]};
  if(path.startsWith('/cards/card1'))return {card:{id:'card1',name:'Card one',tags:[],status:'approved',boardHidden:false,publicBlocked:false},cases:[],events:[],reviews:[]};
  if(path==='/cases')return {status};
  return {items:[]};
 });
 await router.push('/review/cards');
 await vi.waitFor(()=>expect(document.body.textContent).toContain('Card one'));
 document.querySelector<HTMLButtonElement>('.work-item')!.click();
 await vi.waitFor(()=>expect(document.querySelector('#card-reason')).not.toBeNull());
 const reason=document.querySelector<HTMLTextAreaElement>('#card-reason')!;
 reason.value='Specific delist reason';reason.dispatchEvent(new Event('input'));await nextTick();
 document.querySelector<HTMLButtonElement>('.work-submit')!.click();
 await vi.waitFor(()=>expect(mock.request).toHaveBeenCalledWith('/cases','reviewer',expect.objectContaining({
  action:'delist',cardId:'card1',reason:'Specific delist reason',confirmImmediateDelist:true,
 })));
 if(status==='confirmed')await vi.waitFor(()=>expect(document.querySelector('[role="status"]')?.textContent).toContain(i18n.global.t('moderation.saved')));
 else {
  await vi.waitFor(()=>expect(document.querySelector('[role="alert"]')?.textContent).toContain(i18n.global.t('moderation.error.delistRefresh')));
  expect(document.querySelector('[role="status"]')).toBeNull();
 }
});
it('invalidates a pending vote confirmation when navigating to another management section',async()=>{
 let confirm!:(ok:boolean)=>void;mock.confirm.mockImplementationOnce(()=>new Promise<boolean>(r=>{confirm=r;}));
 document.querySelector<HTMLButtonElement>('[data-case="case1"]')!.click();await nextTick();
 const reason=document.querySelector<HTMLTextAreaElement>('#case-reason')!;reason.value='Checked';reason.dispatchEvent(new Event('input'));await nextTick();
 document.querySelector<HTMLButtonElement>('[data-vote="confirm"]')!.click();await nextTick();
 await router.push('/review/cards');await nextTick();confirm(true);await nextTick();await nextTick();
 expect(mock.request.mock.calls.some(c=>c[0].endsWith('/vote'))).toBe(false);
 expect(document.querySelector('#case-reason')).toBeNull();
});
it('keeps the new operation busy and owns its confirmation when an earlier tab request finishes',async()=>{
 let finishOld!:(value:unknown)=>void,finishConfirm!:(ok:boolean)=>void;
 mock.request.mockImplementation(async(path:string)=>{
  if(path.endsWith('/vote'))return new Promise(r=>{finishOld=r;});
  if(path.startsWith('/cards?'))return {items:[{id:'card1',name:'Card one'}]};
  if(path.startsWith('/cards/card1'))return {card:{id:'card1',name:'Card one',tags:[],boardHidden:false,publicBlocked:false},cases:[],events:[],reviews:[]};
  return {items:[]};
 });
 document.querySelector<HTMLButtonElement>('[data-case="case1"]')!.click();await nextTick();
 const oldReason=document.querySelector<HTMLTextAreaElement>('#case-reason')!;oldReason.value='First vote';oldReason.dispatchEvent(new Event('input'));await nextTick();
 document.querySelector<HTMLButtonElement>('[data-vote="confirm"]')!.click();await vi.waitFor(()=>expect(finishOld).toBeDefined());
 await router.push('/review/cards');await vi.waitFor(()=>expect(document.body.textContent).toContain('Card one'));
 document.querySelector<HTMLButtonElement>('.work-item')!.click();await vi.waitFor(()=>expect(document.querySelector('#card-reason')).not.toBeNull());
 const newReason=document.querySelector<HTMLTextAreaElement>('#card-reason')!;newReason.value='Second proposal';newReason.dispatchEvent(new Event('input'));await nextTick();
 mock.confirm.mockImplementationOnce(()=>new Promise<boolean>(r=>{finishConfirm=r;}));
 document.querySelector<HTMLButtonElement>('.work-submit')!.click();await vi.waitFor(()=>expect(finishConfirm).toBeDefined());
 finishOld({ok:true});await nextTick();await nextTick();
 expect(document.querySelector<HTMLButtonElement>('.work-submit')!.disabled).toBe(true);
 await router.push('/review/cases');await nextTick();
 const {settleConfirm}=await import('../src/lib/confirm');expect(settleConfirm).toHaveBeenCalledWith(false);
 finishConfirm(false);
});

// 重新審核（審核員 2026-11-08）：已發布的卡從管理頁送回待審清單，跟處置案件分開走
it('a published card can be sent back for re-review with a reason; a card already in re-review cannot',async()=>{
 const history=(reviews:unknown[])=>({card:{id:'card1',name:'Card one',tags:[],status:'approved',boardHidden:false,publicBlocked:false,reopen:{state:reviews.length?'in_progress':'available',pendingId:null,frozenOnly:false}},cases:[],events:[],reviews});
 let reviews:unknown[]=[];
 mock.request.mockImplementation(async(path:string)=>path.startsWith('/cards?')?{items:[{id:'card1',name:'Card one'}]}:path==='/cards/card1/reopen'?{id:'r1'}:path.startsWith('/cards/card1')?history(reviews):{items:[]});
 await router.push('/review/cards');await vi.waitFor(()=>expect(document.body.textContent).toContain('Card one'));
 document.querySelector<HTMLButtonElement>('.work-item')!.click();await vi.waitFor(()=>expect(document.querySelector('#case-action')).not.toBeNull());
 const select=document.querySelector<HTMLSelectElement>('#case-action')!;
 expect([...select.options].map(o=>o.value)).toContain('reopen');
 select.value='reopen';select.dispatchEvent(new Event('change'));await nextTick();
 expect(document.body.textContent).toContain(i18n.global.t('moderation.proposal.reopen'));
 const reason=document.querySelector<HTMLTextAreaElement>('#card-reason')!;reason.value='疑似盜用';reason.dispatchEvent(new Event('input'));await nextTick();
 document.querySelector<HTMLButtonElement>('.work-submit')!.click();
 await vi.waitFor(()=>expect(mock.request).toHaveBeenCalledWith('/cards/card1/reopen','reviewer',{reason:'疑似盜用'}));
 expect(mock.request.mock.calls.some(c=>c[0]==='/cases'&&c[2])).toBe(false);
 reviews=[{id:'r1',kind:'re',status:'pending',note:'疑似盜用',submittedAt:1,version:'version:v1',reopen:1}];
 await router.push('/review/cases');await router.push('/review/cards');await vi.waitFor(()=>expect(document.body.textContent).toContain('Card one'));
 document.querySelector<HTMLButtonElement>('.work-item')!.click();await vi.waitFor(()=>expect(document.querySelector('#case-action')).not.toBeNull());
 expect([...document.querySelector<HTMLSelectElement>('#case-action')!.options].map(o=>o.value)).not.toContain('reopen');
 expect(document.querySelector('[data-reopen-state]')?.textContent).toContain(i18n.global.t('moderation.reopen.state.in_progress'));
});
// 審核頁「這位作者的卡」連到作品管理時帶卡號：一打開就是那張卡（2026-11-08）
it('opens the works tab already searching the card number from the link',async()=>{
 app.unmount();mock.request.mockClear();
 await router.push('/review/cards?q=100003');
 app=createApp(Page).use(createPinia()).use(router).use(i18n);app.mount(el);
 await vi.waitFor(()=>expect(mock.request).toHaveBeenCalledWith(expect.stringMatching(/^\/cards\?q=100003&/),'reviewer'));
 expect(document.querySelector<HTMLInputElement>('input[type="search"], input')?.value).toBe('100003');
});

// 駁回改判為通過（ui-flip-approve.md）：作品管理的審核歷程，管理員在駁回列看到入口（到詳情結果卡填理由）；
// 改判審核中、改判單本身照實標示
it('card history: a rejected row offers change-to-approved when the server allows it, and flip rows are labelled',async()=>{
 mock.request.mockImplementation(async(path:string)=>{
  if(path.startsWith('/cards?'))return {items:[{id:'card1',name:'Card one'}]};
  if(path.startsWith('/cards/card1'))return {card:{id:'card1',name:'Card one',tags:[],boardHidden:false,publicBlocked:false,status:'rejected'},cases:[],events:[],reviews:[
   {id:'s2',kind:'first',status:'rejected',note:'Wrong call',submittedAt:2,version:'version:v2',reopen:0,flip:{pendingId:null,approvedId:null,canStart:true}},
   {id:'s1',kind:'first',status:'rejected',note:'Earlier',submittedAt:1,version:'version:v1',reopen:0,flip:{pendingId:'f1',approvedId:null,canStart:false}},
   {id:'f1',kind:'first',status:'pending',note:'',submittedAt:3,version:'version:v1',reopen:0,flipOf:'s1',flip:{pendingId:null,approvedId:null,canStart:false}},
  ]};
  return {items:[]};
 });
 await router.push('/review/cards');await vi.waitFor(()=>expect(document.body.textContent).toContain('Card one'));
 document.querySelector<HTMLButtonElement>('.work-item')!.click();
 await vi.waitFor(()=>expect(document.querySelector('[data-history-review="s2"]')).not.toBeNull());
 const entry=document.querySelector('[data-history-review="s2"] [data-flip-entry]')!;
 expect(entry.getAttribute('href')).toBe('/review/s2?flip=1');
 expect(entry.textContent?.trim()).toBe(i18n.global.t('review.flipApprove.action'));
 expect(document.querySelector('[data-history-review="s1"] [data-flip-entry]')).toBeNull();
 expect(document.querySelector('[data-history-review="s1"]')!.textContent).toContain(i18n.global.t('review.history.flipPending'));
 expect(document.querySelector('[data-history-review="f1"]')!.textContent).toContain(i18n.global.t('review.flipApprove.detailChip'));
});

it('card history distinguishes a withdrawn re-review from one replaced by a new submission', async () => {
 const previousReview = {kind:'re',status:'superseded',note:'',submittedAt:1,version:'version:v1',reopen:true};
 mock.request.mockImplementation(async (path: string) => {
  if (path.startsWith('/cards?')) return {items:[{id:'card1',name:'Card one'}]};
  if (path.startsWith('/cards/card1')) return {
   card:{id:'card1',name:'Card one',tags:[],boardHidden:false,publicBlocked:false,status:'approved'},
   cases:[],
   events:[],
   reviews:[
    {...previousReview,id:'withdrawn',reopenWithdrawn:true},
    {...previousReview,id:'replaced',reopenWithdrawn:false},
   ],
  };
  return {items:[]};
 });
 await router.push('/review/cards');
 await vi.waitFor(() => expect(document.body.textContent).toContain('Card one'));
 document.querySelector<HTMLButtonElement>('.work-item')!.click();
 await vi.waitFor(() => expect(document.querySelector('[data-history-review="withdrawn"]')).not.toBeNull());
 expect(document.querySelector('[data-history-review="withdrawn"]')?.textContent).toContain('已撤銷');
 expect(document.querySelector('[data-history-review="replaced"]')?.textContent).toContain('已由新版取代');
});
it('toggles the landing exclusion, says why a card is off the landing page, and marks the list',async()=>{
 let excluded=false;const eligible={value:true};
 mock.request.mockImplementation(async(path:string,_token:string,body?:{excluded:boolean})=>{
  if(path.startsWith('/cards?'))return {items:[{id:'card1',name:'Card one',tags:[],landingExcluded:excluded}]};
  if(path==='/cards/card1/landing'){excluded=body!.excluded;return {id:'card1',landingExcluded:excluded};}
  if(path.startsWith('/cards/card1'))return {card:{id:'card1',name:'Card one',tags:[],status:'approved',boardHidden:false,publicBlocked:false,landingExcluded:excluded,landingEligible:eligible.value},cases:[],events:[],reviews:[]};
  return {items:[]};
 });
 await router.push('/review/cards');await vi.waitFor(()=>expect(document.body.textContent).toContain('Card one'));
 document.querySelector<HTMLButtonElement>('.work-item')!.click();
 await vi.waitFor(()=>expect(document.querySelector('[data-landing-toggle]')).not.toBeNull());
 const block=()=>document.querySelector('[data-landing-exclude]')!.textContent!;
 expect(block()).toContain(i18n.global.t('moderation.landingShown'));
 document.querySelector<HTMLButtonElement>('[data-landing-toggle]')!.click();
 await vi.waitFor(()=>expect(mock.request).toHaveBeenCalledWith('/cards/card1/landing','reviewer',{excluded:true}));
 await vi.waitFor(()=>expect(block()).toContain(i18n.global.t('moderation.landingHidden')));
 expect(mock.confirm).not.toHaveBeenCalled();
 expect(document.querySelector('[data-landing-chip]')).not.toBeNull();
 expect(document.querySelector<HTMLButtonElement>('[data-landing-toggle]')!.textContent).toContain(i18n.global.t('moderation.landingInclude'));
 document.querySelector<HTMLButtonElement>('[data-landing-toggle]')!.click();
 await vi.waitFor(()=>expect(document.querySelector('[data-landing-chip]')).toBeNull());
 eligible.value=false;await router.push('/review/cases');await router.push('/review/cards');
 await vi.waitFor(()=>expect(document.body.textContent).toContain('Card one'));document.querySelector<HTMLButtonElement>('.work-item')!.click();
 await vi.waitFor(()=>expect(block()).toContain(i18n.global.t('moderation.landingIneligible')));
});

async function openSettings(){
 document.querySelector<HTMLButtonElement>('[data-case="case1"]')!.click();
 await nextTick();
 const btn=document.querySelector<HTMLButtonElement>('[data-read-settings]');
 expect(btn).toBeTruthy();
 btn!.click();
 await nextTick();
 return btn!;
}

it('reads the selected suspension once as inert text and clears it on account change',async()=>{
 mock.request.mockResolvedValueOnce({version:'v1',document:{roleDetailDesc:'<img src=x onerror="unsafe">'},
   greetings:{welcome:'Original'},worldbooks:[{name:'Book',entries:[{name:'Entry',content:'Hidden story'}]}],rules:[]});
 const btn=await openSettings();
 await vi.waitFor(()=>expect(document.querySelector('.work-settings')?.textContent).toContain('Hidden story'));
 expect(document.querySelector('.work-settings')?.textContent).toContain('<img src=x');
 expect(document.querySelector('.work-settings img, .work-settings a, .work-settings textarea, .work-settings button')).toBeNull();
 btn.click();await nextTick();
 expect(mock.request.mock.calls.filter(([path])=>path.endsWith('/settings'))).toEqual([['/cases/case1/settings','reviewer']]);
 session.me=null;await nextTick();
 expect(document.body.textContent).not.toContain('Hidden story');
});

it('offers a retry for failed settings, but never retries missing evidence',async()=>{
 mock.request.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new ApiError(404,'missing'));
 const btn=await openSettings();
 await vi.waitFor(()=>expect(document.querySelector('.work-settings [role=alert]')).toBeTruthy());
 document.querySelector<HTMLButtonElement>('.work-settings button')!.click();
 await vi.waitFor(()=>expect(document.body.textContent).toContain(i18n.global.t('moderation.settingsMissing')));
 expect(document.querySelector('.work-settings button')).toBeNull();
 btn.click();await nextTick();
 expect(mock.request.mock.calls.filter(([path])=>path.endsWith('/settings'))).toHaveLength(2);
});

it('allows a disputed suspension resolver but drops late settings after selecting an ineligible case',async()=>{
 let finish!:(data:unknown)=>void;
 mock.request.mockResolvedValueOnce({items:[
  {id:'case1',title:'Disputed',createdAt:1,version:'v1',action:'suspend',status:'disputed',canResolve:true,votes:[]},
  {id:'case2',title:'Other',createdAt:1,action:'restore_public',status:'pending',canVote:true,votes:[]},
 ]}).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
 session.me={accountNumId:77};
 await vi.waitFor(()=>expect(document.body.textContent).toContain('Disputed'));
 await openSettings();
 await vi.waitFor(()=>expect(finish).toBeDefined());
 document.querySelector<HTMLButtonElement>('.work-detail header button')!.click();await nextTick();
 document.querySelector<HTMLButtonElement>('[data-case="case2"]')!.click();await nextTick();
 finish({version:'v1',document:{roleDetailDesc:'Late secret'},worldbooks:[],rules:[],greetings:{}});
 await nextTick();await nextTick();
 expect(document.querySelector('[data-read-settings], .work-settings')).toBeNull();
 expect(document.body.textContent).not.toContain('Late secret');
});

it.each([
 [{},'editor.opening.greeting'],
 [{cardFormat:'fengyue'},'editor.opening.page'],
 [{cardFormat:'fengyue',openingMode:'greeting'},'editor.opening.greeting'],
] as const)('displays the effective opening mode for %j',async(authorAsset,key)=>{
 const {moderationSettings}=await import('../../shared/moderation-settings');
 mock.request.mockResolvedValueOnce({version:'v1',...moderationSettings({authorAsset})});
 await openSettings();
 await vi.waitFor(()=>{
  const label=Array.from(document.querySelectorAll('.work-settings summary')).find(n=>n.textContent===i18n.global.t('editor.opening.mode'));
  expect(label?.nextElementSibling?.textContent).toBe(i18n.global.t(key));
 });
});

it('distinguishes legacy all-message rules from explicit empty targets',async()=>{
 const {moderationSettings}=await import('../../shared/moderation-settings');
 mock.request.mockResolvedValueOnce({version:'v1',...moderationSettings({authorAsset:{rules:[{name:'All'},{name:'Empty',targets:[]}]}})});
 await openSettings();
 await vi.waitFor(()=>expect(document.querySelector('.work-settings')?.textContent).toContain('Empty'));
 const rules=Array.from(document.querySelectorAll('.work-settings details details'));
 expect(rules[0].textContent).toContain(i18n.global.t('regex.rule.targets.ai'));
 expect(rules[1].textContent).not.toContain(i18n.global.t('regex.rule.targets.ai'));
});

it('opens a modal, restores a case draft after dismissal and discards it on account change',async()=>{
 const open=()=>document.querySelector<HTMLButtonElement>('[data-case="case1"]')!.click();
 const input=()=>document.querySelector<HTMLTextAreaElement>('#case-reason')!;
 open();await nextTick();
 expect(document.querySelector('[aria-modal=true]')).toBeTruthy();
 input().value='Unsent evidence';input().dispatchEvent(new Event('input'));await nextTick();
 input().dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await nextTick();
 expect(input()).toBeNull();
 open();await nextTick();
 expect(input().value).toBe('Unsent evidence');
 session.me={accountNumId:99};await nextTick();await vi.waitFor(()=>expect(document.querySelector('[data-case="case1"]')).toBeTruthy());
 open();await nextTick();expect(input().value).toBe('');
});

it('keeps the typed reason on conflict but blocks stale votes until refresh',async()=>{
 const {ApiError}=await import('../src/lib/api');
 document.querySelector<HTMLButtonElement>('[data-case]')!.click();await nextTick();
 const field=document.querySelector<HTMLTextAreaElement>('#case-reason')!;
 field.value='Keep this';field.dispatchEvent(new Event('input'));await nextTick();
 mock.request.mockRejectedValueOnce(new ApiError(409,'Changed','moderation_conflict'));
 const vote=document.querySelector<HTMLButtonElement>('[data-vote=confirm]')!;
 vote.click();
 await vi.waitFor(()=>expect(document.querySelector('[role=alert]')).toBeTruthy());
 expect(field.value).toBe('Keep this');expect(vote.disabled).toBe(true);
 document.querySelector<HTMLButtonElement>('[role=alert] button')!.click();
 await vi.waitFor(()=>expect(document.querySelector<HTMLButtonElement>('[data-vote=confirm]')?.disabled).toBe(false));
});

it('preserves a reason but resets an unavailable default action on reopening',async()=>{
 let hidden=false;
 mock.request.mockImplementation(async(path:string)=>{
  const card={id:'card1',name:'Card one',tags:[],status:'approved',boardHidden:hidden,publicBlocked:false};
  return path.startsWith('/cards?')?{items:[card]}:{card,cases:[],events:[],reviews:[]};
 });
 await router.push('/review/cards');
 const open=async()=>{
  await vi.waitFor(()=>expect(document.querySelector('.work-item')?.textContent).toContain('Card one'));
  document.querySelector<HTMLButtonElement>('.work-item')!.click();
  await vi.waitFor(()=>expect(document.querySelector('#card-reason')).toBeTruthy());
 };
 await open();
 const field=document.querySelector<HTMLTextAreaElement>('#card-reason')!;
 field.value='Saved reason';field.dispatchEvent(new Event('input'));await nextTick();
 document.querySelector<HTMLButtonElement>('.work-detail header button')!.click();await nextTick();
 hidden=true;await open();
 expect(document.querySelector<HTMLSelectElement>('#case-action')!.value).toBe('restore_listing');
 expect(document.querySelector<HTMLTextAreaElement>('#card-reason')!.value).toBe('Saved reason');
 expect(document.body.textContent).toContain(i18n.global.t('moderation.draft.optionsChanged'));
});

it('leaves a successful cover mark visible and unlocks the modal',async()=>{
 mock.request.mockImplementation(async(path:string)=>{
  const card={id:'100003',name:'Cover check',tags:[],status:'approved',coverUrl:'https://example.test/art',boardHidden:false,publicBlocked:false};
  if(path.endsWith('/cover'))return {coverReviewSensitive:true,coverSensitive:true};
  return path.startsWith('/cards?')?{items:[card]}:{card,cases:[],events:[],reviews:[]};
 });
 await router.push('/review/cards');
 await vi.waitFor(()=>expect(document.querySelector('.work-item')?.textContent).toContain('Cover check'));
 document.querySelector<HTMLButtonElement>('.work-item')!.click();
 await vi.waitFor(()=>expect(document.querySelector('#case-action')).toBeTruthy());
 const select=document.querySelector<HTMLSelectElement>('#case-action')!;
 select.value='cover_mark';select.dispatchEvent(new Event('change'));await nextTick();
 const field=document.querySelector<HTMLTextAreaElement>('.cover-mark textarea')!;
 field.value='Check';field.dispatchEvent(new Event('input'));await nextTick();
 document.querySelector<HTMLButtonElement>('.cover-mark .btn--primary')!.click();
 await vi.waitFor(()=>expect(document.querySelector('.cover-mark [role=status]')).toBeTruthy());
 expect(document.querySelector<HTMLButtonElement>('.work-detail header button')!.disabled).toBe(false);
 expect(document.querySelector('.tile-draft')).toBeNull();
});

it('keeps the filtered return path when the report dialog closes',async()=>{
 mock.request.mockImplementation(async(path:string)=>path.startsWith('/cards?')?{items:[{id:'100003',cardNumber:100003,name:'Sample work'}]}:{card:{id:'100003',name:'Sample work',tags:[]},cases:[],events:[],reviews:[]});
 await router.push('/review/cards?q=100003&report=sample&reportTab=overdue&reportQ=test');
 await vi.waitFor(()=>expect(document.querySelector('.work-detail')).not.toBeNull());
 document.querySelector<HTMLButtonElement>('.work-detail header button')!.click();await nextTick();
 const back=el.querySelector<HTMLAnchorElement>('a[href*="card-reports"]');
 expect(back).not.toBeNull();
 const url=new URL(back!.href);
 expect(url.searchParams.get('tab')).toBe('overdue');
 expect(url.searchParams.get('q')).toBe('test');
});

it('ignores a late cover response after reopening the same card with a different selection',async()=>{
 let finish!:(value:unknown)=>void;
 const card={id:'100003',name:'Late cover',tags:[],status:'approved',coverUrl:'https://example.test/art',boardHidden:false,publicBlocked:false};
 mock.request.mockImplementation(async(path:string)=>{
  if(path.endsWith('/cover'))return new Promise(resolve=>{finish=resolve;});
  return path.startsWith('/cards?')?{items:[{...card}]}:{card:{...card},cases:[],events:[],reviews:[]};
 });
 await router.push('/review/cards?q=100003');
 await vi.waitFor(()=>expect(document.querySelector('#case-action')).toBeTruthy());
 const select=document.querySelector<HTMLSelectElement>('#case-action')!;
 select.value='cover_mark';select.dispatchEvent(new Event('change'));await nextTick();
 const field=document.querySelector<HTMLTextAreaElement>('.cover-mark textarea')!;
 field.value='Check';field.dispatchEvent(new Event('input'));await nextTick();
 document.querySelector<HTMLButtonElement>('.cover-mark .btn--primary')!.click();
 await vi.waitFor(()=>expect(finish).toBeDefined());
 await router.push('/review/cards?q=100003&tag=story');
 await vi.waitFor(()=>expect(document.querySelector('#case-action')).not.toBe(select));
 await vi.waitFor(()=>expect(document.querySelector('.cover-mark')).toBeTruthy());
 document.querySelector<HTMLButtonElement>('.desk-column .subtle button.btn--ghost')!.click();await nextTick();
 const reason=document.querySelector<HTMLTextAreaElement>('#card-reason')!;
 reason.value='A new decision';reason.dispatchEvent(new Event('input'));await nextTick();
 const calls=mock.request.mock.calls.length;
 finish({coverReviewSensitive:true,coverSensitive:true});
 await new Promise(resolve=>setTimeout(resolve,0));
 expect(reason.value).toBe('A new decision');
 expect(mock.request).toHaveBeenCalledTimes(calls);
});

const pendingCase = {id:'case1',cardNumber:100624,version:'v1',title:'Pending case',action:'suspend',status:'pending',reason:'Case evidence',createdAt:1,canVote:true,canResolve:false,votes:[]};
async function closeDraft(){
 mock.request.mockResolvedValueOnce({items:[pendingCase],hasNext:false});
 await router.push('/review/cases?q=100624');
 await vi.waitFor(()=>expect(document.querySelector('#case-reason')).toBeTruthy());
 const input=document.querySelector<HTMLTextAreaElement>('#case-reason')!;
 input.value='Keep my review';input.dispatchEvent(new Event('input'));await nextTick();
 document.querySelector<HTMLButtonElement>('.work-detail header button')!.click();await nextTick();
}
const reopenCase=async()=>{
 document.querySelector<HTMLButtonElement>('[data-case="case1"]')!.click();await nextTick();
};
it.each([
 ['decided by another reviewer',[]],
 ['a different case on the same card',[{...pendingCase,id:'case2'}]],
 ['already voted',[{...pendingCase,canVote:false}]],
 ['changed to manager resolution',[{...pendingCase,status:'disputed',canVote:false,canResolve:true}]],
] as const)('rechecks a draft against the live queue and blocks a stale decision: %s',async(_,items)=>{
 await closeDraft();
 mock.request.mockResolvedValueOnce({items,hasNext:false});
 await reopenCase();
 await vi.waitFor(()=>expect(document.querySelector('.work-detail [role=alert]')?.textContent).toContain(i18n.global.t('moderation.draft.conflict')));
 expect(document.querySelector<HTMLTextAreaElement>('#case-reason')!.value).toBe('Keep my review');
 expect(document.querySelectorAll('.work-actions button:disabled')).toHaveLength(2);
 expect(document.querySelector('[data-read-settings]')).toBeNull();
 expect(document.querySelector('.work-detail header')?.textContent).not.toContain(i18n.global.t('moderation.status.pending'));
 expect(mock.confirm).not.toHaveBeenCalled();
});
it('holds decisions during the recheck and ignores a late reply from an earlier opening',async()=>{
 await closeDraft();
 let finish!:(data:unknown)=>void;
 mock.request.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
 await reopenCase();
 await vi.waitFor(()=>expect(finish).toBeDefined());
 const vote=()=>document.querySelector<HTMLButtonElement>('[data-vote=confirm]')!;
 expect(vote().disabled).toBe(true);vote().click();expect(mock.confirm).not.toHaveBeenCalled();
 document.querySelector<HTMLButtonElement>('.work-detail header button')!.click();await nextTick();
 mock.request.mockResolvedValueOnce({items:[pendingCase],hasNext:false});
 await reopenCase();await vi.waitFor(()=>expect(vote().disabled).toBe(false));
 finish({items:[],hasNext:false});await nextTick();await nextTick();
 expect(vote().disabled).toBe(false);
 expect(document.querySelector('.work-detail [role=alert]')).toBeNull();
});
it('keeps the draft and offers a retry instead of voting from a failed recheck',async()=>{
 await closeDraft();
 mock.request.mockRejectedValueOnce(new Error('offline'));
 await reopenCase();
 await vi.waitFor(()=>expect(document.querySelector('.work-detail [role=alert] button')).toBeTruthy());
 expect(document.querySelectorAll('.work-actions button:disabled')).toHaveLength(2);
 mock.request.mockResolvedValueOnce({items:[pendingCase],hasNext:false});
 document.querySelector<HTMLButtonElement>('.work-detail [role=alert] button')!.click();
 await vi.waitFor(()=>expect(document.querySelector<HTMLButtonElement>('[data-vote=confirm]')?.disabled).toBe(false));
 expect(document.querySelector<HTMLTextAreaElement>('#case-reason')!.value).toBe('Keep my review');
});

it('distinguishes migrated suspensions from dismissals in the legacy history grid and outcome',async()=>{
 const row={cardNumber:42,version:'v1',title:'Example',action:'suspend',status:'dismissed',reason:'same reason',createdAt:1,canVote:false,canResolve:false,votes:[]};
 mock.request.mockResolvedValue({items:[{...row,id:'moved',migrated:true},{...row,id:'dismissed'}],hasNext:false});
 await router.push('/review/history');
 const tile=(id:string)=>document.querySelector<HTMLButtonElement>(`[data-case="${id}"]`);
 await vi.waitFor(()=>expect(tile('moved')).toBeTruthy());
 const migrated=i18n.global.t('cardModeration.action.migrated_private');
 const dismissed=i18n.global.t('moderation.status.dismissed');
 expect(tile('dismissed')!.textContent).toContain(dismissed);
 expect(tile('moved')!.textContent).toContain(migrated);
 tile('moved')!.click();await nextTick();
 const dialog=document.querySelector('.work-detail')!;
 expect(dialog.querySelector('header')?.textContent).toContain(migrated);
 expect(dialog.textContent).toContain(i18n.global.t('moderation.modal.closedOutcome',{status:migrated}));
 expect(dialog.textContent).not.toContain(dismissed);
});

it('localizes the legacy automatic resolution without rewriting reviewer explanations', async () => {
 const automatic = 'Superseded by urgent suspension';
 mock.request.mockResolvedValue({items:[automatic, 'Note: ' + automatic].map((resolution,i)=>({
   id:'old'+i,title:'Closed',createdAt:1,action:'delist',status:'dismissed',resolution,votes:[],
 })),hasNext:false});
 await router.push('/review/history');
 await vi.waitFor(()=>expect(document.querySelector('[data-case="old0"]')).toBeTruthy());
 document.querySelector<HTMLButtonElement>('[data-case="old0"]')!.click();
 await nextTick();
 expect(document.querySelector('.work-detail')?.textContent).toContain('作品已下架，原提案已結案。');
 await router.push('/review/cases');
 await vi.waitFor(()=>expect(document.querySelector('[data-case="old1"]')).toBeTruthy());
 document.querySelector<HTMLButtonElement>('[data-case="old1"]')!.click();
 await nextTick();
 expect(document.querySelector('.work-detail')?.textContent).toContain('Note: ' + automatic);
});
