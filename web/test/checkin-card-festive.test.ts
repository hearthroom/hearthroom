/** 「我的」頁的簽到卡：節日期間寶箱換成禮盒圖，字也說禮物；關著照平常（ui-sim-test W-11） */
import { afterEach, expect, it, vi } from "vitest";
import { createApp, nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n } from "../src/lib/i18n";
import { useCheckin } from "../src/lib/checkin-store";
import { setXmasMode } from "../src/lib/appearance";
import CheckinCard from "../src/components/checkin/CheckinCard.vue";

afterEach(() => { setXmasMode("off"); vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

it("says gift instead of chest while the festive art is on", async () => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-12-24T12:00:00+08:00"));
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 404, headers: { "Content-Type": "application/json" } }));
  const pinia = createPinia(); setActivePinia(pinia);
  const store = useCheckin();
  store.panel = { checkin: { todayClaimed: false, streak: 0 }, today: { claims: [] } } as any;
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:p(.*)*", component: { template: "<div />" } }] });
  await router.push("/");
  const el = document.createElement("div"); document.body.append(el);
  setXmasMode("off");
  createApp(CheckinCard).use(pinia).use(router).use(i18n).mount(el);
  await nextTick();
  expect(el.textContent).toContain(i18n.global.t("me.checkin.todo"));
  expect(el.textContent).toContain(i18n.global.t("me.checkin.streak.none"));
  setXmasMode("on");
  await nextTick();
  expect(el.textContent).toContain(i18n.global.t("me.checkin.todo.xmas"));
  expect(el.textContent).toContain(i18n.global.t("me.checkin.streak.none.xmas"));
});
