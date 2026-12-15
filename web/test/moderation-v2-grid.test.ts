import { expect, it, vi } from "vitest";
import { createApp, h, nextTick, ref } from "vue";
import { createPinia } from "pinia";
import { createRouter, createMemoryHistory } from "vue-router";
import { i18n } from "../src/lib/i18n";
import { confirmState, settleConfirm } from "../src/lib/confirm";
import Dialog from "../src/components/ModerationDialog.vue";
import Page from "../src/pages/ModerationPage.vue";

const api=vi.hoisted(()=>({ request:vi.fn(), moderation:vi.fn() }));
vi.mock("../src/lib/moderation",()=>({moderationRequest:api.moderation}));
vi.mock("../src/lib/community",async original=>({...await original<object>(),communityRequest:api.request}));
vi.mock("../src/lib/session",()=>({useSession:()=>({me:{accountNumId:2},accessToken:async()=>"fixture"})}));
vi.mock("../src/lib/review",()=>({useReviewer:()=>({refresh:vi.fn(),reviewer:true,role:"reviewer",pending:1})}));

it("restarts the localized proposal list without the old cursor when the next page emptied",async()=>{
  const row={id:"p",name:"Sample",cardId:42,version:"v1",action:"delete",status:"pending",createdAt:1};
  api.request.mockImplementation(async(path:string)=>{
    if(path==="/moderation/capabilities")return {moderationV2:true};
    return path.includes("cursor=")?{items:[]}:{items:[row],nextCursor:"123:next"};
  });
  const router=createRouter({history:createMemoryHistory(),routes:[{path:"/review/cases",component:Page,meta:{managementTab:"cases"}}]});
  await router.push("/review/cases");
  const el=document.createElement("div");
  document.body.append(el);
  const app=createApp(Page).use(createPinia()).use(router).use(i18n);
  try {
    app.mount(el);
    await vi.waitFor(()=>expect(el.querySelector("[data-case]")).toBeTruthy());
    el.querySelector<HTMLButtonElement>(".work-pager button:last-child")!.click();
    await vi.waitFor(()=>expect(el.querySelector(".work-empty button")).toBeTruthy());
    expect(api.request.mock.calls.at(-1)?.[0]).toContain("cursor=123%3Anext");
    el.querySelector<HTMLButtonElement>(".work-empty button")!.click();
    await vi.waitFor(()=>expect(el.querySelector("[data-case]")).toBeTruthy());
    const path=api.request.mock.calls.at(-1)?.[0];
    expect(path).not.toContain("cursor=");
    expect(path).toContain("lang=zh-Hant");
  } finally { app.unmount();el.remove(); }
});

it("keeps Escape inside the reading dialog after the submitted action disappears",async()=>{
  const busy=ref(false), submitted=ref(false), close=vi.fn();
  const app=createApp({render:()=>h(Dialog,{reading:true,title:"Case",busy:busy.value,onClose:close},
    ()=>submitted.value?null:h("button",{id:"withdraw"},"Withdraw"))}).use(i18n);
  try {
    app.mount(document.createElement("div"));
    document.querySelector<HTMLButtonElement>("#withdraw")!.focus();
    busy.value=true;
    await nextTick();
    submitted.value=true;
    busy.value=false;
    await nextTick();
    expect(document.activeElement).toBe(document.querySelector(".work-detail .btn--icon"));
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));
    expect(close).toHaveBeenCalledOnce();
  } finally { app.unmount(); }
});

it.each([[true,false],[true,true],[false,false],[false,true]])("explains re-review and its confirmation for v2=%s frozen=%s",async(v2,frozenOnly)=>{
  const card={id:"42",cardNumber:42,name:"Sample",version:"v1",tags:[],status:"approved",reopen:{state:"available",frozenOnly}};
  api.request.mockImplementation(async(path:string)=>path==="/moderation/capabilities"?{moderationV2:v2}:
    !v2?null:{cardId:42,availability:"unavailable",actions:[],detail:null});
  api.moderation.mockImplementation(async(path:string)=>path.startsWith("/cards?")?{items:[card]}:{card,cases:[],events:[],reviews:[]});
  const router=createRouter({history:createMemoryHistory(),routes:[{path:"/review/cards",component:Page,meta:{managementTab:"cards"}}]});
  await router.push("/review/cards?q=42");
  const app=createApp(Page).use(createPinia()).use(router).use(i18n);
  try {
    app.mount(document.createElement("div"));
    await vi.waitFor(()=>expect(document.querySelector("#case-action")).toBeTruthy());
    const select=document.querySelector<HTMLSelectElement>("#case-action")!;
    select.value="reopen";select.dispatchEvent(new Event("change"));await nextTick();
    const legacy=frozenOnly?"moderation.proposal.reopenFrozen":"moderation.proposal.reopen";
    const action=i18n.global.t("moderationV2.make_private");
    const body=document.querySelector(".work-detail")!.textContent;
    expect(body).toContain(v2?action:i18n.global.t(legacy));
    if(v2)expect(body).not.toContain(i18n.global.t(legacy));
    const input=document.querySelector<HTMLTextAreaElement>("#card-reason")!;
    input.value="Fixture";input.dispatchEvent(new Event("input"));await nextTick();
    document.querySelector<HTMLButtonElement>(".work-submit")!.click();
    const message=confirmState.current?.message;
    expect(message).toContain(v2?action:i18n.global.t(frozenOnly?legacy:"moderation.effect.reopen"));
    if(v2)expect(message).not.toContain(i18n.global.t(legacy));
  } finally { settleConfirm(false);app.unmount(); }
});

it("shows the migration label only for explicitly migrated cases in work history across all five locales",async()=>{
  const {applyLocale}=await import("../src/lib/i18n");
  const card={id:"42",cardNumber:42,name:"Sample",version:"v1",tags:[],status:"approved"};
  const row={action:"suspend",status:"dismissed",reason:"same reason",createdAt:1};
  const cases=[{...row,id:"moved",migrated:true},{...row,id:"ordinary"},{...row,id:"invalid",migrated:"true"}];
  api.request.mockImplementation(async(path:string)=>path==="/moderation/capabilities"?{moderationV2:true}:
    {cardId:42,availability:"unavailable",actions:[],detail:null});
  api.moderation.mockImplementation(async(path:string)=>path.startsWith("/cards?")?{items:[card]}:{card,cases,events:[],reviews:[]});
  const router=createRouter({history:createMemoryHistory(),routes:[{path:"/review/cards",component:Page,meta:{managementTab:"cards"}}]});
  await router.push("/review/cards?q=42");
  const app=createApp(Page).use(createPinia()).use(router).use(i18n);
  try {
    app.mount(document.createElement("div"));
    const rows=()=>[...document.querySelectorAll(".work-timeline li")].map(el=>el.textContent);
    await vi.waitFor(()=>expect(rows()).toHaveLength(3));
    for(const locale of ["zh-Hant","zh-Hans","en","ja","ko"]){
      await applyLocale(locale);await nextTick();
      const key="cardModeration.action.migrated_private";
      expect(i18n.global.te(key,locale)).toBe(true);
      const [migrated,ordinary,invalid]=rows();
      expect(i18n.global.t(key)).toBe(i18n.global.t("cardModeration.action.made_private"));
      expect(document.querySelector(".work-timeline strong")?.textContent).toBe(i18n.global.t(key));
      expect(migrated?.split(i18n.global.t(key))).toHaveLength(2);
      expect(migrated).toContain(i18n.global.t(key));
      expect(migrated).not.toContain(i18n.global.t("moderation.status.dismissed"));
      for(const text of [ordinary,invalid])expect(text).toContain(i18n.global.t("moderation.status.dismissed"));
    }
  } finally { app.unmount();await applyLocale("zh-Hant"); }
});

it.each([
  {v2:true,status:"approved",privateBadge:false,reviewerDeleted:true},
  {v2:true,status:"unshared",privateBadge:true},
  {v2:true,status:"approved",privateBadge:false},
  {v2:false,status:"unshared",privateBadge:false},
])("labels exact card matches in the grid, accessible status and dialog for v2=$v2 status=$status deleted=$reviewerDeleted",async({v2,status,privateBadge,reviewerDeleted=false})=>{
  const card={id:"73",cardNumber:73,name:"Sample",version:"v1",tags:[],status,reviewerDeleted,publicBlocked:reviewerDeleted,boardHidden:reviewerDeleted};
  api.request.mockImplementation(async(path:string)=>path==="/moderation/capabilities"?{moderationV2:v2}:
    !v2?null:{cardId:73,availability:"unavailable",actions:[],detail:null});
  api.moderation.mockImplementation(async(path:string)=>path.startsWith("/cards?")?{items:[card]}:{card,cases:[],events:[],reviews:[]});
  const router=createRouter({history:createMemoryHistory(),routes:[{path:"/review/cards",component:Page,meta:{managementTab:"cards"}}]});
  await router.push("/review/cards?q=73");
  const app=createApp(Page).use(createPinia()).use(router).use(i18n);
  const el=document.createElement("div");
  try {
    app.mount(el);
    await vi.waitFor(()=>expect(document.querySelector(".work-detail header")).toBeTruthy());
    const label=i18n.global.t(reviewerDeleted?"moderationV2.deleted":privateBadge?"visibility.badge.madePrivate":"moderation.listed");
    expect(el.querySelector(".work-item .tile-status")?.textContent).toBe(label);
    const flags=el.querySelector(".work-item .tile-flags");
    expect(flags?.textContent?.trim()).toBe(reviewerDeleted||privateBadge?label:"");
    if(privateBadge)expect(flags?.querySelector(".chip")?.getAttribute("aria-hidden")).toBe("true");
    expect(document.querySelector(".work-detail header .chip")?.textContent).toBe(reviewerDeleted||privateBadge||!v2?label:undefined);
    if(privateBadge)expect(document.querySelector(".work-detail")?.textContent).not.toContain(i18n.global.t("moderation.listed"));
  } finally { app.unmount(); }
});
