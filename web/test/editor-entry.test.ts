import { afterEach, expect, it, vi } from "vitest";
import { createApp, nextTick } from "vue";
import { onBeforeRouteLeave } from "vue-router";

const mocks = vi.hoisted(() => {
  // The test storage setup imports provider capabilities before the site mock.
  vi.resetModules();
  return { loadEditor: vi.fn(), me: { accountNumId: 1 } as object | null };
});
vi.mock("@stage-site", () => ({ stageAvailable: true, stageSite: {
  loadEditor: mocks.loadEditor, loadPlay: vi.fn(), loadReview: vi.fn(), loadWorkshopEditor: vi.fn(),
} }));
vi.mock("../src/lib/session", () => ({
  useSession: () => ({ restore: async () => {}, me: mocks.me }),
}));
vi.mock("../src/lib/track", () => ({ track() {}, setSurface() {}, currentSurface: () => "" }));
vi.mock("../src/pages/BoardPage.vue", () => ({ default: { template: "<div />" } }));
vi.mock("../src/pages/RootPage.vue", () => ({ default: { template: "<div />" } }));
vi.mock("../src/pages/LoginPage.vue", () => ({ default: { template: "<div />" } }));

import { router } from "../src/router";
import LocaleSwitch from "../src/components/LocaleSwitch.vue";
import { i18n } from "../src/lib/i18n";

const target = "/zh-Hans/cards/100001/edit?provider=arkolink#opening";
let app: ReturnType<typeof createApp> | undefined;
afterEach(() => {
  vi.useRealTimers();
  app?.unmount();
  app = undefined;
  mocks.me = { accountNumId: 1 };
  mocks.loadEditor.mockReset();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

async function open(path: string) {
  await router.push(path);
  const host = document.createElement("div");
  app = createApp({ components: { LocaleSwitch }, template: "<LocaleSwitch /><RouterView />" });
  app.use(i18n).use(router).mount(host);
  await nextTick();
  return host;
}

it("keeps the editor URL and language on failure, including after a language switch and retry", async () => {
  mocks.loadEditor.mockRejectedValue(new Error("editor module init failed"));
  const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
  const host = await open(target);
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).toBeTruthy());
  expect(router.currentRoute.value.fullPath).toBe(target);
  expect(host.querySelector(".lang__label")?.textContent).toBe("简体中文");
  for (const code of ["zh-Hant", "zh-Hans"]) {
    host.querySelector<HTMLButtonElement>(".lang__btn")!.click();
    await nextTick();
    host.querySelector<HTMLButtonElement>(`button[lang="${code}"]`)!.click();
    const expected = code === "zh-Hant" ? target.slice("/zh-Hans".length) : target;
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe(expected));
  }
  host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
  expect(reload).toHaveBeenCalledOnce();
  expect(location.pathname + location.search + location.hash).toBe(target);
});

it("shows progress while loading and retains the editor's unsaved-change guard", async () => {
  let finish!: (mod: unknown) => void;
  mocks.loadEditor.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const host = await open("/en/create");
  expect(host.querySelector('[role="status"]')).toBeTruthy();
  finish({ default: { setup() { onBeforeRouteLeave(() => false); }, template: "<div>fixture editor</div>" } });
  await vi.waitFor(() => expect(host.textContent).toContain("fixture editor"));
  await router.push("/en");
  expect(router.currentRoute.value.path).toBe("/en/create");
});

it("still sends signed-out authors to login with the original editor destination", async () => {
  mocks.me = null;
  mocks.loadEditor.mockResolvedValue({ default: { template: "<div />" } });
  await open(target);
  expect(router.currentRoute.value.path).toBe("/zh-Hans/login");
  expect(router.currentRoute.value.query.returnTo).toBe(target);
});

it("offers reload on a stalled import, then shows the editor if it finishes", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let finish!: (mod: unknown) => void;
  mocks.loadEditor.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const host = await open(target);
  expect(host.querySelector('[role="status"] button')).toBeNull();
  await vi.advanceTimersByTimeAsync(15_000);
  expect(host.querySelector('[role="status"] button')).toBeTruthy();
  finish({ default: { template: "<div>ready</div>" } });
  await nextTick();
  await nextTick();
  expect(host.querySelector('[role="status"]')).toBeNull();
  expect(host.textContent).toContain("ready");
});

it("keeps a failed chunk on the same card and never reloads twice within the cooldown", async () => {
  const assign = vi.spyOn(window.location, "assign").mockImplementation(() => {});
  mocks.loadEditor.mockRejectedValue(new Error("Failed to fetch dynamically imported module"));
  await open(target);
  await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(location.href));
  await router.push("/zh-Hans");
  await router.push(target);
  await nextTick();
  expect(assign).toHaveBeenCalledOnce();
});
