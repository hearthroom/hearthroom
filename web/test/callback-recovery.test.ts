import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "vue";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";
import { i18n } from "../src/lib/i18n";
import { resetManagedAuthForTest } from "../src/lib/managed-auth";
import CallbackPage from "../src/pages/CallbackPage.vue";

const { track, adopt } = vi.hoisted(() => ({ track: vi.fn(), adopt: vi.fn() }));
vi.mock("../src/lib/track", () => ({ track }));
vi.mock("../src/lib/session", () => ({ useSession: () => ({ adoptFromCallback: adopt }) }));
vi.mock("../src/lib/ga4", () => ({ recordGa4Login: vi.fn() }));
vi.mock("@stage-site", () => ({ stageAvailable: false, stageSite: null }));

const destination = "/zh-Hans/library";
const query = "?code=test-code&state=test-state";
let app: ReturnType<typeof createApp> | undefined;
let host: HTMLElement | undefined;

beforeEach(() => {
  resetManagedAuthForTest(true);
  sessionStorage.clear();
  sessionStorage.setItem("hearthroom.oauth.return_to", destination);
  track.mockClear();
  adopt.mockClear();
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  vi.unstubAllGlobals();
});

async function openCallback(complete: Response, session: Response, search = query) {
  app?.unmount();
  host?.remove();
  const request = vi.fn(async (path: string) => {
    if (path === "/v1/auth/complete") return complete;
    if (path === "/v1/auth/session") return session;
    throw new Error("Unexpected request");
  });
  vi.stubGlobal("fetch", request);
  const callback = "/auth/callback" + search;
  window.history.replaceState(null, "", callback);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/auth/callback", component: CallbackPage },
      { path: "/", component: { template: "<main>Home</main>" } },
      { path: "/login", component: { template: "<div />" } },
      { path: destination, component: { template: "<main>Original page</main>" } },
    ],
  });
  await router.push(callback);
  host = document.createElement("div");
  document.body.append(host);
  app = createApp(RouterView).use(router).use(i18n);
  app.mount(host);
  return { router, request, host };
}

const invalidState = () => Response.json({ error: "auth_state_invalid" }, { status: 400 });
const existingSession = () => Response.json({ me: { accountNumId: 1 } });

it("returns to the original page after stale state when the same site confirms a session", async () => {
  const { router, request, host } = await openCallback(invalidState(), existingSession());
  await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe(destination));
  expect(host.textContent).toContain("Original page");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(request.mock.calls.map(([path]) => path)).toEqual(["/v1/auth/complete", "/v1/auth/session"]);
  expect(track.mock.calls).toEqual([["login_recovered", { detail: "oauth_state_after_session", ok: true }]]);
  expect(adopt).not.toHaveBeenCalled();
});

it("retains the successful return path when the same callback reopens after pending storage clears", async () => {
  const first = await openCallback(Response.json({
    token: { accessToken: "token", expiresAt: 1000 },
    returnTo: destination,
    provider: "arkolink",
  }), existingSession());
  await vi.waitFor(() => expect(first.router.currentRoute.value.fullPath).toBe(destination));
  expect(sessionStorage.getItem("hearthroom.oauth.return_to")).toBeNull();

  const second = await openCallback(invalidState(), existingSession());
  await vi.waitFor(() => expect(second.router.currentRoute.value.fullPath).toBe(destination));
  expect(second.host.querySelector('[role="alert"]')).toBeNull();
  expect(adopt).toHaveBeenCalledTimes(1);

  const other = await openCallback(invalidState(), existingSession(), "?code=test-code&state=another-state");
  await vi.waitFor(() => expect(other.router.currentRoute.value.fullPath).toBe("/"));
});

it.each([401, 503])("retains the login error when session verification returns %s", async status => {
  const { router, request, host } = await openCallback(invalidState(), new Response(null, { status }));
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());
  expect(router.currentRoute.value.fullPath).toBe("/auth/callback" + query);
  expect(request.mock.calls.map(([path]) => path)).toEqual(["/v1/auth/complete", "/v1/auth/session"]);
  expect(track.mock.calls).toEqual([["login_fail", { detail: "oauth_state", ok: false }]]);
});

it.each([
  ["an unexpected non-JSON response", () => new Response("<html>Denied</html>", { status: 403 }), query],
  ["an incomplete callback", invalidState, "?state=test-state"],
])("keeps %s visible without treating it as a stale authorization", async (_label, response, search) => {
  const { request, host } = await openCallback(response(), existingSession(), search);
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());
  expect(request.mock.calls.map(([path]) => path)).toEqual(["/v1/auth/complete"]);
  expect(track).not.toHaveBeenCalledWith("login_recovered", expect.anything());
});
