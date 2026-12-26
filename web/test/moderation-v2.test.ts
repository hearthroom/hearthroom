import { afterEach, expect, it, vi } from "vitest";
import { createApp, h, nextTick, reactive, type App } from "vue";
import { i18n } from "../src/lib/i18n";
import { confirmState, settleConfirm } from "../src/lib/confirm";
import CaseView from "../src/components/ModerationCaseView.vue";
import Deleted from "../src/components/ModerationDeleted.vue";
const api = vi.hoisted(() => ({ communityRequest: vi.fn() }));
vi.mock("../src/lib/community", () => api);
const session = reactive({ me: { accountNumId: 7 }, accessToken: async () => "test" });
vi.mock("../src/lib/session", () => ({ useSession: () => session }));
const el = document.createElement("div");
let app: App;
const base = { cardId: 42, version: "v1", expectedEpoch: 3, name: "Fixture", actions: ["delete","make_private"] };
const snapshot = {
  ...base, availability:"available",proposalId:"p", detail: { document: { roleName:"Fixture", roleTag:"[]", roleDetailDesc: "version one" },
  greetings:{ welcome:"", alternates:[], prologue:[] }, authorAsset:{rules:[]}, worldbook:null, costProfile:{} },
};
const proposal = { ...base, id:"p", status:"pending", action:"delete", createdBy:"洛璃", reason:"test", createdAt:1, canApprove:true, canReject:true, createdByMe:false };
afterEach(() => { app?.unmount(); settleConfirm(false); api.communityRequest.mockReset(); session.me.accountNumId=7; });
function mount(props: object) {
  app=createApp({render:()=>h(CaseView,{...props})}).use(i18n);
  app.mount(el);
}
it("ignores late report responses and clears the sealed version on identity change",async()=>{
  const props=reactive({cardId:"42",groupId:"g",reportId:"a",version:"v1",editable:false});
  let late!:(v:unknown)=>void;
  api.communityRequest.mockImplementationOnce(()=>new Promise(resolve=>{late=resolve})).mockResolvedValueOnce({...snapshot,reportId:"b",reportGroupId:"g"});
  mount(props);
  await vi.waitFor(()=>expect(api.communityRequest).toHaveBeenCalledTimes(1));
  props.reportId="b";
  await vi.waitFor(()=>expect(el.textContent).toContain("version one"));
  late({...snapshot,reportId:"a",reportGroupId:"g",detail:{...snapshot.detail,document:{...snapshot.detail.document,roleDetailDesc:"wrong report"}}});
  await nextTick();await nextTick();
  expect(el.textContent).not.toContain("wrong report");
  expect(el.querySelector("[data-propose]")).toBeNull();
  session.me.accountNumId=8;
  await nextTick();
  expect(el.textContent).not.toContain("version one");
});
it("ties approval to the viewed version, confirms deletion and clears private data on conflict",async()=>{
  api.communityRequest.mockResolvedValueOnce({...snapshot,proposal}).mockRejectedValueOnce({status:409});
  mount({cardId:"42",proposal});
  await vi.waitFor(()=>expect(el.querySelector<HTMLButtonElement>("[data-decision=approve]")?.disabled).toBe(false));
  el.querySelector<HTMLButtonElement>('[data-decision=approve]')!.click();
  expect(confirmState.current?.danger).toBe(true);
  expect(confirmState.current?.focusCancel).toBe(true);
  settleConfirm(true);
  await vi.waitFor(()=>expect(el.querySelector('[role=alert]')).toBeTruthy());
  expect(api.communityRequest.mock.calls[1][3]).toMatchObject({decision:"approve",expectedVersion:"v1",expectedEpoch:3});
  expect(el.textContent).not.toContain("version one");
  expect(el.querySelector("[data-decision]")).toBeNull();
});
it("does not let a stale version pass even if a row used to be actionable",async()=>{
  api.communityRequest.mockResolvedValueOnce({...snapshot,proposal,version:"v2"});
  mount({cardId:"42",proposal});
  await vi.waitFor(()=>expect(el.querySelector('[role=alert]')).toBeTruthy());
  expect(el.querySelector<HTMLButtonElement>('[data-decision=approve]')?.disabled).toBe(true);
  expect(el.textContent).not.toContain("version one");
});
it("checks removal expiry again when confirming",async()=>{
  const clock=vi.spyOn(Date,"now").mockReturnValue(1200);
  try {
    api.communityRequest.mockResolvedValue({items:[{...base, cardNumber:42,state:"hidden",removalId:"r",expiresAt:1400,hiddenAt:100,canRestore:true}]});
    app=createApp(Deleted).use(i18n);app.mount(el);
    await vi.waitFor(()=>expect(el.querySelector("[data-restore]")).toBeTruthy());
    el.querySelector<HTMLButtonElement>("[data-restore]")!.click();
    clock.mockReturnValue(1400);
    settleConfirm(true);
    await nextTick();await nextTick();
    expect(api.communityRequest).toHaveBeenCalledTimes(1);
    expect(el.querySelector("[role=alert]")).toBeTruthy();
  } finally { clock.mockRestore(); }
});

it("loads the actual staff labels and placeholders in all five locales", async()=>{
  const {applyLocale}=await import("../src/lib/i18n");
  try {
    for (const [language,label] of Object.entries({"zh-Hant":"駁回提案","zh-Hans":"驳回提案",en:"Reject",ja:"提案を却下",ko:"제안 반려"})) {
      await applyLocale(language);
      expect(i18n.global.t("moderationV2.reject")).toBe(label);
      for (const key of ["reopen","reopenFrozen","frozenDecide","arbReopen","delistGuide","failed","failedEffect","failedReward","failedConflict"]) {
        expect(i18n.global.te("moderationV2."+key,language)).toBe(true);
      }
      const action=i18n.global.t("moderationV2.make_private");
      const works=i18n.global.t("moderation.tab.cards");
      const guide=i18n.global.t("moderationV2.delistGuide",{action,works});
      expect(guide).toContain(action);
      expect(guide).toContain(works);
      expect(guide).not.toMatch(/暫停公開|暂停公开|Suspend public access|公開を一時停止|공개 접근 일시 중지/i);
      expect(i18n.global.t("moderationV2.byPrivate",{name:"Fixture"})).toContain("Fixture");
    }
  } finally { await applyLocale("zh-Hant"); }
});

it("keeps a report proposal tied to the selected receipt, never copies the private reason to the author",async()=>{
  api.communityRequest.mockResolvedValueOnce({...snapshot,reportId:"a",reportGroupId:"g"}).mockResolvedValueOnce({...proposal,createdByMe:true});
  mount({cardId:"42",groupId:"g",reportId:"a",version:"v1",editable:true});
  await vi.waitFor(()=>expect(el.querySelector("[data-propose=delete]")).toBeTruthy());
  el.querySelector<HTMLButtonElement>("[data-propose=delete]")!.click();
  await nextTick();
  const reason=el.querySelector("textarea")!;
  reason.value="For reviewers only";
  reason.dispatchEvent(new Event("input"));
  await nextTick();
  el.querySelector("form")!.dispatchEvent(new Event("submit",{cancelable:true}));
  expect(confirmState.current?.message).toContain("For reviewers only");
  settleConfirm(true);
  await vi.waitFor(()=>expect(api.communityRequest).toHaveBeenCalledTimes(2));
  expect(api.communityRequest.mock.calls[1][3]).toMatchObject({cardId:42,reportGroupId:"g",reportId:"a",action:"delete",
    expectedEpoch:3,expectedVersion:"v1",authorNote:"",reason:"For reviewers only"});
  expect(el.querySelector("[data-decision],[data-propose]")).toBeNull();
});

it("uses the decision rights returned with the sealed view instead of the cached grid row",async()=>{
  api.communityRequest.mockResolvedValueOnce({...snapshot,proposal:{...proposal,canApprove:false,readOnlyReason:"version_changed"}});
  mount({cardId:"42",proposal});
  await vi.waitFor(()=>expect(el.textContent).toContain("version one"));
  expect(el.querySelector<HTMLButtonElement>("[data-decision=approve]")?.disabled).toBe(true);
  expect(el.querySelector<HTMLButtonElement>("[data-decision=reject]")?.disabled).toBe(false);
});
it("never labels a receipt with an unrelated proposal version",async()=>{
  api.communityRequest.mockResolvedValueOnce({...snapshot,reportId:"a",reportGroupId:"g",proposal:{...proposal,version:"v8",reason:"another case"}});
  mount({cardId:"42",groupId:"g",reportId:"a",version:"v1",editable:true});
  await vi.waitFor(()=>expect(el.textContent).toContain("version one"));
  expect(el.querySelector(".reader")?.textContent).toContain("v1");
  expect(el.textContent).not.toContain("another case");
  expect(el.querySelector("[data-propose]")).toBeNull();
});
it("does not restore the proposer withdrawal control from a cached row after denial",async()=>{
  api.communityRequest.mockRejectedValue({status:403});
  mount({cardId:"42",proposal:{...proposal,createdByMe:true,canWithdraw:true}});
  await vi.waitFor(()=>expect(el.querySelector("[role=alert]")).toBeTruthy());
  expect(el.textContent).not.toContain("撤回提案");
  expect(el.textContent).not.toContain("洛璃");
});

it("never shows a snapshot when the report has no recorded edition",async()=>{
  api.communityRequest.mockResolvedValueOnce({...snapshot,reportId:"a",reportGroupId:"g"});
  mount({cardId:"42",groupId:"g",reportId:"a",version:"",editable:true});
  await vi.waitFor(()=>expect(el.querySelector('[role=alert]')).toBeTruthy());
  expect(el.textContent).not.toContain("version one");
  expect(el.querySelector("[data-propose]")).toBeNull();
});
it("says a failed decision did not take effect, and why",async()=>{
  for (const [code,key] of [["card_reward_public_locked","failedReward"],["work_access_conflict","failedConflict"],["failed",""]]) {
    api.communityRequest.mockResolvedValueOnce({...proposal,status:"failed",canApprove:false,canReject:false,readOnlyReason:code});
    mount({cardId:"42",proposal:{...proposal,status:"failed"}});
    await vi.waitFor(()=>expect(el.querySelector("[data-failed]")).toBeTruthy());
    const notice=el.querySelector("[data-failed]")!;
    expect(notice.classList.contains("notice--error")).toBe(true);
    expect(notice.getAttribute("role")).toBe("alert");
    expect(notice.textContent).toContain(i18n.global.t("moderationV2.failedEffect"));
    if (key) expect(notice.textContent).toContain(i18n.global.t("moderationV2."+key));
    expect(notice.textContent).not.toContain("moderationV2.");
    app.unmount();
  }
});
