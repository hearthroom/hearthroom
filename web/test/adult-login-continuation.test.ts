import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, reactive } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n } from "../src/lib/i18n";
import AdultLoginContinuation from "../src/components/AdultLoginContinuation.vue";
import { rememberAdultIntent } from "../src/lib/adult-intent";

const fixtures = vi.hoisted(() => ({
  setting: vi.fn(async () => ({ showNsfw: true, ageVerified: true, adultConsent: true })),
  session: { ready: true, me: { accountNumId: 1 }, restoreError: false, accessToken: async () => "fixture",
    profile: { showNsfw: false, ageVerified: false, adultConsent: false, countryRegion: "TW" } },
}));
vi.mock("../src/lib/session", async () => {
  const { reactive } = await import("vue");
  return { useSession: () => reactive(fixtures.session) };
});
vi.mock("../src/lib/api", () => ({ updateSiteSettings: fixtures.setting }));
const session = reactive(fixtures.session);
const target = "/cards/1?mode=share";
const view = { template: "<div />" };
let app: ReturnType<typeof createApp> | undefined;
let root: HTMLElement | undefined;

beforeEach(() => {
  sessionStorage.clear();
  Object.assign(session.profile, { showNsfw: false, ageVerified: false, adultConsent: false, countryRegion: "TW" });
  fixtures.setting.mockClear();
});
afterEach(() => {
  app?.unmount();
  root?.remove();
});

async function mount(path = target) {
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: "/cards/:id", component: view },
    { path: "/auth/callback", component: view, meta: { adultLogin: "callback" } },
  ] });
  await router.push(path);
  root = document.createElement("div");
  document.body.append(root);
  app = createApp(AdultLoginContinuation).use(router).use(i18n);
  app.mount(root);
  await nextTick();
  return router;
}

it("opens the existing age declaration only on the return page and consumes cancellation", async () => {
  rememberAdultIntent(target);
  const router = await mount("/auth/callback");
  expect(document.querySelector(".dlg")).toBeNull();
  await router.replace(target);
  expect(document.querySelector('.dlg [autocomplete="bday-year"]')).not.toBeNull();
  document.querySelector<HTMLButtonElement>(".dlg__actions button")!.click();
  await nextTick();
  expect(document.querySelector(".dlg")).toBeNull();
  await router.push("/cards/2");
  await router.push(target);
  expect(document.querySelector(".dlg")).toBeNull();
  expect(fixtures.setting).not.toHaveBeenCalled();
});

it("reuses an account's current consent and enables once, with a visible success message", async () => {
  Object.assign(session.profile, { ageVerified: true, adultConsent: true });
  rememberAdultIntent(target);
  const router = await mount();
  await vi.waitFor(() => expect(document.querySelector(".toast")?.textContent).toBe(i18n.global.t("adultLogin.enabled")));
  expect(fixtures.setting).toHaveBeenCalledExactlyOnceWith({ showNsfw: true }, "fixture");
  expect(document.querySelector(".dlg")).toBeNull();
  await router.push("/cards/2");
  await router.push(target);
  expect(fixtures.setting).toHaveBeenCalledTimes(1);
});

it.each([
  { showNsfw: true, ageVerified: true, adultConsent: true },
  { countryRegion: "CN" },
])("never changes settings when returning with account state %o", async state => {
  Object.assign(session.profile, state);
  rememberAdultIntent(target);
  await mount();
  expect(document.querySelector(".dlg")).toBeNull();
  expect(fixtures.setting).not.toHaveBeenCalled();
});
