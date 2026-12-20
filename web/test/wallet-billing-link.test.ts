// 「積分與會員」Arkolink 標題列右側的錢包入口（任務 2026-11-19-wallet-link）：兌換碼、收支、API 都從 Arkolink 錢包頁走。
// 入口是純連結，錢包讀不到時也要在。
import { afterEach, expect, it, vi } from "vitest";
import { createApp, nextTick } from "vue";
import { createPinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n } from "../src/lib/i18n";

vi.mock("../src/lib/session", () => ({ useSession: () => ({ me: { accountNumId: 1 }, accessToken: async () => "tok", refreshWallet: async () => undefined }) }));
vi.mock("../src/lib/connections", async (orig) => ({ ...(await orig<object>()), accountToken: async () => "tok" }));
const track = vi.fn();
vi.mock("../src/lib/track", async (orig) => ({ ...(await orig<object>()), track: (...a: unknown[]) => track(...a) }));
import ServiceWallet from "../src/components/ServiceWallet.vue";
import { WALLET_PAGE } from "../src/lib/topup";

let app: ReturnType<typeof createApp> | undefined;
afterEach(() => { app?.unmount(); vi.unstubAllGlobals(); track.mockReset(); });

async function mount() {
  i18n.global.locale.value = "zh-Hant";
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:p(.*)*", component: { template: "<div />" } }] });
  await router.push("/");
  app = createApp(ServiceWallet, { provider: "arkolink", externalId: 1 }).use(createPinia()).use(router).use(i18n);
  const root = document.createElement("div"); app.mount(root);
  for (let i = 0; i < 8; i++) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); }
  return root;
}

it("餘額延遲時不先報錯，失敗後重試可顯示零點", async () => {
  const pending: Array<(response: Response) => void> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    url.endsWith("/open/v1/me/wallet")
      ? new Promise<Response>(resolve => { pending.push(resolve); })
      : new Response("{}", { status: 500 })));
  const root = await mount();
  const balance = () => root.querySelector(".balance__num")!.textContent!.trim();
  expect(balance()).toBe(i18n.global.t("linked.loading"));
  pending[0]!(new Response("{}", { status: 500 }));
  await vi.waitFor(() => expect(balance()).toBe(i18n.global.t("linked.balanceUnknown")));
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  expect(balance()).toBe(i18n.global.t("linked.loading"));
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(pending).toHaveLength(3));
  // 較早發出的重試先失敗，最後一次仍在載入。
  pending[1]!(new Response("{}", { status: 500 }));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(balance()).toBe(i18n.global.t("linked.loading"));
  pending[2]!(new Response(JSON.stringify({ available: 0 }), { headers: { "Content-Type": "application/json" } }));
  await vi.waitFor(() => expect(balance()).toBe("0"));
});

it("標題列右側有開到 Arkolink 錢包頁的入口，新分頁開、記一筆點擊；錢包讀不到時照常顯示", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
  const root = await mount();
  const head = root.querySelector(".wallet__head")!;
  expect(head.querySelector("h2")?.textContent).toBe("Arkolink");
  const link = head.querySelector<HTMLAnchorElement>("a[data-testid=wallet-billing-link]")!;
  expect(link.getAttribute("href")).toBe(WALLET_PAGE);
  expect(link.getAttribute("target")).toBe("_blank");
  expect(link.getAttribute("rel")).toContain("noopener");
  expect(link.classList.contains("btn--ghost")).toBe(false);
  expect(link.textContent).toContain("兌換碼與帳務");
  expect(link.querySelector(".sr-only")?.textContent).toContain("在新分頁開啟");
  link.dispatchEvent(new MouseEvent("click", { cancelable: true }));
  expect(track).toHaveBeenCalledWith("cta", { detail: "billing_link", subject: "wallet" });
});
