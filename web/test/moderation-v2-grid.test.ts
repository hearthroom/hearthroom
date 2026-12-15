import { expect, it, vi } from "vitest";
import { createApp, h, nextTick, ref } from "vue";
import { createPinia } from "pinia";
import { createRouter, createMemoryHistory } from "vue-router";
import { i18n } from "../src/lib/i18n";
import Dialog from "../src/components/ModerationDialog.vue";
import Page from "../src/pages/ModerationPage.vue";

const api=vi.hoisted(()=>({ request:vi.fn() }));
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
