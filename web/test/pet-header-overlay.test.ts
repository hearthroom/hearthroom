// 頁首選單開著時（headerOverlays），被蓋住的頁面不接焦點與點擊：App 把 inert 傳給桌寵，
// 但 SukiPet 的根是 Teleport，屬性落不下去（Vue 警告 Extraneous non-props attributes (inert)）。
// 她要掛在一層會收到 inert 的容器裡；她自己淡出用的 inert 照舊放在她身上，兩者不互相蓋掉。
import { afterEach, expect, it, vi } from "vitest";
import { createApp, defineComponent, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n } from "../src/lib/i18n";

let parent: HTMLElement | null = null;
vi.mock("../src/pet/pet-ui", () => ({
  SukiPet: class {
    async start(p: HTMLElement) { parent = p; }
    stop() {}
    on() {}
    setGuide() {}
    tuckAside() {}
    setSkin() { return Promise.resolve(); }
  },
}));
vi.mock("../src/lib/session", () => ({ useSession: () => ({ ready: true, me: null, wallet: null, accessToken: async () => null }) }));
vi.mock("../src/lib/notifications", () => ({ useNotifications: () => ({ unread: 0, items: [] }), noticeText: () => "" }));
vi.mock("../src/lib/review", () => ({ useReviewer: () => ({ pending: 0 }) }));

import SukiPet from "../src/components/SukiPet.vue";

let app: ReturnType<typeof createApp> | undefined;
afterEach(() => { app?.unmount(); parent = null; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("puts the desk pet under the header-menu inert, without an extraneous-attribute warning", async () => {
  vi.stubGlobal("requestIdleCallback", (f: () => void) => f());
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const overlay = ref(false);
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/", component: defineComponent({ render: () => h("div") }) }] });
  await router.push("/");
  app = createApp({ render: () => h(SukiPet, { inert: overlay.value }) }).use(router).use(i18n);
  app.config.warnHandler = (msg) => console.warn(msg);
  app.mount(document.createElement("div"));
  for (let i = 0; i < 5; i++) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); }
  expect(parent).not.toBeNull();
  const pet = document.createElement("div"); parent!.append(pet);
  expect(pet.closest("[inert]")).toBeNull();
  overlay.value = true; await nextTick();
  expect(pet.closest("[inert]")).not.toBeNull();
  overlay.value = false; await nextTick();
  expect(pet.closest("[inert]")).toBeNull();
  expect(warn.mock.calls.flat().join(" ")).not.toMatch(/Extraneous non-props attributes/);
});
