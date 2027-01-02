const rollout=vi.hoisted(()=>({enabled:true}));
vi.mock('../src/lib/work-visibility-capability',async()=>{const {ref}=await import('vue');return {useWorkVisibilityCapability:()=>ref(rollout.enabled)};});

const sessionAuth=vi.hoisted(()=>({token:'tok' as string|null}));
const visibilityMocks=vi.hoisted(()=>({read:vi.fn(),change:vi.fn(),operation:vi.fn()}));
vi.mock('../src/lib/work-visibility',async original=>({...await original<typeof import('../src/lib/work-visibility')>(),fetchWorkVisibility:visibilityMocks.read,changeWorkVisibility:visibilityMocks.change,fetchVisibilityOperation:visibilityMocks.operation}));
vi.mock('../src/lib/share-ref',async original=>({...await original<typeof import('../src/lib/share-ref')>(),currentReferralCode:async()=>null,ownReferralCode:async()=>null}));
const visibilityPolicy=(extra:any={})=>({access:'private',effectiveAccess:'owner',review:'none',update:'none',everPublic:false,revisionState:'unknown',restorable:false,restoreReason:'no_approval',draftChanged:false,restriction:'none',policyRevision:'1',approvalRevision:'0',actions:['set_private','set_unlisted','submit_review'],syncState:'complete',...extra});
/**
 * 建卡編輯器的整條路：匯入一張酒館卡 → 建立並儲存 → 改一個欄位再存。
 *
 * 上游 API 全部換成假的，看的是「送出去的請求對不對」：建卡、寫欄位、寫開場白、建世界書並綁定，
 * 順序與內容都要對；第二次儲存只能送改過的那一欄。這一層在瀏覽器裡沒辦法自動跑
 * （建卡頁在 OAuth 後面），所以在這裡把整個元件掛起來測。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, ref, type App } from "vue";
import { createPinia } from "pinia";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { i18n } from "../src/lib/i18n";
import enMessages from "../src/locales/en.json";
import { embedIntoPng, parseTavernFile, type TavernCard } from "../src/lib/tavern";
import { writeChunks } from "../src/lib/png-chunks";
import CardEditorPage from "../src/pages/CardEditorPage.vue";
import ConfirmDialog from "../src/components/ConfirmDialog.vue";
import ChatTestPanel from "../src/components/editor/ChatTestPanel.vue";
import { confirmState, settleConfirm } from "../src/lib/confirm";
import { ratingState } from "../src/lib/rating";
import { makeDraft } from "../src/lib/role-draft";
import { formatReviewLength } from "../src/lib/review-length";
import { reviewLength } from "../../src/review-length";
import { emptyRuleSet } from "../src/lib/regex-rules";
import { setMicrophoneForTest } from "../src/lib/features";
import { ApiError } from "../src/lib/api";
import { OPENING_PAGE_EDIT_MAX_BYTES, setOpeningPageLimitsForTest } from "../src/lib/opening-page";
import { VisibilityError } from "../src/lib/work-visibility";

const GENERAL = { version: 1, topics: {}, other: "other.none" };
const ADULT = { version: 1, topics: { sex: "sex.explicit" }, other: "other.none" };

const platforms = vi.hoisted(()=>({profile:undefined as any, saveCopies:vi.fn(async()=>[] as any[])}));
vi.mock("../src/lib/authoring-platforms",()=>({saveCopies:platforms.saveCopies,savedDistributionTargets:async()=>[]}));
const api = vi.hoisted(() => ({
 fetchApprovedDraft:vi.fn(async()=>({operationId:'00000000-0000-4000-8000-000000000001',approvedRoleId:"approved-r1",approvalRevision:"approval",policyRevision:"draft"})),
 saveApprovedDraft:vi.fn(async()=>({approvedRoleId:"approved-r1",approvalRevision:"approval",policyRevision:"saved"})),
 fetchCardDeletion:vi.fn(async():Promise<{deletion:any}>=>({deletion:null})),
  fetchAuthorCover: vi.fn(async () => ({coverAuthorSensitive:false,coverReviewSensitive:false,coverSensitive:false})),
  registerCardIdentity: vi.fn(async (_roleId?:string,_token?:string,_provider?:string,flag?:boolean) => ({
    id:"100021",num:100021,provider:"arkolink",sourceRoleId:"r1",coverAuthorSensitive:!!flag,coverReviewSensitive:false,coverSensitive:!!flag,
  })),
  fetchCard: vi.fn(async () => ({id:"100021",num:100021,provider:"arkolink",sourceRoleId:"r1",roleId:"frozen-r1"})),
  fetchEditorCardReference: vi.fn(async () => ({num:100021,provider:"arkolink",sourceRoleId:"r1"})),
  createRole: vi.fn(async () => ({ roleId: "r1" })),
  provisionRole: vi.fn(async () => ({ roleId: "r1" })),
  completeRoleProvision: vi.fn(async () => ({})),
  adoptCardImage: vi.fn(async () => "https://img.test/card-copy.png"),
  patchRoleDocument: vi.fn(async () => ({})),
  patchRoleWelcome: vi.fn(async () => ({})),
  unpublishRole: vi.fn(async () => ({})),
  createWorldbook: vi.fn(async () => "wb1"),
  patchWorldbookDocument: vi.fn(async () => ({})),
  reorderWorldbookEntries: vi.fn(async () => {}),
  unbindWorldbook: vi.fn(async () => {}),
  findWorldbookByName: vi.fn(async (): Promise<{ worldbookId: string; name: string; description: string; entryCount: number; usedByCards?: number } | null> => null),
  deleteWorldbook: vi.fn(async () => {}),
  fetchWorldbookEntries: vi.fn(async (_id?:string, _token?:string) => [
    { entryId: "e1", name: "黑麥鎮", content: "北境小鎮。", keywords: ["黑麥鎮"], secondaryKeywords: [], isEnabled: true, isConstant: true, category: "location" },
    { entryId: "e2", name: "採石場", content: "廢棄了。", keywords: ["採石場"], secondaryKeywords: ["排水渠"], isEnabled: true, isConstant: false },
  ]),
  fetchRoleValidation: vi.fn(async () => ({ status: "ok", blockers: [], warnings: [] })),
  fetchDraftState: vi.fn(async ():Promise<any> => ({status:'unlisted',draftChanged:false})),
  fetchRoleDetail: vi.fn(async () => ({})),
  fetchRoleWorldbooks: vi.fn(async () => [{ worldbookId: "wb-bound", name: "北境設定", description: "", entryCount: 2 }]),
  fetchMyWorldbooks: vi.fn(async () => [
    { worldbookId: "wb9", name: "北境設定", description: "舊描述", entryCount: 2, iconUrl: "https://img.test/wb.png", visibility: "private", tags: "北境,懸疑" },
  ]),
  submitRoleForReview: vi.fn(async () => ({})),
  registerCard: vi.fn(async () => ({status:'pending'})),
  fetchFandoms: vi.fn(async () => []),
  beginCardEdit: vi.fn(async ():Promise<{resubmit:boolean;ratingAnswers?:unknown}> => ({resubmit:false})),
  fetchRatingDraft: vi.fn(async ():Promise<unknown> => ({answers:null,ratingFloor:null})),
  saveRatingDraft: vi.fn(async (_roleId: string, answers: unknown) => ({ answers, ratingFloor: null, ratingLock: null })),
  deleteRole: vi.fn(async () => {}),
  unregisterCard: vi.fn(async () => {}),
  uploadImage: vi.fn(async () => "https://img.test/avatar.png"),
  fetchAuthorAsset: vi.fn(async () => ({ rules: [], mountTrigger: "", mountLayer: "", pageMode: "classic", status: "none", version: 0 })),
  saveAuthorAsset: vi.fn(async (_roleId: string, body: { version: number }) => ({ ...body, status: "passed", version: body.version + 1 })),
  putRoleState: vi.fn(async (_roleId: string, _body: unknown, _token: string): Promise<{ state: unknown }> => ({ state: {} })),
  deleteRoleState: vi.fn(async () => ({ state: null })),
  uploadOpeningPage: vi.fn(async (_roleId: string, page: Blob, version: number, _token: string, _opts?: unknown): Promise<any> => ({ rules: [], mountTrigger: "", mountLayer: "over", pageMode: "sandbox", cardFormat: "", openingPage: "", openingPageBytes: page.size, openingPageUrl: "/open/v1/role/author-asset/opening?roleId=r1", status: "passed", version: version + 1 })),
  fetchOpeningPage: vi.fn(async (_url: string, _token: string, _opts?: unknown): Promise<Blob> => new Blob([""])),
}));
vi.mock("../src/lib/api", async original => ({...api, ApiError:(await original<typeof import("../src/lib/api")>()).ApiError}));
vi.mock("../src/lib/session", async () => {
  const { unref } = await import("vue");
  return { useSession: () => ({ get profile(){return unref(platforms.profile);}, accessToken: async () => sessionAuth.token, me: { accountNumId: 7, nickName: "作者", avatar: "" } }) };
});
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "create", setSurface: () => {} }));
// 編輯器裡的「生成」：入口狀態與授權由 use-image-generation 管（資源頁的測試跑的是真的那份）
const gen = vi.hoisted(() => ({
  imageGen: null as unknown,
  probe: vi.fn(async (): Promise<unknown> => undefined),
  create: vi.fn(),
  wait: vi.fn(),
  save: vi.fn(),
}));
vi.mock("../src/lib/use-image-generation", async () => {
  const { ref } = await import("vue");
  return {
    useImageGeneration: () => {
      const imageGen = ref(gen.imageGen);
      return {
        imageGen,
        generator: async () => ({ create: gen.create, wait: gen.wait, save: gen.save }),
        probeGeneration: async () => { const value = await gen.probe(); if(value !== undefined) imageGen.value=value; },
        markReauthorizing: () => {},
      };
    },
  };
});

/** 一張帶了所有東西的 V2 卡：三段人設、備選開場白、對話示例、世界書（含次要關鍵詞）、太多標籤。 */
const CARD: TavernCard = {
  spec: "chara_card_v2",
  spec_version: "2.0",
  data: {
    name: "阿芙拉",
    description: "金麥穗酒館的老闆娘。",
    personality: "嘴硬心軟。",
    scenario: "北境邊鎮，商隊失蹤的那一週。",
    first_mes: "*她把杯子倒扣在木架上。*「北境每天都有遲到的車隊。」",
    alternate_greetings: ["雷雨夜，酒館只剩你一個客人。"],
    mes_example: "<START>\n{{user}}: 我聽說有支商隊沒到。\n{{char}}: 「當它是雨聲。」",
    creator_notes: "一張慢熱的懸疑卡。",
    system_prompt: "回覆用第三人稱。",
    post_history_instructions: "不要替玩家做決定。",
    tags: Array.from({ length: 12 }, (_, i) => `標籤${i + 1}`),
    creator: "someone",
    character_book: {
      name: "黑麥鎮",
      entries: [
        { keys: ["黑麥鎮"], content: "北境小鎮。", constant: true, enabled: true },
        { keys: ["採石場"], secondary_keys: ["排水渠"], content: "廢棄了。", comment: "採石場" },
      ],
    },
    extensions: { regex_scripts: [{ id: 1, scriptName: "status", findRegex: "/<status>([\\s\\S]*?)<\\/status>/g", replaceString: "<div class=\"hp\">$1</div>" }] },
  },
};

let app: App | null = null;
let router: Router;
let root: HTMLElement;

const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
  await nextTick();
};

async function mount(path: string) {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/create", component: CardEditorPage },
      { path: "/cards/:roleId/edit", component: CardEditorPage },
      { path: "/mine", component: { template: "<div />" } },
    ],
  });
  await router.push(path);
  await router.isReady();
  root = document.createElement("div");
  document.body.appendChild(root);
  app = createApp({ template: "<RouterView />" }).use(createPinia()).use(i18n).use(router);
  app.mount(root);
  await flush();
}

const $ = <T extends Element>(sel: string) => root.querySelector<T>(sel)!;

it('shows the authoritative exemption instead of a remaining-character warning',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({enabled:true})));
  api.fetchRoleDetail.mockResolvedValueOnce({roleName:'Synthetic short card',roleDetailDesc:'Short',roleWelcome:'Opening'});
  await mount('/cards/r1/edit');
  expect($('[data-review-count]').textContent).toContain(i18n.global.t('lengthExemption.author'));
  expect($('[data-review-count]').textContent).not.toContain('還差');
  expect($('[data-review-count]').textContent).not.toContain('至少');
});

it.each(['entries', 'bindings'] as const)('blocks writes and offers a retry when Lorebook %s cannot load', async (part) => {
  api.fetchRoleDetail.mockResolvedValueOnce({ roleName: 'Before', roleWelcome: 'Opening' });
  (part === 'entries' ? api.fetchWorldbookEntries : api.fetchRoleWorldbooks).mockRejectedValueOnce(new Error('unavailable'));
  await mount('/cards/r1/edit');
  await type($("#f-name"), 'Keep this unsaved name');
  expect(root.querySelector('.wb [role="alert"]')?.textContent).toContain(i18n.global.t('state.loadFailed'));
  expect(root.querySelector('.wb')?.textContent).not.toContain(i18n.global.t('wb.entries.empty'));
  expect(btnIn(root, i18n.global.t('wb.entries.manage'))).toBeUndefined();
  expect($<HTMLButtonElement>('.bar button[type="submit"]').disabled).toBe(true);
  await submit(); // Keyboard/programmatic submission must not bypass the disabled button.
  expect(api.beginCardEdit).not.toHaveBeenCalled();
  expect(api.patchRoleDocument).not.toHaveBeenCalled();
  expect(api.patchWorldbookDocument).not.toHaveBeenCalled();
  btnIn(root, i18n.global.t('resource.retry')).click();
  await flush();
  expect($<HTMLInputElement>('#f-name').value).toBe('Keep this unsaved name');
  expect(root.querySelector('.wb [role="alert"]')).toBeNull();
  expect(root.querySelector('.wb')?.textContent).toContain('黑麥鎮');
  expect(root.querySelector('.body__scroll > .notice--error')).toBeNull();
  await submit();
  expect(api.beginCardEdit).toHaveBeenCalledTimes(1);
  expect(api.patchRoleDocument).toHaveBeenCalledWith('r1', expect.objectContaining({roleName:'Keep this unsaved name'}), 'tok');
});

it('keeps a successfully loaded empty Lorebook editable', async () => {
  api.fetchRoleDetail.mockResolvedValueOnce({ roleName: 'Empty', roleWelcome: 'Opening' });
  api.fetchWorldbookEntries.mockResolvedValueOnce([]);
  await mount('/cards/r1/edit');
  expect(root.querySelector('.wb [role="alert"]')).toBeNull();
  expect(root.querySelector('.wb')?.textContent).toContain(i18n.global.t('wb.entries.empty'));
  expect(btnIn(root, i18n.global.t('wb.entries.manage'))).toBeTruthy();
});

describe('review count next to the character definition', () => {
  const counted = (length: Parameters<typeof formatReviewLength>[0]) => formatReviewLength(length, String(i18n.global.locale.value));
  const t = (key: string, params: Record<string, string> = {}) => i18n.global.t(key, params);

  it('counts the definition and enabled always-on entries the way the review check does, beside the field limit', async () => {
    // 角色設定：<b>設定</b>，{{user}} 😀 → 2；常駐條目「北境小鎮。」→ 4；非常駐條目不計
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: 'Count', roleDetailDesc: '<b>設定</b>，{{user}} 😀', roleWelcome: 'Opening' });
    await mount('/cards/r1/edit');
    // 角色設定下面只留一行「常駐 N 字 · 還差 M 字」；拆項與計算說明在頂列（ui.md §2.1）
    const block = $('[data-section="persona"] [data-review-count]');
    const params = counted({ persona: 2, constantWorldbook: 4, total: 6, required: 3001, remaining: 2995, eligible: false, welcome: 0 });
    expect(block.textContent).toContain(t('reviewLength.constantTotal', params));
    expect(block.textContent).toContain(t('reviewLength.remaining', params));
    // 欄位上限的計數照舊：原始字元數
    expect($('[data-section="persona"] .count').textContent).toContain(String([...'<b>設定</b>，{{user}} 😀'].length));

    await type($('#f-detail'), '字'.repeat(2997));
    const met = counted({ persona: 2997, constantWorldbook: 4, total: 3001, required: 3001, remaining: 0, eligible: true, welcome: 0 });
    expect(block.textContent).toContain(t('reviewLength.constantTotal', met));
    expect(block.textContent).toContain(t('reviewLength.eligible'));
    expect(block.textContent).not.toContain(t('reviewLength.remaining', met));
  });

  it('persistently shows card always-on characters and threshold in the top bar and total Lorebook characters in the Lorebook section, updating live on edits', async () => {
    // 角色設定：<b>設定</b>，{{user}} 😀 → 2；常駐條目「北境小鎮。」→ 4；非常駐條目「廢棄了。」→ 3
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: 'Count', roleDetailDesc: '<b>設定</b>，{{user}} 😀', roleWelcome: 'Opening' });
    await mount('/cards/r1/edit');

    const topBar = $('[data-card-constant-count]');
    const initial = counted({ persona: 2, constantWorldbook: 4, total: 6, required: 3001, remaining: 2995, eligible: false, welcome: 0 });
    expect(topBar.textContent).toContain(t('reviewLength.constantTotal', initial));
    expect(topBar.textContent).toContain(t('reviewLength.threshold', initial));

    const wbTotal = $('[data-section="worldbook"] [data-worldbook-total]');
    expect(wbTotal.textContent).toContain(t('wb.totalChars', { n: '7' }));

    // 編輯非常駐條目：世界書總字數即時更新，頂欄常駐字數不變
    await openEntries();
    expect($d('[data-worldbook-dialog-total]').textContent).toContain(t('wb.totalChars', { n: '7' }));
    await pickEntry(1);
    await type($d<HTMLTextAreaElement>('#wbd-content'), '廢棄的採石場，有十個字。');
    expect($d('[data-worldbook-dialog-total]').textContent).toContain(t('wb.totalChars', { n: '14' }));
    expect($('[data-section="worldbook"] [data-worldbook-total]').textContent).toContain(t('wb.totalChars', { n: '14' }));
    expect($('[data-card-constant-count]').textContent).toContain(t('reviewLength.constantTotal', initial));

    // 將非常駐條目改為常駐：頂欄常駐字數即時增加（2 + 4 + 10 = 16），世界書總字數仍為 14
    const constantCheckbox = $d<HTMLInputElement>('.wbd__recall input[type="checkbox"]');
    constantCheckbox.checked = true;
    constantCheckbox.dispatchEvent(new Event('change'));
    await flush();
    const afterConstant = counted({ persona: 2, constantWorldbook: 14, total: 16, required: 3001, remaining: 2985, eligible: false, welcome: 0 });
    expect($('[data-card-constant-count]').textContent).toContain(t('reviewLength.constantTotal', afterConstant));
    expect($('[data-section="worldbook"] [data-worldbook-total]').textContent).toContain(t('wb.totalChars', { n: '14' }));

    // 編輯人設達標：頂欄常駐字數即時更新並標示達標
    await type($('#f-detail'), '字'.repeat(2987));
    const met = counted({ persona: 2987, constantWorldbook: 14, total: 3001, required: 3001, remaining: 0, eligible: true, welcome: 0 });
    expect($('[data-card-constant-count]').textContent).toContain(t('reviewLength.constantTotal', met));
    expect($('[data-card-constant-count]').classList.contains('is-met')).toBe(true);
  });

  it('counts every bound Lorebook like review, with live edits replacing the current book', async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: 'Multi', roleDetailDesc: '角色設定', roleWelcome: 'Opening' });
    api.fetchRoleWorldbooks.mockResolvedValueOnce([
      {worldbookId:'other',name:'Other',description:'',entryCount:1},
      {worldbookId:'wb-bound',name:'Current',description:'',entryCount:1},
    ]);
    for(let i=0;i<2;i++) api.fetchWorldbookEntries.mockImplementationOnce(async(id) => [{entryId:id+'-entry',name:id==='other'?'Other':'Current',content:'字'.repeat(id==='other'?10:20),keywords:[],secondaryKeywords:[],isEnabled:true,isConstant:true}]);
    await mount('/cards/r1/edit');
    const expectTotal = (total:number) => expect($('[data-card-constant-count]').textContent).toContain(t('reviewLength.constantTotal', {total:String(total)}));
    expectTotal(34);
    expect($('[data-worldbook-total]').textContent).toContain(t('wb.totalChars', {n:'20'}));
    await openEntries();
    await type($d('#wbd-content'), '字'.repeat(25));
    expectTotal(39);
    const constant = $d<HTMLInputElement>('.wbd__recall input[type="checkbox"]');
    constant.checked=false; constant.dispatchEvent(new Event('change')); await flush();
    expectTotal(14);
  });

  it('matches review at the eligibility boundary with mixed entries across three bound books', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ enabled: false })));
    const row = (entryId: string, content: string, isEnabled = true, isConstant = true) => ({
      entryId, name: entryId, content, keywords: [], secondaryKeywords: [], isEnabled, isConstant,
    });
    const worldbooks = [
      { worldbookId: 'first', entries: [row('a', '<b>甲乙</b>'), row('off', '停用', false)] },
      { worldbookId: 'second', entries: [row('b', '丙丁戊'), row('trigger', '非常駐', true, false)] },
      { worldbookId: 'current', entries: [row('c', '己'), row('disabled', '停用', false)] },
    ];
    const persona = '字'.repeat(2994);
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: 'Multi', roleDetailDesc: persona, roleWelcome: 'Opening' });
    api.fetchRoleWorldbooks.mockResolvedValueOnce(worldbooks.map(({ worldbookId, entries }) => ({
      worldbookId, name: worldbookId, description: '', entryCount: entries.length,
    })));
    for (let i = 0; i < worldbooks.length; i++) {
      api.fetchWorldbookEntries.mockImplementationOnce(async id =>
        worldbooks.find(b => b.worldbookId === id)!.entries.map(e => ({ ...e })));
    }
    await mount('/cards/r1/edit');

    const check = (roleDetailDesc: string, total: number) => {
      const expected = reviewLength({ document: { roleDetailDesc }, worldbooks });
      expect(expected).toMatchObject({ constantWorldbook: 6, total });
      const top = $('[data-card-constant-count]');
      expect(top.textContent).toContain(t('reviewLength.constantTotal', counted(expected)));
      expect(top.classList.contains('is-met')).toBe(expected.eligible);
      const field = $('[data-section="persona"] [data-review-count]');
      expect(field.textContent).toContain(t('reviewLength.constantTotal', counted(expected)));
      expect(field.textContent).toContain(t(expected.eligible ? 'reviewLength.eligible' : 'reviewLength.remaining', counted(expected)));
    };
    check(persona, 3000);
    await type($('#f-detail'), persona + '字');
    check(persona + '字', 3001);
  });

  it('omits the submission threshold in the top bar when the card is exempt', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ enabled: true })));
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: 'Exempt card', roleDetailDesc: '角色設定', roleWelcome: 'Opening' });
    await mount('/cards/r1/edit');
    const topBar = $('[data-card-constant-count]');
    const params = counted({ persona: 4, constantWorldbook: 4, total: 8, required: 3001, remaining: 2993, eligible: false, welcome: 0 });
    expect(topBar.textContent).toContain(t('reviewLength.constantTotal', params));
    expect(topBar.textContent).toContain(t('lengthExemption.enabled'));
    expect(topBar.textContent).not.toContain(t('reviewLength.threshold', params));
  });

  it('does not show a count while the Lorebook it depends on is unavailable', async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: 'Count', roleDetailDesc: '設定', roleWelcome: 'Opening' });
    api.fetchWorldbookEntries.mockRejectedValueOnce(new Error('unavailable'));
    await mount('/cards/r1/edit');
    expect(root.querySelector('[data-review-count]')).toBeNull();
    expect(root.querySelector('[data-card-constant-count]')).toBeNull();
    expect(root.querySelector('[data-worldbook-total]')).toBeNull();
  });
});

it('blocks all draft writes when a world character Lorebook failed to load', async () => {
  api.fetchRoleDetail.mockResolvedValueOnce({roleName:'World',world:{version:1,maxSpeakers:2,strictness:'balanced',characters:[{id:'ren',name:'Ren',profile:'',description:'A synthetic character',lorebookId:'member-book'}]}});
  api.fetchWorldbookEntries.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('unavailable'));
  await mount('/cards/r1/edit');
  await type($("#f-name"), 'Changed world');
  await submit();
  expect(api.beginCardEdit).not.toHaveBeenCalled();
  expect(api.patchRoleDocument).not.toHaveBeenCalled();
  expect(api.patchWorldbookDocument).not.toHaveBeenCalled();
  expect(root.querySelector('.world-char__book [role="alert"]')?.textContent).toContain(i18n.global.t('state.loadFailed'));
});

it('lets the author save an unchanged draft to retire an unfinished publication',async()=>{
 api.fetchRoleDetail.mockResolvedValueOnce({roleName:'合成草稿',roleDetailDesc:'合成設定',roleWelcome:'合成開場',language:'zh-Hant'});
 localStorage.setItem('hearthroom:publication:arkolink:r1','fixture-unfinished-operation');
 try{
  await mount('/cards/r1/edit');
  const save=$<HTMLButtonElement>('.bar button[type=submit]');
  expect(save.disabled).toBe(false);
  save.click();await flush();
  expect(api.beginCardEdit).toHaveBeenCalled();
 }finally{localStorage.removeItem('hearthroom:publication:arkolink:r1');}
});
// 條目彈窗 Teleport 到 body，不在掛載的 root 裡面
const $d = <T extends Element>(sel: string) => document.querySelector<T>(sel)!;
const btnIn = (scope: ParentNode, text: string) =>
  [...scope.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text)!;
/** 打開條目彈窗；沒開過就先按「管理條目」。 */
async function openEntries() {
  if (!document.querySelector(".wbd")) {
    btnIn(root, "管理條目").click();
    await flush();
  }
}
/** 選中左邊清單的第 n 條。 */
async function pickEntry(n: number) {
  document.querySelectorAll<HTMLButtonElement>(".wbd__row-name")[n].click();
  await flush();
}
// 導覽鈕的文字之外還可能帶條數徽章（世界書 12），只比標籤那一段
const byText = (text: string) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => (b.querySelector(".side__label") ?? b).textContent?.trim() === text,
  )!;

async function pickFile(input: HTMLInputElement, ...files: File[]) {
  Object.defineProperty(input, "files", { value: files, configurable: true });
  input.dispatchEvent(new Event("change"));
  await flush();
}

async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  el.value = value;
  el.dispatchEvent(new Event("input"));
  await flush();
}

async function submit() {
  $("form").dispatchEvent(new Event("submit", { cancelable: true }));
  await flush();
  await flush();
}

it('exposes a rejected worldbook shortcut save while retaining unsaved input', async () => {
  api.fetchRoleDetail.mockResolvedValueOnce({ roleName: 'Synthetic card', roleWelcome: 'Opening' });
  await mount('/cards/r1/edit');
  await openEntries();

  const content = $d<HTMLTextAreaElement>('#wbd-content');
  await type(content, 'Unsaved worldbook entry');
  api.patchWorldbookDocument.mockRejectedValueOnce(new Error('Worldbook save rejected'));

  const pressSave = () => {
    const shortcut = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true });
    content.dispatchEvent(shortcut);
    expect(shortcut.defaultPrevented).toBe(true);
  };
  pressSave();
  await flush();

  expect(api.patchWorldbookDocument).toHaveBeenCalledTimes(1);
  expect(api.patchWorldbookDocument).toHaveBeenCalledWith('wb-bound', expect.objectContaining({
    entries: [expect.objectContaining({ op: 'update', entryId: 'e1', content: 'Unsaved worldbook entry' })],
  }), 'tok');
  const dialog = $d('.wbd[role="dialog"]');
  expect(dialog.querySelector('#wbd-content')).toBe(content);
  expect(content.value).toBe('Unsaved worldbook entry');
  expect(dialog.querySelector('[role="alert"]')?.textContent ?? '').toContain('Worldbook save rejected');

  pressSave();
  await flush();

  expect(api.patchWorldbookDocument).toHaveBeenCalledTimes(2);
  expect(dialog.querySelector('[role="alert"]')).toBeNull();
});

it('saves the card before Done closes the worldbook entries', async () => {
  api.fetchRoleDetail.mockResolvedValueOnce({ roleName: 'Synthetic card', roleWelcome: 'Opening' });
  await mount('/cards/r1/edit');
  await openEntries();
  const dialog = $d('.wbd');
  const content = $d<HTMLTextAreaElement>('#wbd-content');
  await type(content, 'Save and close');
  let settle!: (response: Record<string, unknown>) => void;
  api.patchWorldbookDocument.mockReturnValueOnce(new Promise(resolve => { settle = resolve; }));

  btnIn(dialog, i18n.global.t('wb.entries.done')).click();
  await flush();
  expect(api.patchWorldbookDocument).toHaveBeenCalledTimes(1);
  expect(document.querySelector('.wbd')).toBe(dialog);
  settle({});
  await vi.waitFor(() => expect(document.querySelector('.wbd')).toBeNull());
});

it('keeps Done open after rejection and retries the same worldbook update', async () => {
  api.fetchRoleDetail.mockResolvedValueOnce({ roleName: 'Synthetic card', roleWelcome: 'Opening' });
  await mount('/cards/r1/edit');
  await openEntries();
  const dialog = $d('.wbd');
  const content = $d<HTMLTextAreaElement>('#wbd-content');
  await type(content, 'Retained after rejection');
  api.patchWorldbookDocument.mockRejectedValueOnce(new ApiError(503, 'Offline for this attempt (upstream_unavailable)', 'upstream_unavailable'));

  btnIn(dialog, i18n.global.t('wb.entries.done')).click();
  await flush();

  expect(document.querySelector('.wbd')).toBe(dialog);
  expect(content.value).toBe('Retained after rejection');
  expect(dialog.querySelector('[role="alert"]')?.textContent ?? '').toContain('Offline for this attempt');
  expect(dialog.querySelector('[role="alert"]')?.textContent ?? '').not.toContain('upstream_unavailable');

  btnIn(dialog, i18n.global.t('resource.retry')).click();
  await vi.waitFor(() => expect(document.querySelector('.wbd')).toBeNull());
  expect(api.patchWorldbookDocument).toHaveBeenCalledTimes(2);
  expect(api.patchWorldbookDocument.mock.calls[1]).toEqual(api.patchWorldbookDocument.mock.calls[0]);
});

it('keeps Done open with the local validation reason and no retry action', async () => {
  api.fetchRoleDetail.mockResolvedValueOnce({ roleName: 'Synthetic card', roleWelcome: 'Opening' });
  await mount('/cards/r1/edit');
  await openEntries();
  const dialog = $d('.wbd');
  const content = $d<HTMLTextAreaElement>('#wbd-content');
  const oversize = '多'.repeat(12_001);
  await type(content, oversize);

  btnIn(dialog, i18n.global.t('wb.entries.done')).click();
  await flush();

  expect(document.querySelector('.wbd')).toBe(dialog);
  expect(content.value).toBe(oversize);
  expect(dialog.querySelector('[role="alert"]')?.textContent ?? '').toContain('黑麥鎮');
  expect(btnIn(dialog, i18n.global.t('resource.retry'))).toBeUndefined();
  expect(api.beginCardEdit).not.toHaveBeenCalled();
  expect(api.patchWorldbookDocument).not.toHaveBeenCalled();
});

beforeEach(() => {
 sessionAuth.token = "tok";
 api.fetchCardDeletion.mockResolvedValue({deletion:null});
  ratingState.current = null;
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "");
  platforms.profile=undefined; platforms.saveCopies.mockClear();
  gen.probe.mockReset();
  for (const fn of Object.values(api)) fn.mockClear();
  // happy-dom 沒有 object URL；預覽用的立繪縮圖走這條
  if (!("createObjectURL" in URL)) {
    Object.assign(URL, { createObjectURL: () => "blob:test", revokeObjectURL: () => {} });
  }
});
afterEach(() => {
  app?.unmount();
  document.querySelectorAll(".wbd").forEach((el) => el.remove());
  app = null;
  root.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('new-card author-asset draft recovery', () => {
  const ruleFile = (replace = 'Retained replacement') => new File([JSON.stringify({
    beginning: 'recovery-marker', statusbar: 'recovery-marker', pageDepth: 1,
    regex_scripts: [{ id: 'recovery', scriptName: 'Retained rule', findRegex: 'recovery-marker', replaceString: replace }],
  })], 'recovery.json');
  async function reopen() {
    app!.unmount(); root.remove();
    await mount('/create');
  }

  it('retains a card CSS draft when no role text or display rules have been entered', async () => {
    const css = '\n.canvas-root { --lt-canvas-send-bg:#923455 }\n';
    await mount('/create');
    $<HTMLButtonElement>('[data-card-css-toggle]').click(); await flush();
    await type($<HTMLTextAreaElement>('.card-style__custom textarea'), css);
    await new Promise(r => setTimeout(r, 450));
    expect(JSON.parse(localStorage.getItem('hearthroom.draft.create')!).authorAsset.set.cardCss).toBe(css);
    await reopen();
    expect($<HTMLInputElement>('#f-name').value).toBe('');
    $<HTMLButtonElement>('[data-card-css-toggle]').click(); await flush();
    expect($<HTMLTextAreaElement>('.card-style__custom textarea').value).toBe(css);
    expect(root.textContent).toContain(i18n.global.t('editor.draftRestored'));
    expect(api.saveAuthorAsset).not.toHaveBeenCalled();
  });

  it.each(['matching', 'different-css', 'different-hint'] as const)('reconciles a card CSS draft acknowledgement using both CSS fields: %s', async kind => {
    const css = '\n#ai-chat-input { color:#123456 }\n';
    const set = { ...emptyRuleSet(), pageMode: 'sandbox', cardCss: css, cardCssDialect: 'fengyue-v2' };
    localStorage.setItem('hearthroom.draft.create', JSON.stringify({
      draft: { ...makeDraft('zh-Hant'), roleName: 'CSS acknowledgement fixture' },
      tagsText: '', worldbook: null, savedAt: Date.now(),
      authorAsset: { set, original: emptyRuleSet(), version: 0, savedOpening: 'greeting' },
    }));
    await mount('/create');
    api.saveAuthorAsset.mockImplementationOnce(async (_id, body) => {
      const saved = { ...body, status: 'none', version: 1 } as any;
      if (kind === 'different-css') saved.cardCss = css + '.different { color:red }';
      if (kind === 'different-hint') saved.cardCssDialect = 'fengyue';
      api.fetchAuthorAsset.mockResolvedValueOnce(saved);
      throw new TypeError('synthetic CSS acknowledgement loss');
    });
    await submit();
    const pending = JSON.parse(localStorage.getItem('hearthroom.draft.create')!).authorAsset.pendingWrite;
    expect(pending.set.cardCss).toBe(css);
    expect(pending.set.cardCssDialect).toBe('fengyue-v2');
    await reopen();
    if (kind !== 'matching') {
      const { ApiError } = await import('../src/lib/api');
      api.saveAuthorAsset.mockRejectedValueOnce(new ApiError(409, 'version_conflict', 'version_conflict'));
    }
    await submit();
    expect(api.provisionRole).toHaveBeenCalledTimes(1);
    expect(api.createRole).not.toHaveBeenCalled();
    if (kind === 'matching') {
      expect(api.saveAuthorAsset).toHaveBeenCalledTimes(1);
      expect(localStorage.getItem('hearthroom.draft.create')).toBeNull();
    } else {
      expect(api.saveAuthorAsset).toHaveBeenLastCalledWith('r1', expect.objectContaining({
        version: 0, cardCss: css, cardCssDialect: 'fengyue-v2',
      }), 'tok');
      expect(JSON.parse(localStorage.getItem('hearthroom.draft.create')!).authorAsset.version).toBe(0);
    }
  });

  it('does not persist an untouched new-card default as a recoverable draft', async () => {
    await mount('/create');
    await new Promise(r => setTimeout(r, 450));
    expect(localStorage.getItem('hearthroom.draft.create')).toBeNull();
  });

  it('keeps a cleared draft absent after autosave and reload, while saving the default sandbox for a new card', async () => {
    await mount('/create'); await type($('#f-name'), 'Discard recovery fixture');
    await pickFile($('.rxbar input[type=file]'), ruleFile());
    await new Promise(r => setTimeout(r, 450));
    await reopen();
    byText('清空重來').click(); await flush();
    await new Promise(r => setTimeout(r, 450));
    expect(localStorage.getItem('hearthroom.draft.create')).toBeNull();
    await reopen();
    await new Promise(r => setTimeout(r, 450));
    expect(localStorage.getItem('hearthroom.draft.create')).toBeNull();
    expect(root.textContent).not.toContain('已恢復上次沒儲存的草稿');
    await type($('#f-name'), 'New after clear');
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenCalledWith('r1', expect.objectContaining({
      version: 0, rules: [], pageMode: 'sandbox',
    }), 'tok');
  });

  it('autosaves rules even when only rules changed and restores them', async () => {
    await mount('/create');
    await type($('#f-name'), 'Recovery fixture');
    await new Promise(r => setTimeout(r, 450));
    await pickFile($('.rxbar input[type=file]'), ruleFile());
    await new Promise(r => setTimeout(r, 450));
    // Read before unmount: beforeunload must not be the only protection.
    expect(JSON.parse(localStorage.getItem('hearthroom.draft.create')!).authorAsset.set.rules[0].replace).toBe('Retained replacement');
    await reopen();
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenCalledWith('r1', expect.objectContaining({
      version: 0, mountTrigger: 'recovery-marker', mountLayer: 'under',
      rules: [expect.objectContaining({ name: 'Retained rule', replace: 'Retained replacement' })],
    }), 'tok');
  });

  it('retains the acknowledged version and later rule edits when a later save step fails', async () => {
    await mount('/create'); await type($('#f-name'), 'Partial recovery');
    await pickFile($('.rxbar input[type=file]'), ruleFile());
    api.patchRoleWelcome.mockRejectedValueOnce(new Error('synthetic welcome failure'));
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenCalledTimes(1);
    expect(root.querySelector('[role=alert]')?.textContent).toContain('synthetic welcome failure');
    await pickFile($('.rxbar input[type=file]'), ruleFile('Edited after partial save'));
    await new Promise(r => setTimeout(r, 450));
    expect(JSON.parse(localStorage.getItem('hearthroom.draft.create')!).authorAsset.set.rules[0].replace,
      root.querySelector('[role=alert]')?.textContent ?? '').toBe('Edited after partial save');
    await reopen();
    expect(JSON.parse(localStorage.getItem('hearthroom.draft.create')!).authorAsset.version).toBe(1);
    expect(JSON.parse(localStorage.getItem('hearthroom.draft.create')!).authorAsset.set.rules[0].replace).toBe('Edited after partial save');
    await submit();
    expect(root.querySelector('.body__scroll > .notice--error')).toBeNull();
    expect(api.provisionRole).toHaveBeenCalledTimes(1);
    expect(api.createRole).not.toHaveBeenCalled();
    expect(api.saveAuthorAsset).toHaveBeenLastCalledWith('r1', expect.objectContaining({
      version: 1, rules: [expect.objectContaining({ replace: 'Edited after partial save' })],
    }), 'tok');
    expect(localStorage.getItem('hearthroom.draft.create')).toBeNull();
  });

  it("saves the microphone declaration with the card, keeps it through a rule file and a reload, and hides the switch while the feature is off", async () => {
    await mount("/create"); await type($("#f-name"), "Microphone fixture");
    expect(root.querySelector("[data-device-permissions]")).toBeNull();
    setMicrophoneForTest(true); await flush();
    try {
      $<HTMLButtonElement>('[data-device-permissions] [role="switch"]').click(); await flush();
      await pickFile($('.rxbar input[type=file]'), ruleFile());
      await new Promise(r => setTimeout(r, 450));
      await reopen();
      // An old rule file moves a new card to the classic page: the switch goes off, the choice stays.
      expect($<HTMLButtonElement>('[data-device-permissions] [role="switch"]').disabled).toBe(true);
      $<HTMLButtonElement>('.chatpage [role="radio"]').click(); await flush();
      expect($('[data-device-permissions] [role="switch"]').getAttribute("aria-checked")).toBe("true");
      await submit();
      expect(api.saveAuthorAsset).toHaveBeenLastCalledWith("r1", expect.objectContaining({ permissions: ["microphone"] }), "tok");
    } finally { setMicrophoneForTest(false); }
  });

  it("tells the author to try a recording card in its own tab, because the chat beside the editor cannot record", async () => {
    const panelWith = (props: Record<string, unknown>) => {
      const host = document.body.appendChild(document.createElement("div"));
      const panel = createApp(ChatTestPanel, { roleId: "r1", dirty: false, saving: false, ...props }).use(i18n).use(createRouter({ history: createMemoryHistory(), routes: [{ path: "/:rest(.*)*", component: { template: "<i/>" } }] }));
      panel.mount(host);
      return { host, close() { panel.unmount(); host.remove(); } };
    };
    const recording = panelWith({ microphone: true });
    const link = recording.host.querySelector<HTMLAnchorElement>("[data-test-microphone] a")!;
    expect(link.target).toBe("_blank");
    expect(link.getAttribute("href")).toBe(recording.host.querySelector("iframe")!.getAttribute("src"));
    recording.close();
    const other = panelWith({});
    expect(other.host.querySelector("[data-test-microphone]")).toBeNull();
    other.close();
  });

  it("keeps rule edits made by an older editor after it rewrites a compact draft", async () => {
    await mount("/create");
    await type($("#f-name"), "Editor version round trip");
    await pickFile($(".rxbar input[type=file]"), ruleFile("Saved replacement"));
    api.patchRoleWelcome.mockRejectedValueOnce(new Error("Synthetic welcome failure"));
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenCalledTimes(1);
    app!.unmount(); root.remove(); app = null;

    const draftKey = "hearthroom.draft.create";
    const stored = JSON.parse(localStorage.getItem(draftKey)!);
    const { set, original, version, savedOpening, pendingRead, pendingWrite } = stored.authorAsset;
    const scopedKey = Object.keys(localStorage).find(key => key.startsWith("hearthroom.draft.provision."))!;
    const scope = JSON.parse(localStorage.getItem(scopedKey)!);
    // The older editor rewrites only its known author asset fields.
    set.rules[0].replace = "Edited in the older editor";
    stored.authorAsset = { set, original, version, savedOpening, pendingRead, pendingWrite };
    localStorage.setItem(draftKey, JSON.stringify(stored));
    localStorage.setItem(scopedKey, JSON.stringify({ ...scope, authorAsset: stored.authorAsset }));

    await mount("/create");
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenCalledTimes(2);
    expect(api.saveAuthorAsset).toHaveBeenLastCalledWith("r1", expect.objectContaining({
      version: 1, rules: [expect.objectContaining({ replace: "Edited in the older editor" })],
    }), "tok");
  });

  it('loads the saved asset for legacy partial drafts rather than overwriting it with an empty version zero', async () => {
    localStorage.setItem('hearthroom.draft.create', JSON.stringify({
      draft: { ...makeDraft('zh-Hant'), roleName: 'Legacy partial', roleWelcome: 'Opening' },
      tagsText: '', worldbook: null, pendingCreate: { roleId: 'r1' }, savedAt: Date.now(),
    }));
    api.fetchAuthorAsset.mockResolvedValueOnce({ rules: [{ id: 'remote', name: 'Saved rule', find: 'x', replace: 'Saved replacement', enabled: true }],
      mountTrigger: 'x', mountLayer: 'over', pageMode: 'sandbox', status: 'none', version: 7 });
    await mount('/create');
    expect(api.fetchAuthorAsset).toHaveBeenCalledWith('r1', 'tok');
    await submit();
    expect(api.saveAuthorAsset).not.toHaveBeenCalled();
    await pickFile($('.rxbar input[type=file]'), ruleFile('After legacy recovery'));
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenLastCalledWith('r1', expect.objectContaining({ version: 7 }), 'tok');
  });

  it('preserves a rejected local rule and expected version across reload without overwriting a concurrent revision', async () => {
    await mount('/create'); await type($('#f-name'), 'Conflict recovery');
    await pickFile($('.rxbar input[type=file]'), ruleFile());
    const { ApiError } = await import('../src/lib/api');
    api.saveAuthorAsset.mockRejectedValueOnce(new ApiError(409, 'version_conflict', 'version_conflict'));
    await submit(); await reopen();
    api.saveAuthorAsset.mockRejectedValueOnce(new ApiError(409, 'version_conflict', 'version_conflict'));
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenLastCalledWith('r1', expect.objectContaining({
      version: 0, rules: [expect.objectContaining({ replace: 'Retained replacement' })],
    }), 'tok');
    expect(JSON.parse(localStorage.getItem('hearthroom.draft.create')!).authorAsset.version).toBe(0);
    expect(api.provisionRole).toHaveBeenCalledTimes(1);
    expect(api.createRole).not.toHaveBeenCalled();
  });

  it('retains an author-asset-only draft and clears its rules and version when discarded', async () => {
    await mount('/create');
    await pickFile($('.rxbar input[type=file]'), ruleFile());
    await new Promise(r => setTimeout(r, 450));
    await reopen();
    expect(root.textContent).toContain('已恢復上次沒儲存的草稿');
    byText('清空重來').click(); await flush();
    await type($('#f-name'), 'Fresh after discard');
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenCalledWith('r1', expect.objectContaining({ version: 0, rules: [], mountTrigger: '', pageMode: 'sandbox' }), 'tok');
  });

  it('does not write defaults after a legacy partial asset read fails and preserves a later import on retry', async () => {
    localStorage.setItem('hearthroom.draft.create', JSON.stringify({
      draft: { ...makeDraft('zh-Hant'), roleName: 'Read recovery', roleWelcome: 'Opening' },
      tagsText: '', worldbook: null, pendingCreate: { roleId: 'r1' }, savedAt: Date.now(),
    }));
    api.fetchAuthorAsset.mockRejectedValueOnce(new Error('synthetic unavailable'));
    await mount('/create');
    api.fetchAuthorAsset.mockRejectedValueOnce(new Error('synthetic unavailable'));
    await submit();
    expect(api.beginCardEdit).not.toHaveBeenCalled();
    expect(api.patchRoleDocument).not.toHaveBeenCalled();
    expect(api.saveAuthorAsset).not.toHaveBeenCalled();
    await pickFile($('.rxbar input[type=file]'), ruleFile('Imported while offline'));
    await new Promise(r => setTimeout(r, 450));
    api.fetchAuthorAsset.mockResolvedValueOnce({ rules: [], mountTrigger: '', mountLayer: 'over', pageMode: 'sandbox', status: 'none', version: 4 });
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenCalledWith('r1', expect.objectContaining({
      version: 4, rules: [expect.objectContaining({ replace: 'Imported while offline' })],
    }), 'tok');
  });

  it('keeps rule input entered while a pending asset read is in flight', async () => {
    localStorage.setItem('hearthroom.draft.create', JSON.stringify({
      draft: { ...makeDraft('zh-Hant'), roleName: 'Delayed read', roleWelcome: 'Opening' },
      tagsText: '', worldbook: null, pendingCreate: { roleId: 'r1' }, savedAt: Date.now(),
    }));
    api.fetchAuthorAsset.mockRejectedValueOnce(new Error('synthetic unavailable'));
    await mount('/create');
    await pickFile($('.rxbar input[type=file]'), ruleFile('Before read'));
    await new Promise(r => setTimeout(r, 450));
    let complete!: (value: any) => void;
    api.fetchAuthorAsset.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    await submit();
    await pickFile($('.rxbar input[type=file]'), ruleFile('During read'));
    await new Promise(r => setTimeout(r, 450));
    complete({ rules: [], mountTrigger: '', mountLayer: 'over', pageMode: 'sandbox', status: 'none', version: 4 });
    await flush(); await flush();
    expect(api.saveAuthorAsset).toHaveBeenCalledWith('r1', expect.objectContaining({
      version: 4, rules: [expect.objectContaining({ replace: 'During read' })],
    }), 'tok');
  });

  it.each([true, false])('reconciles a lost write acknowledgement only when the remote asset matches: %s', async matching => {
    await mount('/create'); await type($('#f-name'), 'Lost acknowledgement');
    await pickFile($('.rxbar input[type=file]'), ruleFile('Submitted replacement'));
    await new Promise(r => setTimeout(r, 450));
    api.saveAuthorAsset.mockImplementationOnce(async (_id, body) => {
      const saved = { ...body, status: 'none', version: 1 } as any;
      if (!matching) saved.rules = [{ ...saved.rules[0], replace: 'A different revision' }];
      api.fetchAuthorAsset.mockResolvedValueOnce(saved);
      throw new TypeError('synthetic lost acknowledgement');
    });
    await submit(); await reopen();
    expect(api.fetchAuthorAsset).toHaveBeenCalledWith('r1', 'tok');
    await submit();
    expect(api.provisionRole).toHaveBeenCalledTimes(1);
    expect(api.createRole).not.toHaveBeenCalled();
    if (matching) {
      expect(api.saveAuthorAsset).toHaveBeenCalledTimes(1);
      expect(api.patchRoleWelcome).toHaveBeenCalled();
      expect(localStorage.getItem('hearthroom.draft.create')).toBeNull();
    } else {
      expect(api.saveAuthorAsset).toHaveBeenLastCalledWith('r1', expect.objectContaining({
        version: 0, rules: [expect.objectContaining({ replace: 'Submitted replacement' })],
      }), 'tok');
    }
  });
});

describe('generation entry follows provider identity', () => {
  it.each(['ready', 'late', 'absent'] as const)('handles an identity that is %s', async (timing) => {
    const profile = ref<any>(timing === 'ready' ? {identities:[{provider:'arkolink',externalId:'synthetic-account'}]} : null);
    platforms.profile = profile;
    gen.imageGen = null;
    gen.probe.mockImplementation(async () => profile.value?.identities.length
      ? {access:'ready',models:[{id:'m',name:'M',credits:1,priced:1,sizes:['1024x1536'],maxImages:1}]}
      : undefined);
    const buttons = () => Array.from(root.querySelectorAll('button')).filter(button => button.textContent?.trim() === i18n.global.t('editor.image.generate'));
    await mount('/create');
    await flush();
    if (timing !== 'ready') expect(buttons()).toHaveLength(0);
    if (timing === 'late') {
      profile.value = {identities:[{provider:'arkolink',externalId:'synthetic-account'}]};
      await flush();
      await flush();
    }
    if (timing === 'absent') expect(buttons()).toHaveLength(0);
    else expect(buttons().length).toBeGreaterThan(0);
  });
});

describe('bounded author workspace scrolling', () => {
  it.each([114, 230, 160])('keeps a settled anchor and manual adjacent sections aligned at viewport top %i', async (top) => {
    await mount('/create');
    const viewport = $('.body__scroll') as HTMLElement;
    Object.defineProperties(viewport, {
      clientHeight: { configurable: true, value: 297 },
      scrollHeight: { configurable: true, value: 9000 },
      scrollTop: { configurable: true, value: 5800 },
    });
    viewport.style.scrollPaddingTop = '8px';
    viewport.getBoundingClientRect = () => ({ top }) as DOMRect;
    $('.side').getBoundingClientRect = () => ({ bottom: top - 8 }) as DOMRect;
    let destination = 'publish';
    const keys = ['basic', 'persona', 'opening', 'worldbook', 'display', 'advanced', 'publish'];
    root.querySelectorAll<HTMLElement>('[data-section]').forEach(el => {
      el.style.scrollMarginTop = '8px';
      el.getBoundingClientRect = () => ({ top: top + 16 + (keys.indexOf(el.dataset.section!) - keys.indexOf(destination)) * 500 }) as DOMRect;
    });
    const now = Date.now();
    byText(i18n.global.t('editor.section.publish')).click();
    vi.spyOn(Date, 'now').mockReturnValue(now + 1600);
    for (const key of ['publish', 'worldbook', 'opening', 'publish']) {
      destination = key;
      viewport.dispatchEvent(new Event('scroll'));
      await new Promise(r => setTimeout(r, 40));
      await nextTick();
      expect($('.side__item[aria-current=true]').textContent).toContain(i18n.global.t(`editor.section.${key}`));
    }
  });
  it('tracks the last section from the form viewport instead of document scroll', async () => {
    await mount('/create');
    const viewport = root.querySelector<HTMLElement>('.body__scroll');
    expect(viewport, 'the form viewport stays separate from persistent actions').not.toBeNull();
    Object.defineProperties(viewport!, {
      clientHeight: { configurable: true, value: 300 },
      scrollHeight: { configurable: true, value: 900 },
      scrollTop: { configurable: true, value: 600 },
    });
    root.querySelector('.side')!.getBoundingClientRect = () => ({ bottom: 100 }) as DOMRect;
    root.querySelectorAll<HTMLElement>('[data-section]').forEach(e => {
      e.getBoundingClientRect = () => ({ top: 200 }) as DOMRect;
    });
    viewport!.dispatchEvent(new Event('scroll'));
    await new Promise(r => setTimeout(r, 40));
    await nextTick();
    expect(root.querySelector('.side__item[aria-current=true]')?.textContent).toContain(i18n.global.t('editor.section.publish'));
  });
});

describe('mobile editor tool dialog', () => {
  it('mounts the saved-card chat test only while the mobile sheet is open', async () => {
    vi.stubGlobal('innerWidth', 1100);
    await mount('/cards/r1/edit');
    expect(document.querySelector('.ct__frame')).toBeNull();

    $<HTMLButtonElement>('.bar__panel').click();
    await flush();
    expect(document.querySelector<HTMLIFrameElement>('.rail--sheet .ct__frame')?.getAttribute('src'))
      .toContain('/play/r1?mode=source');

    document.querySelector<HTMLButtonElement>('[data-sheet-close]')!.click();
    await flush();
    expect(document.querySelector('.ct__frame')).toBeNull();

    vi.stubGlobal('innerWidth', 1101);
    window.dispatchEvent(new Event('resize'));
    await flush();
    expect(root.querySelector('.rail .ct__frame')).not.toBeNull();

    vi.stubGlobal('innerWidth', 390);
    window.dispatchEvent(new Event('resize'));
    await flush();
    expect(document.querySelector('.ct__frame')).toBeNull();
  });

  it('isolates the background and returns focus after Escape without changing the form', async () => {
    await mount('/create');
    root.id = 'app';
    const input = root.querySelector<HTMLInputElement>('#f-name')!;
    input.value = 'Retained while using tools';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const opener = root.querySelector<HTMLButtonElement>('.bar__panel')!;
    opener.focus(); opener.click(); await flush();
    const sheet = document.querySelector<HTMLElement>('.rail--sheet')!;
    expect(sheet.getAttribute('role')).toBe('dialog');
    expect(sheet.getAttribute('aria-modal')).toBe('true');
    expect(sheet.getAttribute('aria-label')).toBe(i18n.global.t('editor.test.title'));
    expect(sheet.closest('#app')).toBeNull();
    expect(root.inert).toBe(true);
    expect(sheet.contains(document.activeElement)).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true }));
    await flush();
    expect(api.provisionRole).not.toHaveBeenCalled();
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await flush();
    expect(document.querySelector('.rail--sheet')).toBeNull();
    expect(root.inert).toBe(false);
    expect(document.activeElement).toBe(opener);
    expect(input.value).toBe('Retained while using tools');
  });

  it('lets the chat iframe consume Escape before closing the outer sheet', async () => {
    await mount('/cards/r1/edit'); root.id = 'app';
    const opener = root.querySelector<HTMLButtonElement>('.bar__panel')!;
    opener.focus(); opener.click(); await flush();
    const frame = document.querySelector<HTMLIFrameElement>('.rail--sheet iframe')!;
    const doc = frame.contentDocument!;
    doc.body.innerHTML = '<button>Inner tool</button>';
    doc.addEventListener('keydown', event => event.preventDefault(), { once: true });
    doc.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await flush();
    expect(document.querySelector('.rail--sheet')).not.toBeNull();
    doc.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await flush();
    expect(document.querySelector('.rail--sheet')).toBeNull();
    expect(root.inert).toBe(false);
    expect(document.activeElement).toBe(opener);
  });

  it('restores focus on Close and removes background isolation on unmount', async () => {
    await mount('/create'); root.id = 'app';
    const opener = root.querySelectorAll<HTMLButtonElement>('.bar__panel')[1];
    opener.focus(); opener.click(); await flush();
    document.querySelector<HTMLButtonElement>('[data-sheet-close]')!.click(); await flush();
    expect(root.inert).toBe(false);
    expect(document.activeElement).toBe(opener);
    opener.click(); await flush(); expect(root.inert).toBe(true);
    app!.unmount(); app = null;
    expect(root.inert).toBe(false);
  });

  it('returns focus to the desktop tool tab when resizing hides the mobile opener', async () => {
    localStorage.setItem('hearthroom.editor.panel', 'closed');
    await mount('/create'); root.id = 'app';
    const opener = root.querySelectorAll<HTMLButtonElement>('.bar__panel')[1];
    opener.focus(); opener.click(); await flush();
    // Happy DOM has no responsive layout: model display:none rejecting focus.
    vi.spyOn(opener, 'focus').mockImplementation(() => {});
    vi.stubGlobal('innerWidth', 1440);
    window.dispatchEvent(new Event('resize')); await flush();
    const desktopTool = [...root.querySelectorAll<HTMLButtonElement>('.rail__tabs [role=tab]')]
      .find(button => button.textContent?.includes(i18n.global.t('editor.panel.resources')))!;
    expect(document.querySelector('.rail--sheet')).toBeNull();
    expect(root.inert).toBe(false);
    expect(document.activeElement).toBe(desktopTool);
    expect(root.querySelector('.rail--wide')).toBeNull();
  });
});

describe("正則匯入的聊天頁模式", () => {
  const oldMmd = { beginning: "<identity>", statusbar: "<theme>", regex_scripts: [{ scriptName: "theme", findRegex: "<theme>", replaceString: "<style>body{color:red}</style>", placement: [2] }] };

  it.each(["sandbox", "classic", "immersive"])("已存 %s 卡重匯未指定模式的舊檔，沿用模式並保存完整新規則", async (pageMode) => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "Local fixture", roleWelcome: "Existing opening" });
    api.fetchAuthorAsset.mockResolvedValueOnce({ rules: [], mountTrigger: "", mountLayer: "over", pageMode, status: "passed", version: 7 });
    await mount("/cards/r1/edit");
    await pickFile($(".rxbar input[type=file]"), new File([JSON.stringify(oldMmd)], "old-mmd.json"));
    expect($(".chatpage [aria-checked=true]").textContent?.trim()).toBe(i18n.global.t(pageMode === "sandbox" ? "editor.chatPage.sandbox" : "editor.chatPage.classic"));
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenCalledWith("r1", expect.objectContaining({ pageMode, version: 7, mountTrigger: "<theme>", rules: [expect.objectContaining({ name: "theme", find: "<theme>", replace: oldMmd.regex_scripts[0].replaceString })] }), "tok");
    expect($<HTMLTextAreaElement>("#f-welcome").value).toBe("Existing opening");
  });

  it("已存的首屏網頁與風月格式：重匯一份規則檔後照樣存回去，不會被洗掉", async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "Local fixture", roleWelcome: "", rolePrologue: ["我推開門。"] });
    api.fetchAuthorAsset.mockResolvedValueOnce({ rules: [], mountTrigger: "", mountLayer: "over", pageMode: "sandbox", cardFormat: "fengyue", openingPage: "<div>首屏</div>", status: "passed", version: 3 });
    await mount("/cards/r1/edit");
    expect($<HTMLTextAreaElement>("#f-opening-page").value).toBe("<div>首屏</div>");
    await pickFile($(".rxbar input[type=file]"), new File([JSON.stringify(oldMmd)], "old-mmd.json"));
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenCalledWith("r1", expect.objectContaining({ openingPage: "<div>首屏</div>", cardFormat: "fengyue", version: 3 }), "tok");
  });

  it("新卡首次匯入無 chatVersion 的舊檔預設傳統頁（B120），保存後重匯也保持傳統頁；帶 chatVersion: 1 則為沙箱", async () => {
    await mount("/create");
    await type($("#f-name"), "Local fixture");
    await pickFile($(".rxbar input[type=file]"), new File([JSON.stringify(oldMmd)], "old-mmd.json"));
    expect($(".chatpage [aria-checked=true]").textContent?.trim()).toBe(i18n.global.t("editor.chatPage.classic"));
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenLastCalledWith("r1", expect.objectContaining({ pageMode: "classic", version: 0 }), "tok");
    const changed = { ...oldMmd, regex_scripts: [{ ...oldMmd.regex_scripts[0], replaceString: "<style>body{color:blue}</style>" }] };
    await pickFile($(".rxbar input[type=file]"), new File([JSON.stringify(changed)], "updated-mmd.json"));
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenLastCalledWith("r1", expect.objectContaining({ pageMode: "classic", version: 1 }), "tok");
  });

  it("新卡首次匯入 chatVersion: 1 檔案設為沙箱，保存後重匯未指定模式的更新檔也保持沙箱", async () => {
    await mount("/create");
    await type($("#f-name"), "Local fixture");
    await pickFile($(".rxbar input[type=file]"), new File([JSON.stringify({ chatVersion: 1, ...oldMmd })], "sandbox-mmd.json"));
    expect($(".chatpage [aria-checked=true]").textContent?.trim()).toBe(i18n.global.t("editor.chatPage.sandbox"));
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenLastCalledWith("r1", expect.objectContaining({ pageMode: "sandbox", version: 0 }), "tok");
    const changed = { ...oldMmd, regex_scripts: [{ ...oldMmd.regex_scripts[0], replaceString: "<style>body{color:blue}</style>" }] };
    await pickFile($(".rxbar input[type=file]"), new File([JSON.stringify(changed)], "updated-mmd.json"));
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenLastCalledWith("r1", expect.objectContaining({ pageMode: "sandbox", version: 1 }), "tok");
  });

  it.each(["sandbox", "classic"])("檔案明確指定 %s 時採用該模式", async (pageMode) => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "Local fixture" });
    api.fetchAuthorAsset.mockResolvedValueOnce({ rules: [], mountTrigger: "", mountLayer: "over", pageMode: pageMode === "sandbox" ? "classic" : "sandbox", status: "passed", version: 2 });
    await mount("/cards/r1/edit");
    await pickFile($(".rxbar input[type=file]"), new File([JSON.stringify({ version: 1, pageMode, rules: [{ find: "x", replace: "y" }] })], "explicit.json"));
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenCalledWith("r1", expect.objectContaining({ pageMode, version: 2 }), "tok");
  });
});

describe("卡片匯出", () => {
  function captureDownload() {
    const blobs: Blob[] = [];
    const filenames: string[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      blobs.push(blob as Blob);
      return "blob:export-test";
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      filenames.push(this.download);
    });
    return { blobs, filenames };
  }

  it("PNG 匯出使用直式背景，忽略舊的獨立頭像", async () => {
    const avatar = "https://assets.harbor.ai/u/test/avatar.png";
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "Export test", roleAvatar: "https://assets.harbor.ai/old.png", roleBackground: avatar, roleDetailDesc: "Synthetic settings" });
    await mount("/cards/r1/edit");
    const { blobs, filenames } = captureDownload();
    const png = writeChunks([{ type: "IHDR", data: new Uint8Array(13) }, { type: "IEND", data: new Uint8Array() }]);
    const fetchSpy = vi.fn(async () => new Response(png));
    vi.stubGlobal("fetch", fetchSpy);
    byText("匯出 PNG").click();
    await flush();
    expect(fetchSpy).toHaveBeenCalledWith(`/v1/image?u=${encodeURIComponent(avatar)}`);
    expect(filenames).toEqual(["Export test.png"]);
    const imported = await parseTavernFile(new File([blobs[0]], filenames[0], { type: "image/png" }));
    expect(imported.card.data.name).toBe("Export test");
    expect(imported.card.data.description).toContain("Synthetic settings");
    expect(root.textContent).not.toContain(i18n.global.t("export.pngFallback"));
  });

  it("圖片讀取失敗會下載 JSON 並說明 PNG 匯出失敗", async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "Export test", roleAvatar: "https://assets.harbor.ai/u/test/avatar.png" });
    await mount("/cards/r1/edit");
    const { blobs, filenames } = captureDownload();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 403 })));
    byText("匯出 PNG").click();
    await flush();
    expect(filenames).toEqual(["Export test.json"]);
    expect(JSON.parse(await blobs[0].text()).data.name).toBe("Export test");
    expect(root.textContent).toContain(i18n.global.t("export.pngFallback"));
    expect(root.textContent).not.toContain("拿不到頭像");
  });

  it("沒有頭像也能直接匯出 JSON，且不發出圖片請求", async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "Export test" });
    await mount("/cards/r1/edit");
    const { blobs, filenames } = captureDownload();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    byText("匯出 JSON").click();
    await flush();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(filenames).toEqual(["Export test.json"]);
    expect(JSON.parse(await blobs[0].text()).data.name).toBe("Export test");
    expect(root.textContent).not.toContain(i18n.global.t("export.pngFallback"));
  });
});

describe("匯入酒館卡 → 建立 → 編輯", () => {
  it("只保留直式與橫式圖片，直式 GIF 原樣上傳且不改橫圖", async () => {
    const avatar = "https://assets.harbor.ai/u/test/new.gif";
    const background = "https://assets.harbor.ai/u/test/background.png";
    const landscape = "https://assets.harbor.ai/u/test/landscape.png";
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "Avatar test", roleAvatar: "https://assets.harbor.ai/u/test/old.png", roleBackground: background, roleBackgroundLandscape: landscape });
    api.uploadImage.mockResolvedValueOnce(avatar);
    await mount("/cards/r1/edit");
    const field = [...root.querySelectorAll(".field")].find((el) => el.querySelector("label")?.textContent === i18n.global.t("editor.background"))!;
    // 直式、橫式、分享圖三格
    expect(root.querySelectorAll(".frame")).toHaveLength(3);
    const file = new File(["GIF89a synthetic animation bytes"], "new.gif", { type: "image/gif" });
    await pickFile(field.querySelector("input[type=file]")!, file);
    expect(api.uploadImage).toHaveBeenCalledWith(file, "tok", "r1");
    expect(field.querySelector("img")?.getAttribute("src")).toBe(avatar);
    expect(root.querySelector(`img[src="${background}"]`)).toBeNull();
    expect(root.querySelector(`img[src="${landscape}"]`)).not.toBeNull();
    await submit();
    expect(api.patchRoleDocument).toHaveBeenCalledWith("r1", { roleBackground: avatar, roleAvatar: avatar }, "tok");
  });

  it("直式與橫式旁可以直接生成：預選直圖／橫圖尺寸、描述帶卡名與簡介，挑中那張才存進卡名資料夾並填進欄位", async () => {
    gen.imageGen = { access: "ready", models: [{ id: "gpt-image-2-dawn", name: "GPT Image 2", credits: 35, priced: 1, sizes: ["1024x1024", "1024x1536", "1536x1024"], maxImages: 2 }] };
    gen.create.mockImplementation(async (input: { size: string }) => ({ id: input.size === "1024x1536" ? "3f2a9c1e-tall" : "77aa00bb-wide", status: "queued", urls: [], saved: [] }));
    gen.wait.mockImplementation(async (t: { id: string }) => ({ id: t.id, status: "completed", urls: [`https://gen.test/${t.id}.png`], saved: [""] }));
    gen.save.mockImplementation(async (id: string) => [{ index: 0, assetId: `asset-${id}`, url: `https://assets.test/Mira/${id}.png` }]);
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "Mira", roleDesc: "A lighthouse keeper.", roleDetailDesc: "Synthetic settings" });
    try {
      await mount("/cards/r1/edit");
      const fieldOf = (key: string) => [...root.querySelectorAll(".field")].find((el) => el.querySelector("label")?.textContent === i18n.global.t(key))!;
      const generate = i18n.global.t("editor.image.generate");
      const dialog = () => document.querySelector<HTMLFormElement>('[aria-labelledby="gen-title"]');
      const pick = async (n: number) => {
        dialog()!.querySelectorAll<HTMLButtonElement>(".gen__choice")[n]!.click();
        await flush();
      };

      btnIn(fieldOf("editor.background"), generate).click();
      await flush();
      const box = dialog()!;
      const [, size] = box.querySelectorAll("select");
      expect((size as HTMLSelectElement).value).toBe("1024x1536");
      const prompt = box.querySelector("textarea")!;
      expect(prompt.value).toContain("Mira");
      expect(prompt.value).toContain("A lighthouse keeper.");
      // 作者可以改描述
      await type(prompt, "Mira on the cliff at dusk");
      box.dispatchEvent(new Event("submit", { cancelable: true }));
      await flush();
      expect(gen.create).toHaveBeenCalledWith({ model: "gpt-image-2-dawn", prompt: "Mira on the cliff at dusk", size: "1024x1536", n: 1 }, expect.any(String));
      // 先看再存：生成好還沒進資源庫
      expect(gen.save).not.toHaveBeenCalled();
      expect(dialog()!.querySelector(".gen__choice img")?.getAttribute("src")).toBe("https://gen.test/3f2a9c1e-tall.png");
      expect(dialog()!.querySelector("a[download]")?.textContent).toBe(i18n.global.t("studio.image.download"));
      await pick(0);
      expect(gen.save).toHaveBeenCalledWith("3f2a9c1e-tall", { roleId: "r1", field: "background" }, [{ index: 0 }]);
      expect(dialog()).toBeNull();
      expect(fieldOf("editor.background").querySelector("img")?.getAttribute("src")).toBe("https://assets.test/Mira/3f2a9c1e-tall.png");

      btnIn(fieldOf("editor.backgroundLandscape"), generate).click();
      await flush();
      expect((dialog()!.querySelectorAll("select")[1] as HTMLSelectElement).value).toBe("1536x1024");
      dialog()!.dispatchEvent(new Event("submit", { cancelable: true }));
      await flush();
      await pick(0);
      expect(fieldOf("editor.backgroundLandscape").querySelector("img")?.getAttribute("src")).toBe("https://assets.test/Mira/77aa00bb-wide.png");

      await submit();
      expect(api.patchRoleDocument).toHaveBeenCalledWith("r1", {
        roleBackground: "https://assets.test/Mira/3f2a9c1e-tall.png",
        roleAvatar: "https://assets.test/Mira/3f2a9c1e-tall.png",
        roleBackgroundLandscape: "https://assets.test/Mira/77aa00bb-wide.png",
      }, "tok");
    } finally {
      gen.imageGen = null;
      gen.create.mockReset();
      gen.wait.mockReset();
      gen.save.mockReset();
    }
  });

  it("一次生成兩張：只存挑中的那張；按 Esc 一張都不存，圖片留在生圖頁", async () => {
    gen.imageGen = { access: "ready", models: [{ id: "m", name: "M", credits: 35, priced: 1, sizes: ["1024x1536"], maxImages: 2 }] };
    gen.create.mockResolvedValue({ id: "a1b2c3d4-two", status: "completed", urls: ["https://gen.test/1.png", "https://gen.test/2.png"], saved: ["", ""] });
    gen.save.mockResolvedValue([{ index: 1, assetId: "asset-2", url: "https://assets.test/Mira/2.png" }]);
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "Mira", roleDesc: "", roleDetailDesc: "Synthetic settings" });
    try {
      await mount("/cards/r1/edit");
      const field = () => [...root.querySelectorAll(".field")].find((el) => el.querySelector("label")?.textContent === i18n.global.t("editor.background"))!;
      const dialog = () => document.querySelector<HTMLFormElement>('[aria-labelledby="gen-title"]');
      const generateOnce = async () => {
        btnIn(field(), i18n.global.t("editor.image.generate")).click();
        await flush();
        const count = dialog()!.querySelectorAll("select")[2] as HTMLSelectElement;
        count.value = "2";
        count.dispatchEvent(new Event("change"));
        await flush();
        dialog()!.dispatchEvent(new Event("submit", { cancelable: true }));
        await flush();
      };
      await generateOnce();
      expect(gen.create).toHaveBeenLastCalledWith(expect.objectContaining({ n: 2 }), expect.any(String));
      const choices = [...dialog()!.querySelectorAll<HTMLButtonElement>(".gen__choice")];
      expect(choices.map((b) => b.querySelector("img")?.getAttribute("src"))).toEqual(["https://gen.test/1.png", "https://gen.test/2.png"]);
      expect(dialog()!.textContent).toContain(i18n.global.t("editor.image.genChoose", { field: i18n.global.t("editor.background") }));
      choices[1]!.click();
      await flush();
      expect(gen.save).toHaveBeenCalledWith("a1b2c3d4-two", { roleId: "r1", field: "background" }, [{ index: 1 }]);
      expect(dialog()).toBeNull();
      expect(field().querySelector("img")?.getAttribute("src")).toBe("https://assets.test/Mira/2.png");

      // 再生一次，按 Esc 關掉：一張都不存、欄位不動，狀態列說圖片在生圖頁
      gen.save.mockClear();
      await generateOnce();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await flush();
      expect(dialog()).toBeNull();
      expect(gen.save).not.toHaveBeenCalled();
      expect(field().querySelector("img")?.getAttribute("src")).toBe("https://assets.test/Mira/2.png");
      expect(root.querySelector(".editor-status")?.textContent).toBe(i18n.global.t("editor.image.kept"));
    } finally {
      gen.imageGen = null;
      gen.create.mockReset();
      gen.save.mockReset();
    }
  });

  it("生成中離開編輯器不攔：結果留在生圖頁的生成紀錄裡，拿得回來", async () => {
    gen.imageGen = { access: "ready", models: [{ id: "m", name: "M", credits: 35, priced: 1, sizes: ["1024x1536"], maxImages: 1 }] };
    gen.create.mockResolvedValue({ id: "a1b2c3d4-slow", status: "queued", urls: [], saved: [] });
    gen.wait.mockImplementation(() => new Promise(() => {}));
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "Mira", roleDesc: "", roleDetailDesc: "Synthetic settings" });
    try {
      await mount("/cards/r1/edit");
      const field = () => [...root.querySelectorAll(".field")].find((el) => el.querySelector("label")?.textContent === i18n.global.t("editor.background"))!;
      btnIn(field(), i18n.global.t("editor.image.generate")).click();
      await flush();
      document.querySelector<HTMLFormElement>('[aria-labelledby="gen-title"]')!.dispatchEvent(new Event("submit", { cancelable: true }));
      await flush();
      const unload = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(unload);
      expect(unload.defaultPrevented).toBe(false);
      await router.push("/mine");
      await flush();
      expect(confirmState.current).toBeFalsy();
      expect(router.currentRoute.value.path).toBe("/mine");
    } finally {
      gen.imageGen = null;
      gen.create.mockReset();
      gen.wait.mockReset();
    }
  });

  it("還沒有卡名就不生成：圖片要放進卡名資料夾", async () => {
    gen.imageGen = { access: "ready", models: [{ id: "m", name: "M", credits: 35, priced: 1, sizes: ["1024x1024"], maxImages: 1 }] };
    try {
      await mount("/create");
      const field = [...root.querySelectorAll(".field")].find((el) => el.querySelector("label")?.textContent === i18n.global.t("editor.background"))!;
      btnIn(field, i18n.global.t("editor.image.generate")).click();
      await flush();
      expect(document.querySelector('[aria-labelledby="gen-title"]')).toBeNull();
      expect(root.querySelector("#f-name")?.parentElement?.textContent).toContain(i18n.global.t("editor.image.generateNeedsName"));
    } finally {
      gen.imageGen = null;
    }
  });

  it("分享圖是選填的第三格：讀得到上游的值，提示寫明 1200×630 與構圖，改了才送", async () => {
    const share = "https://assets.harbor.ai/u/test/share.png";
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "Share test", roleBackground: "https://assets.harbor.ai/u/test/bg.png", roleShareImage: share });
    await mount("/cards/r1/edit");
    const field = [...root.querySelectorAll(".field")].find((el) => el.querySelector("label")?.textContent === i18n.global.t("editor.shareImage"))!;
    expect(field).toBeDefined();
    expect(field.querySelector("img")?.getAttribute("src")).toBe(share);
    expect(field.textContent).toContain(i18n.global.t("editor.shareImage.hint"));
    expect(i18n.global.t("editor.shareImage.hint")).toContain("1200×630");
    const picked = "https://assets.harbor.ai/u/test/share2.png";
    api.uploadImage.mockResolvedValueOnce(picked);
    await pickFile(field.querySelector("input[type=file]")!, new File(["png"], "share2.png", { type: "image/png" }));
    await submit();
    expect(api.patchRoleDocument).toHaveBeenCalledWith("r1", { roleShareImage: picked }, "tok");
  });

  it("匯入把每一區都填好，儲存照順序打四個端點，內容對得上", async () => {
    vi.stubGlobal("innerWidth", 1440);
    await mount("/create");
    await pickFile($("input[type=file]"), new File([JSON.stringify(CARD)], "avra.json", { type: "application/json" }));

    // 報告：標籤多了兩個、正則腳本一條
    const report = root.textContent ?? "";
    expect(report).toContain("讀到了：阿芙拉");
    expect(report).toContain("多出來的 2 個標籤");
    // 正則腳本不再是「沒能帶過來」：套用後變成這張卡的規則，對話區的按鈕上會帶著數量
    expect(report).not.toContain("正則腳本");
    // 原作者署名現在有落點（V3 的 creator），不再進報告，套用後出現在署名那一格
    expect(report).not.toContain("someone");

    byText("套用到表單").click();
    await flush();

    expect($<HTMLInputElement>("#f-name").value).toBe("阿芙拉");
    expect($<HTMLInputElement>("#f-creator").value).toBe("someone");
    expect($<HTMLTextAreaElement>("#f-desc").value).toBe("一張慢熱的懸疑卡。");
    expect($<HTMLTextAreaElement>("#f-detail").value).toBe("金麥穗酒館的老闆娘。\n\n【性格】\n嘴硬心軟。\n\n【場景】\n北境邊鎮，商隊失蹤的那一週。");
    expect($<HTMLTextAreaElement>("#f-welcome").value).toContain("北境每天都有遲到的車隊");
    expect($<HTMLTextAreaElement>("#f-contract").value).toBe("回覆用第三人稱。");
    expect($<HTMLTextAreaElement>("#f-jb").value).toBe("不要替玩家做決定。");
    expect($<HTMLInputElement>("#f-tags").value.split("、")).toHaveLength(10);
    const regexButton = [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes(i18n.global.t("regex.open")))!;
    expect(regexButton.querySelector(".chip")?.textContent?.trim()).toBe("1");
    // 左欄：人設與開場必填都有了，只剩基本資訊還缺預設分類（10 個自訂標籤不算）
    expect(root.querySelectorAll(".side__dot")).toHaveLength(1);
    expect(root.querySelector(".side__item:first-child .side__dot")).not.toBeNull();
    // 右欄不再是卡片預覽（它既不是對話測試也不是發布）：換成對話測試與我的資源兩塊面板
    expect(root.querySelector(".rail__tile")).toBeNull();
    expect($(".rail__tabs").textContent).toContain("對話測試");
    // 還沒存過的卡沒有東西可以聊，面板要說清楚而不是給一個空的 iframe
    expect(root.querySelector(".ct__frame")).toBeNull();
    expect($(".ct__state").textContent).toContain("先存一次");

    await submit();

    expect(api.provisionRole).toHaveBeenCalledWith(expect.objectContaining({ roleName: "阿芙拉", language: "zh-Hant", operationId: expect.any(String) }), "tok");
    expect(api.completeRoleProvision).toHaveBeenCalledWith("r1", { roleName: "阿芙拉", language: "zh-Hant", visibility: "unlisted" }, "tok");
    const [, fields] = api.patchRoleDocument.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(fields).toMatchObject({
      roleName: "阿芙拉",
      roleDesc: "一張慢熱的懸疑卡。",
      roleOutputContract: "回覆用第三人稱。",
      jailbreak: "不要替玩家做決定。",
      cardMeta: { creator: "someone" },
      talkExample: [
        { roleType: "user", content: "我聽說有支商隊沒到。" },
        { roleType: "ai", content: "「當它是雨聲。」" },
      ],
    });
    expect((fields.roleTag as string[]).length).toBe(10);
    expect(api.patchRoleWelcome).toHaveBeenCalledWith(
      "r1",
      { roleWelcome: CARD.data.first_mes, alternates: ["雷雨夜，酒館只剩你一個客人。"], prologue: [] },
      "tok",
    );
    expect(api.createWorldbook).toHaveBeenCalledWith({ name: "黑麥鎮", language: "zh-Hant", format: "tavern" }, "tok");
    const [bookId, doc] = api.patchWorldbookDocument.mock.calls[0] as unknown as [string, { entries: unknown[]; binding?: unknown }];
    expect(bookId).toBe("wb1");
    expect(doc.binding).toEqual({ roleId: "r1" });
    expect(doc.entries).toEqual([
      { op: "create", name: "黑麥鎮", content: "北境小鎮。", keywords: ["黑麥鎮"], secondaryKeywords: [], isEnabled: true, isConstant: true, matchOptions: { caseSensitive: false, matchWholeWords: false, selectiveLogic: 0 } },
      // 酒館的 secondary_keys 直接落到條目的 AND 門，不再併進 keywords
      { op: "create", name: "採石場", content: "廢棄了。", keywords: ["採石場"], secondaryKeywords: ["排水渠"], isEnabled: true, isConstant: false, matchOptions: { caseSensitive: false, matchWholeWords: false, selectiveLogic: 0 } },
    ]);
    // 卡片存完才存正則：匯入帶進來的那條規則，帶著版本 0 整份送到上游的作者資產
    expect(api.saveAuthorAsset).toHaveBeenCalledTimes(1);
    const [regexRole, asset] = api.saveAuthorAsset.mock.calls[0] as unknown as [string, { rules: { name: string; find: string }[]; version: number; mountLayer: string; mountTrigger: string }];
    expect(regexRole).toBe("r1");
    expect(asset.version).toBe(0);
    expect(asset.mountLayer).toBe("over");
    expect((asset as { pageMode?: string }).pageMode).toBe("classic");
    expect(asset.rules.map((r) => r.name)).toEqual(["status"]);
    // 建立完成 → 網址換成編輯頁，本機草稿清掉
    expect(window.location.pathname).toBe("/cards/100021/edit");
    expect(localStorage.getItem("hearthroom.draft.create")).toBeNull();

    // 第二次儲存：只改簡介，就只送簡介；開場白與世界書一個請求都不該再發
    await type($("#f-desc"), "改過的簡介");
    await submit();
    expect(api.patchRoleDocument).toHaveBeenCalledTimes(2);
    expect(api.patchRoleDocument.mock.calls[1][1]).toEqual({ roleDesc: "改過的簡介" });
    expect(api.patchRoleWelcome).toHaveBeenCalledTimes(1);
    expect(api.patchWorldbookDocument).toHaveBeenCalledTimes(1);
    expect(api.saveAuthorAsset).toHaveBeenCalledTimes(1);
  });

  it("改世界書條目再存：只送那一條的 update，刪掉的送 delete", async () => {
    await mount("/create");
    await pickFile($("input[type=file]"), new File([JSON.stringify(CARD)], "avra.json"));
    byText("套用到表單").click();
    await flush();
    await submit();
    // 存完之後條目帶著上游給的 id（fetchWorldbookEntries 的假回應）
    byText("世界書").click();
    await flush();
    await openEntries();
    expect(document.querySelectorAll(".wbd__row")).toHaveLength(2);
    await pickEntry(0);
    await type($d<HTMLTextAreaElement>("#wbd-content"), "北境小鎮，三條商路交會。");
    // 第二條刪掉（已存在的條目會先問一聲：這裡直接走確認）
    const { settleConfirm } = await import("../src/lib/confirm");
    document.querySelectorAll<HTMLButtonElement>(".wbd button[aria-label='刪除條目']")[1].click();
    await flush();
    settleConfirm(true);
    await flush();
    await submit();
    const [, doc] = api.patchWorldbookDocument.mock.calls[1] as unknown as [string, { entries: unknown[]; binding?: unknown }];
    expect(doc.binding).toBeUndefined();
    expect(doc.entries).toEqual([
      { op: "delete", entryId: "e2" },
      { op: "update", entryId: "e1", name: "黑麥鎮", content: "北境小鎮，三條商路交會。", keywords: ["黑麥鎮"], secondaryKeywords: [], isEnabled: true, isConstant: true, category: "location" },
    ]);
  });

  it("條目超過上限（中文卡 4000）：送出前就攔下並點名那一條，一個請求都不打", async () => {
    await mount("/create");
    await pickFile($("input[type=file]"), new File([JSON.stringify(CARD)], "avra.json"));
    byText("套用到表單").click();
    await flush();
    byText("世界書").click();
    await flush();
    await openEntries();
    await pickEntry(0);
    await type($d<HTMLTextAreaElement>("#wbd-content"), "字".repeat(4001));
    $d<HTMLButtonElement>('.wbd button[aria-label="回到編輯頁"]').click();
    await flush();
    await submit();
    expect($("[role=alert]").textContent).toContain("黑麥鎮");
    expect($("[role=alert]").textContent).toContain("4000");
    expect(api.provisionRole).not.toHaveBeenCalled();
    expect(api.patchWorldbookDocument).not.toHaveBeenCalled();
  });

  it("條目上限跟著卡的語區：英文卡收 12000、12001 才攔", async () => {
    await mount("/create");
    await pickFile($("input[type=file]"), new File([JSON.stringify(CARD)], "avra.json"));
    byText("套用到表單").click();
    await flush();
    const lang = $<HTMLSelectElement>("#f-lang");
    lang.value = "en";
    lang.dispatchEvent(new Event("change"));
    await flush();
    byText("世界書").click();
    await flush();
    await openEntries();
    await pickEntry(0);
    await type($d<HTMLTextAreaElement>("#wbd-content"), "a".repeat(12000));
    expect($d(".wbd .count").textContent).toContain("12000 / 12000");
    expect($d(".wbd .count").classList.contains("over")).toBe(false);
    await type($d<HTMLTextAreaElement>("#wbd-content"), "a".repeat(12001));
    expect($d(".wbd .count").classList.contains("over")).toBe(true);
    $d<HTMLButtonElement>('.wbd button[aria-label="回到編輯頁"]').click();
    await flush();
    await submit();
    expect($("[role=alert]").textContent).toContain("12000");
    expect(api.provisionRole).not.toHaveBeenCalled();
  });

  it("PNG 卡：自帶的立繪上傳後當直式背景", async () => {
    await mount("/create");
    const ihdr = new Uint8Array(13);
    new DataView(ihdr.buffer).setUint32(0, 1);
    new DataView(ihdr.buffer).setUint32(4, 1);
    ihdr[8] = 8;
    ihdr[9] = 6;
    const png = embedIntoPng(writeChunks([{ type: "IHDR", data: ihdr }, { type: "IEND", data: new Uint8Array(0) }]), CARD);
    await pickFile($("input[type=file]"), new File([png as BlobPart], "avra.png", { type: "image/png" }));
    expect(root.textContent).toContain("自帶立繪 1 張");
    byText("套用到表單").click();
    await flush();
    await flush();
    expect(api.uploadImage).toHaveBeenCalledTimes(1);
    expect((api.uploadImage.mock.calls[0] as unknown as [File])[0].name).toBe("card.png");
    // 直式背景就在「基本」分區、名稱底下，不用切分區
    await flush();
    expect(root.querySelector("img[src='https://img.test/avatar.png']")).not.toBeNull();
  });

  it("世界書檔匯入：沒綁書、也沒有同名的書就順手建", async () => {
    await mount("/create");
    await type($("#f-name"), "測試");
    byText("世界書").click();
    await flush();
    const info = { entries: { "0": { key: ["eldoria"], content: "A forest.", comment: "eldoria" }, "1": { key: ["glade"], keysecondary: ["safe"], content: "A glade.", constant: true } } };
    await pickFile($('[data-section="worldbook"] input[type=file]'), new File([JSON.stringify(info)], "eldoria.json"));
    expect(root.textContent).toContain("匯入了 2 條");
    await openEntries();
    expect(document.querySelectorAll(".wbd__row")).toHaveLength(2);
    // 清單那一行的摘要看得到次要關鍵詞
    expect(document.querySelectorAll(".wbd__row-keys")[1].textContent).toContain("+ safe");
    await submit();
    expect(api.createWorldbook).toHaveBeenCalledWith({ name: "測試", language: "zh-Hant" }, "tok");
  });

  it("世界書檔匯入：整本覆蓋手上這本，舊條目全刪、檔案裡的全建", async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "北境", roleWelcome: "雨還在下。" });
    await mount("/cards/r1/edit");
    byText("世界書").click();
    await flush();
    api.patchWorldbookDocument.mockClear();
    api.findWorldbookByName.mockClear();
    const info = { entries: { "0": { key: ["eldoria"], content: "A forest.", comment: "eldoria" } } };
    await pickFile($('[data-section="worldbook"] input[type=file]'), new File([JSON.stringify(info)], "eldoria.json"));
    await submit();
    expect(api.findWorldbookByName).not.toHaveBeenCalled();
    const [id, doc] = api.patchWorldbookDocument.mock.calls[0] as unknown as [string, { entries: { op: string; entryId?: string }[] }];
    expect(id).toBe("wb-bound");
    expect(doc.entries.map((e) => e.op + (e.entryId ?? ""))).toEqual(["deletee1", "deletee2", "create"]);
    expect(api.createWorldbook).not.toHaveBeenCalled();
  });

  it("世界書檔匯入：同名書沒有綁其他卡就覆蓋那一本，不再多建一本", async () => {
    api.findWorldbookByName.mockResolvedValueOnce({ worldbookId: "wb9", name: "Eldoria", description: "", entryCount: 2, usedByCards: 0 });
    await mount("/create");
    await type($("#f-name"), "測試");
    byText("世界書").click();
    await flush();
    const info = { name: "Eldoria", entries: { "0": { key: ["eldoria"], content: "A forest.", comment: "eldoria" } } };
    await pickFile($('[data-section="worldbook"] input[type=file]'), new File([JSON.stringify(info)], "eldoria.json"));
    await flush();
    await submit();
    expect(api.findWorldbookByName).toHaveBeenCalledWith("tok", "Eldoria");
    expect(api.createWorldbook).not.toHaveBeenCalled();
    const [id, doc] = api.patchWorldbookDocument.mock.calls[0] as unknown as [string, { entries: { op: string }[]; binding?: unknown }];
    expect(id).toBe("wb9");
    expect(doc.entries.map((e) => e.op)).toEqual(["delete", "delete", "create"]);
    expect(doc.binding).toEqual({ roleId: "r1" });
  });

  it("世界書檔匯入：同名書已綁在別張卡上時不動它，直接以新書名建新書且不彈窗", async () => {
    api.findWorldbookByName.mockResolvedValueOnce({ worldbookId: "wb9", name: "Eldoria", description: "", entryCount: 2, usedByCards: 1 });
    await mount("/create");
    await type($("#f-name"), "測試");
    byText("世界書").click();
    await flush();
    const info = { name: "Eldoria", entries: { "0": { key: ["eldoria"], content: "A forest.", comment: "eldoria" } } };
    await pickFile($('[data-section="worldbook"] input[type=file]'), new File([JSON.stringify(info)], "eldoria.json"));
    await flush();
    expect($<HTMLInputElement>("#wb-name").value).toBe("Eldoria (2)");
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    await submit();
    expect(api.createWorldbook).toHaveBeenCalledWith({ name: "Eldoria (2)", language: "zh-Hant" }, "tok");
    const [id, doc] = api.patchWorldbookDocument.mock.calls[0] as unknown as [string, { entries: { op: string }[]; binding?: unknown }];
    expect(id).toBe("wb1");
    expect(doc.entries.map((e) => e.op)).toEqual(["create"]);
    expect(doc.binding).toEqual({ roleId: "r1" });
  });

  it("世界書檔匯入：查不到同名書綁定狀態時當成有綁，建新書不覆蓋", async () => {
    api.findWorldbookByName.mockRejectedValueOnce(new Error("unavailable"));
    await mount("/create");
    await type($("#f-name"), "測試");
    byText("世界書").click();
    await flush();
    const info = { name: "Eldoria", entries: { "0": { key: ["eldoria"], content: "A forest.", comment: "eldoria" } } };
    await pickFile($('[data-section="worldbook"] input[type=file]'), new File([JSON.stringify(info)], "eldoria.json"));
    await flush();
    expect($<HTMLInputElement>("#wb-name").value).toBe("Eldoria (2)");
    await submit();
    expect(api.createWorldbook).toHaveBeenCalledWith({ name: "Eldoria (2)", language: "zh-Hant" }, "tok");
    expect(api.patchWorldbookDocument).not.toHaveBeenCalledWith("wb9", expect.anything(), expect.anything());
  });

  it("共用世界書匯入提示：多卡共用顯示安靜提示行，匯入開三選一且選「另建一本」不改原書", async () => {
    const dlgHost = document.createElement("div");
    document.body.appendChild(dlgHost);
    const dlgApp = createApp(ConfirmDialog).use(i18n);
    dlgApp.mount(dlgHost);
    try {
      api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "霧港", roleWelcome: "霧氣漸濃。" });
      api.fetchMyWorldbooks.mockResolvedValue([
        { worldbookId: "wb-bound", name: "北境設定", description: "共用", entryCount: 2, iconUrl: "", visibility: "private", tags: "", usedByCards: 3 },
      ] as never);
      await mount("/cards/r1/edit");
      byText("世界書").click();
      await flush();

      // ① 書名欄下方顯示安靜共用提示行（3 - 1 = 2 張其他卡）
      const sharedHint = root.querySelector("[data-wb-shared]");
      expect(sharedHint?.textContent).toContain("這本世界書也用在另外 2 張卡");

      // 檔案無效時照舊顯示行內錯誤，不開確認框
      await pickFile($('[data-section="worldbook"] input[type=file]'), new File(["not-json"], "bad.json"));
      await flush();
      expect(document.querySelector('[role="alertdialog"]')).toBeNull();
      expect(root.querySelector(".notice--error")).not.toBeNull();

      // 有效檔案 → 開現有 ConfirmDialog 直排三鍵，預設焦點在安全主按鈕、絕不在破壞按鈕
      const info = { entries: { "0": { key: ["dock"], content: "舊碼頭。", comment: "舊碼頭" } } };
      await pickFile($('[data-section="worldbook"] input[type=file]'), new File([JSON.stringify(info)], "harbor.json"));
      await flush();
      const dlg = document.querySelector('[role="alertdialog"]')!;
      expect(dlg).not.toBeNull();
      expect(dlg.textContent).toContain("要怎麼匯入這份世界書？");
      expect(dlg.textContent).toContain("「北境設定」目前同時用在另外 2 張卡");
      const btnNew = dlg.querySelector<HTMLButtonElement>('[data-choice="new"]')!;
      const btnReplace = dlg.querySelector<HTMLButtonElement>('[data-choice="replace"]')!;
      const btnCancel = dlg.querySelector<HTMLButtonElement>("[data-cancel]")!;
      expect(btnNew.classList.contains("btn--primary")).toBe(true);
      expect(btnNew.textContent?.trim()).toBe("替這張卡另建一本");
      expect(btnReplace.classList.contains("dlg__subdued")).toBe(true);
      expect(btnReplace.textContent?.trim()).toBe("整本換掉（共 3 張卡）");
      expect(btnCancel.textContent?.trim()).toBe("取消");
      expect(document.activeElement).toBe(btnNew);
      expect(document.activeElement).not.toBe(btnReplace);

      // 點「取消」：什麼都不變
      btnCancel.click();
      await flush();
      expect(document.querySelector('[role="alertdialog"]')).toBeNull();
      expect($<HTMLInputElement>("#wb-name").value).toBe("北境設定");
      expect(root.querySelector("[data-wb-shared]")).not.toBeNull();

      // 再匯入並選「替這張卡另建一本」
      api.patchWorldbookDocument.mockClear();
      api.createWorldbook.mockClear();
      api.unbindWorldbook.mockClear();
      await pickFile($('[data-section="worldbook"] input[type=file]'), new File([JSON.stringify(info)], "harbor.json"));
      await flush();
      document.querySelector<HTMLButtonElement>('[role="alertdialog"] [data-choice="new"]')!.click();
      await flush();
      expect($<HTMLInputElement>("#wb-name").value).toBe("北境設定 (2)");
      expect(root.querySelector("[data-wb-shared]")).toBeNull();
      expect(root.textContent).toContain("已替這張卡另建世界書並匯入 1 條");

      await submit();
      expect(api.createWorldbook).toHaveBeenCalledWith({ name: "北境設定 (2)", language: "zh-Hant" }, "tok");
      expect(api.patchWorldbookDocument).toHaveBeenCalledWith("wb1", expect.objectContaining({ binding: { roleId: "r1" } }), "tok");
      expect(api.patchWorldbookDocument).not.toHaveBeenCalledWith("wb-bound", expect.anything(), expect.anything());
      expect(api.unbindWorldbook).toHaveBeenCalledWith("wb-bound", "r1", "tok");
      // 存檔後新建的書為本卡獨占，不得誤顯示共用提示行
      expect(root.querySelector("[data-wb-shared]")).toBeNull();
    } finally {
      settleConfirm(false);
      dlgApp.unmount();
      dlgHost.remove();
    }
  });

  it("共用世界書匯入提示：選「整本換掉」才覆寫原書；獨佔書不顯示提示也不開確認框", async () => {
    const dlgHost = document.createElement("div");
    document.body.appendChild(dlgHost);
    const dlgApp = createApp(ConfirmDialog).use(i18n);
    dlgApp.mount(dlgHost);
    try {
      api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "霧港", roleWelcome: "霧氣漸濃。" });
      api.fetchMyWorldbooks.mockResolvedValue([
        { worldbookId: "wb-bound", name: "北境設定", description: "共用", entryCount: 2, iconUrl: "", visibility: "private", tags: "", usedByCards: 2 },
      ] as never);
      await mount("/cards/r1/edit");
      byText("世界書").click();
      await flush();
      api.patchWorldbookDocument.mockClear();
      api.createWorldbook.mockClear();

      const info = { entries: { "0": { key: ["dock"], content: "舊碼頭。", comment: "舊碼頭" } } };
      await pickFile($('[data-section="worldbook"] input[type=file]'), new File([JSON.stringify(info)], "harbor.json"));
      await flush();
      const btnReplace = document.querySelector<HTMLButtonElement>('[role="alertdialog"] [data-choice="replace"]')!;
      expect(btnReplace.textContent?.trim()).toBe("整本換掉（共 2 張卡）");
      btnReplace.click();
      await flush();
      expect(root.textContent).toContain("匯入了 1 條，整本換成檔案裡的內容");
      await submit();
      expect(api.createWorldbook).not.toHaveBeenCalled();
      expect(api.patchWorldbookDocument).toHaveBeenCalledWith("wb-bound", expect.anything(), "tok");
    } finally {
      settleConfirm(false);
      dlgApp.unmount();
      dlgHost.remove();
    }
  });

  it("共用世界書匯入提示：剛挑選已綁在別張卡的書（bindPending）即顯示提示並按 usedByCards 算共幾張卡", async () => {
    const dlgHost = document.createElement("div");
    document.body.appendChild(dlgHost);
    const dlgApp = createApp(ConfirmDialog).use(i18n);
    dlgApp.mount(dlgHost);
    try {
      api.fetchMyWorldbooks.mockResolvedValue([
        { worldbookId: "wb-shared", name: "霧港世界觀", description: "", entryCount: 2, iconUrl: "", visibility: "private", tags: "", usedByCards: 2 },
      ] as never);
      await mount("/create");
      await type($("#f-name"), "新卡");
      byText("世界書").click();
      await flush();
      const select = $<HTMLSelectElement>("#wb-reuse");
      select.value = "wb-shared";
      select.dispatchEvent(new Event("change"));
      await flush();
      byText("用這一本").click();
      await flush();

      expect(root.querySelector("[data-wb-shared]")?.textContent).toContain("另外 2 張卡");
      const info = { entries: { "0": { key: ["dock"], content: "舊碼頭。", comment: "舊碼頭" } } };
      await pickFile($('[data-section="worldbook"] input[type=file]'), new File([JSON.stringify(info)], "harbor.json"));
      await flush();
      expect(document.querySelector('[role="alertdialog"] [data-choice="replace"]')?.textContent?.trim()).toBe("整本換掉（共 3 張卡）");
      document.querySelector<HTMLButtonElement>('[role="alertdialog"] [data-cancel]')!.click();
      await flush();
    } finally {
      settleConfirm(false);
      dlgApp.unmount();
      dlgHost.remove();
    }
  });

  it("書名不重複：建新書撞到自己另一本的名字就不建，告訴作者怎麼辦", async () => {
    await mount("/create");
    await type($("#f-name"), "測試");
    byText("世界書").click();
    await flush();
    byText("建一本").click();
    await flush();
    await openEntries();
    await type($d<HTMLTextAreaElement>("#wbd-content"), "北境的規矩。");
    $d<HTMLButtonElement>('.wbd button[aria-label="回到編輯頁"]').click();
    await flush();
    api.findWorldbookByName.mockResolvedValueOnce({ worldbookId: "wb-other", name: "測試", description: "", entryCount: 3 });
    await submit();
    expect(api.createWorldbook).not.toHaveBeenCalled();
    expect(root.textContent).toContain("你已經有一本叫「測試」的世界書");
  });

  it("刪除舊世界書：在「用已經有的一本」選了就能刪；還綁著卡的不給刪", async () => {
    api.fetchMyWorldbooks.mockResolvedValue([
      { worldbookId: "wb9", name: "北境設定", description: "", entryCount: 2, visibility: "private", tags: "", usedByCards: 0 },
      { worldbookId: "wb-used", name: "在用", description: "", entryCount: 5, visibility: "private", tags: "", usedByCards: 2 },
    ] as never);
    await mount("/create");
    await type($("#f-name"), "測試");
    byText("世界書").click();
    await flush();
    const select = $<HTMLSelectElement>("#wb-reuse");
    const del = () => [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "刪除")!;
    select.value = "wb-used";
    select.dispatchEvent(new Event("change"));
    await flush();
    expect(del().disabled).toBe(true);
    expect(root.textContent).toContain("還有卡片在用這本世界書，目前不能刪除。可以先到那些卡換成別本；已公開的舊版本用到的，會繼續保留。");

    select.value = "wb9";
    select.dispatchEvent(new Event("change"));
    await flush();
    del().click();
    await flush();
    const { settleConfirm } = await import("../src/lib/confirm");
    settleConfirm(true);
    await flush();
    expect(api.deleteWorldbook).toHaveBeenCalledWith("wb9", "tok");
    api.fetchMyWorldbooks.mockReset();
    api.fetchMyWorldbooks.mockImplementation(async () => [
      { worldbookId: "wb9", name: "北境設定", description: "舊描述", entryCount: 2, iconUrl: "https://img.test/wb.png", visibility: "private", tags: "北境,懸疑" },
    ] as never);
  });

  it("條目分類：選了就跟著送出去，上游讀回來的分類不會在下次儲存掉了", async () => {
    await mount("/create");
    await type($("#f-name"), "測試");
    byText("世界書").click();
    await flush();
    byText("建一本").click();
    await flush();
    await openEntries();
    await type($d<HTMLTextAreaElement>("#wbd-content"), "北境的規矩：天黑不出城。");
    const category = $d<HTMLSelectElement>("#wbd-cat");
    category.value = "rule";
    category.dispatchEvent(new Event("change"));
    await flush();
    await submit();

    const [, doc] = api.patchWorldbookDocument.mock.calls[0] as unknown as [string, { entries: { category?: string }[] }];
    expect(doc.entries[0].category).toBe("rule");
  });

  it("挑一本自己已經有的世界書：不建新書，只送一次綁定，條目不重建", async () => {
    await mount("/create");
    await type($("#f-name"), "測試");
    byText("世界書").click();
    await flush();

    const select = $<HTMLSelectElement>("#wb-reuse");
    select.value = "wb9";
    select.dispatchEvent(new Event("change"));
    await flush();
    [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "用這一本")!.click();
    await flush();

    // 讀回來的兩條就照原樣顯示，作者不必重打
    await openEntries();
    expect(document.querySelectorAll(".wbd__row")).toHaveLength(2);

    await submit();
    expect(api.createWorldbook).not.toHaveBeenCalled();
    // 一條都沒改，但綁定還是得送出去——只送綁定，不帶任何條目操作
    expect(api.patchWorldbookDocument).toHaveBeenCalledTimes(1);
    expect(api.patchWorldbookDocument).toHaveBeenCalledWith("wb9", { binding: { roleId: "r1" } }, "tok");
  });

  it("換一本再建新的：舊書的條目不會被當成要刪的送進新書", async () => {
    await mount("/create");
    await pickFile($("input[type=file]"), new File([JSON.stringify(CARD)], "avra.json"));
    byText("套用到表單").click();
    await flush();
    await submit();
    api.patchWorldbookDocument.mockClear();

    byText("世界書").click();
    await flush();
    const { settleConfirm } = await import("../src/lib/confirm");
    [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "換一本")!.click();
    await flush();
    settleConfirm(true);
    await flush();

    // 換掉之後從頭建一本：舊書那兩條的 id 不能跟著跑進新書的差分
    api.createWorldbook.mockResolvedValueOnce("wb2");
    byText("建一本").click();
    await flush();
    await openEntries();
    await type($d<HTMLTextAreaElement>("#wbd-content"), "新的一條。");
    $d<HTMLButtonElement>('.wbd button[aria-label="回到編輯頁"]').click();
    await flush();
    await submit();

    expect(api.createWorldbook).toHaveBeenCalledTimes(2);
    const [, doc] = api.patchWorldbookDocument.mock.calls[0] as unknown as [string, { entries: { op: string }[] }];
    expect(doc.entries.map((e) => e.op)).toEqual(["create"]);
    // 綁定是追加的：換掉的舊書要明確解綁，不然重新進來讀到的還是它
    expect(api.unbindWorldbook).toHaveBeenCalledWith("wb1", "r1", "tok");
  });

  it("改書名：送 metadata，圖示標籤可見性原樣帶回去，不會被清成空的", async () => {
    await mount("/create");
    await type($("#f-name"), "測試");
    byText("世界書").click();
    await flush();
    const select = $<HTMLSelectElement>("#wb-reuse");
    select.value = "wb9";
    select.dispatchEvent(new Event("change"));
    await flush();
    [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "用這一本")!.click();
    await flush();

    // 描述讀得回來，改得動
    expect($<HTMLInputElement>("#wb-desc").value).toBe("舊描述");
    await type($("#wb-name"), "北境設定 v2");
    await type($("#wb-desc"), "新描述");
    await submit();

    const [, doc] = api.patchWorldbookDocument.mock.calls[0] as unknown as [string, { metadata?: unknown }];
    expect(doc.metadata).toEqual({
      name: "北境設定 v2",
      description: "新描述",
      iconUrl: "https://img.test/wb.png",
      visibility: "private",
      tags: ["北境", "懸疑"],
    });
  });

  it("觸發區域：選了跟著送，上游讀回來的值不會在下次儲存掉了", async () => {
    await mount("/create");
    await type($("#f-name"), "測試");
    byText("世界書").click();
    await flush();
    byText("建一本").click();
    await flush();
    await openEntries();
    await type($d<HTMLTextAreaElement>("#wbd-content"), "那句暗號只有玩家講得出來。");
    const trigger = $d<HTMLSelectElement>("#wbd-tr");
    trigger.value = "user_only";
    trigger.dispatchEvent(new Event("change"));
    await flush();
    await submit();

    const [, doc] = api.patchWorldbookDocument.mock.calls[0] as unknown as [string, { entries: { triggerRegion?: string }[] }];
    expect(doc.entries[0].triggerRegion).toBe("user_only");
  });

  it("版本化卡片：儲存只修改草稿，頁上說明已發布版本繼續可玩", async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "北境", roleDesc: "舊簡介", roleVisibility: "public" });
    visibilityMocks.read.mockResolvedValue({workVisibility:visibilityPolicy({access:"public"})});
    await mount("/cards/r1/edit");
    expect(document.body.textContent).toContain(i18n.global.t("visibility.state.publicEditor"));
    api.unpublishRole.mockClear();
    api.patchRoleDocument.mockClear();
    const desc = $<HTMLTextAreaElement>("#f-desc");
    desc.value = "改過的簡介";
    desc.dispatchEvent(new Event("input", { bubbles: true }));
    await flush();
    await submit();
    expect(api.unpublishRole).not.toHaveBeenCalled();
    expect(api.patchRoleDocument).toHaveBeenCalledTimes(1);
    // 轉過一次就不再轉：再存一次不會又打一次
    api.unpublishRole.mockClear();
    desc.value = "再改一次";
    desc.dispatchEvent(new Event("input", { bubbles: true }));
    await flush();
    await submit();
    expect(api.unpublishRole).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("這張卡已經公開");
    app.unmount(); root.remove();

    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "北境", roleVisibility: "waitReview" });
    visibilityMocks.read.mockResolvedValue({workVisibility:visibilityPolicy({review:"pending"})});
    await mount("/cards/r2/edit");
    expect(document.body.textContent).toContain(i18n.global.t("visibility.state.pendingEditor"));
  });

  it("只調順序也存得下來：不送任何條目操作，只送新的順序", async () => {
    // 角色本身一個字都不動：只把條目換個位置，儲存鍵也得是活的
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "北境", roleWelcome: "雨還在下。" });
    await mount("/cards/r1/edit");
    byText("世界書").click();
    await flush();
    api.patchWorldbookDocument.mockClear();

    // 讀回來是 e1、e2；把第二條往上搬
    await openEntries();
    const up = [...document.querySelectorAll<HTMLButtonElement>(".wbd button[aria-label='往上移']")];
    expect(up).toHaveLength(2);
    up[1].click();
    await flush();
    $d<HTMLButtonElement>('.wbd button[aria-label="回到編輯頁"]').click();
    await flush();
    await submit();

    expect(api.patchWorldbookDocument).not.toHaveBeenCalled();
    expect(api.reorderWorldbookEntries).toHaveBeenCalledWith("wb-bound", ["e2", "e1"], "tok");
  });

  it("換綁既有的書：讀最後綁上的那本，換成別本存檔後舊的解綁", async () => {
    // 修之前換書只追加綁定：卡上會掛著兩本，最後綁上的才是作者最近選的
    api.fetchRoleWorldbooks.mockResolvedValueOnce([
      { worldbookId: "wb-old", name: "舊設定", description: "", entryCount: 1 },
      { worldbookId: "wb-bound", name: "北境設定", description: "", entryCount: 2 },
    ]);
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "北境", roleWelcome: "雨還在下。" });
    await mount("/cards/r1/edit");
    byText("世界書").click();
    await flush();
    expect(api.fetchWorldbookEntries).toHaveBeenLastCalledWith("wb-bound", "tok");
    api.patchWorldbookDocument.mockClear();
    api.unbindWorldbook.mockClear();

    const { settleConfirm } = await import("../src/lib/confirm");
    [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "換一本")!.click();
    await flush();
    settleConfirm(true);
    await flush();
    const select = $<HTMLSelectElement>("#wb-reuse");
    select.value = "wb9";
    select.dispatchEvent(new Event("change"));
    await flush();
    byText("用這一本").click();
    await flush();
    await submit();

    expect(api.patchWorldbookDocument).toHaveBeenCalledWith("wb9", { binding: { roleId: "r1" } }, "tok");
    expect(api.unbindWorldbook).toHaveBeenCalledWith("wb-bound", "r1", "tok");
    expect(api.unbindWorldbook).toHaveBeenCalledTimes(1);
  });

  it("對話測試：存過的卡才載入舞台，載的是這張卡自己的 /play", async () => {
    vi.stubGlobal("innerWidth", 1440);
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "北境", roleWelcome: "雨還在下。" });
    await mount("/cards/r1/edit");

    const frame = $<HTMLIFrameElement>(".ct__frame");
    expect(frame).toBeTruthy();
    // 走的是站內既有的 /play/:roleId——那本來就是真 AI、真世界書、真正則，
    // 不必另外建試玩卡（那套是給 playground 沒有卡的情境用的）
    // 語系前綴由 lp() 決定，測試的 router 沒掛前綴；釘的是「指向這張卡的 /play」
    expect(frame.getAttribute("src")).toBe("/play/r1?mode=source&provider=arkolink");
    expect(root.querySelector(".ct__state")).toBeNull();
  });

  it("按了「建一本」卻一條都沒填：存完不能永遠卡在「有未儲存的修改」", async () => {
    await mount("/create");
    await type($("#f-name"), "測試卡");
    byText("世界書").click();
    await flush();
    // 建一本會塞一條空條目進去；作者沒填內容就直接存
    byText("建一本").click();
    await flush();
    await submit();

    // 不建空書是對的，但那條空條目要一起放掉——留著的話它跟原始清單永遠對不上，
    // 儲存鍵永遠亮著，這張卡再也送不出審核，而畫面上完全看不出是為什麼
    expect(api.createWorldbook).not.toHaveBeenCalled();
    // 未存提示與儲存鍵搬到表單底下那條動作列了（右欄整條讓給對話測試的手機框）
    expect(root.querySelector(".bar .subtle")?.textContent?.trim() ?? "").not.toContain("未儲存");
    const saveBtn = [...root.querySelectorAll<HTMLButtonElement>(".bar button")]
      .find((b) => /儲存|保存/.test(b.textContent || ""))!;
    expect(saveBtn.disabled).toBe(true);
  });

  it("世界書沒取名時用角色名建：存完不能還是「有未儲存的修改」", async () => {
    await mount("/create");
    await type($("#f-name"), "測試卡");
    byText("世界書").click();
    await flush();
    byText("建一本").click();
    await flush();
    await openEntries();
    await type($d<HTMLTextAreaElement>("#wbd-content"), "北境的規矩。");
    $d<HTMLButtonElement>('.wbd button[aria-label="回到編輯頁"]').click();
    await flush();
    // 書名那格留空：上游會拿角色名去建，但畫面上那格還是空的
    await submit();

    // 存完之後基準要對得上，否則差分永遠成立、儲存鍵永遠亮著、
    // 而且每按一次儲存都白送一次 metadata
    // 未存提示與儲存鍵搬到表單底下那條動作列了（右欄整條讓給對話測試的手機框）
    expect(root.querySelector(".bar .subtle")?.textContent?.trim() ?? "").not.toContain("未儲存");
    const saveBtn = [...root.querySelectorAll<HTMLButtonElement>(".bar button")]
      .find((b) => /儲存|保存/.test(b.textContent || ""))!;
    expect(saveBtn.disabled).toBe(true);
  });

  it("大本世界書分段送：每段最多 100 個操作、綁定只跟第一段；中途失敗再存只送剩下的", async () => {
    await mount("/create");
    await type($("#f-name"), "大本");
    byText("世界書").click();
    await flush();
    const entries: Record<string, unknown> = {};
    for (let i = 0; i < 250; i++) entries[String(i)] = { key: [`k${i}`], content: `entry ${i}`, comment: `e${i}` };
    await pickFile($('[data-section="worldbook"] input[type=file]'), new File([JSON.stringify({ entries })], "big.json"));
    expect(root.textContent).toContain("匯入了 250 條");

    // 伺服器：每段回這段新建條目的 id；第二段故意失敗一次（模擬連線被切）
    let call = 0;
    api.patchWorldbookDocument.mockImplementation(async (_id: string, doc: { entries: { op: string }[] }) => {
      call++;
      if (call === 2) throw new Error("boom");
      return { createdEntryIds: doc.entries.filter((e) => e.op === "create").map((_e, i) => `id-${call}-${i}`) };
    });
    try {
      await submit();
      for (let i = 0; i < 6; i++) await flush();
      expect(api.createWorldbook).toHaveBeenCalledTimes(1);
      expect(api.patchWorldbookDocument).toHaveBeenCalledTimes(2);
      const first = api.patchWorldbookDocument.mock.calls[0][1] as { entries: unknown[]; binding?: unknown };
      expect(first.entries).toHaveLength(100);
      expect(first.binding).toEqual({ roleId: "r1" });
      expect(root.textContent).toContain("boom");

      // 再按一次儲存：書已經有了不再建，第一段的 100 條已拿到 id 不再送，只送剩下的 150，也不再綁
      await submit();
      for (let i = 0; i < 6; i++) await flush();
      expect(api.createWorldbook).toHaveBeenCalledTimes(1);
      expect(api.patchWorldbookDocument).toHaveBeenCalledTimes(4);
      const third = api.patchWorldbookDocument.mock.calls[2][1] as { entries: unknown[]; binding?: unknown };
      const fourth = api.patchWorldbookDocument.mock.calls[3][1] as { entries: unknown[] };
      expect(third.entries).toHaveLength(100);
      expect(third.binding).toBeUndefined();
      expect(fourth.entries).toHaveLength(50);
    } finally {
      api.patchWorldbookDocument.mockImplementation(async () => ({}));
    }
  });

  it("新卡草稿存在本機：關掉再回來原樣還原，清空重來就沒了", async () => {
    await mount("/create");
    await type($("#f-name"), "半路離開的卡");
    await type($("#f-detail"), "寫了一半的人設。");
    await new Promise((r) => setTimeout(r, 500));
    expect(localStorage.getItem("hearthroom.draft.create")).toContain("半路離開的卡");
    app!.unmount();
    root.remove();

    await mount("/create");
    expect($<HTMLInputElement>("#f-name").value).toBe("半路離開的卡");
    expect(root.textContent).toContain("已恢復上次沒儲存的草稿");
    byText("清空重來").click();
    await flush();
    expect($<HTMLInputElement>("#f-name").value).toBe("");
    expect(localStorage.getItem("hearthroom.draft.create")).toBeNull();
  });

  it("清空帶有建卡編號的本機草稿後，儲存建立另一張卡，不覆寫舊卡", async () => {
    api.patchRoleDocument.mockRejectedValueOnce(new Error("儲存中斷"));
    await mount("/create");
    await type($("#f-name"), "先前未存完的卡");
    const visibility = $<HTMLSelectElement>("#new-card-visibility");
    visibility.value = "private";
    visibility.dispatchEvent(new Event("change"));
    await flush();
    await submit();
    expect(api.provisionRole).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem("hearthroom.draft.create")!).pendingCreate).toEqual(expect.objectContaining({ roleId: "r1", operationId: expect.any(String) }));
    expect(JSON.parse(localStorage.getItem("hearthroom.draft.create")!).visibility).toBe("private");
    app!.unmount();
    root.remove();

    await mount("/create");
    api.fetchRoleDetail.mockResolvedValueOnce({ provisioning: true });
    byText("清空重來").click();
    await flush();
    expect(confirmState.current?.danger).toBe(true); settleConfirm(true); await flush();
    expect(api.deleteRole).toHaveBeenCalledWith("r1", "tok");
    api.beginCardEdit.mockClear();
    api.patchRoleDocument.mockClear();
    api.provisionRole.mockResolvedValueOnce({ roleId: "r2" });
    await type($("#f-name"), "全新的卡");
    await submit();

    expect(api.provisionRole).toHaveBeenCalledTimes(2);
    expect(api.beginCardEdit).not.toHaveBeenCalled();
    expect(api.patchRoleDocument).toHaveBeenCalledWith("r2", expect.objectContaining({ roleName: "全新的卡" }), "tok");
    expect(api.patchRoleDocument.mock.calls.every(([id]) => id !== "r1")).toBe(true);
    expect(api.completeRoleProvision).toHaveBeenLastCalledWith("r2", expect.objectContaining({ visibility: "unlisted" }), "tok");
  });

  it("新建入口恢復舊格式草稿只帶入內容，直接儲存不覆寫草稿裡的舊卡", async () => {
    localStorage.setItem("hearthroom.draft.create", JSON.stringify({
      draft: { ...makeDraft("zh-Hant"), roleName: "舊卡留下的草稿", roleDetailDesc: "原本的設定" },
      tagsText: "", worldbook: null, savedAt: Date.now(), roleId: "previous-card", visibility: "private",
    }));
    await mount("/create");
    expect(root.textContent).toContain("已恢復上次沒儲存的草稿");
    expect($<HTMLInputElement>("#f-name").value).toBe("舊卡留下的草稿");
    expect($<HTMLTextAreaElement>("#f-detail").value).toBe("原本的設定");
    await type($("#f-name"), "作者要新建的卡");
    await type($("#f-detail"), "新卡的設定");
    await submit();

    expect(api.provisionRole).toHaveBeenCalledTimes(1);
    expect(api.beginCardEdit).not.toHaveBeenCalled();
    expect(api.patchRoleDocument).toHaveBeenCalledWith("r1", expect.objectContaining({ roleName: "作者要新建的卡" }), "tok");
    expect(api.patchRoleDocument.mock.calls.every(([id]) => id !== "previous-card")).toBe(true);
    expect(api.completeRoleProvision).toHaveBeenCalledWith("r1", expect.objectContaining({ visibility: "private" }), "tok");
  });

  it("成功建卡後的未儲存修改不再回流到新卡本機草稿", async () => {
    await mount("/create");
    await type($("#f-name"), "已建立的卡");
    await submit();
    expect(window.location.pathname).toBe("/cards/100021/edit");
    await type($("#f-name"), "已建立卡的新修改");
    await new Promise((r) => setTimeout(r, 500));
    expect(localStorage.getItem("hearthroom.draft.create")).toBeNull();
    app!.unmount();
    root.remove();
    expect(localStorage.getItem("hearthroom.draft.create")).toBeNull();

    await mount("/create");
    expect($<HTMLInputElement>("#f-name").value).toBe("");
    expect(root.textContent).not.toContain("已恢復上次沒儲存的草稿");
  });

  it("刪卡：要照打角色名稱才准；確認 Provider 刪除成功後回到我的卡片", async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "阿芙拉", roleDesc: "老闆娘" });
    await mount("/cards/r1/edit");
    byText("發布").click();
    await flush();
    btnIn(root, "刪除這張卡").click();
    await flush();
    expect(confirmState.current?.requireText).toBe("阿芙拉");
    expect(confirmState.current?.danger).toBe(true);
    // 打錯：什麼都不會發生
    settleConfirm(true, "阿芙");
    await flush();
    expect(api.deleteRole).not.toHaveBeenCalled();
    expect(confirmState.current).not.toBeNull();
    // 打對：使用已確認的收回金額交給 Worker，成功後回到 /mine?fresh=1
    settleConfirm(true, "阿芙拉");
    await flush(); await flush();
    expect(api.unregisterCard).not.toHaveBeenCalled();
    expect(api.deleteRole).toHaveBeenCalledWith("r1", "tok",0);
    expect(router.currentRoute.value.path).toBe("/mine");
    expect(router.currentRoute.value.query.fresh).toBe("1");
  });


  it.each([false,true])('領獎卡刪除前確認實際金額，失敗時保留編輯頁（失敗=%s）',async fail=>{
   api.fetchRoleDetail.mockResolvedValueOnce({roleName:'阿芙拉',roleDesc:'老闆娘'});
   visibilityMocks.read.mockResolvedValue({workVisibility:visibilityPolicy({access:'public',actions:['submit_update'],rewardRetention:{publicUntil:'2030-11-25T14:30:00Z',days:7,recoveryCredits:13700}})});
   if(fail)api.deleteRole.mockRejectedValueOnce(new Error('積分不足，無法刪除'));
   await mount('/cards/r1/edit');byText('發布').click();await flush();btnIn(root,'刪除這張卡').click();await flush();
   expect(confirmState.current?.message).toContain('13,700');expect(confirmState.current?.message).toContain('2030');expect(confirmState.current?.message).toContain('7 天');
   expect(confirmState.current?.confirmText).toBe('刪除並退回獎勵');expect(confirmState.current?.cancelText).toBe('保留卡片');
   expect(api.deleteRole).not.toHaveBeenCalled();settleConfirm(true,'阿芙拉');await flush();await flush();
   expect(api.deleteRole).toHaveBeenCalledWith('r1','tok',13700);expect(api.unregisterCard).not.toHaveBeenCalled();
   expect(router.currentRoute.value.path).toBe(fail?'/cards/r1/edit':'/mine');if(fail)expect(root.textContent).toContain('積分不足，無法刪除');
  });


  it('reload completes the saved deletion before querying the missing source or showing a new confirmation',async()=>{
   api.fetchCardDeletion.mockResolvedValueOnce({deletion:{sourceRoleId:'r1',rewardRecoveryCredits:13700,state:'confirmed'}});
   await mount('/cards/r1/edit');await flush();await flush();
   expect(api.deleteRole).toHaveBeenCalledWith('r1','tok',13700);expect(api.fetchRoleDetail).not.toHaveBeenCalled();expect(confirmState.current).toBeNull();expect(router.currentRoute.value.path).toBe('/mine');
  });

  it.each(['積分不足，需要13700，可用300，尚差13400，可稍後刪除','服務暫時無法回應'])('刪卡失敗在操作旁聚焦並立即帶入視野，保留未儲存內容：%s',async message=>{
   api.fetchRoleDetail.mockResolvedValueOnce({roleName:'阿芙拉',roleDesc:'老闆娘'});
   await mount('/cards/r1/edit');
   await type($<HTMLInputElement>('#f-name'),'保留輸入驗證');
   const scroll=vi.spyOn(HTMLElement.prototype,'scrollIntoView');
   for(let attempt=0;attempt<2;attempt++){
    api.deleteRole.mockRejectedValueOnce(new Error(message));
    btnIn(root,'刪除這張卡').click();await flush();settleConfirm(true,'保留輸入驗證');await flush();await flush();
    const alert=root.querySelector<HTMLElement>('.panel--danger [role=alert]');
    expect(alert?.textContent).toContain(message);
    expect(document.activeElement).toBe(alert);
    expect(scroll.mock.instances.at(-1)).toBe(alert);
    expect(scroll).toHaveBeenLastCalledWith({block:'center',behavior:'instant'});
    expect(root.querySelectorAll('.panel--danger [role=alert]')).toHaveLength(1);
    expect([...root.querySelectorAll('[role=alert]')].filter(el=>el.textContent?.includes(message))).toHaveLength(1);
    expect($<HTMLInputElement>('#f-name').value).toBe('保留輸入驗證');
    expect(router.currentRoute.value.path).toBe('/cards/r1/edit');
    document.activeElement instanceof HTMLElement&&document.activeElement.blur();
   }
  });

  it("新卡（還沒建立）沒有刪除鍵", async () => {
    await mount("/create");
    byText("發布").click();
    await flush();
    expect([...root.querySelectorAll("button")].some((b) => b.textContent?.trim() === "刪除這張卡")).toBe(false);
  });
});

// 2026-09-11 一位作者：按儲存顯示失敗，上游卻多了一張只有名字的空卡；重試幾次就多幾張。
// 建卡與寫內容是兩步，第一步成功第二步失敗時，卡已經有編號——要記住它、講清楚，下次存回同一張。
describe("Provider 欄位上限的存檔邊界", () => {
  it.each([501, 550, 2000, 2001])("中文新卡額外指示 %i 字：2000 內送存，2001 擋下", async (n) => {
    await mount("/create");
    await type($("#f-name"), "合成邊界卡");
    await type($("#f-detail"), "合成角色設定");
    await type($("#f-jb"), "字".repeat(n));
    await type($("#f-contract"), "格".repeat(4000));
    await submit();
    if (n <= 2000) {
      expect(api.provisionRole).toHaveBeenCalledTimes(1);
      expect(api.patchRoleDocument).toHaveBeenCalledWith("r1", expect.objectContaining({ jailbreak: "字".repeat(n), roleOutputContract: "格".repeat(4000) }), "tok");
    } else {
      expect(api.provisionRole).not.toHaveBeenCalled();
      expect(api.patchRoleDocument).not.toHaveBeenCalled();
      expect(root.textContent).toContain(i18n.global.t("editor.fieldTooLong", { label: i18n.global.t("editor.jailbreak"), n, max: 2000 }));
    }
  });

  it("中文新卡回覆格式 4001 字時，在建立卡片前擋下", async () => {
    await mount("/create");
    await type($("#f-name"), "合成格式邊界卡");
    await type($("#f-detail"), "合成角色設定");
    await type($("#f-contract"), "格".repeat(4001));
    await submit();
    expect(api.provisionRole).not.toHaveBeenCalled();
    expect(api.patchRoleDocument).not.toHaveBeenCalled();
    expect(root.textContent).toContain(i18n.global.t("editor.fieldTooLong", { label: i18n.global.t("editor.contract"), n: 4001, max: 4000 }));
  });
});

describe("建卡成功、內容沒存進去", () => {
  it("講清楚卡已建立；重開頁面草稿帶著卡號回來，再存是同一張卡，不再建新的", async () => {
    api.patchRoleDocument.mockRejectedValueOnce(new Error("額外指示 812 字，超過上限 500 字。"));
    await mount("/create");
    await type($("#f-name"), "半路失敗的卡");
    await type($("#f-detail"), "人設");
    await submit();
    expect(api.provisionRole).toHaveBeenCalledTimes(1);
    const notice = root.textContent ?? "";
    expect(notice).toContain("已經建立");
    expect(notice).toContain("812");
    expect(localStorage.getItem("hearthroom.draft.create")).toContain("r1");

    // 關掉再開：草稿回來，而且知道它就是 r1
    app!.unmount();
    root.remove();
    await mount("/create");
    expect($<HTMLInputElement>("#f-name").value).toBe("半路失敗的卡");
    await submit();
    expect(api.provisionRole).toHaveBeenCalledTimes(1);
    expect(api.patchRoleDocument).toHaveBeenLastCalledWith("r1", expect.objectContaining({ roleName: "半路失敗的卡" }), "tok");
    expect(window.location.pathname).toBe("/cards/100021/edit");
    expect(localStorage.getItem("hearthroom.draft.create")).toBeNull();
  });

  // 瀏覽器在連線中斷時只給英文原文（Chrome「Failed to fetch」、Safari「Load failed」、Firefox「NetworkError…」），
  // 2026-12-20 作者在 MMD 三件套建卡時看到的就是這行；換成看得懂的話，並告訴他再按一次儲存是同一張卡。
  it.each(["Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource."])("連線中斷（%s）時說連線中斷，不露出瀏覽器原文", async (raw) => {
    api.patchRoleDocument.mockRejectedValueOnce(new TypeError(raw));
    await mount("/create");
    await type($("#f-name"), "連線中斷的卡");
    await type($("#f-detail"), "人設");
    await submit();
    const notice = root.textContent ?? "";
    expect(notice).toContain("卡片已經建立，但連線中斷");
    expect(notice).toContain("同一張卡");
    expect(notice).not.toContain(raw);
    expect(localStorage.getItem("hearthroom.draft.create")).toContain("r1");
  });

  it("既有卡存檔時連線中斷，也說連線中斷", async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "舊卡", roleDesc: "簡介", roleDetailDesc: "人設", roleWelcome: "你好", roleTag: ["角色扮演"] });
    api.patchRoleDocument.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await mount("/cards/r1/edit");
    await type($("#f-name"), "舊卡改名");
    await submit();
    const notice = root.textContent ?? "";
    expect(notice).toContain("連線中斷，這次的修改還沒存好");
    expect(notice).not.toContain("Failed to fetch");
  });

  it("程式錯誤的 TypeError 不當成連線中斷", async () => {
    api.patchRoleDocument.mockRejectedValueOnce(new TypeError("Cannot read properties of undefined (reading 'x')"));
    await mount("/create");
    await type($("#f-name"), "程式錯誤的卡");
    await type($("#f-detail"), "人設");
    await submit();
    expect(root.textContent ?? "").not.toContain("連線中斷");
  });
});




it('Arkolink submits once to HearthRoom with an explicit rating and no hosting destination chooser',async()=>{
 localStorage.setItem('hearthroom.provider','arkolink');
 platforms.profile={identities:[{provider:'arkolink',externalId:7},{provider:'arkolink',externalId:8}]};
 api.fetchRoleDetail.mockResolvedValueOnce({roleName:'Synthetic card',roleDesc:'Summary',roleDetailDesc:'Private instructions',roleWelcome:'Hello',roleTag:['角色扮演'],roleAvatar:'https://img.test/avatar.png'});
 await mount('/cards/r1/edit');
 byText('發布').click();await flush();
 const publicOption=root.querySelector<HTMLInputElement>('input[value=public]')!;publicOption.click();await flush();root.querySelector<HTMLButtonElement>('[data-visibility-apply]')!.click();await flush();
 expect(root.querySelector('.platform-dialog')).toBeNull();
 // 先填分級問卷（沒填過就從頭來），再確認送審
 expect(ratingState.current?.initial).toBeNull();
 expect(confirmState.current).toBeNull();
 ratingState.current!.resolve(GENERAL);await flush();await flush();
 expect(confirmState.current?.onConfirm).toBeTypeOf('function');
 expect(api.saveRatingDraft).toHaveBeenCalledWith('r1',GENERAL,'tok','arkolink');
 await confirmState.current!.onConfirm!({text:'',update:{updateKind:'minor',updateNote:''}});
 settleConfirm(true);await flush();await flush();
 expect(api.registerCard).toHaveBeenCalledWith('r1','tok',GENERAL,[],'arkolink','',undefined,expect.objectContaining({policyRevision:'1'}));
 expect(api.submitRoleForReview).not.toHaveBeenCalled();
 expect(platforms.saveCopies).not.toHaveBeenCalled();
 expect(router.currentRoute.value.path).toBe('/mine');
});

it('submits a private Arkolink draft to the same immutable community review',async()=>{
 api.fetchRoleDetail.mockResolvedValueOnce({roleBackground:"https://images.test/cover.png",roleName:'Legacy draft',roleDetailDesc:'Private instructions',roleWelcome:'Hello',roleTag:['角色扮演']});
 await mount('/cards/r1/edit');
 expect(root.textContent).not.toContain(i18n.global.t('workspace.editHint'));
 expect(root.querySelector<HTMLInputElement>('input[value=private]')?.checked).toBe(true);
 byText('發布').click();await flush();
 const publicOption=root.querySelector<HTMLInputElement>('input[value=public]')!;publicOption.click();await flush();root.querySelector<HTMLButtonElement>('[data-visibility-apply]')!.click();await flush();
 ratingState.current!.resolve(GENERAL);await flush();await flush();
 await confirmState.current!.onConfirm!({text:'',update:{updateKind:'minor',updateNote:''}});
 settleConfirm(true);await flush();await flush();
 expect(api.submitRoleForReview).not.toHaveBeenCalled();
 expect(api.registerCard).toHaveBeenCalledWith('r1','tok',GENERAL,[],'arkolink','',undefined,expect.objectContaining({policyRevision:'1'}));
 expect(router.currentRoute.value.path).toBe('/mine');
});

it('cancels a pending review while saving without changing access or submitting again',async()=>{
 localStorage.setItem('hearthroom.provider','arkolink');
 api.fetchRoleDetail.mockResolvedValueOnce({roleName:'A',roleDetailDesc:'Private instructions',roleWelcome:'Hello',roleVisibility:'public'});
 api.beginCardEdit.mockResolvedValueOnce({resubmit:true,ratingAnswers:ADULT});
 await mount('/cards/r1/edit');
 await type($<HTMLInputElement>('#f-name'),'B revised');await submit();
 expect(api.beginCardEdit).toHaveBeenCalledWith('r1','tok','arkolink');
 expect(api.beginCardEdit.mock.invocationCallOrder[0]).toBeLessThan(api.patchRoleDocument.mock.invocationCallOrder[0]);
 expect(api.unpublishRole).not.toHaveBeenCalled();
 expect(api.registerCard).not.toHaveBeenCalled();
 // 沿用上一版的問卷，不再問一次
 expect(ratingState.current).toBeNull();
});

// owner 2026-10-10：問卷上線前上架的一般卡沒有級別，下次送審一定要補
it('saving an unrated pending draft cancels review without starting a questionnaire',async()=>{
 localStorage.setItem('hearthroom.provider','arkolink');
 api.fetchRoleDetail.mockResolvedValueOnce({roleName:'A',roleDetailDesc:'Private instructions',roleWelcome:'Hello'});
 api.beginCardEdit.mockResolvedValueOnce({resubmit:true});
 await mount('/cards/r1/edit');await type($<HTMLInputElement>('#f-name'),'B revised');await submit();
 expect(ratingState.current).toBeNull();expect(api.patchRoleDocument).toHaveBeenCalled();
 expect(api.registerCard).not.toHaveBeenCalled();
 expect(root.textContent).toContain(i18n.global.t('visibility.review.cancelled'));
});

it('a failed draft save never submits partial content for review',async()=>{
 localStorage.setItem('hearthroom.provider','arkolink');
 api.fetchRoleDetail.mockResolvedValueOnce({roleName:'A'});
 api.beginCardEdit.mockResolvedValueOnce({resubmit:true,ratingAnswers:GENERAL});
 api.patchRoleDocument.mockRejectedValueOnce(new Error('fixture save failed'));
 await mount('/cards/r1/edit');await type($<HTMLInputElement>('#f-name'),'B');await submit();
 expect(api.beginCardEdit).toHaveBeenCalled();
 expect(api.registerCard).not.toHaveBeenCalled();
 expect(root.textContent).toContain('fixture save failed');
 expect($<HTMLInputElement>('#f-name').value).toBe('B');
});


// 分級下限（管理員更正分級，2026-11-24）：改卡通知帶回下限，編輯器的分級列與問卷都看得到
it('shows the rating floor from the edit notice beside the current rating and passes it to the questionnaire',async()=>{
 localStorage.setItem('hearthroom.provider','arkolink');
 api.fetchRoleDetail.mockResolvedValueOnce({roleName:'A',roleDetailDesc:'Private instructions',roleWelcome:'Hello'});
 api.beginCardEdit.mockResolvedValueOnce({resubmit:true,ratingAnswers:GENERAL,ratingFloor:'R'} as never);
 await mount('/cards/r1/edit');
 expect(root.querySelector('[data-rating-panel] [data-rating-floor]')).toBeNull();
 await type($<HTMLInputElement>('#f-name'),'B revised');await submit();
 const panel=root.querySelector('[data-rating-panel]')!;
 expect(panel.querySelector('[data-rating-floor]')?.textContent).toBe('分級下限：限制級');
 // 問卷是普遍級，送審會提到下限：分級列顯示的就是送審後的分級
 expect(panel.querySelector('[data-rating-mark] strong')?.textContent).toBe('限制級');
 [...panel.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.textContent?.includes(i18n.global.t('editor.rating.change')))!.click();await flush();
 expect(ratingState.current?.floor).toBe('R');
 ratingState.current!.resolve(null);await flush();
});

it('shows the rating floor as soon as the editor loads, from the rating draft',async()=>{
 localStorage.setItem('hearthroom.provider','arkolink');
 api.fetchRoleDetail.mockResolvedValueOnce({roleName:'A',roleDetailDesc:'Private instructions',roleWelcome:'Hello'});
 api.fetchRatingDraft.mockResolvedValueOnce({answers:GENERAL,ratingFloor:'PG15'});
 await mount('/cards/r1/edit');
 const panel=root.querySelector('[data-rating-panel]')!;
 expect(api.beginCardEdit).not.toHaveBeenCalled();
 expect(panel.querySelector('[data-rating-floor]')?.textContent).toBe('分級下限：輔15級');
 expect(panel.querySelector('[data-rating-mark] strong')?.textContent).toBe('輔15級');
});

it('shows no rating floor when the edit notice has none',async()=>{
 localStorage.setItem('hearthroom.provider','arkolink');
 api.fetchRoleDetail.mockResolvedValueOnce({roleName:'A',roleDetailDesc:'Private instructions',roleWelcome:'Hello'});
 api.beginCardEdit.mockResolvedValueOnce({resubmit:true,ratingAnswers:GENERAL});
 await mount('/cards/r1/edit');
 await type($<HTMLInputElement>('#f-name'),'B revised');await submit();
 const panel=root.querySelector('[data-rating-panel]')!;
 expect(panel.querySelector('[data-rating-floor]')).toBeNull();
 expect(panel.querySelector('[data-rating-mark] strong')?.textContent).toBe('普遍級');
});

it('saves Harbor external image URLs directly without creating media assets', async () => {
 localStorage.setItem('hearthroom.provider', 'arkolink');
 const url = 'https://objects.harbor.ai/cards/synthetic.png';
 api.fetchRoleDetail.mockResolvedValueOnce({roleName:'External image',roleAvatar:url});
 const fetchSpy = vi.spyOn(globalThis, 'fetch');
 try {
  await mount('/cards/r1/edit');
  await type($<HTMLInputElement>('#f-name'), 'Updated name');
  await submit();
  expect(api.patchRoleDocument).toHaveBeenCalled();
  expect(fetchSpy.mock.calls.some(([url])=>String(url).endsWith('/media/references'))).toBe(false);
  expect(root.querySelector(`img[src="${url}"]`)).not.toBeNull();
 } finally {fetchSpy.mockRestore();}
});

it('opens a numeric editor URL using the author source, never the published revision', async () => {
 await mount('/cards/100021/edit');
 expect(api.fetchEditorCardReference).toHaveBeenCalledWith('100021', 'tok', 'arkolink');
 expect(api.fetchRoleDetail).toHaveBeenCalledWith('r1','tok');
 expect(api.fetchRoleDetail).not.toHaveBeenCalledWith('frozen-r1','tok');
});

describe("世界模式（實驗中）只給原本就是世界卡的卡", () => {
  it("新卡看不到世界這一區，導覽也沒有", async () => {
    await mount("/create");
    expect(root.querySelector('[data-section="world"]')).toBeNull();
    expect(root.querySelector('[data-section="persona"]')).not.toBeNull();
    // 基本資料、角色設定、開局、世界書、顯示、進階、發布
    expect(root.querySelectorAll(".side__item")).toHaveLength(7);
  });

  it("一般舊卡打開來也看不到", async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "單角色" });
    await mount("/cards/r1/edit");
    expect(root.querySelector('[data-section="world"]')).toBeNull();
  });

  it("原本就是世界卡的照常顯示成員", async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({
      roleName: "櫻丘高中",
      world: { version: 1, maxSpeakers: 2, strictness: "balanced", characters: [{ id: "ren", name: "蓮", profile: "", description: "同班同學" }] },
    });
    await mount("/cards/r1/edit");
    expect(root.querySelector('[data-section="world"]')).not.toBeNull();
    expect(root.querySelectorAll(".world-char")).toHaveLength(1);
    // 世界卡可用獨立卡片樣式，但仍不顯示單卡變數。
    expect(root.querySelector('[data-section="advanced"]')).not.toBeNull();
    expect(root.querySelector('[data-card-css-panel]')).not.toBeNull();
    expect(root.querySelector('[data-state-panel]')).toBeNull();
    expect(root.querySelectorAll(".side__item")).toHaveLength(8);
  });
});

beforeEach(()=>{rollout.enabled=true;visibilityMocks.read.mockReset();visibilityMocks.read.mockResolvedValue({workVisibility:visibilityPolicy()});visibilityMocks.change.mockReset();visibilityMocks.operation.mockReset();});

it('scrolls from publication guidance to the missing character setting section',async()=>{
 api.fetchRoleDetail.mockResolvedValueOnce({roleBackground:"https://images.test/cover.png",roleName:'Synthetic name',roleWelcome:'Synthetic greeting',roleTag:['角色扮演']});
 await mount('/cards/r1/edit');await nextTick();
 const section=root.querySelector<HTMLElement>('[data-section="persona"]')!;
 const scroll=vi.spyOn(section,'scrollIntoView');
 const missing=root.querySelector<HTMLButtonElement>('.visibility-missing')!;
 expect(missing).not.toBeNull();missing.click();await nextTick();
 expect(scroll).toHaveBeenCalledWith({block:'start',behavior:'smooth'});
 expect(api.patchRoleDocument).not.toHaveBeenCalled();
});

it('retains the pending cancellation warning and save action with rollout disabled',async()=>{
 rollout.enabled=false;api.fetchDraftState.mockResolvedValue({status:'pending',draftChanged:false});
 await mount('/cards/r1/edit');await nextTick();
 expect(root.textContent).toContain(i18n.global.t('visibility.state.pendingEditor'));
 expect(root.querySelector('.author-visibility')).toBeNull();
 expect(root.querySelector('button[type="submit"]')).not.toBeNull();expect(visibilityMocks.read).not.toHaveBeenCalled();
});

describe('new card visibility',()=>{
 it('shows the link default before saving and honors a private choice',async()=>{
  await mount('/create');
  const choice=$<HTMLSelectElement>('#new-card-visibility');
  expect(choice).not.toBeNull();
  expect(choice.value).toBe('unlisted');
  expect(root.textContent).toContain(i18n.global.t('visibility.description.unlisted'));
  choice.value='private';choice.dispatchEvent(new Event('change'));await flush();
  await type($<HTMLInputElement>('#f-name'),'Private fixture');await submit();
  expect(api.completeRoleProvision).toHaveBeenCalledWith('r1',expect.objectContaining({visibility:'private'}),'tok');
 });
 it('does not offer a create default while editing an existing card',async()=>{
  await mount('/cards/existing/edit');
  expect(root.querySelector('#new-card-visibility')).toBeNull();
  expect(api.provisionRole).not.toHaveBeenCalled();
 });
});

it('restores a new draft private choice without applying it to existing cards',async()=>{
 localStorage.setItem('hearthroom.draft.create',JSON.stringify({draft:{roleName:'Restored private',language:'en'},visibility:'private',tagsText:'',worldbook:null,savedAt:Date.now()}));
 await mount('/create');
 expect($<HTMLSelectElement>('#new-card-visibility')?.value).toBe('private');
 await submit();
 expect(api.completeRoleProvision).toHaveBeenCalledWith('r1',expect.objectContaining({visibility:'private'}),'tok');
});

it('keeps a length refusal on the editor after the author returns from the submission dialog',async()=>{
 api.fetchRoleDetail.mockResolvedValueOnce({roleBackground:"https://images.test/cover.png",roleName:'Short draft',roleDetailDesc:'Private instructions',roleWelcome:'Hello',roleTag:['角色扮演']});
 await mount('/cards/r1/edit');byText('發布').click();await flush();
 root.querySelector<HTMLInputElement>('input[value=public]')!.click();await flush();root.querySelector<HTMLButtonElement>('[data-visibility-apply]')!.click();await flush();
 ratingState.current!.resolve(GENERAL);await flush();await flush();
 const {ApiError}=await import('../src/lib/api');
 const message='合計 3,000 字，還差 1 字，至少 3,001 字。';
 api.registerCard.mockRejectedValueOnce(new ApiError(400,message,'review_length_insufficient'));
 await expect(confirmState.current!.onConfirm!({text:'',update:{updateKind:'minor',updateNote:''}})).rejects.toThrow(message);
 settleConfirm(false);await flush();await flush();
 expect([...root.querySelectorAll('[role=alert]')].map(node=>node.textContent).join(' ')).toContain(message);
 expect(router.currentRoute.value.path).toBe('/cards/r1/edit');
});

describe('匯入正則在寫入前驗證', () => {

  it("酒館整卡預覽以來源序號點名空匹配與只有換行字元的規則", async () => {
    const card = { spec: "chara_card_v3", data: { name: "Synthetic Tavern rules", description: "Synthetic", first_mes: "Hello", extensions: {
      regex_scripts: [
        { scriptName: "Prompt only", findRegex: "model", promptOnly: true },
        { scriptName: "Empty match", findRegex: "", replaceString: "empty" },
        { scriptName: "NEL match", findRegex: "\u0085", replaceString: "space" },
        { scriptName: "Good match", findRegex: "marker", replaceString: "<b>ok</b>" },
      ],
    } } };
    await mount("/create");
    await pickFile($(".import input[type=file]"), new File([JSON.stringify(card)], "synthetic-tavern.json"));
    const preview = $(".review .notice--error")?.textContent ?? "";
    expect(preview).toMatch(/第 2 條.*Empty match/);
    expect(preview).toMatch(/第 3 條.*NEL match/);
    byText("套用到表單").click();
    await flush();
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenCalledWith("r1", expect.objectContaining({
      rules: [expect.objectContaining({ name: "Good match" })],
    }), "tok");
  });
  const oversized = { beginning: 'synthetic-image-marker', regex_scripts: [{ id: 'synthetic-rule', scriptName: 'Synthetic oversized rule', findRegex: 'synthetic-image-marker', replaceString: 'x'.repeat(512 * 1024 + 1) }] };
  it('匯入預覽指出超限規則，仍可套用修正', async () => {
    await mount('/create');
    localStorage.setItem('hr.import.kind', 'mmd');
    const radio = root.querySelectorAll<HTMLButtonElement>('.import__kind button')[1];
    radio.click(); await flush();
    await pickFile($('.import input[type=file]'), new File([JSON.stringify(oversized)], 'synthetic.json'));
    const notice = root.querySelector('.review [role=alert]');
    expect(notice?.textContent).toContain('Synthetic oversized rule');
    expect(notice?.textContent).toContain('512');
    const apply = byText('套用到表單');
    expect(apply.disabled).toBe(false);
    apply.click(); await flush();
    expect($<HTMLTextAreaElement>('#f-welcome').value).toBe('synthetic-image-marker');
  });
  it.each(['/create', '/cards/r1/edit'])('%s 超限正則不得先存開場或建立空卡', async (path) => {
    if (path !== '/create') api.fetchRoleDetail.mockResolvedValueOnce({ roleName: 'Synthetic card', roleWelcome: '' });
    await mount(path);
    if (path === '/create') await type($('#f-name'), 'Synthetic card');
    await pickFile($('.rxbar input[type=file]'), new File([JSON.stringify(oversized)], 'synthetic.json'));
    await submit();
    expect(api.provisionRole).not.toHaveBeenCalled();
    expect(api.beginCardEdit).not.toHaveBeenCalled();
    expect(api.patchRoleDocument).not.toHaveBeenCalled();
    expect(api.patchRoleWelcome).not.toHaveBeenCalled();
    expect(api.createWorldbook).not.toHaveBeenCalled();
    expect(api.saveAuthorAsset).not.toHaveBeenCalled();
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Synthetic oversized rule');
    expect($<HTMLTextAreaElement>('#f-welcome').value).toBe('synthetic-image-marker');
    await pickFile($('.rxbar input[type=file]'), new File([JSON.stringify({ ...oversized, regex_scripts: [{ ...oversized.regex_scripts[0], replaceString: 'x'.repeat(512 * 1024) }] })], 'corrected.json'));
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenCalledTimes(1);
    expect(api.saveAuthorAsset).toHaveBeenCalledWith('r1', expect.objectContaining({ rules: [expect.objectContaining({ replace: 'x'.repeat(512 * 1024) })] }), 'tok');
    expect(api.provisionRole).toHaveBeenCalledTimes(path === '/create' ? 1 : 0);
  });
});

describe('正則預檢與保存快照', () => {
 it('未修改的伺服器合法規則不阻擋只改卡名', async () => {
  api.fetchRoleDetail.mockResolvedValueOnce({ roleName: 'Before', roleWelcome: 'Opening' });
  api.fetchAuthorAsset.mockResolvedValueOnce({ rules: [{ id: 'existing', name: 'n'.repeat(41), find: 'x', replace: 'y', enabled: true }], mountTrigger: '', mountLayer: 'over', pageMode: 'sandbox', status: 'passed', version: 4 } as any);
  await mount('/cards/r1/edit'); await type($('#f-name'), 'After'); await submit();
  expect(api.patchRoleDocument).toHaveBeenCalledWith('r1', expect.objectContaining({roleName: 'After'}), 'tok');
  expect(api.saveAuthorAsset).not.toHaveBeenCalled();
 });
 it('保存期間重新匯入不會取代已驗證的規則快照，新修改仍待保存', async () => {
  let complete!: (value: {roleId: string}) => void;
  api.provisionRole.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  await mount('/create'); await type($('#f-name'), 'Snapshot fixture');
  const file = (replace: string) => new File([JSON.stringify({ beginning: 'snapshot-opening', regex_scripts: [{ id: 'snapshot', scriptName: 'Snapshot', findRegex: 'snapshot-opening', replaceString: replace }] })], 'snapshot.json');
  await pickFile($('.rxbar input[type=file]'), file('verified-before-save'));
  $('form').dispatchEvent(new Event('submit', { cancelable: true })); await flush();
  await pickFile($('.rxbar input[type=file]'), file('x'.repeat(512 * 1024 + 1)));
  complete({roleId: 'r1'}); await flush(); await flush();
  expect((api.saveAuthorAsset.mock.calls[0][1] as any).rules[0].replace).toBe('verified-before-save');
  await submit();
  expect(api.saveAuthorAsset).toHaveBeenCalledTimes(1);
  expect(root.querySelector('[role=alert]')?.textContent).toContain('512');
 });
});


describe('large replacement advisory', () => {
 it.each([136325, 262144, 262145, 300 * 1024, 524288])('import and save %i bytes without blocking', async bytes => {
  await mount('/create'); await type($('#f-name'), 'Large rule fixture');
  root.querySelectorAll<HTMLButtonElement>('.import__kind button')[1].click(); await flush();
  const replace = '界'.repeat(Math.floor(bytes / 3)) + 'x'.repeat(bytes % 3);
  const file = new File([JSON.stringify({ beginning: 'marker', regex_scripts: [{ scriptName: 'Large rule fixture', findRegex: 'marker', replaceString: replace }] })], 'large.json');
  await pickFile($('.import input[type=file]'), file);
  expect(root.querySelector('.review .regex-warning') !== null).toBe(bytes > 262144);
  if (bytes > 262144) expect(root.querySelector('.review .regex-warning')?.textContent).toContain('Large rule fixture');
  byText('套用到表單').click(); await flush();
  expect(root.querySelector('.editor .regex-warning') !== null).toBe(bytes > 262144);
  await submit();
  expect(api.saveAuthorAsset).toHaveBeenCalledWith('r1', expect.objectContaining({ rules: [
   expect.objectContaining({ name: 'Large rule fixture', find: 'marker', replace, enabled: true }),
   expect.objectContaining({ id: 'hearthroom-mmd-dock-off', enabled: true, replace: expect.stringContaining('--lt-dock: none !important') }),
  ] }), 'tok');
 });
});

describe("匯入 AI 風月卡 → 建立", () => {

  it("超限網頁切換開場白保存時，只寫已預檢的開局快照", async () => {
    let complete!: (value: {roleId: string}) => void;
    api.provisionRole.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    const fixture = (await import("./fixtures/fengyue-cases.json")).default.cases.find(c => c.name.endsWith("(export-opening-1.json)"))!;
    const intro = `<main>${"字".repeat(175_000)}</main>`;
    await mount("/create");
    await pickFile($(".import input[type=file]"), new File([JSON.stringify({ ...fixture.input, intro })], "oversized-opening.json"));
    byText("套用到表單").click();
    await flush();
    $<HTMLButtonElement>('[data-opening-mode="greeting"]').click();
    await flush();
    await type($("#f-welcome"), "合成開場白");
    const pending = submit();
    await flush();
    expect(api.provisionRole).toHaveBeenCalledTimes(1);
    $<HTMLButtonElement>('[data-opening-mode="page"]').click();
    await flush();
    complete({roleId: "r1"});
    await pending;
    await flush();
    expect(api.saveAuthorAsset).toHaveBeenCalledWith("r1", expect.objectContaining({openingPage: "", openingMode: "greeting"}), "tok");
    expect($<HTMLTextAreaElement>("#f-opening-page").value).toBe(intro);
  });

  it("風月 JSON 沒有規則但開場網頁超限時，保留原文並在建卡前引導修正", async ({ onTestFinished }) => {
    setOpeningPageLimitsForTest({ max: 512 * 1024 });
    onTestFinished(() => setOpeningPageLimitsForTest({ max: null }));
    const fixture = (await import("./fixtures/fengyue-cases.json")).default.cases.find(c => c.name.endsWith("(export-opening-1.json)"))!;
    const intro = `<main>${"字".repeat(175_000)}</main>`;
    await mount("/create");
    const raw = { ...fixture.input, intro, regex_replaces: [] };
    await pickFile($(".import input[type=file]"), new File([JSON.stringify(raw)], "synthetic-fengyue.json"));
    const preview = $(".review");
    expect(preview.querySelector(".notice--error")?.textContent).toMatch(/開場網頁.*512/);
    expect(preview.querySelector(".regex-issues")).toBeNull();
    byText("套用到表單").click();
    await flush();

    const page = $<HTMLTextAreaElement>("#f-opening-page");
    expect(page.value).toBe(intro);
    expect(page.getAttribute("aria-invalid")).toBe("true");
    await submit();
    expect(api.provisionRole).not.toHaveBeenCalled();
    expect(api.patchRoleDocument).not.toHaveBeenCalled();
    expect(api.saveAuthorAsset).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(page);

    const fixed = "<div>TEST-INTRO-HTML</div>";
    await type(page, fixed);
    expect(page.getAttribute("aria-invalid")).toBeNull();
    await submit();
    expect(api.completeRoleProvision).toHaveBeenCalledTimes(1);
    expect(api.patchRoleWelcome).toHaveBeenCalledWith("r1", expect.objectContaining({ prologue: ["TEST-OPEN-A", "TEST-OPEN-B"] }), "tok");
    expect(api.saveAuthorAsset).toHaveBeenCalledWith("r1", expect.objectContaining({ openingPage: fixed, rules: [] }), "tok");
  });

  it("只超限的卡片樣式在匯入預覽有自己的提示", async () => {
    const fixture = (await import("./fixtures/fengyue-cases.json")).default.cases.find(c => c.name.endsWith("(export-opening-1.json)"))!;
    await mount("/create");
    const raw = { ...fixture.input, built_in_css: `/*${"字".repeat(175_000)}*/`, regex_replaces: [] };
    await pickFile($(".import input[type=file]"), new File([JSON.stringify(raw)], "synthetic-css.json"));
    const alert = $(".review .notice--error");
    expect(alert.textContent).toContain("卡片樣式");
    expect(alert.textContent).toContain("進階");
    expect(alert.querySelector(".regex-issues")).toBeNull();
  });

  it("開場網頁被伺服器拒絕時，明示基本資料已存好並聚焦原欄位", async () => {
    await mount("/create");
    await type($("#f-name"), "合成卡");
    $<HTMLButtonElement>('[data-opening-mode="page"]').click();
    await flush();
    await type($("#f-opening-page"), "<div>開場</div>");
    api.saveAuthorAsset.mockRejectedValueOnce(new ApiError(400, "開場網頁過大", "validate_reject", undefined, "openingPage"));
    await submit();
    expect(api.patchRoleDocument).toHaveBeenCalledTimes(1);
    expect(api.completeRoleProvision).not.toHaveBeenCalled();
    expect(root.querySelector(".notice--error")?.textContent).toContain("基本資料已");
    expect(document.activeElement?.id).toBe("f-opening-page");
    await submit();
    expect(api.provisionRole).toHaveBeenCalledTimes(1);
    expect(api.completeRoleProvision).toHaveBeenCalledTimes(1);
  });

  it("風月整卡匯入略過無法保存的命名規則，保留正常規則和開場網頁", async () => {
    const fixture = (await import("./fixtures/fengyue-cases.json")).default.cases.find(c => c.name.endsWith("(export-opening-1.json)"))!;
    const rule = { match_regex: "MARKER", replace_text: "<strong>ok</strong>", scope: 2, is_enable: true };
    const regex_replaces = [
      { ...rule, title: "有效規則" },
      { ...rule, title: "需修正的規則", replace_text: "a".repeat(512 * 1024 + 1) },
      { ...rule, title: "比對留空的規則", match_regex: "" },
    ];
    await mount("/create");
    await pickFile($(".import input[type=file]"), new File([JSON.stringify({ ...fixture.input, regex_replaces })], "synthetic-rules.json"));
    expect($(".review").textContent).toContain("需修正的規則");
    expect($(".review").textContent).toContain("比對留空的規則");
    byText("套用到表單").click();
    await flush();
    await submit();
    expect(api.completeRoleProvision).toHaveBeenCalledTimes(1);
    expect(api.saveAuthorAsset).toHaveBeenCalledWith("r1", expect.objectContaining({
      rules: [expect.objectContaining({ name: "有效規則", replace: "<strong>ok</strong>" })],
      openingPage: "<div>TEST-INTRO-HTML</div>",
    }), "tok");
  });
  it("匯入的世界書還在建立時就按建立：規則與綁定照樣寫上去", async () => {
    const fixture = (await import("./fixtures/fengyue-cases.json")).default.cases[0];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    api.createWorldbook.mockImplementationOnce(async () => { await gate; return "wb1"; });
    await mount("/create");
    await pickFile($("input[type=file]"), new File([JSON.stringify(fixture.input)], "export.json", { type: "application/json" }));
    byText("套用到表單").click();
    await flush();
    const saving = submit();
    await flush();
    release();
    await saving;
    await flush();
    expect(api.saveAuthorAsset).toHaveBeenCalledTimes(1);
    const docs = api.patchWorldbookDocument.mock.calls as unknown as [string, { binding?: unknown }][];
    expect(docs.some(([, doc]) => JSON.stringify(doc.binding ?? null).includes("r1"))).toBe(true);
  });

  it("規則、內置 CSS 與世界書都跟著第一次儲存寫上去，世界書綁到這張卡", async () => {
    const fixture = (await import("./fixtures/fengyue-cases.json")).default.cases[0];
    await mount("/create");
    await pickFile($("input[type=file]"), new File([JSON.stringify(fixture.input)], "export.json", { type: "application/json" }));
    byText("套用到表單").click();
    await flush();
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenCalledTimes(1);
    const [, asset] = api.saveAuthorAsset.mock.calls[0] as unknown as [string, { rules: { find: string }[] }];
    expect(asset.rules.length).toBe(1);
    expect(asset).toMatchObject({ cardCss: expect.any(String), cardCssDialect: 'fengyue-v2' });
    const docs = api.patchWorldbookDocument.mock.calls as unknown as [string, { binding?: unknown; entries: unknown[] }][];
    expect(docs.some(([, doc]) => JSON.stringify(doc.binding ?? null).includes("r1"))).toBe(true);
  });

  it("詳細介紹成為首屏網頁、開場選項帶進來、開場白留空也能存；作者資產先存、再存開場", async () => {
    const fixture = (await import("./fixtures/fengyue-cases.json")).default.cases.find((c: { name: string }) => c.name.startsWith("real export, opening-choice mode"))!;
    await mount("/create");
    await pickFile($("input[type=file]"), new File([JSON.stringify(fixture.input)], "export.json", { type: "application/json" }));
    expect(root.textContent).toContain(i18n.global.t("import.landed.openingPage", { n: [..."<div>TEST-INTRO-HTML</div>"].length }));
    byText("套用到表單").click();
    await flush();
    // 風月卡歸開場網頁：只顯示網頁內容與第一句選項，沒有開場白欄位
    expect($('[data-opening-mode="page"]').getAttribute("aria-checked")).toBe("true");
    expect($<HTMLTextAreaElement>("#f-opening-page").value).toBe("<div>TEST-INTRO-HTML</div>");
    expect(root.querySelector("#f-welcome")).toBeNull();
    // 開場網頁有第一句選項就不缺（只剩基本資訊缺預設分類）
    expect(byText(i18n.global.t("editor.section.opening")).closest(".side__item")?.querySelector(".side__dot")).toBeNull();
    expect(root.querySelectorAll(".side__dot")).toHaveLength(1);
    const order: string[] = [];
    api.saveAuthorAsset.mockImplementationOnce(async () => { order.push("asset"); return { rules: [], mountTrigger: "", mountLayer: "over", pageMode: "sandbox", cardFormat: "fengyue", openingPage: "<div>TEST-INTRO-HTML</div>", status: "passed", version: 1 }; });
    api.patchRoleWelcome.mockImplementationOnce(async () => { order.push("welcome"); return {}; });
    await submit();
    const [, asset] = api.saveAuthorAsset.mock.calls[0] as unknown as [string, { cardFormat: string; openingPage: string; pageMode: string; openingMode: string }];
    expect(asset).toMatchObject({ cardFormat: "fengyue", openingPage: "<div>TEST-INTRO-HTML</div>", pageMode: "sandbox", openingMode: "page" });
    expect(api.patchRoleWelcome).toHaveBeenCalledWith("r1", { roleWelcome: "", alternates: [], prologue: ["TEST-OPEN-A", "TEST-OPEN-B"] }, "tok");
    expect(order).toEqual(["asset", "welcome"]);
  });
});

describe("MMD 三件套批次選檔", () => {
  function unreadableFile() {
    const unreadable = new File(["{}"], "unreadable.json");
    vi.spyOn(unreadable, "slice").mockReturnValue({
      arrayBuffer: () => Promise.reject(new DOMException("File is unavailable", "NotReadableError")),
    } as Blob);
    return unreadable;
  }

  it.each([false, true])("有無已填名稱（%s）皆可套用兩個 JSON，保留手填欄位", async (hasName) => {
    await mount("/create");
    if (hasName) {
      await submit();
      expect(root.querySelector("form [role=alert]")?.textContent).toContain(i18n.global.t("editor.needName"));
      await type($("#f-name"), "手填名稱");
    }
    await type($("#f-nickname"), "手填自稱");
    await type($("#f-detail"), "手填角色設定");
    await type($("#f-welcome"), "手填開場白");
    byText(i18n.global.t("import.kind.mmd")).click();
    await flush();

    const rules = new File([JSON.stringify({
      regex_scripts: [{ scriptName: "Synthetic rule", findRegex: "a", replaceString: "b" }],
    })], "rules.json");
    const book = new File([JSON.stringify({
      entries: { "0": { key: '["test"]', content: "Synthetic entry" } },
    })], "book.json");
    await pickFile($(".import input[type=file]"), ...(hasName ? [book, rules] : [rules, book]));

    const rows = [...root.querySelectorAll(".import .parts__row")];
    expect(rows[0].textContent).toContain("rules.json");
    expect(rows[1].textContent).toContain("book.json");
    expect(rows[2].textContent).toContain(i18n.global.t("import.mmd.pending"));
    expect(root.querySelector(".import .review")).not.toBeNull();
    byText("套用到表單").click();
    await flush();

    expect({
      name: $<HTMLInputElement>("#f-name").value,
      nickname: $<HTMLInputElement>("#f-nickname").value,
      definition: $<HTMLTextAreaElement>("#f-detail").value,
      welcome: $<HTMLTextAreaElement>("#f-welcome").value,
    }).toEqual({
      name: hasName ? "手填名稱" : "",
      nickname: "手填自稱",
      definition: "手填角色設定",
      welcome: "手填開場白",
    });
    if (!hasName) {
      await submit();
      expect(root.querySelector("form [role=alert]")?.textContent).toContain(i18n.global.t("editor.needName"));
    } else {
      expect(root.querySelector("form [role=alert]")).toBeNull();
    }
  });

  it("can finish saving an imported card without storing duplicate copies of its saved display rules", async () => {
    const capacity = 5 * 1024 * 1024;
    const storage = localStorage;
    const setItem = (key: string, value: string) => {
      const occupied = Object.keys(storage)
        .filter((storedKey) => storedKey !== key)
        .reduce((size, storedKey) => size + storedKey.length + (storage.getItem(storedKey)?.length ?? 0), 0);
      if (occupied + key.length + value.length > capacity) throw new DOMException("Storage is full", "QuotaExceededError");
      storage.setItem(key, value);
    };
    vi.stubGlobal("localStorage", new Proxy(storage, {
      get: (target, property) => property === "setItem" ? setItem : Reflect.get(target, property),
    }));
    try {
      await mount("/create");
      byText(i18n.global.t("import.kind.mmd")).click();
      await flush();

      const rules = Array.from({ length: 4 }, (_, i) => ({
        scriptName: `Synthetic rule ${i}`,
        findRegex: `synthetic-${i}`,
        replaceString: "x".repeat(400_000),
      }));
      await pickFile($(".import input[type=file]"),
        new File([JSON.stringify({ regex_scripts: rules })], "rules.json"),
        new File([JSON.stringify({ name: "Synthetic world", entries: { "0": { key: '["test"]', content: "Synthetic entry" } } })], "book.json"),
        new File(["Synthetic character"], "Synthetic.txt"));
      byText("套用到表單").click();
      await flush();
      await submit();

      expect(api.provisionRole).toHaveBeenCalledTimes(1);
      expect(api.saveAuthorAsset).toHaveBeenCalledTimes(1);
      expect(api.patchWorldbookDocument).toHaveBeenCalledTimes(1);
      expect(api.completeRoleProvision).toHaveBeenCalledTimes(1);
      expect(api.registerCardIdentity).toHaveBeenCalledTimes(1);
      expect(root.querySelector(".body__scroll > [role=alert]")).toBeNull();
      expect(localStorage.getItem("hearthroom.draft.create")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([false, true])("套用明確的名稱與開場，TXT 只有在選取時才替換人設（%s）", async (hasDefinition) => {
    await mount("/create");
    await type($("#f-name"), "手填名稱");
    await type($("#f-detail"), "手填角色設定");
    await type($("#f-welcome"), "手填開場白");
    byText(i18n.global.t("import.kind.mmd")).click();
    await flush();
    const files = [new File([JSON.stringify({
      roleName: "匯入名稱",
      beginning: "匯入開場白",
      regex_scripts: [{ scriptName: "Synthetic rule", findRegex: "a", replaceString: "b" }],
    })], "rules.json")];
    if (hasDefinition) files.push(new File(["匯入角色設定"], "角色名.txt"));
    await pickFile($(".import input[type=file]"), ...files);
    byText("套用到表單").click();
    await flush();

    expect($<HTMLInputElement>("#f-name").value).toBe("匯入名稱");
    expect($<HTMLTextAreaElement>("#f-welcome").value).toBe("匯入開場白");
    expect($<HTMLTextAreaElement>("#f-detail").value).toBe(hasDefinition ? "匯入角色設定" : "手填角色設定");
  });

  it("MMD 正則沒有開場網頁或樣式時保留編輯器現有的網頁、開局呈現和自訂樣式", async () => {
    await mount("/create");
    $('[data-opening-mode="page"]').click();
    await flush();
    await type($("#f-opening-page"), "<p>手填開場網頁</p>");
    $<HTMLButtonElement>("[data-card-css-toggle]").click();
    await flush();
    await type($(".card-style__custom textarea"), ".keep-me { color: green; }");
    byText(i18n.global.t("import.kind.mmd")).click();
    await flush();
    await pickFile($(".import input[type=file]"), new File([JSON.stringify({
      regex_scripts: [{ scriptName: "Synthetic rule", findRegex: "a", replaceString: "b" }],
    })], "rules.json"));
    byText("套用到表單").click();
    await flush();
    expect($('[data-opening-mode="page"]').getAttribute("aria-checked")).toBe("true");
    expect($<HTMLTextAreaElement>("#f-opening-page").value).toBe("<p>手填開場網頁</p>");
    expect($<HTMLTextAreaElement>(".card-style__custom textarea").value).toBe(".keep-me { color: green; }");
  });

  it.each([
    { label: "只有 CSS", source: { cardCss: ".imported { color: red; }" }, layer: "under", rule: "既有規則" },
    { label: "有規則但未提供層級", source: { regex_scripts: [{ scriptName: "匯入規則", findRegex: "x", replaceString: "y" }] }, layer: "under", rule: "匯入規則" },
    { label: "來源明訂上層", source: { pageDepth: 2, regex_scripts: [{ scriptName: "匯入規則", findRegex: "x", replaceString: "y" }] }, layer: "over", rule: "匯入規則" },
  ])("MMD 套用正則資產只更新來源提供的項目（$label）", async ({ source, layer, rule }) => {
    await mount("/create");
    await type($("#f-name"), "手填名稱");
    await type($("#f-detail"), "手填設定");
    await type($("#f-welcome"), "手填開場白");
    await pickFile($(".rxbar input[type=file]"), new File([JSON.stringify({
      pageDepth: 1,
      statusbar: "既有功能欄",
      regex_scripts: [{ scriptName: "既有規則", findRegex: "a", replaceString: "b" }],
    })], "existing.json"));
    byText(i18n.global.t("import.kind.mmd")).click();
    await flush();
    await pickFile($(".import input[type=file]"), new File([JSON.stringify(source)], "mmd.json"));
    byText("套用到表單").click();
    await flush();
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenCalledWith("r1", expect.objectContaining({
      mountTrigger: "既有功能欄",
      mountLayer: layer,
      rules: expect.arrayContaining([expect.objectContaining({ name: rule })]),
      ...("cardCss" in source ? { cardCss: source.cardCss } : {}),
    }), "tok");
  });

  it("有檔案無法讀取時指出檔名，並繼續讀取同批的正則和世界書", async () => {
    await mount("/create");
    byText(i18n.global.t("import.kind.mmd")).click();
    await flush();
    const unreadable = unreadableFile();
    const rules = new File([JSON.stringify([{ name: "Synthetic rule", regex: "a", content: "b" }])], "rules.json");
    const book = new File([JSON.stringify({
      entries: { "0": { key: '["test"]', content: "Synthetic entry" } },
    })], "book.json");
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    await pickFile($(".import input[type=file]"), unreadable, book, rules);

    expect(root.querySelector(".import [role=alert]")?.textContent).toBe(i18n.global.t("import.mmd.error.readFailed", { name: unreadable.name }));
    const rows = [...root.querySelectorAll(".import .parts__row--on")].map(row => row.textContent);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("rules.json");
    expect(rows[1]).toContain("book.json");
    expect(root.querySelector(".import .review")).not.toBeNull();
    expect(scroll.mock.contexts.at(-1)).toBe(root.querySelector(".import__error"));
  });

  it("同批轉往日里整卡預覽時保留先前的讀檔錯誤", async () => {
    const cases = (await import("./fixtures/rili-cases.json")).default.cases;
    await mount("/create");
    byText(i18n.global.t("import.kind.mmd")).click();
    await flush();
    const unreadable = unreadableFile();
    const rili = new File([JSON.stringify(cases[0].input)], "rili.json");
    await pickFile($(".import input[type=file]"), unreadable, rili);

    expect($(".import .seg__item--on").textContent?.trim()).toBe(i18n.global.t("import.kind.json"));
    expect($(".import .review").textContent).toContain(i18n.global.t("import.kind.rili"));
    expect(root.querySelector(".import__error")?.textContent).toBe(i18n.global.t("import.mmd.error.readFailed", { name: unreadable.name }));
  });
});

describe("匯入日里卡 → 建立", () => {
  it("再次匯入無正則／無首屏／無樣式的日里卡時，清空上一份殘留資產並保持沙箱與開場網頁模式", async () => {
    const cases = (await import("./fixtures/rili-cases.json")).default.cases;
    await mount("/create");
    // 先匯入帶首屏、樣式與正則的整卡
    await pickFile($("input[type=file]"), new File([JSON.stringify(cases[0].input)], "full.json", { type: "application/json" }));
    byText("套用到表單").click();
    await flush();
    expect($<HTMLTextAreaElement>("#f-opening-page").value).toContain("TEST-INTRO-TITLE");

    // 再匯入無正則／無首屏／無樣式的日里匯出檔（Case 4）
    await pickFile($("input[type=file]"), new File([JSON.stringify(cases[4].input)], "minimal.json", { type: "application/json" }));
    byText("套用到表單").click();
    await flush();

    expect($('[data-opening-mode="page"]').getAttribute("aria-checked")).toBe("true");
    expect($<HTMLTextAreaElement>("#f-opening-page").value).toBe("");
    await type($("#f-opening-page"), "<div>補上首屏</div>");
    await submit();

    expect(api.saveAuthorAsset).toHaveBeenCalledTimes(1);
    const [, asset] = api.saveAuthorAsset.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(asset).toMatchObject({
      rules: [],
      cardFormat: "fengyue",
      pageMode: "sandbox",
      openingMode: "page",
      openingPage: "<div>補上首屏</div>",
    });
    expect(asset.cardCss).toBeUndefined();
    expect(asset.cardCssDialect).toBeUndefined();
  });

  it("已填角色名稱與設定時拖入獨立 lorebook.json：只填進三件套世界書槽、不出整卡預覽、不覆蓋已填欄位", async () => {
    const cases = (await import("./fixtures/rili-cases.json")).default.cases;
    await mount("/create");
    await type($("#f-name"), "保留我的名字");
    await type($("#f-detail"), "保留我的設定");
    await type($("#f-welcome"), "保留我的開場");

    root.querySelectorAll<HTMLButtonElement>(".import__kind button")[2].click();
    await flush();
    await pickFile(
      $(".import input[type=file]"),
      new File([JSON.stringify(cases[1].input)], "lorebook.json", { type: "application/json" }),
    );

    expect($(".import .seg__item--on").textContent?.trim()).toBe(i18n.global.t("import.kind.mmd"));
    const onRows = root.querySelectorAll(".import .parts__row--on");
    expect(onRows).toHaveLength(1);
    expect(onRows[0].textContent).toContain("lorebook.json");
    expect(root.querySelector(".import .review")).toBeNull();
    expect($<HTMLInputElement>("#f-name").value).toBe("保留我的名字");
    expect($<HTMLTextAreaElement>("#f-detail").value).toBe("保留我的設定");
    expect($<HTMLTextAreaElement>("#f-welcome").value).toBe("保留我的開場");
  });

  it.each(["tavern", "mmd"] as const)("%s 無正則匯入時保留編輯器既有的顯示規則與自訂樣式", async (mode) => {
    await mount("/create");
    await pickFile(
      $(".rxbar input[type=file]"),
      new File(
        [JSON.stringify([{ scriptName: "既有顯示規則", findRegex: "foo", replaceString: "<b>bar</b>" }])],
        "existing-rules.json",
        { type: "application/json" },
      ),
    );
    $<HTMLButtonElement>("[data-card-css-toggle]").click();
    await flush();
    await type($(".card-style__custom textarea"), ".keep-me { color: green; }");

    if (mode === "tavern") {
      const card = {
        spec: "chara_card_v2",
        spec_version: "2.0",
        data: { name: "酒館新卡", description: "酒館設定", first_mes: "酒館開場" },
      };
      await pickFile(
        $(".import input[type=file]"),
        new File([JSON.stringify(card)], "tavern.json", { type: "application/json" }),
      );
      byText("套用到表單").click();
      await flush();
    } else {
      root.querySelectorAll<HTMLButtonElement>(".import__kind button")[1].click();
      await flush();
      await pickFile(
        $(".import input[type=file]"),
        new File(["MMD 角色設定"], "莉亞.txt", { type: "text/plain" }),
      );
      byText("套用到表單").click();
      await flush();
      await type($("#f-welcome"), "補上開場");
    }

    await submit();
    expect(api.saveAuthorAsset).toHaveBeenCalledTimes(1);
    const [, asset] = api.saveAuthorAsset.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(asset).toMatchObject({
      rules: [expect.objectContaining({ name: "既有顯示規則", find: "foo", replace: "<b>bar</b>" })],
      cardCss: ".keep-me { color: green; }",
      pageMode: "classic",
      openingMode: "greeting",
    });
  });
});

describe("卡片變數", () => {
  const DETAIL = {
    roleName: "合成變數卡", roleDetailDesc: "合成設定", roleWelcome: "合成開場", language: "zh-Hant",
    state: {
      version: 2,
      data: { 好感度: 10, 背包: ["短刀", "鐵護腕"], 任務: {} },
      rules: { text: "合成規則", paths: { 好感度: "0 到 100" } },
      open: ["任務"],
      required: [],
    },
  };

  it("已存過變數的卡打開時收著；狀態列數頂層與群組裡的值，清單算一個、規則不算", async () => {
    api.fetchRoleDetail.mockResolvedValueOnce(JSON.parse(JSON.stringify(DETAIL)));
    await mount("/cards/r1/edit");
    const toggle = $('[data-state-panel] [aria-controls="state-body"]');
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    // 好感度、背包（清單）、任務（空群組，0 項）→ 2
    expect($(".state-panel__chip").textContent).toBe(i18n.global.t("editor.state.summary", { n: 2 }));
  });

  it("讀回上游的定義組回 MVU 寫法，改規則後整包寫入", async () => {
    api.fetchRoleDetail.mockResolvedValueOnce(JSON.parse(JSON.stringify(DETAIL)));
    await mount("/cards/r1/edit");
    const data = $<HTMLTextAreaElement>("#f-state-data");
    expect(JSON.parse(data.value)).toEqual({ 好感度: [10, "0 到 100"], 背包: [["短刀", "鐵護腕"], ""], 任務: { $meta: { extensible: true } } });
    expect($<HTMLTextAreaElement>("#f-state-rules").value).toBe("合成規則");
    await type($("#f-state-rules"), "新規則");
    await submit();
    expect(api.putRoleState).toHaveBeenCalledWith("r1", {
      convention: "mvu",
      data: { 好感度: [10, "0 到 100"], 背包: [["短刀", "鐵護腕"], ""], 任務: { $meta: { extensible: true } } },
      rules: { text: "新規則" },
    }, "tok");
    expect(api.deleteRoleState).not.toHaveBeenCalled();
  });

  it("沒動過就不寫；移除後存檔才送 DELETE", async () => {
    api.fetchRoleDetail.mockResolvedValue(JSON.parse(JSON.stringify(DETAIL)));
    await mount("/cards/r1/edit");
    await type($("#f-name"), "改名");
    await submit();
    expect(api.putRoleState).not.toHaveBeenCalled();
    byText(i18n.global.t("editor.state.disable")).click();
    await flush();
    expect(root.querySelector("#f-state-data")).toBeNull();
    await submit();
    expect(api.deleteRoleState).toHaveBeenCalledWith("r1", "tok");
    api.fetchRoleDetail.mockReset();
    api.fetchRoleDetail.mockResolvedValue({});
  });

  it("只清掉骨架、規則還在：不當成移除，在這一區擋下，不送 DELETE 也不送寫入", async () => {
    api.fetchRoleDetail.mockResolvedValueOnce(JSON.parse(JSON.stringify(DETAIL)));
    await mount("/cards/r1/edit");
    await type($("#f-state-data"), "");
    await submit();
    expect(api.deleteRoleState).not.toHaveBeenCalled();
    expect(api.putRoleState).not.toHaveBeenCalled();
    expect(root.textContent).toContain(i18n.global.t("editor.state.reject.data"));
    expect($(".side__item[aria-current=true]").textContent).toContain(i18n.global.t("editor.section.advanced"));
  });

  it("清單元素上的規則、含點的鍵：讀回再存，規則、可擴充、必填照路徑送回去", async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({
      ...JSON.parse(JSON.stringify(DETAIL)),
      state: {
        version: 2,
        data: { "HP.max": 100, 背包: ["短刀"], "任務.a": {} },
        rules: { text: "", paths: { '["HP.max"]': "上限", "背包[0]": "第一格" } },
        open: ['["任務.a"]'],
        required: ['["HP.max"]'],
      },
    });
    await mount("/cards/r1/edit");
    await type($("#f-state-rules"), "新規則");
    await submit();
    expect(api.putRoleState).toHaveBeenCalledWith("r1", {
      convention: "mvu",
      data: { $meta: { required: ["HP.max"] }, "HP.max": [100, "上限"], 背包: ["短刀"], "任務.a": { $meta: { extensible: true } } },
      rules: { text: "新規則", paths: { "背包[0]": "第一格" } },
    }, "tok");
  });

  it("骨架解不開時先在本地擋下，指到這一區，不送任何寫入", async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "合成", roleDetailDesc: "合成設定", roleWelcome: "合成開場" });
    await mount("/cards/r1/edit");
    byText(i18n.global.t("editor.state.enable")).click();
    await flush();
    await type($("#f-state-data"), '{"好感度": 1,');
    expect($("#f-state-data-error").textContent).toBeTruthy();
    await submit();
    expect(api.beginCardEdit).not.toHaveBeenCalled();
    expect(api.putRoleState).not.toHaveBeenCalled();
    expect(root.textContent).toContain(i18n.global.t("editor.state.reject.data"));
    expect($(".side__item[aria-current=true]").textContent).toContain(i18n.global.t("editor.section.advanced"));
    // 進階亮紅點；再改變數就消掉
    expect($(".side__item[aria-current=true] .side__dot")).toBeTruthy();
    await type($("#f-state-data"), '{"好感度": 1}');
    expect(root.querySelector(".side__item[aria-current=true] .side__dot")).toBeNull();
  });

  it("上游拒收時錯誤停在這一區", async () => {
    const { ApiError } = await vi.importActual<typeof import("../src/lib/api")>("../src/lib/api");
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "合成", roleDetailDesc: "合成設定", roleWelcome: "合成開場" });
    api.putRoleState.mockRejectedValueOnce(new ApiError(400, i18n.global.t("editor.state.reject.rule_path"), "validate_reject", undefined, "rule_path"));
    await mount("/cards/r1/edit");
    byText(i18n.global.t("editor.state.enable")).click();
    await flush();
    await type($("#f-state-data"), '{"好感度": 1}');
    await submit();
    expect(api.putRoleState).toHaveBeenCalledTimes(1);
    expect(root.textContent).toContain(i18n.global.t("editor.state.reject.rule_path"));
    expect($(".side__item[aria-current=true]").textContent).toContain(i18n.global.t("editor.section.advanced"));
  });

  it("匯入帶 [InitVar] 的酒館卡：卡片變數一區已經填好，第一次儲存就寫上去", async () => {
    await mount("/create");
    const card = { spec: "chara_card_v2", spec_version: "2.0", data: {
      name: "合成變數卡", description: "合成設定", first_mes: "合成開場",
      character_book: { entries: [
        { keys: [], comment: "[InitVar] 初始變數", content: "{ 好感度: [0, '0 到 100'], // 註解\n }", enabled: false },
        { keys: ["鎮"], comment: "鎮", content: "北境小鎮。", enabled: true },
      ] },
    } };
    await pickFile($("input[type=file]"), new File([JSON.stringify(card)], "card.json", { type: "application/json" }));
    expect(root.textContent).toContain(i18n.global.t("import.landed.state", { n: 1 }));
    byText("套用到表單").click();
    await flush();
    expect(JSON.parse($<HTMLTextAreaElement>("#f-state-data").value)).toEqual({ 好感度: [0, "0 到 100"] });
    await submit();
    expect(api.putRoleState).toHaveBeenCalledWith("r1", { convention: "mvu", data: { 好感度: [0, "0 到 100"] } }, "tok");
  });
});

describe("開局：開場白與開場網頁二選一（ui.md §3）", () => {
  const greetingCard = () => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "雨夜", roleDetailDesc: "設定", roleWelcome: "雨還在下。", roleWelcomeAlternates: ["另一個開頭"], rolePrologue: ["我推開門。"] });
    api.fetchAuthorAsset.mockResolvedValueOnce({ rules: [], mountTrigger: "", mountLayer: "over", pageMode: "sandbox", openingMode: "greeting", openingPage: "", status: "passed", version: 2 } as any);
  };

  it("切到開場網頁：存檔時先存呈現、再送空的開場白與備選；選項保留，存完提示消失", async () => {
    greetingCard();
    await mount("/cards/r1/edit");
    $('[data-opening-mode="page"]').click();
    await flush();
    expect(root.querySelector("#f-welcome")).toBeNull();
    expect($("[data-opening-switched]").textContent).toContain(i18n.global.t("editor.opening.switched.toPageWithAlternates", { n: 1 }));
    // 開局的必填換成第一句選項（底部列）
    expect($(".bar__check").textContent).toContain(i18n.global.t("editor.required.prologue"));
    const order: string[] = [];
    api.saveAuthorAsset.mockImplementationOnce(async () => { order.push("asset"); return { rules: [], mountTrigger: "", mountLayer: "over", pageMode: "sandbox", openingMode: "page", openingPage: "", status: "none", version: 3 } as any; });
    api.patchRoleWelcome.mockImplementationOnce(async () => { order.push("welcome"); return {}; });
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenCalledWith("r1", expect.objectContaining({ openingMode: "page" }), "tok");
    expect(api.patchRoleWelcome).toHaveBeenCalledWith("r1", { roleWelcome: "", alternates: [], prologue: ["我推開門。"] }, "tok");
    expect(order).toEqual(["asset", "welcome"]);
    expect(root.querySelector("[data-opening-switched]")).toBeNull();
    expect(root.querySelector("[data-opening-leftover]")).toBeNull();
  });

  it("切過去又切回來：開場白都還在，存檔不動開場", async () => {
    greetingCard();
    await mount("/cards/r1/edit");
    $('[data-opening-mode="page"]').click();
    await flush();
    byText(i18n.global.t("editor.opening.switchBack")).click();
    await flush();
    expect($<HTMLTextAreaElement>("#f-welcome").value).toBe("雨還在下。");
    expect(root.querySelector("[data-opening-switched]")).toBeNull();
  });

  it("切到開場白：網頁內容在存檔時移除", async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "首屏", roleDetailDesc: "設定", roleWelcome: "", rolePrologue: ["出發"] });
    api.fetchAuthorAsset.mockResolvedValueOnce({ rules: [], mountTrigger: "", mountLayer: "over", pageMode: "sandbox", openingMode: "page", openingPage: "<div>首屏</div>", status: "passed", version: 5 } as any);
    await mount("/cards/r1/edit");
    $('[data-opening-mode="greeting"]').click();
    await flush();
    expect($("[data-opening-switched]").textContent).toContain(i18n.global.t("editor.opening.switched.toGreeting"));
    await type($("#f-welcome"), "門開了。");
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenCalledWith("r1", expect.objectContaining({ openingMode: "greeting", openingPage: "", version: 5 }), "tok");
    expect(api.patchRoleWelcome).toHaveBeenCalledWith("r1", expect.objectContaining({ roleWelcome: "門開了。" }), "tok");
  });

  it("舊卡兩種都有：照舊保留、提醒作者選一種，不擋儲存", async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "風月", roleDetailDesc: "設定", roleWelcome: "作者另外寫的開場白", rolePrologue: ["出發"] });
    api.fetchAuthorAsset.mockResolvedValueOnce({ rules: [], mountTrigger: "", mountLayer: "over", pageMode: "sandbox", cardFormat: "fengyue", openingMode: "page", openingPage: "<div>首屏</div>", status: "passed", version: 1 } as any);
    await mount("/cards/r1/edit");
    expect($("[data-opening-leftover]").textContent).toContain(i18n.global.t("editor.opening.leftover.greeting"));
    byText(i18n.global.t("editor.opening.leftover.greeting.remove")).click();
    await flush();
    expect(root.querySelector("[data-opening-leftover]")).toBeNull();
    await submit();
    expect(api.patchRoleWelcome).toHaveBeenCalledWith("r1", { roleWelcome: "", alternates: [], prologue: ["出發"] }, "tok");
  });

  it("舊卡只有開場選項也滿足開場必填，並可照常儲存", async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "舊卡", roleDetailDesc: "設定", roleWelcome: "", rolePrologue: ["我推開門。"] });
    await mount("/cards/r1/edit");
    expect($('.side__item:nth-child(3) .side__dot')).toBeNull();
    expect(root.querySelector("#f-welcome")).not.toBeNull();
    await type($("#f-detail"), "設定改了");
    await submit();
    expect(api.patchRoleDocument).toHaveBeenCalled();
    expect(root.querySelector('.body__scroll > [role="alert"]')).toBeNull();
  });
});

describe("開局：切到開場網頁時不擋要被移除的開場白", () => {
  it("超過上限的舊開場白：切到開場網頁照樣存得下，開場白送空的", async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "長開場", roleDetailDesc: "設定", roleWelcome: "字".repeat(8001), rolePrologue: ["出發"] });
    await mount("/cards/r1/edit");
    $('[data-opening-mode="page"]').click();
    await flush();
    await submit();
    expect(root.querySelector('.body__scroll > [role="alert"]')).toBeNull();
    expect(api.patchRoleWelcome).toHaveBeenCalledWith("r1", { roleWelcome: "", alternates: [], prologue: ["出發"] }, "tok");
  });
});

describe("空白新卡", () => {
  it("還沒寫設定就不顯示送審字數", async () => {
    await mount("/create");
    expect(root.querySelector("[data-card-constant-count]")).toBeNull();
    expect(root.querySelector("[data-review-count]")).toBeNull();
    await type($("#f-detail"), "設定");
    expect(root.querySelector("[data-review-count]")).not.toBeNull();
  });
});

describe("分類與玩法的展開列", () => {
  it("只數分類目錄裡亮起的標籤，手打的其他標籤不算；有亮起時預設展開", async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "標籤", roleDetailDesc: "設定", roleWelcome: "開場", roleTag: ["校園", "自訂的標籤"] });
    await mount("/cards/r1/edit");
    const row = $('[aria-controls="tag-picker"]');
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(row.textContent).toContain(i18n.global.t("editor.tags.picked", { n: 1 }));
  });
});


describe('restore currently published content',()=>{
 it('previews without writing and restores the full unsaved draft on undo',async()=>{
  visibilityMocks.read.mockResolvedValue({workVisibility:visibilityPolicy({revisionState:'changed'})});
  api.fetchRoleDetail.mockResolvedValueOnce({roleName:'Draft title',roleWelcome:'Draft opening',roleDetailDesc:'Draft setting'})
   .mockResolvedValueOnce({roleName:'Approved title',roleWelcome:'Approved opening',roleDetailDesc:'Approved setting'});
  await mount('/cards/r1/edit');
  await type($('#f-name'),'Unsaved title');
  const entry=$<HTMLButtonElement>('[data-approved-restore]');expect(entry).not.toBeNull();entry.click();await flush();
  expect(confirmState.current?.focusCancel).toBe(true);
  await confirmState.current!.onConfirm!({} as any);settleConfirm(true);await flush();
  expect(($<HTMLInputElement>('#f-name')).value).toBe('Approved title');
  expect(api.saveApprovedDraft).not.toHaveBeenCalled();expect(api.patchRoleDocument).not.toHaveBeenCalled();
  $<HTMLButtonElement>('[data-approved-undo]').click();await flush();
  expect(($<HTMLInputElement>('#f-name')).value).toBe('Unsaved title');
  expect(root.querySelector('[data-approved-undo]')).toBeNull();
 });
 it('keeps the original input when any dependency read fails',async()=>{
  visibilityMocks.read.mockResolvedValue({workVisibility:visibilityPolicy({revisionState:'changed'})});
  api.fetchRoleDetail.mockResolvedValueOnce({roleName:'Draft title',roleWelcome:'Draft opening'}).mockRejectedValueOnce(new Error('network'));
  await mount('/cards/r1/edit');$<HTMLButtonElement>('[data-approved-restore]').click();await flush();
  await expect(confirmState.current!.onConfirm!({} as any)).rejects.toThrow();
  expect(($<HTMLInputElement>('#f-name')).value).toBe('Draft title');expect(api.saveApprovedDraft).not.toHaveBeenCalled();settleConfirm(false);
 });
 it.each([{revisionState:'same'},{revisionState:'unknown'},{revisionState:'changed',restriction:'delisted'},{revisionState:'changed',syncState:'syncing'},{revisionState:'changed',review:'pending'},{revisionState:'changed',update:'pending'}])('hides the action for %o',async state=>{
  visibilityMocks.read.mockResolvedValue({workVisibility:visibilityPolicy(state)});await mount('/cards/r1/edit');
  expect(root.querySelector('[data-approved-restore]')).toBeNull();
 });
});

it.each(['write', 'read'])('shows saving rather than retry guidance while approved restore %s is pending',async phase=>{
 visibilityMocks.read.mockResolvedValue({workVisibility:visibilityPolicy({revisionState:'changed'})});
 const approved={roleName:'Published title',roleWelcome:'Published opening',roleDetailDesc:'Published setting',language:'zh-Hant'};
 let finish!:(value:any)=>void;
 const pending=new Promise<any>(resolve=>{finish=resolve;});
 api.fetchRoleDetail.mockResolvedValue(approved).mockResolvedValueOnce({...approved,roleName:'Broken draft'}).mockResolvedValueOnce(approved);
 await mount('/cards/r1/edit');$<HTMLButtonElement>('[data-approved-restore]').click();await flush();
 await confirmState.current!.onConfirm!({} as any);settleConfirm(true);await flush();
 if(phase==='read')api.fetchRoleDetail.mockReturnValueOnce(pending);else api.saveApprovedDraft.mockReturnValueOnce(pending);
 await submit();
 expect($<HTMLButtonElement>('button[type=submit]').disabled).toBe(true);
 expect(root.textContent).not.toContain(i18n.global.t('editor.revertSaveUnknown'));
 expect(root.querySelector('.notice.restored')?.textContent).toContain(i18n.global.t('edit.saving'));
 finish(phase==='read'?approved:{});await flush();await flush();
 expect(api.saveApprovedDraft).toHaveBeenCalledTimes(1);
 expect(root.textContent).not.toContain(i18n.global.t('editor.revertSaveUnknown'));
});

it('saves an unedited revert atomically without writing frozen dependencies',async()=>{
 visibilityMocks.read.mockResolvedValue({workVisibility:visibilityPolicy({revisionState:'changed'})});
 const approved={roleName:'Published title',roleWelcome:'Published opening',roleDetailDesc:'Published setting',language:'zh-Hant'};
 api.fetchRoleDetail.mockResolvedValueOnce({...approved,roleName:'Broken draft'}).mockResolvedValueOnce(approved).mockResolvedValueOnce(approved);
 await mount('/cards/r1/edit');$<HTMLButtonElement>('[data-approved-restore]').click();await flush();
 await confirmState.current!.onConfirm!({} as any);settleConfirm(true);await flush();
 await submit();
 expect(api.saveApprovedDraft).toHaveBeenCalledTimes(1);
 expect(api.patchRoleDocument).not.toHaveBeenCalled();expect(api.patchRoleWelcome).not.toHaveBeenCalled();
 expect(api.patchWorldbookDocument).not.toHaveBeenCalled();expect(api.saveAuthorAsset).not.toHaveBeenCalled();
 expect(root.querySelector('[data-approved-undo]')).toBeNull();
});

it('asks before discarding edits made after a revert and keeps them when cancelled',async()=>{
 visibilityMocks.read.mockResolvedValue({workVisibility:visibilityPolicy({revisionState:'changed'})});
 api.fetchRoleDetail.mockResolvedValueOnce({roleName:'Broken draft',roleWelcome:'Opening'}).mockResolvedValueOnce({roleName:'Published title',roleWelcome:'Opening'});
 await mount('/cards/r1/edit');$<HTMLButtonElement>('[data-approved-restore]').click();await flush();
 await confirmState.current!.onConfirm!({} as any);settleConfirm(true);await flush();
 await type($('#f-name'),'Post-revert edit');$<HTMLButtonElement>('[data-approved-undo]').click();await flush();
 expect(confirmState.current?.title).toBe(i18n.global.t('editor.revertUndoTitle'));settleConfirm(false);await flush();
 expect($<HTMLInputElement>('#f-name').value).toBe('Post-revert edit');
 $<HTMLButtonElement>('[data-approved-undo]').click();await flush();settleConfirm(true);await flush();
 expect($<HTMLInputElement>('#f-name').value).toBe('Broken draft');expect(api.saveApprovedDraft).not.toHaveBeenCalled();
});

it('saves later edits against the restored baseline rather than the abandoned draft',async()=>{
 visibilityMocks.read.mockResolvedValue({workVisibility:visibilityPolicy({revisionState:'changed'})});
 const approved={roleName:'Published title',roleWelcome:'Published opening',roleDetailDesc:'Published setting',language:'zh-Hant'};
 api.fetchRoleDetail.mockResolvedValueOnce({...approved,roleName:'Broken draft',roleDetailDesc:'Abandoned setting'}).mockResolvedValueOnce(approved).mockResolvedValueOnce(approved);
 await mount('/cards/r1/edit');$<HTMLButtonElement>('[data-approved-restore]').click();await flush();
 await confirmState.current!.onConfirm!({} as any);settleConfirm(true);await flush();
 await type($('#f-name'),'New title after revert');await submit();
 expect(api.saveApprovedDraft).toHaveBeenCalledTimes(1);
 expect(api.patchRoleDocument).toHaveBeenCalledWith('r1',{roleName:'New title after revert'},'tok');
 expect(api.patchRoleWelcome).not.toHaveBeenCalled();
});

it('keeps the same save identity and withholds undo while confirming a lost response',async()=>{
 visibilityMocks.read.mockResolvedValue({workVisibility:visibilityPolicy({revisionState:'changed'})});
 const approved={roleName:'Published title',roleWelcome:'Published opening',roleDetailDesc:'Published setting',language:'zh-Hant'};
 api.fetchRoleDetail.mockResolvedValueOnce({...approved,roleName:'Broken draft'}).mockResolvedValueOnce(approved).mockResolvedValueOnce(approved);
 api.saveApprovedDraft.mockRejectedValueOnce(new TypeError('network'));
 await mount('/cards/r1/edit');$<HTMLButtonElement>('[data-approved-restore]').click();await flush();
 await confirmState.current!.onConfirm!({} as any);settleConfirm(true);await flush();
 await submit();
 expect(root.querySelector('[data-approved-undo]')).toBeNull();expect(api.patchRoleDocument).not.toHaveBeenCalled();
 const firstIdentity=api.saveApprovedDraft.mock.calls[0];await submit();
 expect(api.saveApprovedDraft).toHaveBeenCalledTimes(2);expect(api.saveApprovedDraft.mock.calls[1]).toEqual(firstIdentity);
 expect(root.querySelector('[data-approved-undo]')).toBeNull();
});

it('keeps save recovery guidance when restore committed but reloading its baseline failed',async()=>{
 visibilityMocks.read.mockResolvedValue({workVisibility:visibilityPolicy({revisionState:'changed'})});
 const approved={roleName:'Published title',roleWelcome:'Published opening',roleDetailDesc:'Published setting',language:'zh-Hant'};
 api.fetchRoleDetail.mockResolvedValueOnce({...approved,roleName:'Broken draft'}).mockResolvedValueOnce(approved).mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(approved);
 await mount('/cards/r1/edit');$<HTMLButtonElement>('[data-approved-restore]').click();await flush();
 await confirmState.current!.onConfirm!({} as any);settleConfirm(true);await flush();
 await submit();
 expect(api.saveApprovedDraft).toHaveBeenCalledTimes(1);expect(root.querySelector('[data-approved-undo]')).toBeNull();
 expect(root.textContent).toContain(i18n.global.t('editor.revertSaveUnknown'));
 expect(root.querySelector('.body__scroll > .notice--error')).toBeNull();
 expect(root.textContent?.split(i18n.global.t('editor.revertSaveUnknown')).length).toBe(2);
 expect(root.textContent).not.toContain('Failed to fetch');
 await submit();expect(api.saveApprovedDraft).toHaveBeenCalledTimes(1);
 expect(root.querySelector('[data-approved-undo]')).toBeNull();
 expect(root.textContent).not.toContain(i18n.global.t('editor.revertSaveUnknown'));
});

it('recovers an unsaved approved restore after reload without undo and can discard to the server draft',async()=>{
 visibilityMocks.read.mockResolvedValue({workVisibility:visibilityPolicy({revisionState:'changed'})});
 const server={roleName:'Server draft',roleWelcome:'Draft opening',roleDetailDesc:'Draft setting'};
 const approved={roleName:'Approved title',roleWelcome:'Approved opening',roleDetailDesc:'Approved setting'};
 api.fetchRoleDetail.mockResolvedValue(server).mockResolvedValueOnce(server).mockResolvedValueOnce(approved);
 await mount('/cards/r1/edit');$<HTMLButtonElement>('[data-approved-restore]').click();await flush();
 await confirmState.current!.onConfirm!({} as any);settleConfirm(true);await flush();
 await type($('#f-name'),'Edit after restore');await new Promise(r=>setTimeout(r,450));
 expect(Object.keys(localStorage).some(k=>k.startsWith('hearthroom.draft.approved.'))).toBe(true);
 app.unmount();root.remove();api.fetchRoleDetail.mockResolvedValue({...server,roleName:'New server draft'});await mount('/cards/r1/edit');
 expect($<HTMLInputElement>('#f-name').value).toBe('Edit after restore');
 expect($<HTMLTextAreaElement>('#f-welcome').value).toBe('Approved opening');
 expect(root.textContent).toContain(i18n.global.t('editor.draftRestored'));
 expect(root.querySelector('[data-approved-undo]')).toBeNull();
 expect(root.querySelector('[data-approved-restore]')).toBeNull();
 btnIn(root,i18n.global.t('editor.draftDiscard')).click();await flush();
 expect($<HTMLInputElement>('#f-name').value).toBe('New server draft');
 expect($<HTMLTextAreaElement>('#f-welcome').value).toBe('Draft opening');
 expect(root.textContent).not.toContain(i18n.global.t('editor.draftRestored'));
 expect(Object.keys(localStorage).some(k=>k.startsWith('hearthroom.draft.approved.'))).toBe(false);
});

it('saves a recovered approved restore atomically before applying its later edits',async()=>{
 visibilityMocks.read.mockResolvedValue({workVisibility:visibilityPolicy({revisionState:'changed'})});
 const server={roleName:'Server draft',roleWelcome:'Draft opening',roleDetailDesc:'Draft setting'};
 const approved={roleName:'Approved title',roleWelcome:'Approved opening',roleDetailDesc:'Approved setting'};
 api.fetchRoleDetail.mockResolvedValue(server).mockResolvedValueOnce(server).mockResolvedValueOnce(approved);
 await mount('/cards/r1/edit');$<HTMLButtonElement>('[data-approved-restore]').click();await flush();
 await confirmState.current!.onConfirm!({} as any);settleConfirm(true);await flush();
 const version=api.fetchApprovedDraft.mock.results[0].value;await type($('#f-name'),'Edit after restore');
 app.unmount();root.remove();await mount('/cards/r1/edit');
 api.fetchRoleDetail.mockResolvedValueOnce(approved);await submit();
 expect(api.saveApprovedDraft).toHaveBeenCalledWith('r1',await version,'tok');
 expect(api.patchRoleDocument).toHaveBeenCalledWith('r1',{roleName:'Edit after restore'},'tok');
 expect(Object.keys(localStorage).some(k=>k.startsWith('hearthroom.draft.approved.'))).toBe(false);
 expect(root.textContent).not.toContain(i18n.global.t('editor.draftRestored'));
});

it('isolates approved recovery by source and author and clears it before an uncertain save',async()=>{
 visibilityMocks.read.mockResolvedValue({workVisibility:visibilityPolicy({revisionState:'changed'})});
 const server={roleName:'Server draft',roleWelcome:'Draft opening',roleDetailDesc:'Draft setting'};
 const approved={roleName:'Approved title',roleWelcome:'Approved opening',roleDetailDesc:'Approved setting'};
 api.fetchRoleDetail.mockResolvedValue(server).mockResolvedValueOnce(server).mockResolvedValueOnce(approved);
 await mount('/cards/r1/edit');$<HTMLButtonElement>('[data-approved-restore]').click();await flush();
 await confirmState.current!.onConfirm!({} as any);settleConfirm(true);await flush();
 app.unmount();root.remove();await mount('/cards/r2/edit');
 expect($<HTMLInputElement>('#f-name').value).toBe('Server draft');
 expect(root.textContent).not.toContain(i18n.global.t('editor.draftRestored'));
 app.unmount();root.remove();platforms.profile={identities:[{provider:'arkolink',externalId:'another-author'}]};await mount('/cards/r1/edit');
 expect($<HTMLInputElement>('#f-name').value).toBe('Server draft');
 expect(root.textContent).not.toContain(i18n.global.t('editor.draftRestored'));
 app.unmount();root.remove();platforms.profile=undefined;await mount('/cards/r1/edit');
 expect($<HTMLInputElement>('#f-name').value).toBe('Approved title');
 api.saveApprovedDraft.mockRejectedValueOnce(new TypeError('Failed to fetch'));await submit();
 expect(Object.keys(localStorage).some(k=>k.startsWith('hearthroom.draft.approved.'))).toBe(false);
 expect(root.textContent?.split(i18n.global.t('editor.revertSaveUnknown')).length).toBe(2);
 expect(root.querySelector('[data-approved-undo]')).toBeNull();
});

it.each(['book','asset'] as const)('preserves cached recovery without applying it when the server %s baseline fails',async(part)=>{
 visibilityMocks.read.mockResolvedValue({workVisibility:visibilityPolicy({revisionState:'changed'})});
 const server={roleName:'Server draft',roleWelcome:'Draft opening',roleDetailDesc:'Draft setting'};
 const approved={roleName:'Approved title',roleWelcome:'Approved opening',roleDetailDesc:'Approved setting'};
 api.fetchRoleDetail.mockResolvedValue(server).mockResolvedValueOnce(server).mockResolvedValueOnce(approved);
 await mount('/cards/r1/edit');$<HTMLButtonElement>('[data-approved-restore]').click();await flush();
 await confirmState.current!.onConfirm!({} as any);settleConfirm(true);await flush();
 app.unmount();root.remove();
 (part==='book'?api.fetchWorldbookEntries:api.fetchAuthorAsset).mockRejectedValueOnce(new TypeError('Failed to fetch'));
 await mount('/cards/r1/edit');
 expect($<HTMLInputElement>('#f-name').value).toBe('Server draft');
 expect(root.textContent).not.toContain(i18n.global.t('editor.draftRestored'));
 expect($<HTMLButtonElement>('.bar button[type="submit"]').disabled).toBe(true);
 await submit();expect(api.saveApprovedDraft).not.toHaveBeenCalled();
 expect(Object.keys(localStorage).some(k=>k.startsWith('hearthroom.draft.approved.'))).toBe(true);
 app.unmount();root.remove();await mount('/cards/r1/edit');
 expect($<HTMLInputElement>('#f-name').value).toBe('Approved title');
 expect(root.textContent).toContain(i18n.global.t('editor.draftRestored'));
});

describe('prompt-only 規則匯入不洗舊規則', () => {
  const script = { scriptName: 'Hidden prompt rule', findRegex: 'x', replaceString: 'hidden', promptOnly: true };
  it('整份略過時保留現有規則與開場，顯示明確提示', async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: 'Synthetic card', roleWelcome: 'Existing opening' });
    api.fetchAuthorAsset.mockResolvedValueOnce({ rules: [{ id: 'kept', name: 'Kept display', find: 'marker', replace: 'visible', enabled: true }], mountTrigger: '', mountLayer: 'over', pageMode: 'sandbox', status: 'passed', version: 7 });
    await mount('/cards/r1/edit');
    await pickFile($('.rxbar input[type=file]'), new File([JSON.stringify([script])], 'prompt.json'));
    expect(root.textContent).toContain('1 條只用於提示詞的規則未匯入');
    $<HTMLButtonElement>('.rxbar__acts button').click(); await flush();
    expect([...document.querySelectorAll<HTMLInputElement>('input')].map(input => input.value)).toContain('Kept display');
    expect($<HTMLTextAreaElement>('#f-welcome').value).toBe('Existing opening');
    expect(api.saveAuthorAsset).not.toHaveBeenCalled();
  });
  it('混合規則檔只保存顯示規則並保留略過提示', async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: 'Synthetic card', roleWelcome: 'Existing opening' });
    await mount('/cards/r1/edit');
    await pickFile($('.rxbar input[type=file]'), new File([JSON.stringify([script, { scriptName: 'Visible imported', findRegex: 'marker', replaceString: 'shown', markdownOnly: true }])], 'mixed.json'));
    expect(root.textContent).toContain('1 條只用於提示詞的規則未匯入');
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenCalledWith('r1', expect.objectContaining({ rules: [expect.objectContaining({ name: 'Visible imported', replace: 'shown' })] }), 'tok');

  });
});

describe('independent card CSS', () => {
  it.each(['.canvas-root { color: red; }', ''])('imports CSS-only mixed with skipped prompt rules (%s)', async (cardCss) => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: 'Styles', roleWelcome: 'Opening' });
    api.fetchAuthorAsset.mockResolvedValueOnce({ rules: [], mountTrigger: '', mountLayer: 'over', pageMode: 'sandbox', cardCss: '.old {color:blue}', cardCssDialect: 'fengyue', status: 'passed', version: 3 } as any);
    await mount('/cards/r1/edit');
    await pickFile($('.rxbar input[type=file]'), new File([JSON.stringify({ cardCss, cardCssDialect: 'fengyue-v2', regex_scripts: [{ scriptName: 'Prompt only', findRegex: 'x', replaceString: 'hidden', promptOnly: true }] })], 'styles.json'));
    expect(root.textContent).toContain('1 條只用於提示詞的規則未匯入');
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenCalledWith('r1', expect.objectContaining({ cardCss, cardCssDialect: 'fengyue-v2', version: 3 }), 'tok');
  });

  it('keeps card CSS and its compatibility hint when importing a separate rules file', async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: 'Styles', roleWelcome: 'Opening' });
    api.fetchAuthorAsset.mockResolvedValueOnce({ rules: [], mountTrigger: '', mountLayer: 'over', pageMode: 'sandbox', cardCss: '.x {color:red}', cardCssDialect: 'fengyue', status: 'passed', version: 3 } as any);
    await mount('/cards/r1/edit');
    await pickFile($('.rxbar input[type=file]'), new File([JSON.stringify({ regex_scripts: [{ scriptName: 'new', findRegex: 'x', replaceString: 'y' }] })], 'rules.json'));
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenCalledWith('r1', expect.objectContaining({ cardCss: '.x {color:red}', cardCssDialect: 'fengyue', version: 3 }), 'tok');
  });
  it('blocks an oversized stylesheet before any card write and opens the advanced section', async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: 'Styles', roleWelcome: 'Opening' });
    api.fetchAuthorAsset.mockResolvedValueOnce({ rules: [], mountTrigger: '', mountLayer: 'over', pageMode: 'sandbox', cardCss: '.x {color:red}', status: 'passed', version: 3 } as any);
    await mount('/cards/r1/edit');
    const panel = root.querySelector('[data-card-css-panel]')!;
    panel.querySelector<HTMLButtonElement>('[data-card-css-toggle]')!.click();
    await flush();
    await type(panel.querySelector<HTMLTextAreaElement>('textarea')!, '界'.repeat(174763));
    await submit();
    expect(api.patchRoleDocument).not.toHaveBeenCalled();
    expect(api.saveAuthorAsset).not.toHaveBeenCalled();
    expect($('.side__item[aria-current=true]').textContent).toContain(i18n.global.t('editor.section.advanced'));
  });
});


describe('owner editor asset reopening', () => {
  const css = '\n.canvas-root { outline: 3px solid rgb(44,55,66); }';
  const stored = () => ({rules:[],mountTrigger:'',mountLayer:'over',pageMode:'sandbox',cardFormat:'fengyue',openingMode:'page',cardCss:css,cardCssDialect:'fengyue-v2',status:'none',version:1});
  it('loads CSS-only assets with status none through the source author path', async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({roleName:'Synthetic CSS owner',roleDetailDesc:'SFW',roleWelcome:'Opening'});
    api.fetchAuthorAsset.mockResolvedValueOnce(stored() as any);
    await mount('/cards/r1/edit');

    $<HTMLButtonElement>('[data-card-css-toggle]').click(); await flush();
    expect($<HTMLTextAreaElement>('.card-style__custom textarea').value).toBe(css);
    expect($('.chatpage [aria-checked=true]').textContent).toContain(i18n.global.t('editor.chatPage.sandbox'));
  });
  it('opens owned numeric cards without requiring access through the public adult gate', async () => {
    api.fetchCard.mockRejectedValueOnce(new Error('adult_content'));
    api.fetchRoleDetail.mockResolvedValueOnce({roleName:'Synthetic CSS owner',roleDetailDesc:'SFW',roleWelcome:'Opening'});
    api.fetchAuthorAsset.mockResolvedValueOnce(stored() as any);
    try {
      await mount('/cards/100021/edit');
      expect(api.fetchAuthorAsset).toHaveBeenCalledWith('r1','tok');
      $<HTMLButtonElement>('[data-card-css-toggle]').click(); await flush();
      expect($<HTMLTextAreaElement>('.card-style__custom textarea').value).toBe(css);
      expect(api.fetchCard).not.toHaveBeenCalled();
    } finally {api.fetchCard.mockReset().mockResolvedValue({id:'100021',num:100021,provider:'arkolink',sourceRoleId:'r1',roleId:'frozen-r1'});api.fetchAuthorAsset.mockReset().mockResolvedValue({rules:[],mountTrigger:'',mountLayer:'',pageMode:'classic',status:'none',version:0});}
  });
  it('blocks all writes after existing-card initialization failed, even when the form is filled', async () => {
    api.fetchRoleDetail.mockRejectedValueOnce(new Error('unavailable'));
    await mount('/cards/r1/edit');
    await type($('#f-name'),'Must not overwrite');await type($('#f-detail'),'SFW');$<HTMLButtonElement>('[data-opening-mode=greeting]').click();await flush();await type($('#f-welcome'),'Opening');
    await submit();
    expect(api.beginCardEdit).not.toHaveBeenCalled();
    expect(api.patchRoleDocument).not.toHaveBeenCalled();
    expect(api.saveAuthorAsset).not.toHaveBeenCalled();
    expect($<HTMLButtonElement>('.bar button[type=submit]').disabled).toBe(true);
  });
  it('does not write any card fields when author assets cannot be read', async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({roleName:'Synthetic CSS owner',roleDetailDesc:'SFW',roleWelcome:'Opening'});
    api.fetchAuthorAsset.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'));
    try {
      await mount('/cards/r1/edit');await type($('#f-name'),'Changed but unread assets');await submit();
      expect(api.beginCardEdit).not.toHaveBeenCalled();expect(api.patchRoleDocument).not.toHaveBeenCalled();expect(api.saveAuthorAsset).not.toHaveBeenCalled();
    } finally {api.fetchAuthorAsset.mockReset().mockResolvedValue({rules:[],mountTrigger:'',mountLayer:'',pageMode:'classic',status:'none',version:0});}
  });
  it('blocks a source-ID editor when its login is missing at initialization', async () => {
    sessionAuth.token=null;
    api.fetchRoleDetail.mockResolvedValueOnce({roleName:'Public preview only',roleDetailDesc:'SFW',roleWelcome:'Opening'});
    try {
      await mount('/cards/r1/edit');
      expect(api.fetchRoleDetail).not.toHaveBeenCalled();
      await type($('#f-name'),'Must stay blocked');
      expect($<HTMLButtonElement>('.bar button[type=submit]').disabled).toBe(true);
      await submit();expect(api.beginCardEdit).not.toHaveBeenCalled();expect(api.saveAuthorAsset).not.toHaveBeenCalled();
    } finally {sessionAuth.token='tok';api.fetchRoleDetail.mockReset().mockResolvedValue({});}
  });

});

it('keeps an image selected without a name, then provisions privately without turning the new editor into an existing card', async () => {
 await mount('/create');
 const imageField=()=>Array.from(root.querySelectorAll<HTMLElement>('.field')).find(el=>el.querySelector('label')?.textContent===i18n.global.t('editor.background'))!;
 const png=new File(['synthetic png'],'same.png',{type:'image/png'});
 await pickFile(imageField().querySelector('input[type=file]')!,png);
 expect(api.uploadImage).not.toHaveBeenCalled();
 expect(api.provisionRole).not.toHaveBeenCalled();
 expect(imageField().textContent).toContain(i18n.global.t('editor.image.waiting'));
 expect(btnIn(imageField(),i18n.global.t('editor.image.continueUpload')).disabled).toBe(true);
 await type($('#f-name'),'Pending image card');
 expect(btnIn(imageField(),i18n.global.t('editor.image.continueUpload')).disabled).toBe(false);
 btnIn(imageField(),i18n.global.t('editor.image.continueUpload')).click();await flush();
 expect(api.provisionRole).toHaveBeenCalledTimes(1);
 const sent=api.provisionRole.mock.calls[0] as unknown as [Record<string,unknown>,string];
 expect(sent[0]).toEqual(expect.objectContaining({roleName:'Pending image card',operationId:expect.any(String)}));
 expect(api.uploadImage).toHaveBeenCalledWith(png,'tok','r1');
 expect(root.querySelector('h1')?.textContent).toBe(i18n.global.t('editor.title.new'));
 expect(root.querySelector('.import')).not.toBeNull();
 expect(api.beginCardEdit).not.toHaveBeenCalled();
 expect(JSON.parse(localStorage.getItem('hearthroom.draft.create')!).pendingCreate.roleId).toBe('r1');
});

it.each([null, 507, 503])('keeps the card image and classifies optional library copy failure (%s)', async status => {
 const generic=i18n.global.t('state.serverBusy');
 const reason=status===507?i18n.global.t('studio.save.storageFull'):status===503?generic:'storage full';
 const failure=status===null?new Error('storage full'):new ApiError(status,generic,status===507?'insufficient_quota':'api_error');
 gen.imageGen={access:'ready',models:[{id:'m',name:'M',credits:35,priced:1,sizes:['1024x1536'],maxImages:1}]};
 gen.create.mockResolvedValue({id:'selected-card-image',status:'completed',urls:['https://gen.test/one.png'],saved:[]});
 gen.save.mockImplementation(async (_id:string,target:any)=>{
  if(target.roleId) return [{index:0,assetId:'card-image',url:'https://assets.test/card-media/card/unique'}];
  throw failure;
 });
 api.fetchRoleDetail.mockResolvedValueOnce({roleName:'Mira',roleDetailDesc:'Synthetic settings'});
 try {
  await mount('/cards/r1/edit');
  const field=Array.from(root.querySelectorAll<HTMLElement>('.field')).find(el=>el.querySelector('label')?.textContent===i18n.global.t('editor.background'))!;
  btnIn(field,i18n.global.t('editor.image.generate')).click();await flush();
  const dialog=document.querySelector<HTMLFormElement>('[aria-labelledby="gen-title"]')!;
  const copy=dialog.querySelector<HTMLInputElement>('input[type=checkbox]')!;
  expect(copy).not.toBeNull();expect(copy.checked).toBe(false);
  copy.checked=true;copy.dispatchEvent(new Event('change'));
  dialog.dispatchEvent(new Event('submit',{cancelable:true}));await flush();
  dialog.querySelector<HTMLButtonElement>('.gen__choice')!.click();await flush();
  expect(gen.create).toHaveBeenCalledTimes(1);
  expect(gen.save).toHaveBeenNthCalledWith(1,'selected-card-image',{roleId:'r1',field:'background'},[{index:0}]);
  expect(gen.save).toHaveBeenNthCalledWith(2,'selected-card-image',{},[{index:0}]);
  expect(field.querySelector('img')?.getAttribute('src')).toContain('/card-media/');
  expect(root.textContent).toContain(i18n.global.t('editor.image.libraryCopyFailed',{why:reason}));
 } finally {gen.imageGen=null;gen.create.mockReset();gen.save.mockReset();}
});

it("saves a large MMD import to the server when browser draft storage is full", async () => {
  const draftKey = "hearthroom.draft.create";
  const capacity = 5 * 1024 * 1024;
  const storage = localStorage;
  let rejected = 0;
  const setItem = (key: string, value: string) => {
    if (key === draftKey && 2 * (key.length + value.length) > capacity) {
      rejected++;
      throw new DOMException("Storage is full", "QuotaExceededError");
    }
    storage.setItem(key, value);
  };
  vi.stubGlobal("localStorage", new Proxy(storage, {
    get: (target, property) => property === "setItem" ? setItem : Reflect.get(target, property),
  }));
  vi.stubGlobal("indexedDB", undefined);
  try {
    const definition = "角色設定";
    const entries = Array.from({ length: 728 }, (_, i) => ({
      key: JSON.stringify([`條目 ${i}`]),
      content: "字".repeat(i === 8 ? 599 : 3_800),
      constant: i < 9,
    }));
    await mount("/create");
    byText(i18n.global.t("import.kind.mmd")).click();
    await flush();
    await pickFile($(".import input[type=file]"),
      new File([JSON.stringify({ name: "合成世界", entries })], "book.json"),
      new File([definition], "合成大卡.txt"));
    byText("套用到表單").click();
    await flush();
    await submit();

    expect(rejected).toBeGreaterThan(0);
    expect(api.provisionRole).toHaveBeenCalledTimes(1);
    expect(api.patchRoleDocument).toHaveBeenCalledWith("r1", expect.objectContaining({ roleDetailDesc: definition }), "tok");
    expect(api.patchWorldbookDocument).toHaveBeenCalledTimes(8);
    expect(api.completeRoleProvision).toHaveBeenCalledTimes(1);
    expect(root.querySelector(".body__scroll > [role=alert]")).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
}, 15_000);

it("finishes the same server card when browser storage rejects the completion snapshot", async () => {
  const storage = localStorage;
  const setItem = (key: string, value: string) => {
    if (key.startsWith("hearthroom.draft.") && value.includes('"completionAttempted":true')) {
      throw new DOMException("Storage is full", "QuotaExceededError");
    }
    storage.setItem(key, value);
  };
  vi.stubGlobal("localStorage", new Proxy(storage, {
    get: (target, property) => property === "setItem" ? setItem : Reflect.get(target, property),
  }));
  vi.stubGlobal("indexedDB", undefined);
  try {
    await mount("/create");
    await type($("#f-name"), "Synthetic draft");
    await submit();

    expect(api.patchRoleDocument).toHaveBeenCalled();
    expect(api.provisionRole).toHaveBeenCalledTimes(1);
    expect(api.completeRoleProvision).toHaveBeenCalledWith("r1", expect.objectContaining({ roleName: "Synthetic draft" }), "tok");
    expect(root.querySelector(".body__scroll > [role=alert]")).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("reuses the first provision operation after a reload when both draft stores refuse writes", async () => {
  const storage = localStorage;
  vi.stubGlobal("localStorage", new Proxy(storage, {
    get: (target, property) => property === "setItem" ? (key: string, value: string) => {
      if (key.startsWith("hearthroom.draft.")) throw new DOMException("Denied", "SecurityError");
      storage.setItem(key, value);
    } : Reflect.get(target, property),
  }));
  vi.stubGlobal("indexedDB", undefined);
  api.provisionRole.mockRejectedValueOnce(new Error("First provision reply lost"));
  try {
    await mount("/create");
    await type($("#f-name"), "Recoverable provision");
    await submit();
    expect(api.provisionRole).toHaveBeenCalledTimes(1);
    const firstIntent = api.provisionRole.mock.calls[0];

    app!.unmount(); root.remove(); app = null;
    await mount("/create");
    expect($<HTMLInputElement>("#f-name").value).toBe("Recoverable provision");
    await submit();
    expect(api.provisionRole.mock.calls[1]).toEqual(firstIntent);
    expect(api.completeRoleProvision).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(["discard", "save"])("reads completed state before %s when the browser lost the completion receipt", async action => {
  const storage = localStorage;
  vi.stubGlobal("localStorage", new Proxy(storage, {
    get: (target, property) => property === "setItem" ? (key: string, value: string) => {
      if (value.includes('"completionAttempted":true')) throw new DOMException("Denied", "QuotaExceededError");
      storage.setItem(key, value);
    } : Reflect.get(target, property),
  }));
  vi.stubGlobal("indexedDB", undefined);
  api.completeRoleProvision.mockRejectedValueOnce(new Error("Completion reply lost"));
  try {
    await mount("/create");
    await type($("#f-name"), "Already completed remotely");
    await submit();
    expect(api.completeRoleProvision).toHaveBeenCalledTimes(1);
    app!.unmount(); root.remove(); app = null;
    window.history.replaceState(null, "");

    await mount("/create");
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "Already completed remotely", provisioning: false });
    if (action === "discard") {
      byText("清空重來").click(); await flush();
      settleConfirm(true); await flush();
      expect(api.deleteRole).not.toHaveBeenCalled();
    } else {
      await type($("#f-name"), "Edit the completed card");
      await submit();
      expect(api.beginCardEdit).toHaveBeenCalledWith("r1", "tok", "arkolink");
      expect(api.completeRoleProvision).toHaveBeenCalledTimes(1);
    }
    expect(api.fetchRoleDetail).toHaveBeenCalledWith("r1", "tok", "zh-Hant", "arkolink");
  } finally {
    vi.unstubAllGlobals();
  }
});

it('resumes a completed provision after a lost reply without completing it again or losing local edits', async () => {
 api.completeRoleProvision.mockRejectedValueOnce(new Error('response lost'));
 await mount('/create');await type($('#f-name'),'Before reply loss');await submit();
 expect(api.completeRoleProvision).toHaveBeenCalledTimes(1);
 api.fetchRoleDetail.mockResolvedValueOnce({roleName:'Before reply loss',language:'zh-Hant',provisioning:false});
 await type($('#f-name'),'Local edit after reply loss');await submit();
 expect(api.provisionRole).toHaveBeenCalledTimes(1);
 expect(api.completeRoleProvision).toHaveBeenCalledTimes(1);
 expect(api.beginCardEdit).toHaveBeenCalledWith('r1','tok',expect.any(String));
 expect(api.patchRoleDocument).toHaveBeenLastCalledWith('r1',expect.objectContaining({roleName:'Local edit after reply loss'}),'tok');
 expect($<HTMLInputElement>('#f-name').value).toBe('Local edit after reply loss');
});

it('does not delete a completed card when discarding a local draft after a lost completion reply', async () => {
 api.completeRoleProvision.mockRejectedValueOnce(new Error('response lost'));
 await mount('/create');await type($('#f-name'),'Completed remotely');await submit();
 app!.unmount();root.remove();await mount('/create');
 api.fetchRoleDetail.mockResolvedValueOnce({roleName:'Completed remotely',language:'zh-Hant',provisioning:false});
 byText('清空重來').click();await flush();
 if(confirmState.current){settleConfirm(true);await flush();}
 expect(api.deleteRole).not.toHaveBeenCalled();
});

describe('unfinished card hosted images survive reopening', () => {
  const imageFields = ['editor.background', 'editor.backgroundLandscape', 'editor.shareImage'] as const;
  const imageField = (key: typeof imageFields[number]) => Array.from(root.querySelectorAll<HTMLElement>('.field')).find(el => el.querySelector('label')?.textContent === i18n.global.t(key))!;
  const unmountEditor = () => { app!.unmount(); root.remove(); app = null; };
  const selectImage = async (key: typeof imageFields[number], url: string) => {
    api.uploadImage.mockResolvedValueOnce(url);
    await pickFile(imageField(key).querySelector('input[type=file]')!, new File(['synthetic png'], 'same.png', {type:'image/png'}));
    expect(imageField(key).querySelector('img')?.getAttribute('src')).toBe(url);
  };
  it('restores all three uploaded slots from My cards and keeps later replacements on that route', async () => {
    await mount('/create'); await type($('#f-name'), 'Unfinished media');
    const urls = imageFields.map((_, i) => `https://img.test/card-media/r1/slot-${i}.png`);
    for (const [i, key] of imageFields.entries()) await selectImage(key, urls[i]!);
    unmountEditor();
    // Starting another card must not erase the first card's persisted pictures.
    localStorage.removeItem('hearthroom.draft.create');
    api.fetchRoleDetail.mockResolvedValueOnce({roleName:'Unfinished media', provisioning:true});
    await mount('/cards/r1/edit');
    for (const [i, key] of imageFields.entries()) expect(imageField(key).querySelector('img')?.getAttribute('src')).toBe(urls[i]);
    const replacement='https://img.test/card-media/r1/replacement.png';
    await selectImage(imageFields[0], replacement); unmountEditor();
    api.fetchRoleDetail.mockResolvedValueOnce({roleName:'Unfinished media', provisioning:true});
    await mount('/cards/r1/edit');
    expect(imageField(imageFields[0]).querySelector('img')?.getAttribute('src')).toBe(replacement);
    expect(imageField(imageFields[1]).querySelector('img')?.getAttribute('src')).toBe(urls[1]);
    await submit();
    expect(api.patchRoleDocument).toHaveBeenLastCalledWith('r1', expect.objectContaining({roleBackground:replacement, roleBackgroundLandscape:urls[1], roleShareImage:urls[2]}), 'tok');
    expect(Object.keys(localStorage).filter(k=>k.startsWith('hearthroom.draft.provision.'))).toEqual([]);
  });
  it('restores author CSS and its expected version together with uploaded pictures on the unfinished route', async () => {
    const css='.canvas-root { --lt-canvas-send-bg:#923455 }';
    const image='https://img.test/card-media/r1/with-css.png';
    await mount('/create'); await type($('#f-name'), 'CSS and picture draft');
    $<HTMLButtonElement>('[data-card-css-toggle]').click(); await flush();
    await type($<HTMLTextAreaElement>('.card-style__custom textarea'), css);
    await selectImage(imageFields[0], image); unmountEditor();
    api.fetchRoleDetail.mockResolvedValueOnce({roleName:'CSS and picture draft',provisioning:true});
    await mount('/cards/r1/edit');
    $<HTMLButtonElement>('[data-card-css-toggle]').click(); await flush();
    expect($<HTMLTextAreaElement>('.card-style__custom textarea').value).toBe(css);
    expect(imageField(imageFields[0]).querySelector('img')?.getAttribute('src')).toBe(image);
    await submit();
    expect(api.saveAuthorAsset).toHaveBeenLastCalledWith('r1',expect.objectContaining({version:0,cardCss:css}),'tok');
  });
  it('keeps a replacement when returning from the unfinished edit route to create', async () => {
    const first='https://img.test/card-media/r1/first.png', latest='https://img.test/card-media/r1/latest.png';
    await mount('/create'); await type($('#f-name'), 'Route round trip');
    await selectImage(imageFields[0], first); unmountEditor();
    api.fetchRoleDetail.mockResolvedValueOnce({roleName:'Route round trip',provisioning:true});
    await mount('/cards/r1/edit'); await selectImage(imageFields[0], latest); unmountEditor();
    await mount('/create');
    expect(imageField(imageFields[0]).querySelector('img')?.getAttribute('src')).toBe(latest);
  });
  it('recovers an already-uploaded create-page snapshot from before the scoped image fix', async () => {
    const image='https://img.test/card-media/r1/previous-upload.png';
    localStorage.setItem('hearthroom.draft.create', JSON.stringify({draft:{...makeDraft('en'),roleName:'Older unfinished',roleBackground:image},tagsText:'',worldbook:null,savedAt:Date.now(),pendingCreate:{roleId:'r1',provider:'arkolink',actor:'7',operationId:'synthetic-existing-operation'}}));
    api.fetchRoleDetail.mockResolvedValueOnce({roleName:'Older unfinished',language:'en',provisioning:true});
    await mount('/cards/r1/edit');
    expect(imageField(imageFields[0]).querySelector('img')?.getAttribute('src')).toBe(image);
    await submit();
    expect(localStorage.getItem('hearthroom.draft.create')).toBeNull();
  });
  it.each(['other card','other actor','completed card'] as const)('does not restore pictures into an %s', async mode => {
    await mount('/create'); await type($('#f-name'), 'Scoped unfinished');
    await selectImage(imageFields[0], 'https://img.test/card-media/r1/private.png'); unmountEditor();
    if (mode==='other actor') platforms.profile={identities:[{provider:'arkolink',externalId:'another-synthetic-actor'}]};
    const remote='https://img.test/card-media/remote/current.png';
    api.fetchRoleDetail.mockResolvedValueOnce({roleName:'Remote card', provisioning:mode!=='completed card', roleBackground:remote});
    await mount(mode==='other card'?'/cards/r2/edit':'/cards/r1/edit');
    expect(imageField(imageFields[0]).querySelector('img')?.getAttribute('src')).toBe(remote);
  });
});

it('completes an unfinished card reopened from My cards without a create-page operation', async () => {
 api.fetchRoleDetail.mockResolvedValueOnce({roleName:'Reopened unfinished card',language:'en',provisioning:true});
 await mount('/cards/r1/edit');await type($('#f-name'),'Finished reopened card');await submit();
 expect(api.provisionRole).not.toHaveBeenCalled();
 expect(api.completeRoleProvision).toHaveBeenCalledWith('r1',expect.objectContaining({roleName:'Finished reopened card',language:'en'}),'tok');
 expect(root.textContent).not.toContain(i18n.global.t('editor.image.pageOutdated'));
});

it('recovers a lost completion reply on the unfinished-card edit route', async () => {
 api.fetchRoleDetail.mockResolvedValueOnce({roleName:'Pending existing route',language:'en',provisioning:true});
 api.completeRoleProvision.mockRejectedValueOnce(new Error('response lost'));
 await mount('/cards/r1/edit');await type($('#f-name'),'Completed remotely');await submit();
 expect(api.completeRoleProvision).toHaveBeenCalledTimes(1);
 api.fetchRoleDetail.mockResolvedValueOnce({roleName:'Completed remotely',language:'en',provisioning:false});
 await type($('#f-name'),'Local change after completion');await submit();
 expect(api.completeRoleProvision).toHaveBeenCalledTimes(1);
 expect(api.patchRoleDocument).toHaveBeenLastCalledWith('r1',expect.objectContaining({roleName:'Local change after completion'}),'tok');
});

describe('發布前至少選一個分類與玩法（ui.md D1–D8, §2, §4）', () => {
  it('未選・剛進來：展開列預設打開、帶 * 與「至少選一個」（非紅字）、基本分區亮紅點、公開被擋但存檔不擋', async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleBackground: "https://images.test/cover.png", roleName: '舊卡無分類', roleDetailDesc: '設定', roleWelcome: '開場', roleTag: ['自訂標籤'] });
    await mount('/cards/r1/edit');
    const row = $<HTMLButtonElement>('[aria-controls="tag-picker"]');
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(row.querySelector('.disclosure__head > .req')?.getAttribute('aria-hidden')).toBe('true');
    expect(row.querySelector('.disclosure__label .req')).toBeNull();
    expect(enMessages['editor.tags.pickNeed']).toBe('Pick one');
    expect(row.textContent).toContain(i18n.global.t('editor.tags.pickNeed'));
    expect(row.querySelector('.disclosure__state')?.classList.contains('is-alert')).toBe(false);
    expect($('.side__item:first-child .side__dot')).toBeTruthy();
    expect($('[data-checklist]').textContent).toContain(i18n.global.t('editor.required.presetTag'));
    expect($('.bar__check').textContent).toContain(i18n.global.t('editor.required.presetTag'));
    expect($<HTMLInputElement>('input[value="public"]').disabled).toBe(true);
    expect($('.visibility-missing').textContent).toContain(i18n.global.t('editor.required.presetTag'));
    expect(root.querySelector('#tag-picker [role="alert"]')).toBeNull();

    // 不擋草稿存檔
    await type($('#f-name'), '舊卡無分類（改）');
    await submit();
    expect(api.patchRoleDocument).toHaveBeenCalledWith('r1', expect.objectContaining({ roleName: '舊卡無分類（改）' }), 'tok');
  });

  it('點「還缺」：展開被手動收起的分類列、進入已提示狀態並聚焦第一個分類籤；選中任一分類即恢復可公開', async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleBackground: "https://images.test/cover.png", roleName: '待補分類', roleDetailDesc: '設定', roleWelcome: '開場', roleTag: ['自訂標籤'] });
    await mount('/cards/r1/edit');
    const row = $<HTMLButtonElement>('[aria-controls="tag-picker"]');
    row.click();
    await flush();
    expect(row.getAttribute('aria-expanded')).toBe('false');

    $<HTMLButtonElement>('.visibility-missing').click();
    await flush();
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(row.querySelector('.disclosure__state')?.classList.contains('is-alert')).toBe(true);
    expect(root.querySelector('#tag-picker [role="alert"]')?.textContent).toContain(i18n.global.t('editor.tags.pickHint'));
    expect(document.activeElement).toBe(root.querySelector('#tag-picker .chip:not(:disabled)'));

    // 收起分類列時，焦點不得停留在已隱藏的分類籤上，應回到展開列按鈕
    row.click();
    await flush();
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(root.querySelector('#tag-picker')?.hasAttribute('inert')).toBe(true);
    expect(document.activeElement).toBe(row);

    // 重新展開並選中第一個預設分類後立即清除提示並允許選公開
    row.click();
    await flush();
    $<HTMLButtonElement>('#tag-picker .chip:not(:disabled)').click();
    await flush();
    expect(root.querySelector('#tag-picker [role="alert"]')).toBeNull();
    expect(row.textContent).toContain(i18n.global.t('editor.tags.picked', { n: 1 }));
    expect(root.querySelector('.side__item:first-child .side__dot')).toBeNull();
    // 存檔後公開選項解鎖
    await submit();
    expect($<HTMLInputElement>('input[value="public"]').disabled).toBe(false);
  });

  it('標籤滿 10 個且零分類：點「編輯標籤」聚焦自訂標籤輸入框 #f-tags', async () => {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleBackground: "https://images.test/cover.png",
      roleName: '滿十個自訂',
      roleDetailDesc: '設定',
      roleWelcome: '開場',
      roleTag: Array.from({ length: 10 }, (_, i) => `自訂${i + 1}`),
    });
    await mount('/cards/r1/edit');
    const action = [...root.querySelectorAll<HTMLButtonElement>('#tag-picker button.btn')].find(
      (b) => b.textContent?.trim() === i18n.global.t('editor.tags.pickFullAction'),
    )!;
    expect(action).toBeTruthy();
    action.click();
    await flush();
    expect(document.activeElement).toBe($('#f-tags'));
  });

  it('深連結 ?section=basic&focus=tags 與伺服器回 preset_tag_required 都進已提示狀態並聚焦分類籤', async () => {
    vi.stubGlobal("innerWidth", 1440);
    api.fetchRoleDetail.mockResolvedValueOnce({ roleBackground: "https://images.test/cover.png", roleName: '深連結卡', roleDetailDesc: '設定', roleWelcome: '開場', roleTag: [] });
    await mount('/cards/r1/edit?section=basic&focus=tags');
    expect(root.querySelector('#tag-picker [role="alert"]')).not.toBeNull();
    const firstChip = root.querySelector<HTMLButtonElement>('#tag-picker .chip:not(:disabled)')!;
    expect(document.activeElement).toBe(firstChip);

    // 桌機右側試聊 iframe 非同步載入後搶走焦點時，自動拉回第一個分類籤；使用者主動按鍵後不再攔截
    const frame = root.querySelector<HTMLIFrameElement>('.rail iframe.ct__frame')!;
    expect(frame).toBeTruthy();
    frame.tabIndex = 0;
    frame.focus();
    window.dispatchEvent(new Event('blur'));
    frame.dispatchEvent(new Event('load'));
    await flush();
    expect(document.activeElement).toBe(firstChip);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    frame.focus();
    window.dispatchEvent(new Event('blur'));
    await flush();
    expect(document.activeElement).toBe(frame);

    app!.unmount();
    root.remove();
    // 本地草稿已有分類（例如過期草稿），但伺服器最後送審回 preset_tag_required：關彈層、不顯示頂部錯誤、跳分類區並提示
    api.fetchRoleDetail.mockResolvedValueOnce({ roleBackground: "https://images.test/cover.png", roleName: '過期草稿', roleDetailDesc: '設定', roleWelcome: '開場', roleTag: ['角色扮演'] });
    await mount('/cards/r1/edit');
    byText('發布').click();
    await flush();
    $<HTMLInputElement>('input[value=public]').click();
    await flush();
    $<HTMLButtonElement>('[data-visibility-apply]').click();
    await flush();
    ratingState.current!.resolve(GENERAL);
    await flush();
    await flush();
    api.registerCard.mockRejectedValueOnce(new ApiError(400, i18n.global.t('error.presetTagRequired'), 'preset_tag_required'));
    await confirmState.current!.onConfirm!({ text: '', update: { updateKind: 'minor', updateNote: '' } });
    settleConfirm(false);
    await flush();
    expect(root.querySelector('.body__scroll > .notice--error')).toBeNull();
    expect(root.querySelector('#tag-picker [role="alert"]')).not.toBeNull();
    expect(router.currentRoute.value.path).toBe('/cards/r1/edit');
    expect(document.activeElement).toBe(root.querySelector('#tag-picker .chip:not(:disabled)'));
  });

  it('編輯頁內嵌 restore_public 被伺服器回 preset_tag_required 時（本地已有分類但舊核准版缺分類），跳回「基本」分類籤並進入已提示狀態而非跳到開局', async () => {
    visibilityMocks.read.mockResolvedValueOnce({ roleBackground: "https://images.test/cover.png",
      workVisibility: visibilityPolicy({
        access: 'private',
        everPublic: true,
        revisionState: 'same',
        restorable: true,
        restoreReason: 'none',
        approvalRevision: 'a1',
        actions: ['set_private', 'set_unlisted', 'restore_public'],
      }),
    });
    visibilityMocks.change.mockRejectedValueOnce(new VisibilityError(400, { error: 'preset_tag_required' }));
    api.fetchRoleDetail.mockResolvedValueOnce({ roleBackground: "https://images.test/cover.png", roleName: '恢復公開被拒', roleDetailDesc: '設定', roleWelcome: '開場', roleTag: ['角色扮演'] });
    await mount('/cards/r1/edit');
    byText('發布').click();
    await flush();
    $<HTMLInputElement>('input[value=public]').click();
    await flush();
    $<HTMLButtonElement>('[data-visibility-apply]').click();
    await flush();
    await flush();

    expect($('.side__item[aria-current="true"]').textContent).toContain(i18n.global.t('editor.section.basic'));
    expect(root.querySelector('#tag-picker [role="alert"]')).not.toBeNull();
    expect(document.activeElement).toBe(root.querySelector('#tag-picker .chip:not(:disabled)'));
    expect($('.visibility-missing').textContent).toContain(i18n.global.t('editor.required.presetTag'));
    expect($<HTMLInputElement>('input[value=public]').disabled).toBe(true);
  });
});

it('blocks only public for a missing portrait, focuses upload without opening a picker, and clears the alert after upload',async()=>{
 api.fetchRoleDetail.mockResolvedValueOnce({roleName:'Portrait boundary',roleDetailDesc:'Persona',roleWelcome:'Opening',roleTag:['Roleplay'],roleBackgroundLandscape:'https://images.test/landscape.png',roleShareImage:'https://images.test/share.png'});
 await mount('/cards/r1/edit');
 expect($('[data-checklist]').textContent).toContain(i18n.global.t('editor.required.roleBackground'));
 expect($<HTMLInputElement>('input[value="public"]').disabled).toBe(true);
 expect($<HTMLInputElement>('input[value="private"]').disabled).toBe(false);
 expect($<HTMLInputElement>('input[value="unlisted"]').disabled).toBe(false);
 const field=$<HTMLElement>('[data-cover-field]');
 expect(field.classList.contains('is-alert')).toBe(false);
 const frame=field.querySelector<HTMLButtonElement>('.frame')!;
 const picker=vi.spyOn(field.querySelector<HTMLInputElement>('input[type=file]')!,'click');
 const jump=[...root.querySelectorAll<HTMLButtonElement>('.checklist__jump')].find(b=>b.textContent?.includes(i18n.global.t('editor.required.roleBackground')))!;
 jump.click();await flush();
 expect(document.activeElement).toBe(frame);expect(picker).not.toHaveBeenCalled();
 expect(field.classList.contains('is-alert')).toBe(true);
 expect(field.querySelector('[role=alert]')).not.toBeNull();
 await pickFile(field.querySelector<HTMLInputElement>('input[type=file]')!,new File(['synthetic png'],'cover.png',{type:'image/png'}));
 expect(field.classList.contains('is-alert')).toBe(false);
 expect(field.querySelector('[role=alert]')).toBeNull();
 expect($<HTMLInputElement>('input[value="public"]').disabled).toBe(true);
 await submit();
 expect($<HTMLInputElement>('input[value="public"]').disabled).toBe(false);
});

it('deep-links to a missing portrait without launching a file picker',async()=>{
 api.fetchRoleDetail.mockResolvedValueOnce({roleName:'Deep link',roleDetailDesc:'Persona',roleWelcome:'Opening',roleTag:['Roleplay']});
 await mount('/cards/r1/edit?section=basic&focus=cover');
 expect(document.activeElement).toBe($('[data-cover-field] .frame'));
 expect($('[data-cover-field]').classList.contains('is-alert')).toBe(true);
});


// 開場網頁存成物件、上限放寬（任務 2026-11-25-opening-page-object-storage）。
// 上限照契約：現在 524288，契約改成 100000000（100 MB）後同一份程式要都對，兩種都測。
describe("開場網頁：大頁面", () => {
  const KB = 1024;
  const MB = 1000 * 1000;
  const URL_PATH = "/open/v1/role/author-asset/opening?roleId=r1";
  const page = (bytes: number) => "<p>" + "a".repeat(bytes - 7) + "</p>";
  const pageAsset = (extra: Record<string, unknown> = {}) => ({ rules: [], mountTrigger: "", mountLayer: "over", pageMode: "sandbox", openingMode: "page", openingPage: "", status: "passed", version: 4, ...extra } as any);
  const assetBody = (n = 0) => (api.saveAuthorAsset.mock.calls[n] as unknown as [string, Record<string, unknown>])[1];
  async function openLarge(extra: Record<string, unknown>) {
    api.fetchRoleDetail.mockResolvedValueOnce({ roleName: "大首屏", roleDetailDesc: "設定", roleWelcome: "", rolePrologue: ["出發"] });
    api.fetchAuthorAsset.mockResolvedValueOnce(pageAsset(extra));
    await mount("/cards/r1/edit");
  }
  async function confirm(ok = true) {
    await flush();
    expect(confirmState.current).not.toBeNull();
    settleConfirm(ok);
    await flush();
  }
  beforeEach(() => setOpeningPageLimitsForTest({ max: 100 * MB }));
  afterEach(() => setOpeningPageLimitsForTest({ max: null }));

  it("舊上游（沒有大小與網址）：照舊在 JSON 裡送，不走上傳、不帶 openingPageClear", async () => {
    setOpeningPageLimitsForTest({ max: null });
    await openLarge({ openingPage: "<div>首屏</div>" });
    await type($("#f-opening-page"), "<div>改過</div>");
    await submit();
    expect(api.uploadOpeningPage).not.toHaveBeenCalled();
    expect(assetBody()).toMatchObject({ openingPage: "<div>改過</div>", version: 4 });
    expect(assetBody()).not.toHaveProperty("openingPageClear");
    await type($("#f-opening-page"), "");
    await submit();
    expect(assetBody(1)).toMatchObject({ openingPage: "", version: 5 });
    expect(assetBody(1)).not.toHaveProperty("openingPageClear");
  });

  it("上限 512 KB 時：超過的檔案在本機擋下，計數器與上限都以 MB 講", async () => {
    setOpeningPageLimitsForTest({ max: 512 * KB });
    await openLarge({ openingPage: "<div>首屏</div>" });
    await pickFile($("[data-opening-file-input]"), new File([page(600 * KB)], "big.html"));
    expect($("[data-opening-file-error]").textContent).toContain(i18n.global.t("editor.openingPage.errTooBig", { max: "524.3 KB" }));
    expect($<HTMLTextAreaElement>("#f-opening-page").value).toBe("<div>首屏</div>");
    await type($("#f-opening-page"), page(600 * KB));
    expect(root.textContent).toContain(i18n.global.t("editor.openingPage.tooLong", { max: "0.5" }));
    expect($("#f-opening-page-usage").textContent).toContain("/ 0.5 MB");
    await submit();
    expect(api.saveAuthorAsset).not.toHaveBeenCalled();
    expect(api.uploadOpeningPage).not.toHaveBeenCalled();
  });

  it("上游存著超過編輯門檻的頁面：顯示檔案卡、不讀內容；改其他欄位不碰開場網頁", async () => {
    await openLarge({ openingPageBytes: 5 * MB, openingPageUrl: URL_PATH });
    expect(root.querySelector("#f-opening-page")).toBeNull();
    expect($("[data-opening-file]").textContent).toContain("opening.html");
    expect($("[data-opening-file]").textContent).toContain("5 MB");
    expect($("[data-opening-file]").textContent).toContain(i18n.global.t("editor.openingPage.fileDesc"));
    expect($("#f-opening-page-usage").textContent).toContain("5 MB / 100 MB");
    expect(api.fetchOpeningPage).not.toHaveBeenCalled();
    // 有開場網頁：第一句選項以外不缺
    expect(root.querySelector("[data-opening-unsaved]")).toBeNull();
    await type($("#f-name"), "改名");
    await submit();
    expect(api.patchRoleDocument).toHaveBeenCalled();
    expect(api.saveAuthorAsset).not.toHaveBeenCalled();
    expect(api.uploadOpeningPage).not.toHaveBeenCalled();
  });

  it("超過 10 MB 多一行中性提醒，不擋存檔", async () => {
    await openLarge({ openingPageBytes: 40 * MB, openingPageUrl: URL_PATH });
    expect($("[data-opening-large]").textContent).toContain(i18n.global.t("editor.openingPage.largeHint"));
    expect(root.querySelector('[role="alert"]#f-opening-page-limit')).toBeNull();
  });

  it("上游沒內嵌、在編輯門檻內：自動讀進文字框；改了之後先原始上傳、再帶新版本送 JSON（空字串＝不變）", async () => {
    const stored = page(600 * KB);
    api.fetchOpeningPage.mockResolvedValueOnce(new Blob([stored]));
    await openLarge({ openingPageBytes: 600 * KB, openingPageUrl: URL_PATH });
    await flush();
    expect(api.fetchOpeningPage).toHaveBeenCalledWith(URL_PATH, "tok", expect.objectContaining({ total: 600 * KB }));
    expect($<HTMLTextAreaElement>("#f-opening-page").value).toBe(stored);
    // 讀進來的不算改動：只改名字就不送作者資產
    await type($("#f-name"), "改名");
    await submit();
    expect(api.saveAuthorAsset).not.toHaveBeenCalled();
    await type($("#f-opening-page"), stored + "!");
    await submit();
    expect(api.uploadOpeningPage).toHaveBeenCalledTimes(1);
    const [roleId, sent, version] = api.uploadOpeningPage.mock.calls[0];
    expect(roleId).toBe("r1");
    expect(version).toBe(4);
    expect(await (sent as Blob).text()).toBe(stored + "!");
    expect(assetBody()).toMatchObject({ openingPage: "", version: 5 });
    expect(assetBody()).not.toHaveProperty("openingPageClear");
    expect(api.uploadOpeningPage.mock.invocationCallOrder[0]).toBeLessThan(api.saveAuthorAsset.mock.invocationCallOrder[0]);
    // 存完不再是未存狀態；再存一次不重傳
    await type($("#f-name"), "再改名");
    await submit();
    expect(api.uploadOpeningPage).toHaveBeenCalledTimes(1);
  });

  it("上傳超過門檻的檔案：已有內容先確認取代，標「待儲存」；儲存先傳頁面、再送其餘的", async () => {
    await openLarge({ openingPage: "<div>首屏</div>" });
    const big = new File([page(OPENING_PAGE_EDIT_MAX_BYTES + 100)], "Big Page.HTML");
    Object.defineProperty($("[data-opening-file-input]"), "files", { value: [big], configurable: true });
    $("[data-opening-file-input]").dispatchEvent(new Event("change"));
    await confirm(true);
    expect(root.querySelector("#f-opening-page")).toBeNull();
    expect($("[data-opening-file]").textContent).toContain("opening.html");
    expect($("[data-opening-unsaved]").textContent).toBe(i18n.global.t("editor.openingPage.unsaved"));
    expect($("[data-opening-file-notice]").textContent).toBe(i18n.global.t("editor.openingPage.pickedHint"));
    await type($("#f-name"), "改名");
    await submit();
    expect(api.uploadOpeningPage).toHaveBeenCalledWith("r1", big, 4, "tok", expect.anything());
    expect(api.uploadOpeningPage.mock.invocationCallOrder[0]).toBeLessThan(api.patchRoleDocument.mock.invocationCallOrder[0]);
    expect(assetBody()).toMatchObject({ openingPage: "", version: 5, openingMode: "page" });
    expect(root.querySelector("[data-opening-unsaved]")).toBeNull();
  });

  it("不取代：原本的內容不變", async () => {
    await openLarge({ openingPage: "<div>首屏</div>" });
    await pickFile($("[data-opening-file-input]"), new File(["<p>新</p>"], "new.html"));
    await confirm(false);
    expect($<HTMLTextAreaElement>("#f-opening-page").value).toBe("<div>首屏</div>");
    expect(root.querySelector("[data-opening-unsaved]")).toBeNull();
  });

  it("門檻內的檔案進文字框、可以繼續改", async () => {
    await openLarge({});
    await pickFile($("[data-opening-file-input]"), new File(["<p>新</p>"], "new.htm"));
    expect(confirmState.current).toBeNull();
    expect($<HTMLTextAreaElement>("#f-opening-page").value).toBe("<p>新</p>");
    expect($("[data-opening-unsaved]")).not.toBeNull();
    await submit();
    expect(api.uploadOpeningPage).not.toHaveBeenCalled();
    expect(assetBody()).toMatchObject({ openingPage: "<p>新</p>" });
  });

  it("上傳失敗：原本的頁面不變、檔案留著，卡上說沒完成；再按儲存重試", async () => {
    await openLarge({});
    const big = new File([page(OPENING_PAGE_EDIT_MAX_BYTES + 100)], "big.html");
    await pickFile($("[data-opening-file-input]"), big);
    api.uploadOpeningPage.mockRejectedValueOnce(new ApiError(503, "暫時無法存檔", "temporarily_unavailable"));
    await submit();
    expect($("[data-opening-file-error]").textContent).toBe(i18n.global.t("editor.openingPage.errFail"));
    expect(api.saveAuthorAsset).not.toHaveBeenCalled();
    expect(api.patchRoleWelcome).not.toHaveBeenCalled();
    expect($("[data-opening-unsaved]")).not.toBeNull();
    api.fetchAuthorAsset.mockResolvedValueOnce(pageAsset());
    await submit();
    expect(api.uploadOpeningPage).toHaveBeenCalledTimes(2);
    expect(api.uploadOpeningPage.mock.calls[1][1]).toBe(big);
    expect(root.querySelector("[data-opening-file-error]")).toBeNull();
    expect(assetBody()).toMatchObject({ openingPage: "", version: 5 });
  });

  it.each([true, false])("reconciles a lost opening upload response only when the saved content matches: %s", async (matches) => {
    await openLarge({});
    const text = page(OPENING_PAGE_EDIT_MAX_BYTES + 100);
    const file = new File([text], "big.html", { type: "text/html" });
    await pickFile($("[data-opening-file-input]"), file);
    api.uploadOpeningPage.mockRejectedValueOnce(new ApiError(0, "Network connection lost"));
    await submit();
    expect(api.saveAuthorAsset).not.toHaveBeenCalled();

    api.fetchAuthorAsset.mockResolvedValueOnce(pageAsset({ version: 5,
      openingPageUrl: URL_PATH, openingPageBytes: file.size }));
    api.fetchOpeningPage.mockResolvedValueOnce(new Blob([matches ? text : "x" + text.slice(1)]));
    await type($("#f-name"), "Updated draft");
    await submit();

    expect(api.fetchOpeningPage).toHaveBeenCalledWith(URL_PATH, "tok", expect.anything());
    expect(api.uploadOpeningPage).toHaveBeenCalledTimes(1);
    if (matches) {
      expect(root.querySelector("[data-opening-unsaved]")).toBeNull();
      expect(api.patchRoleDocument).toHaveBeenCalled();
    } else {
      expect($("[data-opening-unsaved]")).not.toBeNull();
      expect(api.patchRoleDocument).not.toHaveBeenCalled();
    }
  });

  it("上傳可以取消：不算失敗、不存其餘的，檔案留著", async () => {
    await openLarge({});
    await pickFile($("[data-opening-file-input]"), new File([page(OPENING_PAGE_EDIT_MAX_BYTES + 100)], "big.html"));
    api.uploadOpeningPage.mockImplementationOnce((_r, _p, _v, _t, opts) => new Promise((_, reject) => {
      (opts as { signal: AbortSignal }).signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }));
    const saving = submit();
    await flush();
    expect($("[data-opening-progress]").textContent).toContain(i18n.global.t("editor.openingPage.uploading", { percent: 0 }));
    $<HTMLButtonElement>("[data-opening-cancel]").click();
    await saving;
    await flush();
    expect(root.querySelector("[data-opening-progress]")).toBeNull();
    expect(root.querySelector("[data-opening-file-error]")).toBeNull();
    expect(root.querySelector(".body__scroll > .notice--error")).toBeNull();
    expect(api.patchRoleDocument).not.toHaveBeenCalled();
    expect(api.saveAuthorAsset).not.toHaveBeenCalled();
    expect($("[data-opening-unsaved]")).not.toBeNull();
  });

  it("清除：先確認，回到空白文字框，存檔帶 openingPageClear", async () => {
    await openLarge({ openingPageBytes: 5 * MB, openingPageUrl: URL_PATH });
    $<HTMLButtonElement>("[data-opening-clear]").click();
    await confirm(false);
    expect($("[data-opening-file]")).not.toBeNull();
    $<HTMLButtonElement>("[data-opening-clear]").click();
    await confirm(true);
    expect($<HTMLTextAreaElement>("#f-opening-page").value).toBe("");
    expect($("[data-opening-file-notice]").textContent).toBe(i18n.global.t("editor.openingPage.clearedHint"));
    expect(document.activeElement?.id).toBe("f-opening-page");
    await submit();
    expect(api.uploadOpeningPage).not.toHaveBeenCalled();
    expect(assetBody()).toMatchObject({ openingPage: "", openingPageClear: true, version: 4 });
  });

  it("換成開場白時，上游存著的大頁面也要清掉", async () => {
    await openLarge({ openingPageBytes: 5 * MB, openingPageUrl: URL_PATH });
    $('[data-opening-mode="greeting"]').click();
    await flush();
    await type($("#f-welcome"), "門開了。");
    await submit();
    expect(assetBody()).toMatchObject({ openingMode: "greeting", openingPage: "", openingPageClear: true });
  });

  it("一次貼上超過門檻：換成檔案卡並說明；逐字打字不切換", async () => {
    await openLarge({ openingPage: "<div>首屏</div>" });
    const area = $<HTMLTextAreaElement>("#f-opening-page");
    const typed = page(OPENING_PAGE_EDIT_MAX_BYTES + 10);
    await type(area, typed);
    expect($<HTMLTextAreaElement>("#f-opening-page").value).toBe(typed);
    await type(area, "");
    const big = page(OPENING_PAGE_EDIT_MAX_BYTES + 10);
    const paste = new Event("paste", { cancelable: true, bubbles: true });
    Object.defineProperty(paste, "clipboardData", { value: { getData: () => big } });
    area.dispatchEvent(paste);
    await flush();
    expect(paste.defaultPrevented).toBe(true);
    expect(root.querySelector("#f-opening-page")).toBeNull();
    expect($("[data-opening-file-notice]").textContent).toBe(i18n.global.t("editor.openingPage.pasted"));
    await submit();
    expect(await (api.uploadOpeningPage.mock.calls[0][1] as Blob).text()).toBe(big);
  });

  it("預覽：檔案卡不自動讀，按「載入預覽」才讀並掛成 Blob 網址", async () => {
    const created: Blob[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => { created.push(blob as Blob); return "blob:preview"; });
    api.fetchOpeningPage.mockResolvedValueOnce(new Blob(["<h1>大頁</h1>"]));
    await openLarge({ openingPageBytes: 5 * MB, openingPageUrl: URL_PATH });
    [...root.querySelectorAll<HTMLButtonElement>(".opening [role=tab]")].find((b) => b.textContent?.trim() === i18n.global.t("editor.readme.preview"))!.click();
    await flush();
    expect(api.fetchOpeningPage).not.toHaveBeenCalled();
    expect(root.textContent).toContain(i18n.global.t("editor.openingPage.previewHint", { size: "5 MB" }));
    $<HTMLButtonElement>("[data-opening-preview-load]").click();
    await flush();
    expect(api.fetchOpeningPage).toHaveBeenCalledTimes(1);
    expect($<HTMLIFrameElement>("[data-opening-file-preview]").getAttribute("src")).toBe("blob:preview");
    expect(await created.at(-1)!.text()).toContain("<h1>大頁</h1>");
  });

  it("匯入的卡帶著超過門檻的開場網頁：變成待存檔案，建立時走原始上傳", async () => {
    const fixture = (await import("./fixtures/fengyue-cases.json")).default.cases.find((c: { name: string }) => c.name.startsWith("real export, opening-choice mode"))!;
    const big = page(OPENING_PAGE_EDIT_MAX_BYTES + 100);
    const input = JSON.parse(JSON.stringify(fixture.input).split("<div>TEST-INTRO-HTML</div>").join(big));
    await mount("/create");
    await pickFile($("input[type=file]"), new File([JSON.stringify(input)], "export.json", { type: "application/json" }));
    byText("套用到表單").click();
    await flush();
    expect(root.querySelector("#f-opening-page")).toBeNull();
    expect($("[data-opening-file]")).not.toBeNull();
    expect($("[data-opening-unsaved]")).not.toBeNull();
    await submit();
    expect(api.uploadOpeningPage).toHaveBeenCalledTimes(1);
    const [, sent, version] = api.uploadOpeningPage.mock.calls[0];
    expect(version).toBe(0);
    expect(await (sent as Blob).text()).toBe(big);
    expect(assetBody()).toMatchObject({ openingPage: "", version: 1, openingMode: "page" });
  });
});

// 還原成目前上架的內容：大開場網頁也要真的跟著還原，畫面上看到的是上架版那一份。
describe("還原上架版：大開場網頁", () => {
  const MB = 1000 * 1000;
  const KB = 1024;
  const approvedUrl = "/open/v1/role/author-asset/opening?roleId=approved-r1";
  const draftUrl = "/open/v1/role/author-asset/opening?roleId=r1";
  const asset = (extra: Record<string, unknown>) => ({ rules: [], mountTrigger: "", mountLayer: "over", pageMode: "sandbox", openingMode: "page", openingPage: "", status: "passed", version: 4, ...extra } as any);
  const role = { roleName: "大首屏", roleDetailDesc: "設定", roleWelcome: "", rolePrologue: ["出發"], language: "zh-Hant" };
  async function revert() {
    $<HTMLButtonElement>("[data-approved-restore]").click(); await flush();
    await confirmState.current!.onConfirm!({} as any); settleConfirm(true); await flush();
  }
  beforeEach(() => {
    setOpeningPageLimitsForTest({ max: 100 * MB });
    // 下載會點一個 <a download>：測試環境裡真的點下去會讓頁面導走，影響後面的測試
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    visibilityMocks.read.mockResolvedValue({ workVisibility: visibilityPolicy({ revisionState: "changed" }) });
    api.fetchRoleDetail.mockResolvedValue(role);
  });
  afterEach(() => setOpeningPageLimitsForTest({ max: null }));

  it("預覽顯示上架版的大頁面（不是草稿那份），下載讀上架版；復原回到草稿那份", async () => {
    api.fetchAuthorAsset.mockResolvedValueOnce(asset({ openingPageBytes: 3 * MB, openingPageUrl: draftUrl }))
      .mockResolvedValueOnce(asset({ openingPageBytes: 5 * MB, openingPageUrl: approvedUrl }));
    await mount("/cards/r1/edit");
    expect($("[data-opening-file]").textContent).toContain("3 MB");
    await revert();
    expect($("[data-opening-file]").textContent).toContain("5 MB");
    api.fetchOpeningPage.mockResolvedValueOnce(new Blob(["<p>上架版</p>"]));
    $<HTMLButtonElement>("[data-opening-file] [data-opening-download]").click(); await flush();
    expect(api.fetchOpeningPage).toHaveBeenLastCalledWith(approvedUrl, "tok", expect.anything());
    $<HTMLButtonElement>("[data-approved-undo]").click(); await flush();
    if (confirmState.current) { settleConfirm(true); await flush(); }
    expect($("[data-opening-file]").textContent).toContain("3 MB");
    expect(root.querySelector("[data-approved-undo]")).toBeNull();
  });

  it.each(["replace", "clear"])("saves an opening file edit after the published restore: %s", async (action) => {
    api.fetchAuthorAsset.mockResolvedValueOnce(asset({ openingPage: "<p>草稿</p>" }))
      .mockResolvedValueOnce(asset({ openingPageBytes: 5 * MB, openingPageUrl: approvedUrl }))
      .mockResolvedValueOnce(asset({ openingPageBytes: 5 * MB, openingPageUrl: draftUrl, version: 5 }));
    await mount("/cards/r1/edit");
    await revert();
    const replacement = new File(["x".repeat(2 * MB)], "replacement.html", { type: "text/html" });
    if (action === "replace") {
      await pickFile($("[data-opening-file-input]"), replacement);
    } else {
      $<HTMLButtonElement>("[data-opening-clear]").click(); await flush();
    }
    settleConfirm(true); await flush();

    await submit();
    expect(api.saveApprovedDraft).toHaveBeenCalledTimes(1);
    if (action === "replace") {
      expect(api.uploadOpeningPage).toHaveBeenCalledWith("r1", replacement, 5, "tok", expect.anything());
    } else {
      expect(api.saveAuthorAsset).toHaveBeenCalled();
      expect(api.saveAuthorAsset.mock.calls[0][1]).toMatchObject({ openingPageClear: true, version: 5 });
    }
  });

  it("restores the draft file and download after discarding a recovered restore", async () => {
    const draftAsset = asset({ openingPageBytes: 3 * MB, openingPageUrl: draftUrl });
    api.fetchAuthorAsset.mockResolvedValue(draftAsset)
      .mockResolvedValueOnce(draftAsset)
      .mockResolvedValueOnce(asset({ openingPageBytes: 5 * MB, openingPageUrl: approvedUrl }));
    await mount("/cards/r1/edit");
    await revert();
    app.unmount();
    root.remove();
    await mount("/cards/r1/edit");
    expect($("[data-opening-file]").textContent).toContain("5 MB");

    btnIn(root, i18n.global.t("editor.draftDiscard")).click(); await flush();
    expect($("[data-opening-file]").textContent).toContain("3 MB");
    api.fetchOpeningPage.mockResolvedValueOnce(new Blob(["draft"]));
    $<HTMLButtonElement>("[data-opening-file] [data-opening-download]").click(); await flush();
    expect(api.fetchOpeningPage).toHaveBeenLastCalledWith(draftUrl, "tok", expect.anything());
  });

  it("上架版的頁面在編輯門檻內但沒內嵌：從上架版讀進文字框", async () => {
    const approvedPage = "<p>" + "a".repeat(600 * KB) + "</p>";
    api.fetchAuthorAsset.mockResolvedValueOnce(asset({ openingPage: "<p>草稿</p>" }))
      .mockResolvedValueOnce(asset({ openingPageBytes: approvedPage.length, openingPageUrl: approvedUrl }));
    api.fetchOpeningPage.mockResolvedValueOnce(new Blob([approvedPage]));
    await mount("/cards/r1/edit");
    await revert();
    expect(api.fetchOpeningPage).toHaveBeenCalledWith(approvedUrl, "tok", expect.anything());
    expect($<HTMLTextAreaElement>("#f-opening-page").value).toBe(approvedPage);
  });

  it("存檔：上游整份還原（含大頁面），不另外上傳也不清除；存完顯示還原後的那份", async () => {
    api.fetchAuthorAsset.mockResolvedValueOnce(asset({ openingPage: "<p>草稿</p>" }))
      .mockResolvedValueOnce(asset({ openingPageBytes: 5 * MB, openingPageUrl: approvedUrl }))
      .mockResolvedValueOnce(asset({ openingPageBytes: 5 * MB, openingPageUrl: draftUrl, version: 5 }));
    await mount("/cards/r1/edit");
    await revert();
    await submit();
    expect(api.saveApprovedDraft).toHaveBeenCalledTimes(1);
    expect(api.uploadOpeningPage).not.toHaveBeenCalled();
    expect(api.saveAuthorAsset).not.toHaveBeenCalled();
    expect($("[data-opening-file]").textContent).toContain("5 MB");
    expect(root.querySelector("[data-approved-undo]")).toBeNull();
    // 存完之後下載讀的是這張卡自己的頁面
    api.fetchOpeningPage.mockResolvedValueOnce(new Blob(["x"]));
    $<HTMLButtonElement>("[data-opening-file] [data-opening-download]").click(); await flush();
    expect(api.fetchOpeningPage).toHaveBeenLastCalledWith(draftUrl, "tok", expect.anything());
  });
});

it("saves the author's cover mark alone without superseding a card review", async () => {
  api.fetchRoleDetail.mockResolvedValueOnce({
    roleName:"Synthetic cover",roleBackground:"https://fixture.test/cover.webp",roleDetailDesc:"Synthetic setting",language:"zh-Hant",roleTag:["R18G"],
  });
  api.fetchRoleWorldbooks.mockResolvedValueOnce([]);
  await mount("/cards/r1/edit");
  const toggle = root.querySelector<HTMLButtonElement>(".cover-field [role=switch]")!;
  expect(toggle.disabled).toBe(false);
  toggle.click();
  await nextTick();
  expect(root.querySelector(".cover-field__preview")).not.toBeNull();
  await submit();
  expect(api.registerCardIdentity).toHaveBeenCalledWith("r1","tok","arkolink",true,false);
  expect(api.beginCardEdit).not.toHaveBeenCalled();
  expect(api.patchRoleDocument).not.toHaveBeenCalled();
});
