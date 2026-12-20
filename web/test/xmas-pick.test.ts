import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";

const session = vi.hoisted(() => ({ me: null as null | { id: string } }));
vi.mock("../src/lib/session", () => ({
  useSession: () => ({ get me() { return session.me; }, accessToken: async () => (session.me ? "test" : null) }),
}));

import { i18n } from "../src/lib/i18n";
import { setOwned, setXmasMode } from "../src/lib/appearance";
import XmasPick from "../src/components/XmasPick.vue";
import boardSource from "../src/pages/BoardPage.vue?raw";

/** 首頁的聖誕精選：開關關著不打 API 也不畫；開著照伺服器的名次畫，名次中間有空號（限制級不上首頁）就說明。 */
let app: App | null = null, host: HTMLElement;
let body: unknown;
const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }));
const settle = async () => { for (let i = 0; i < 6; i++) { await nextTick(); await new Promise((r) => setTimeout(r, 0)); } };
const card = (num: number) => ({
  id: String(num), roleId: `role-${num}`, num, zone: "zh", name: `卡${num}`, summary: "", names: { zh: `卡${num}`, en: "", ja: "", ko: "" }, summaries: { zh: "", en: "", ja: "", ko: "" },
  avatarUrl: null, backgroundUrl: null, slug: null, tags: [], author: { handle: null, accountNumId: 7, name: "月光", avatar: "" },
  talkNum: 0, followNum: 0, trending: 0, registeredAt: 0, syncedAt: 0, provider: "arkolink", rating: null,
});

beforeEach(() => {
  i18n.global.locale.value = "zh-Hant" as never;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-25T08:00:00+08:00"));
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
  session.me = null;
  setOwned([]);
});
afterEach(() => { app?.unmount(); app = null; host?.remove(); setXmasMode("off"); vi.useRealTimers(); vi.unstubAllGlobals(); });

async function mount() {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:p(.*)*", component: { render: () => null } }] });
  await router.push("/"); await router.isReady();
  host = document.body.appendChild(document.createElement("div"));
  app = createApp(XmasPick);
  app.use(router).use(i18n).mount(host);
  await settle();
}

it("switch off: no request, nothing drawn", async () => {
  setXmasMode("off");
  await mount();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(host.textContent).toBe("");
});

it("does not ask for standings during signup", async () => {
  vi.setSystemTime(new Date("2026-12-25T07:59:59+08:00"));
  setXmasMode("on");
  await mount();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(host.textContent).toBe("");
});

it("live standings keep the real ranks and explain a skipped adult card", async () => {
  setXmasMode("on");
  body = { phase: "live", items: [{ rank: 2, card: card(100002) }, { rank: 3, card: card(100003) }] };
  await mount();
  expect(String(fetchMock.mock.calls[0]![0])).toBe("/v1/xmas2026/pick?lang=zh");
  expect(host.querySelector("h2")?.textContent).toBe("聖誕精選");
  expect(host.textContent).toContain("目前熱度");
  expect(host.textContent).toContain("前 10 名");
  expect([...host.querySelectorAll(".card__rank")].map((el) => el.textContent)).toEqual(["2", "3"]);
  expect(host.textContent).toContain("限制級作品照常排名與得獎");
});

it("results phase with nothing skipped, and an empty live list guides instead of disappearing", async () => {
  setXmasMode("on");
  body = { phase: "final", items: [{ rank: 1, card: card(100001) }] };
  await mount();
  expect(host.textContent).toContain("得獎結果");
  expect(host.textContent).not.toContain("限制級");
  app!.unmount(); host.remove();
  body = { phase: "live", items: [] };
  await mount();
  expect(host.textContent).toContain(i18n.global.t("xmasPick.empty"));
  expect(i18n.global.t("xmasPick.empty")).toContain("已報名的卡片");
});

it("preview: only a preview member (admin or internal account) loads it, signed in", async () => {
  setXmasMode("preview");
  session.me = { id: "member" };
  setOwned([], false);
  await mount();
  expect(fetchMock).not.toHaveBeenCalled();
  app!.unmount(); host.remove();
  setOwned([], true);
  body = { phase: "live", items: [{ rank: 1, card: card(100001) }] };
  await mount();
  expect((fetchMock.mock.calls[0]![1]!.headers as Record<string, string>).Authorization).toBe("Bearer test");
  expect(host.querySelector("h2")?.textContent).toBe("聖誕精選");
});

it("hidden after the showcase ends, and only on the board's first page", async () => {
  setXmasMode("on");
  vi.setSystemTime(new Date("2027-01-15T04:00:00+08:00"));
  await mount();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(boardSource).toContain(`<XmasPick v-if="offset === 0 && mode === 'cards'" />`);
});
