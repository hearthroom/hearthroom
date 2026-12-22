const rollout=vi.hoisted(()=>({enabled:true}));
vi.mock('../src/lib/work-visibility-capability',async()=>{const {ref}=await import('vue');return {useWorkVisibilityCapability:()=>ref(rollout.enabled)};});

const visibilityMocks=vi.hoisted(()=>({read:vi.fn(),change:vi.fn(),operation:vi.fn()}));
vi.mock('../src/lib/work-visibility',async original=>({...await original<typeof import('../src/lib/work-visibility')>(),fetchWorkVisibility:visibilityMocks.read,changeWorkVisibility:visibilityMocks.change,fetchVisibilityOperation:visibilityMocks.operation}));
vi.mock('../src/lib/share-ref',async original=>({...await original<typeof import('../src/lib/share-ref')>(),currentReferralCode:async()=>null,ownReferralCode:async()=>null}));
const visibilityPolicy=(extra:any={})=>({access:'private',effectiveAccess:'owner',review:'none',update:'none',everPublic:false,revisionState:'unknown',restorable:false,restoreReason:'no_approval',draftChanged:false,restriction:'none',policyRevision:'1',approvalRevision:'0',actions:['set_private','set_unlisted','submit_review'],syncState:'complete',...extra});
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { i18n } from '../src/lib/i18n';
import { useSession } from '../src/lib/session';
import MyCardsPage from '../src/pages/MyCardsPage.vue';
import { lastShown } from '../src/lib/mine-memory';
const mocks=vi.hoisted(()=>({connect:vi.fn(),fetch:vi.fn(),register:vi.fn(),unregister:vi.fn(),token:vi.fn(),copies:vi.fn(),synchronize:vi.fn(),ask:vi.fn()}));
vi.mock('../src/lib/api',async original=>({...await original<typeof import('../src/lib/api')>(),fetchMeAt:async()=>({email:"fixture@example.test"}),fetchMyCards:mocks.fetch,registerCard:mocks.register,unregisterCard:mocks.unregister}));
vi.mock('../src/lib/connections',async original=>({...await original<typeof import('../src/lib/connections')>(),accountToken:mocks.token,connectAccount:mocks.connect}));
vi.mock('../src/lib/workshop',async original=>({...await original<typeof import('../src/lib/workshop')>(),fetchNewPlayerShareCount:async()=>({count:0})}));
vi.mock('../src/lib/confirm',()=>({confirmDialog:mocks.ask}));
vi.mock('../src/lib/distribution',async original=>({...await original<typeof import('../src/lib/distribution')>(),copies:mocks.copies,synchronize:mocks.synchronize}));
vi.mock('../src/lib/provider-switch',()=>({availableProviders:async()=>[{id:'retired',name:'Retired provider'},{id:'arkolink',name:'Arkolink'}]}));
let app:App;let root:HTMLElement;
const settle=async()=>{for(let i=0;i<30;i++)await Promise.resolve();await nextTick();};
const fixture={name:'Sample lighthouse',summary:'A quiet port at dawn.',avatarUrl:'/fixture.png',zone:'en',talkNum:0,visibility:'private',registered:false,game:false,workId:'work',num:100021,detailId:'100021',sourceProvider:'arkolink',sourceRoleId:'original'};
const result=(items:any[])=>({items,total:1,registeredTotal:0,hasNext:false,page:1,pageSize:24,quota:{used:0,limit:3,weekStart:0,weekEnd:9999999999999}});
beforeEach(()=>{vi.clearAllMocks();lastShown.clear();mocks.token.mockImplementation(async p=>`token-${p}`);mocks.register.mockResolvedValue({status:'pending'});mocks.copies.mockResolvedValue([{provider:'arkolink',roleId:'original',status:'source'},{provider:'retired',roleId:'copy',status:'synced'}]);mocks.fetch.mockImplementation(async(_t,{provider})=>result([{...fixture,roleId:provider==='arkolink'?'original':'copy'}]));});
afterEach(()=>{app?.unmount();root?.remove();});
async function mount(path = '/mine'){const router=createRouter({history:createMemoryHistory(),routes:[{path:'/:pathMatch(.*)*',component:{template:'<div />'}}]});await router.push(path);const pinia=createPinia();setActivePinia(pinia);const session=useSession();session.me={accountNumId:11,nickName:'Fixture',avatar:''};session.profile={identities:[{provider:'retired',externalId:11},{provider:'arkolink',externalId:22}]} as any;root=document.createElement('div');document.body.append(root);app=createApp(MyCardsPage).use(pinia).use(i18n).use(router);app.mount(root);await settle();return router;}
function button(key:string){return [...root.querySelectorAll('button')].find(b=>b.textContent?.trim()===i18n.global.t(key))!;}
// 卡片上只有試玩與編輯：送審在編輯頁（owner 2026-09-29：外面那顆大「提交審核」拿掉）
it('shows one work with only play and edit, and no review submission here',async()=>{await mount();expect(root.querySelectorAll('article.card')).toHaveLength(1);expect(root.textContent).toContain(fixture.summary);expect(root.querySelector('a[href*="single=1"]')).toBeNull();expect(root.querySelector('a[href*="100021/edit"]')?.getAttribute('href')).toContain('provider=arkolink');expect([...root.querySelectorAll('.card__actions > *')].map(e=>e.textContent?.trim())).toEqual([i18n.global.t('mine.action.play'),i18n.global.t('mine.action.edit')]);expect(button('mine.action.submit')).toBeUndefined();expect(mocks.register).not.toHaveBeenCalled();});
// 撤回收在「⋯」裡、按了先問一聲：一週只能登記幾張，撤了要重新送審才回得來
it('opens visibility for a published card without deleting its registration',async()=>{
 mocks.fetch.mockResolvedValue(result([{...fixture,roleId:'original',registered:true,status:'approved'}]));
 await mount();root.querySelector<HTMLButtonElement>('.card__more-btn')!.click();await settle();
 button('visibility.menu').click();await settle();
 expect(document.querySelector('[role=dialog]')?.textContent).toContain(i18n.global.t('visibility.title'));
 expect(mocks.unregister).not.toHaveBeenCalled();
 expect(root.querySelectorAll('article.card')).toHaveLength(1);
 const close=[...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')].find(b=>b.getAttribute('aria-label')===i18n.global.t('visibility.close'))!;close.click();await settle();
 expect(document.querySelector('[role=dialog]')).toBeNull();expect(root.querySelectorAll('article.card')).toHaveLength(1);
});
// 已發布、改過沒送審（owner 2026-10-05）：封面多一盞「有修改未提交」、卡上一句說明、「編輯」換成主色
it('flags a published card with unsubmitted edits, and only that card', async () => {
 mocks.fetch.mockResolvedValue(result([
  {...fixture,roleId:'original',registered:true,status:'approved',draftChanged:true},
  {...fixture,roleId:'clean',workId:'clean-work',sourceRoleId:'clean',num:100022,registered:true,status:'approved'},
 ]));
 await mount();
 const [edited,clean]=[...root.querySelectorAll('article.card')];
 const badges=(card:Element)=>[...card.querySelectorAll('.card__status')].map(b=>b.textContent?.trim());
 expect(badges(edited)).toEqual([i18n.global.t('mine.badge.listed'),i18n.global.t('mine.badge.draftChanged')]);
 expect(edited.querySelector('.card__body')?.textContent).toContain(i18n.global.t('workspace.draftChanged'));
 expect(edited.querySelector('a[href*="/edit"]')?.classList.contains('btn--primary')).toBe(true);
 expect(badges(clean)).toEqual([i18n.global.t('mine.badge.listed')]);
 expect(clean.querySelector('.card__body')).toBeNull();
 expect(clean.querySelector('a[href*="/edit"]')?.classList.contains('btn--primary')).toBe(false);
});
it('offers visibility on cards that are not registered', async () => {
 await mount();
 expect(root.querySelector('.card__more')).not.toBeNull();
});
it('links directly to the only playable provider without a chooser or empty footer', async () => {
 await mount();
 const play=[...root.querySelectorAll('.card__actions a')].find(a=>a.textContent?.trim()===i18n.global.t('mine.action.play'));
 expect(play?.getAttribute('href')).toBe('/play/100021?mode=source&provider=arkolink');
 expect(root.querySelector('.play-choices')).toBeNull();
 expect(root.querySelector('.card__body')).toBeNull();
 expect(mocks.register).not.toHaveBeenCalled();
});
it('does not render a blank footer below ordinary draft or submitted cards', async () => {
 mocks.fetch.mockResolvedValue(result([
  {...fixture,roleId:'original'},
  {...fixture,roleId:'submitted',workId:'submitted-work',sourceRoleId:'submitted',num:100022,registered:true,status:'pending'},
 ]));
 await mount();
 expect(root.querySelectorAll('article.card')).toHaveLength(2);
 expect(root.querySelectorAll('.card__body')).toHaveLength(0);
});
it.each(['pending','rejected','superseded'])('keeps the review feedback footer for %s updates', async updateStatus => {
 mocks.fetch.mockResolvedValue(result([{...fixture,roleId:'original',registered:true,status:'approved',updateStatus,note:'Please revise the opening.'}]));
 await mount();
 expect(root.querySelector('.card__body .card__note')?.textContent?.trim()).toBeTruthy();
 if(updateStatus==='rejected')expect(root.querySelector('.card__body')?.textContent).toContain('Please revise the opening.');
});
it('keeps the rejection reason and sends resubmission through the editor', async () => {
 mocks.fetch.mockResolvedValue(result([{...fixture,roleId:'original',registered:true,status:'rejected',note:'Please revise the opening.'}]));
 await mount();
 expect(root.querySelector('.card__body')?.textContent).toContain('Please revise the opening.');
 expect(button('mine.action.submit')).toBeUndefined();
 expect(root.querySelector('a[href*="100021/edit"]')).not.toBeNull();
});
it('retains available works when another service is unavailable',async()=>{mocks.fetch.mockImplementation(async(_t,{provider})=>{if(provider==='retired')throw Error('offline');return result([{...fixture,roleId:'original'}]);});await mount();expect(root.querySelectorAll('article.card')).toHaveLength(1);expect(mocks.fetch.mock.calls.every(c=>c[1].provider==='arkolink')).toBe(true);});

it('has no cross-service synchronization action',async()=>{await mount();expect(button('linked.sync')).toBeUndefined();expect(mocks.synchronize).not.toHaveBeenCalled();});


it('uses the portrait background before the avatar and keeps the card destination', async () => {
 mocks.fetch.mockImplementation(async (_t, {provider}) => result([{...fixture, roleId:provider==='arkolink'?'original':'copy', backgroundUrl:'/portrait.png'}]));
 await mount();
 expect(root.querySelector('.card__art img')?.getAttribute('src')).toBe('/portrait.png');
 expect(root.querySelector('.card__art')?.getAttribute('href')).toBe('/cards/100021');
});
it('falls back to the avatar for old cards and failed backgrounds, then to a placeholder', async () => {
 mocks.fetch.mockImplementation(async (_t, {provider}) => result([{...fixture, roleId:provider==='arkolink'?'original':'copy', backgroundUrl:'/portrait.png'}]));
 await mount();
 root.querySelector('.card__art img')!.dispatchEvent(new Event('error')); await settle();
 expect(root.querySelector('.card__art img')?.getAttribute('src')).toBe('/fixture.png');
 root.querySelector('.card__art img')!.dispatchEvent(new Event('error')); await settle();
 expect(root.querySelector('.card__art img')).toBeNull();
 expect(root.querySelector('.card__void')).not.toBeNull();
});
it('still shows an avatar when a legacy card has no background', async () => {
 await mount();
 expect(root.querySelector('.card__art img')?.getAttribute('src')).toBe('/fixture.png');
});

it('links a private work and its editor by its numeric identity', async () => {
 mocks.fetch.mockImplementation(async(_t,{provider})=>result([{...fixture,roleId:provider==='arkolink'?'original':'copy',detailId:'100021',num:100021}]));
 await mount();
 expect(root.querySelector('.card__art')?.getAttribute('href')).toBe('/cards/100021');
 expect(root.querySelector('a[href*="/edit"]')?.getAttribute('href')).toBe('/cards/100021/edit?provider=arkolink');
});

// 授權掉了就在原地重新授權，不要叫人去別的頁面找——找不到就卡住了。
it('offers one-tap reauthorization in place when the platform grant expired', async () => {
 mocks.token.mockResolvedValue(null);
 await mount();
 const alert=root.querySelector('[role=alert]')!;
 expect(alert.textContent).not.toContain(i18n.global.t('linked.retry'));
 expect(alert.querySelector('a')).toBeNull();
 const reauth=[...alert.querySelectorAll('button')].find(b=>b.textContent?.trim()===i18n.global.t('me.reauthorize'))!;
 reauth.click();await settle();
 expect(mocks.connect).toHaveBeenCalledWith('arkolink','/mine');
});
it('keeps retry for failures that are not about authorization', async () => {
 mocks.fetch.mockRejectedValue(new Error('network_down'));
 await mount();
 const alert=root.querySelector('[role=alert]')!;
 expect([...alert.querySelectorAll('button')].map(b=>b.textContent?.trim())).toEqual([i18n.global.t('linked.retry')]);
});

// 每次進「我的卡片」都要等 0.6–0.9 s 的骨架（2026-09-26 實測）：看過就先畫上次那份，背景照常重讀
it('shows the last seen cards at once when coming back, and still refreshes them fresh', async () => {
 await mount();
 expect(root.querySelectorAll('article.card')).toHaveLength(1);
 app.unmount();root.remove();
 mocks.fetch.mockClear();
 mocks.fetch.mockImplementation(()=>new Promise(()=>{}));
 await mount();
 expect(root.querySelectorAll('article.card')).toHaveLength(1);
 expect(root.querySelector('.ghost')).toBeNull();
 expect(root.querySelector('[aria-busy="true"]')).toBeNull();
 expect(mocks.fetch).toHaveBeenCalled();
 expect(mocks.fetch.mock.calls.every(c=>c[1].fresh===true)).toBe(true);
});
it('does not show another account\'s cards from memory', async () => {
 await mount();
 app.unmount();root.remove();
 mocks.fetch.mockImplementation(()=>new Promise(()=>{}));
 const router=createRouter({history:createMemoryHistory(),routes:[{path:'/:pathMatch(.*)*',component:{template:'<div />'}}]});await router.push('/mine');
 const pinia=createPinia();setActivePinia(pinia);const session=useSession();session.me={accountNumId:99,nickName:'Other',avatar:''};session.profile={identities:[{provider:'arkolink',externalId:99}]} as any;
 root=document.createElement('div');document.body.append(root);app=createApp(MyCardsPage).use(pinia).use(i18n).use(router);app.mount(root);await settle();
 expect(root.querySelectorAll('article.card')).toHaveLength(0);
 expect(root.querySelector('.ghost')).not.toBeNull();
});

// 作者卡多（幾百張）時靠搜尋、篩選、頁碼找卡；三樣都放在網址上（owner 2026-09-26）
async function mountAt(path:string){
 const router=createRouter({history:createMemoryHistory(),routes:[{path:'/:pathMatch(.*)*',component:{template:'<div />'}}]});await router.push(path);
 const pinia=createPinia();setActivePinia(pinia);const session=useSession();session.me={accountNumId:11,nickName:'Fixture',avatar:''};session.profile={identities:[{provider:'arkolink',externalId:22}]} as any;
 root=document.createElement('div');document.body.append(root);app=createApp(MyCardsPage).use(pinia).use(i18n).use(router);app.mount(root);await settle();
 return router;
}
const lastCall=()=>mocks.fetch.mock.calls.at(-1)![1];
it('searches by keyword after typing stops, back on page 1, and keeps it in the address', async () => {
 const router=await mountAt('/mine?page=3');
 const input=root.querySelector<HTMLInputElement>('input[type="search"]')!;
 input.value='  夜行偵探 ';input.dispatchEvent(new Event('input'));
 await new Promise(r=>setTimeout(r,350));await settle();
 await vi.waitFor(()=>expect(router.currentRoute.value.query).toEqual({q:'夜行偵探'}));
 await vi.waitFor(()=>expect(lastCall()).toMatchObject({q:'夜行偵探',page:1,pageSize:24,access:undefined,fresh:true}));
});
it('filters listed or unlisted cards from the address', async () => {
 const router=await mountAt('/mine');
 [...root.querySelectorAll('.seg__item')].find(b=>b.textContent?.trim()===i18n.global.t('visibility.short.public'))!.dispatchEvent(new Event('click'));
 await settle();
 await vi.waitFor(()=>expect(router.currentRoute.value.query).toEqual({filter:'public'}));
 await vi.waitFor(()=>expect(lastCall()).toMatchObject({access:'public',page:1}));
});
it('pages with numbers, folds the middle, and jumps straight to a page', async () => {
 mocks.fetch.mockImplementation(async()=>({...result([{...fixture,roleId:'original'}]),total:24*10}));
 const router=await mountAt('/mine?page=5');
 const labels=[...root.querySelectorAll('.pager .pager__num, .pager .pager__gap')].map(e=>e.textContent?.trim());
 expect(labels).toEqual(['1','…','4','5','6','…','10']);
 expect(root.querySelector('.pager__num[aria-current="page"]')?.textContent?.trim()).toBe('5');
 [...root.querySelectorAll('.pager__num')].find(b=>b.textContent?.trim()==='10')!.dispatchEvent(new Event('click'));
 await settle();
 await vi.waitFor(()=>expect(router.currentRoute.value.query).toEqual({page:'10'}));
 await vi.waitFor(()=>expect(lastCall()).toMatchObject({page:10}));
});
it('says what the search found nothing for, and offers to clear it', async () => {
 mocks.fetch.mockImplementation(async()=>({...result([]),total:0}));
 await mountAt('/mine?q=%E4%B8%8D%E5%AD%98%E5%9C%A8');
 expect(root.textContent).toContain(i18n.global.t('mine.searchEmpty',{q:'不存在'}));
 expect(button('mine.clearFilters')).toBeDefined();
 expect(root.querySelector('.pager')).toBeNull();
});

// 封面用首頁同一個縮圖網址（同一個尺寸），Cloudflare 不會為這一頁多轉一份；縮圖掛了先用靜態縮圖，再不行才用原圖
it('uses the same thumbnail URL as the home page, then the still thumbnail, then the original on failure', async () => {
 const { cardThumbUrl } = await import('../../shared/card-thumb');
 const { PRIMARY_HOST } = await import('../../shared/site-hosts');
 const portrait='https://assets.arkolink.com/media/portrait.png';
 vi.stubGlobal('location',{...window.location,hostname:'sukisuki.ai'});
 try{
  mocks.fetch.mockImplementation(async (_t, {provider}) => result([{...fixture, roleId:provider==='arkolink'?'original':'copy', avatarUrl:portrait, backgroundUrl:portrait}]));
  await mount();
  expect(root.querySelector('.card__art img')?.getAttribute('src')).toBe(cardThumbUrl(PRIMARY_HOST,portrait));
  root.querySelector('.card__art img')!.dispatchEvent(new Event('error')); await settle();
  expect(root.querySelector('.card__art img')?.getAttribute('src')).toBe(cardThumbUrl(PRIMARY_HOST,portrait,undefined,true));
  root.querySelector('.card__art img')!.dispatchEvent(new Event('error')); await settle();
  expect(root.querySelector('.card__art img')?.getAttribute('src')).toBe(portrait);
  root.querySelector('.card__art img')!.dispatchEvent(new Event('error')); await settle();
  expect(root.querySelector('.card__void')).not.toBeNull();
 }finally{vi.unstubAllGlobals();}
});

// 會來「我的卡片」的人多半想寫卡：AI Agent 那顆跟「建立新卡」並排在頁首右邊（主鍵在最右），空的時候指向寫卡指南
// owner 2026-10-05：原本膠囊單獨擺在標題上方，跟標題、額度、搜尋框各一種寬度，對不齊
it('offers the agent in the header, right before New card', async () => {
 await mount();
 const actions = root.querySelector('.head .head__actions')!;
 const pill = actions.querySelector('.onboard__pill')!;
 const create = actions.querySelector('a[href$="/create"]')!;
 expect(pill).not.toBeNull();
 expect(create).not.toBeNull();
 expect(pill.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
 expect(root.querySelector('.head h1')!.compareDocumentPosition(pill) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
it('turns an empty list into a first-card start: the web editor and the guide', async () => {
 mocks.fetch.mockResolvedValue({ ...result([]), total: 0 });
 await mount();
 const empty = root.querySelector('.empty')!;
 expect(empty.textContent).toContain(i18n.global.t('mine.empty.title'));
 // 頁首那顆一直都在，空狀態不再放第二顆
 expect(root.querySelectorAll('.onboard__pill')).toHaveLength(1);
 expect(empty.querySelector('a[href$="/create"]')).not.toBeNull();
 expect(empty.querySelector('a[href$="/guide"]')).not.toBeNull();
});

beforeEach(()=>{rollout.enabled=true;visibilityMocks.read.mockResolvedValue({workVisibility:visibilityPolicy()});visibilityMocks.change.mockReset();visibilityMocks.operation.mockReset();});

it.each(['review', 'update'] as const)('refreshes a pending %s in My Cards without opening the visibility dialog', async kind => {
 vi.useFakeTimers();
 const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
 try {
  const previous = visibilityPolicy({
   [kind]: 'pending', actions: ['cancel_review'],
   ...(kind === 'update' ? {access: 'public', effectiveAccess: 'public', everPublic: true} : {}),
  });
  const rejected = {
   ...previous, [kind]: 'rejected', actions: ['submit_review'],
   reviewId: 'fixture-result', reviewReasons: ['content.min_length'],
  };
  const card = {...fixture, roleId: 'original', registered: true, workVisibility: previous};
  const draft = {...fixture, roleId: 'draft', sourceRoleId: 'draft', workId: 'fixture-draft', num: 100022, workVisibility: visibilityPolicy()};
  mocks.fetch.mockResolvedValue(result([card, draft]));
  await mount(kind === 'review' ? '/mine' : '/mine?filter=public');
  const listReads = mocks.fetch.mock.calls.length;
  expect(root.querySelector('[data-review-fix]')).toBeNull();

  visibility.mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  mocks.fetch.mockResolvedValue(result([{...card, workVisibility: rejected}, draft]));
  visibilityMocks.read.mockResolvedValue({workVisibility: rejected});
  await vi.advanceTimersByTimeAsync(65_000);
  expect(visibilityMocks.read).not.toHaveBeenCalled();
  expect(mocks.fetch).toHaveBeenCalledTimes(listReads);
  expect(root.querySelector('[data-review-fix]')).toBeNull();

  visibility.mockReturnValue('visible');
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(0);
  await settle();
  if (kind === 'update') expect(visibilityMocks.read).toHaveBeenCalledExactlyOnceWith('original', 'token-arkolink', 'arkolink');
  else expect(visibilityMocks.read).not.toHaveBeenCalled();
  expect(mocks.fetch).toHaveBeenCalledTimes(listReads + 1);
  expect(root.querySelector('[data-review-fix]')?.getAttribute('href')).toContain('/mine/reviews/fixture-result');
  expect(root.querySelector('[role=dialog]')).toBeNull();
  await vi.advanceTimersByTimeAsync(65_000);
  expect(mocks.fetch).toHaveBeenCalledTimes(listReads + 1);
 } finally {
  visibility.mockRestore();
  vi.useRealTimers();
 }
});

it('keeps the list on a failed background read and discards a response after leaving the tab', async () => {
 vi.useFakeTimers();
 const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
 try {
  const pending = {...fixture, roleId: 'original', registered: true, workVisibility: visibilityPolicy({review: 'pending'})};
  mocks.fetch.mockResolvedValue(result([pending]));
  const router = await mount();
  mocks.fetch.mockRejectedValueOnce(new Error('temporary read failure'));
  await vi.advanceTimersByTimeAsync(65_000);
  expect(root.querySelector('article.card')).not.toBeNull();
  expect(root.querySelector('.notice--error')).toBeNull();

  let finish!: (value: ReturnType<typeof result>) => void;
  mocks.fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await vi.advanceTimersByTimeAsync(65_000);
  await router.replace('/mine?tab=workshops');
  await settle();
  finish(result([]));
  await settle();
  await router.replace('/mine');
  await settle();
  expect(root.querySelector('article.card')).not.toBeNull();
 } finally {
  visibility.mockRestore();
  vi.useRealTimers();
 }
});

it('returns to the last valid page when approval removes the only card on a filtered page', async () => {
 vi.useFakeTimers();
 const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
 try {
  const pending = {...fixture, roleId: 'original', registered: true, workVisibility: visibilityPolicy({review: 'pending'})};
  const remaining = {...fixture, name: 'Another draft', roleId: 'other', sourceRoleId: 'other', workVisibility: visibilityPolicy()};
  mocks.fetch.mockResolvedValue({...result([pending]), total: 25, page: 2});
  const router = await mount('/mine?filter=private&page=2');
  visibilityMocks.read.mockResolvedValue({workVisibility: visibilityPolicy({access: 'public', effectiveAccess: 'public'})});
  mocks.fetch.mockImplementation(async (_token, options) => options.page === 2
    ? {...result([]), total: 24, page: 2}
    : {...result([remaining]), total: 24});
  await vi.advanceTimersByTimeAsync(65_000);
  await settle();
  expect(router.currentRoute.value.query.page).toBeUndefined();
  expect(root.textContent).toContain('Another draft');
 } finally {
  visibility.mockRestore();
  vi.useRealTimers();
 }
});

it('restores the more-button focus only after the page stops being inert on Escape',async()=>{
 await mount();root.id='app';
 const trigger=root.querySelector<HTMLButtonElement>('.card__more-btn')!;
 trigger.focus();trigger.click();await settle();
 document.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click();await settle();
 expect(root.inert).toBe(true);
 const inertAtFocus:boolean[]=[];const focus=trigger.focus.bind(trigger);
 const spy=vi.spyOn(trigger,'focus').mockImplementation(()=>{inertAtFocus.push(root.inert);if(!root.inert)focus();});
 document.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await settle();
 expect(root.inert).toBe(false);expect(inertAtFocus).toEqual([false]);expect(document.activeElement).toBe(trigger);
 spy.mockRestore();
});

it('keeps keyboard focus inside a dialog opened while its initial owner read is loading',async()=>{
 let resolve!:(value:any)=>void;visibilityMocks.read.mockImplementation(()=>new Promise(r=>{resolve=r;}));
 await mount();root.id='app';const trigger=root.querySelector<HTMLButtonElement>('.card__more-btn')!;
 trigger.focus();trigger.click();await settle();document.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click();await settle();
 const dialog=document.querySelector<HTMLElement>('[role="dialog"]')!;
 expect(dialog.contains(document.activeElement)).toBe(true);
 resolve({workVisibility:visibilityPolicy()});await settle();
 dialog.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await settle();
 expect(document.querySelector('[role="dialog"]')).toBeNull();expect(document.activeElement).toBe(trigger);
});

it('omits the reason separator on a delisted card without a moderation event',async()=>{
 const projection=visibilityPolicy({access:'public',effectiveAccess:'link',restriction:'delisted'});
 mocks.fetch.mockResolvedValue(result([{...fixture,roleId:'original',registered:true,status:'approved',workVisibility:projection}]));
 const previous=i18n.global.locale.value;
 try{
  i18n.global.locale.value='zh-Hant';
  await mount();
  expect(root.querySelector('.card__body')?.textContent).toContain('站方已將這張卡移出榜單。連結仍可使用，申訴請到 Discord。');
 }finally{i18n.global.locale.value=previous;}
});

it.each(['delisted','suspended','takedown'])('gives %s restrictions priority over the stored public access badge',async restriction=>{
 const projection=visibilityPolicy({access:'public',effectiveAccess:'denied',restriction,restrictionNote:'Synthetic restriction reason'});
 mocks.fetch.mockResolvedValue(result([{...fixture,roleId:'original',registered:true,status:'approved',workVisibility:projection}]));
 await mount();const main=root.querySelector('.card__badges .card__status')!;
 expect(main.textContent).toContain(i18n.global.t(`visibility.badge.${restriction}`));
 expect(main.classList.contains('card__status--alert')).toBe(true);
 expect(root.querySelector('.card__body')?.textContent).toContain('Synthetic restriction reason');
});

it('hides rollout controls and ignores access filters while disabled, retaining the saved workspace',async()=>{
 rollout.enabled=false;await mount();
 expect(root.querySelector('.tools__seg')).toBeNull();expect(root.querySelector('.card__more')).toBeNull();
 expect(root.querySelector('article')).not.toBeNull();expect(visibilityMocks.read).not.toHaveBeenCalled();
});

it('clears the sharing success notice when the same dialog makes the card private again',async()=>{
 let current=visibilityPolicy();
 visibilityMocks.read.mockImplementation(async()=>({workVisibility:current}));
 visibilityMocks.change.mockImplementation(async(_id,_token,_provider,command)=>{
  current=visibilityPolicy({access:command.targetAccess,effectiveAccess:command.targetAccess==='private'?'owner':'link',policyRevision:current.policyRevision+'1'});
  return {workVisibility:current,operation:{operationId:command.operationId,state:'complete'}};
 });
 await mount();root.querySelector<HTMLButtonElement>('.card__more-btn')!.click();await settle();
 document.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click();await settle();
 const dialog=()=>document.querySelector<HTMLElement>('[role="dialog"]')!;
 dialog().querySelector<HTMLInputElement>('input[value="unlisted"]')!.click();await settle();
 dialog().querySelector<HTMLButtonElement>('[data-visibility-apply]')!.click();await settle();
 expect(dialog().textContent).toContain(i18n.global.t('visibility.share.title'));
 dialog().querySelector<HTMLInputElement>('input[value="private"]')!.click();await settle();
 dialog().querySelector<HTMLButtonElement>('[data-visibility-apply]')!.click();await settle();
 expect(visibilityMocks.change).toHaveBeenCalledTimes(2);
 expect(dialog().querySelector('h2')?.textContent).toBe(i18n.global.t('visibility.title'));
 expect(dialog().textContent).not.toContain(i18n.global.t('visibility.share.hint'));
 expect(dialog().querySelector('input[readonly]')).toBeNull();
 expect(dialog().querySelector<HTMLInputElement>('input[value="private"]')!.checked).toBe(true);
});

it('keeps keyboard focus in the modal when a successful mutation removes its apply button',async()=>{
 let current=visibilityPolicy();visibilityMocks.read.mockImplementation(async()=>({workVisibility:current}));
 visibilityMocks.change.mockImplementation(async(_id,_token,_provider,command)=>{
  current=visibilityPolicy({access:'unlisted',effectiveAccess:'link',policyRevision:'2'});
  return {workVisibility:current,operation:{operationId:command.operationId,state:'complete'}};
 });
 await mount();root.id='app';const trigger=root.querySelector<HTMLButtonElement>('.card__more-btn')!;
 trigger.focus();trigger.click();await settle();document.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click();await settle();
 const dialog=document.querySelector<HTMLElement>('[role="dialog"]')!;
 dialog.querySelector<HTMLInputElement>('input[value="unlisted"]')!.click();await settle();
 const apply=dialog.querySelector<HTMLButtonElement>('[data-visibility-apply]')!;apply.focus();apply.click();await settle();
 expect(apply.isConnected).toBe(false);expect(dialog.contains(document.activeElement)).toBe(true);
 document.activeElement!.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await settle();
 expect(document.querySelector('[role="dialog"]')).toBeNull();expect(document.activeElement).toBe(trigger);
});

it('keeps the MyCards visibility dialog open with visibility-missing and deep-links to editor tags when restore_public lacks a preset tag',async()=>{
 const {VisibilityError}=await import('../src/lib/work-visibility');
 visibilityMocks.read.mockResolvedValue({workVisibility:visibilityPolicy({access:'unlisted',effectiveAccess:'link',everPublic:true,restorable:true,actions:['set_private','set_unlisted','restore_public']})});
 visibilityMocks.change.mockRejectedValueOnce(new VisibilityError(400,{error:'preset_tag_required'}));
 const router=await mountAt('/mine');
 root.querySelector<HTMLButtonElement>('.card__more-btn')!.click();await settle();
 document.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click();await settle();
 const dialog=document.querySelector<HTMLElement>('[role="dialog"]')!;
 dialog.querySelector<HTMLInputElement>('input[value="public"]')!.click();await settle();
 dialog.querySelector<HTMLButtonElement>('[data-visibility-apply]')!.click();await settle();
 expect(document.querySelector('[role="dialog"]')).toBe(dialog);
 expect(root.querySelector('[role="alert"]')).toBeNull();
 expect(dialog.querySelector<HTMLInputElement>('input[value="public"]')!.checked).toBe(true);
 expect(dialog.querySelector<HTMLButtonElement>('[data-visibility-apply]')!.disabled).toBe(true);
 const missing=dialog.querySelector<HTMLButtonElement>('.visibility-missing')!;
 expect(missing.textContent).toBe(i18n.global.t('visibility.missing',{fields:i18n.global.t('editor.required.presetTag')}));
 missing.click();await settle();
 expect(document.querySelector('[role="dialog"]')).toBeNull();
 expect(router.currentRoute.value.path).toBe('/cards/100021/edit');
 expect(router.currentRoute.value.query).toMatchObject({section:'basic',focus:'tags',provider:'arkolink'});
});
