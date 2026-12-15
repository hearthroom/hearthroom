import { expect, it, vi } from "vitest";
import { createApp } from "vue";
import { createPinia } from "pinia";
import { createRouter, createMemoryHistory } from "vue-router";
import { i18n } from "../src/lib/i18n";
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
