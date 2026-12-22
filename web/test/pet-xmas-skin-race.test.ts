// 聖誕裝的競態（xmas2026 第三輪走查 B-2）：桌寵 start() 還沒完成時擁有清單就到了，
// watch(skinNow) 那時 pet 還是 null，什麼都沒做；start() 之後沒人再對一次服裝，整個分頁都穿平常的衣服。
import { afterEach, expect, it, vi } from "vitest";
import { createApp, defineComponent, h, nextTick } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n } from "../src/lib/i18n";

let release: () => void = () => {};
const created: string[] = [];
const skins: string[] = [];
vi.mock("../src/pet/pet-ui", () => ({
  SukiPet: class {
    constructor(o: { skin: string }) { created.push(o.skin); }
    start() { return new Promise<void>((r) => { release = r; }); }
    stop() {}
    on() {}
    setGuide() {}
    tuckAside() {}
    setSkin(s: string) { skins.push(s); return Promise.resolve(); }
  },
}));
vi.mock("../src/lib/session", () => ({ useSession: () => ({ ready: true, me: { accountNumId: 7 }, wallet: null, accessToken: async () => null }) }));
vi.mock("../src/lib/notifications", () => ({ useNotifications: () => ({ unread: 0, items: [] }), noticeText: () => "" }));
vi.mock("../src/lib/review", () => ({ useReviewer: () => ({ pending: 0 }) }));

import SukiPet from "../src/components/SukiPet.vue";
import { setOwned, setXmasMode } from "../src/lib/appearance";

let app: ReturnType<typeof createApp> | undefined;
afterEach(() => { app?.unmount(); setOwned([]); setXmasMode("off"); vi.unstubAllGlobals(); vi.useRealTimers(); localStorage.removeItem("suki.pet.xmas.7"); });

const flush = async () => { for (let i = 0; i < 5; i++) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };

it("wears the Christmas outfit when ownership arrives while she is still starting", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-25T12:00:00+08:00"));
  vi.stubGlobal("requestIdleCallback", (f: () => void) => f());
  setXmasMode("on");
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/", component: defineComponent({ render: () => h("div") }) }] });
  await router.push("/");
  app = createApp(SukiPet).use(router).use(i18n);
  app.mount(document.createElement("div"));
  await flush();
  expect(created.at(-1)).not.toBe("xmas");

  setOwned(["pet_xmas_suki"]);
  await flush();
  release();
  await flush();
  expect(skins.at(-1)).toBe("xmas");
});

it("keeps a saved outfit after the event only while owned, including a refund while running", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-08T12:00:00+08:00"));
  vi.stubGlobal("requestIdleCallback", (f: () => void) => f());
  localStorage.setItem("suki.pet.xmas.7", "1");
  setXmasMode("off");
  setOwned(["pet_xmas_suki"]);
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/", component: defineComponent({ render: () => h("div") }) }] });
  await router.push("/");
  app = createApp(SukiPet).use(router).use(i18n);
  app.mount(document.createElement("div"));
  await flush();
  release();
  await flush();
  expect(skins.at(-1)).toBe("xmas");
  setOwned([]);
  await flush();
  expect(skins.at(-1)).not.toBe("xmas");
});
