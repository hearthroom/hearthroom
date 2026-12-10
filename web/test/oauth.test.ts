import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthUnavailable, completeLogin, dropPersistedAccess, forgetSession, persist, refresh, restorePersisted } from "@/lib/oauth";
import { resetManagedAuthForTest } from "@/lib/managed-auth";
import { currentProvider, scopeOf, setProvider } from "@/lib/provider";

/** 伺服器把 refresh token 當一次性的：用第二次就是重放，整個 session 直接作廢。 */
function upstreamWithRotatingRefresh() {
  const state = { valid: "R0", issued: 0, replays: 0, revoked: false };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (String(url).includes("/oauth/register")) {
      return new Response(JSON.stringify({ client_id: "client-1" }), { status: 200 });
    }
    const body = new URLSearchParams(String(init?.body ?? ""));
    if (body.get("grant_type") !== "refresh_token") return new Response("{}", { status: 400 });

    if (state.revoked || body.get("refresh_token") !== state.valid) {
      state.replays++;
      state.revoked = true;
      return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
    }
    state.issued++;
    state.valid = `R${state.issued}`;
    return new Response(
      JSON.stringify({ access_token: `A${state.issued}`, refresh_token: state.valid, expires_in: 3600 }),
      { status: 200 },
    );
  });
  return state;
}

beforeEach(() => {
  localStorage.clear();
  resetManagedAuthForTest(false);
  localStorage.setItem("hearthroom.provider",currentProvider());
  vi.unstubAllGlobals();
});

describe("換發憑證", () => {
  it("增加 Arkolink 權限後，舊 refresh token 仍使用原本註冊的 client", async () => {
    localStorage.setItem(`hearthroom.oauth.refresh.${currentProvider()}`, "old-refresh");
    localStorage.setItem(`hearthroom.oauth.client.${currentProvider()}.profile.read,role.read,role.write`, "old-client");
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push(String(url));
      if (String(url).endsWith("/oauth/register")) return Response.json({client_id:"new-client"});
      const body = new URLSearchParams(String(init?.body));
      return body.get("client_id") === "old-client"
        ? Response.json({access_token:"renewed",refresh_token:"rotated",expires_in:3600})
        : Response.json({error:"invalid_grant"},{status:400});
    });
    expect((await refresh(currentProvider()))?.accessToken).toBe("renewed");
    expect(calls.some(url => url.endsWith("/oauth/register"))).toBe(false);
    expect((await refresh(currentProvider()))?.accessToken).toBe("renewed");
  });
  /**
   * 這是「一重新整理就要重新登入」的真正原因：路由守衛與 App 的 onMounted 同時
   * 觸發換發，兩個帶著同一顆 refresh token，第二個被判重放 → session 作廢。
   */
  it("並發呼叫只換發一次", async () => {
    const state = upstreamWithRotatingRefresh();
    localStorage.setItem("hearthroom.oauth.refresh", "R0");
    localStorage.setItem("hearthroom.oauth.client", "client-1");

    const [a, b, c] = await Promise.all([refresh(), refresh(), refresh()]);

    expect(state.issued).toBe(1);
    expect(state.replays).toBe(0);
    expect(state.revoked).toBe(false);
    expect(a?.accessToken).toBe("A1");
    // 並發的呼叫者拿到的是同一個結果，不是各自去換
    expect(b).toBe(a);
    expect(c).toBe(a);
  });

  it("reuses the grant another tab renewed while it waited for the cross-version lock", async () => {
    const state = upstreamWithRotatingRefresh();
    const provider = currentProvider();
    persist({ accessToken: "old", refreshToken: "R0", clientId: "client-1", expiresAt: Date.now() - 1 }, provider);
    const lock = vi.spyOn(window, "navigator", "get").mockReturnValue({
      locks: { request: vi.fn(async (name: string, run: () => Promise<unknown>) => {
        expect(name).toBe("hearthroom.oauth.refresh");
        state.valid = "new-grant";
        persist({ accessToken: "other-tab", refreshToken: state.valid, clientId: "client-1", expiresAt: Date.now() + 120_000 }, provider);
        return run();
      }) },
    } as unknown as Navigator);
    try {
      expect((await refresh(provider))?.accessToken).toBe("other-tab");
      expect(state.issued).toBe(0);
      expect(state.replays).toBe(0);
    } finally {
      lock.mockRestore();
    }
  });

  it("換發成功會把輪替後的新 refresh token 存起來", async () => {
    upstreamWithRotatingRefresh();
    localStorage.setItem("hearthroom.oauth.refresh", "R0");
    localStorage.setItem("hearthroom.oauth.client", "client-1");

    await refresh();
    expect(localStorage.getItem("hearthroom.oauth.refresh")).toBe("R1");
    // 存了新的之後還能再換一次，證明沒有把自己鎖死
    await refresh();
    expect(localStorage.getItem("hearthroom.oauth.refresh")).toBe("R2");
  });

  it("伺服器明確拒絕才清掉憑證", async () => {
    upstreamWithRotatingRefresh();
    localStorage.setItem("hearthroom.oauth.refresh", "WRONG");
    localStorage.setItem("hearthroom.oauth.client", "client-1");

    expect(await refresh()).toBeNull();
    expect(localStorage.getItem("hearthroom.oauth.refresh")).toBeNull();
  });

  /** 一次網路抖動不該變成強制重新登入。 */
  it("網路錯誤保留憑證，下次再試", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      if (String(url).includes("/oauth/register")) {
        return new Response(JSON.stringify({ client_id: "client-1" }), { status: 200 });
      }
      return new Response("upstream down", { status: 503 });
    });
    localStorage.setItem("hearthroom.oauth.refresh", "R0");
    localStorage.setItem("hearthroom.oauth.client", "client-1");

    await expect(refresh()).rejects.toBeInstanceOf(AuthUnavailable);
    expect(localStorage.getItem("hearthroom.oauth.refresh")).toBe("R0");
  });
});

describe("憑證落地", () => {
  it("retains a live access-only session across the same issuer switch and clears it on rejection", () => {
    const provider = currentProvider();
    const previous = "previous-service";
    resetManagedAuthForTest(false, previous);
    localStorage.setItem("hearthroom.provider", previous);
    localStorage.setItem(`hearthroom.oauth.access.${previous}`, JSON.stringify({
      accessToken: "previous-access", expiresAt: Date.now() + 120_000,
    }));
    localStorage.setItem("hearthroom.oauth.access.other-issuer", "unrelated");
    setProvider(provider);
    expect(restorePersisted(provider)?.accessToken).toBe("previous-access");
    expect(localStorage.getItem("hearthroom.oauth.access.other-issuer")).toBeNull();
    dropPersistedAccess(provider, "previous-access");
    expect(restorePersisted(provider)).toBeNull();
    expect(localStorage.getItem(`hearthroom.oauth.access.${previous}`)).toBeNull();
  });

  it("還沒過期就讀得回來，重新整理不用跑網路", () => {
    persist({ accessToken: "A1", expiresAt: Date.now() + 60_000 });
    expect(restorePersisted()?.accessToken).toBe("A1");
  });

  it("過期的不算數", () => {
    persist({ accessToken: "A1", expiresAt: Date.now() - 1 });
    expect(restorePersisted()).toBeNull();
  });

  it("登出把兩顆都清掉", () => {
    persist({ accessToken: "A1", expiresAt: Date.now() + 60_000 });
    localStorage.setItem("hearthroom.oauth.refresh", "R0");
    forgetSession();
    expect(restorePersisted()).toBeNull();
    expect(localStorage.getItem("hearthroom.oauth.refresh")).toBeNull();
  });

  it("壞掉的內容不會讓頁面掛掉", () => {
    localStorage.setItem("hearthroom.oauth.access", "not json");
    expect(restorePersisted()).toBeNull();
  });
});

describe("scoped browser grants from a previous provider", () => {
  beforeEach(() => resetManagedAuthForTest(false, "previous-service", true));
  function seed(suffix: string, token: string, client: string) {
    localStorage.setItem(`hearthroom.oauth.refresh.${suffix}`, token);
    localStorage.setItem(`hearthroom.oauth.grant_client.${suffix}`, client);
    localStorage.setItem(`hearthroom.oauth.access.${suffix}`, JSON.stringify({accessToken: "stale", expiresAt: Date.now() + 60_000}));
  }

  it("adopts only a successful renewal with the original grant client", async () => {
    seed("another-issuer", "other-refresh", "other-client");
    seed("retired", "retired-refresh", "retired-client");
    seed("previous-service", "accepted", "previous-client");
    localStorage.setItem("hearthroom.provider", "previous-service");
    setProvider(currentProvider());
    expect(restorePersisted()).toBeNull();
    const attempts: [string | null, string | null][] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      expect(url).toBe("/v1/auth/browser-grant");
      const form = JSON.parse(String(init.body));
      const token = form.refreshToken, client = form.clientId;
      attempts.push([token, client]);
      return token === "accepted" && client === "previous-client"
        ? Response.json({access_token: "fresh", refresh_token: "rotated", expires_in: 3600})
        : Response.json({error: "invalid_grant"}, {status: 400});
    });

    const pair = await refresh();
    expect(attempts).toEqual([["accepted", "previous-client"]]);
    expect(pair).toMatchObject({accessToken: "fresh", refreshToken: "rotated", clientId: "previous-client"});
    expect(restorePersisted()?.accessToken).toBe("fresh");
    expect(localStorage.getItem(`hearthroom.oauth.refresh.${currentProvider()}`)).toBe("rotated");
    expect(localStorage.getItem("hearthroom.oauth.refresh.another-issuer")).toBeNull();
    expect(localStorage.getItem("hearthroom.oauth.refresh.retired")).toBeNull();
    expect(localStorage.getItem("hearthroom.oauth.refresh.previous-service")).toBeNull();
  });

  it("keeps an unconfirmed browser grant after a temporary failure", async () => {
    seed("previous-service", "candidate", "previous-client");
    vi.stubGlobal("fetch", async () => new Response("temporarily unavailable", {status: 503}));
    await expect(refresh()).rejects.toBeInstanceOf(AuthUnavailable);
    expect(localStorage.getItem("hearthroom.oauth.refresh.previous-service")).toBe("candidate");
    expect(restorePersisted()).toBeNull();
  });

  it("renews a pre-scoping grant only when the saved issuer explicitly names the same provider", async () => {
    localStorage.setItem("hearthroom.provider","previous-service");
    localStorage.setItem("hearthroom.oauth.refresh","unscoped-fixture");
    localStorage.setItem("hearthroom.oauth.grant_client","original-client");
    setProvider(currentProvider());
    const fetchToken=vi.fn(async (_url,init:RequestInit) => {
      const body=JSON.parse(String(init.body));
      expect(body.refreshToken).toBe("unscoped-fixture");
      expect(body.clientId).toBe("original-client");
      return Response.json({access_token:"fresh",refresh_token:"rotated",expires_in:3600});
    });
    vi.stubGlobal("fetch",fetchToken);
    expect((await refresh())?.accessToken).toBe("fresh");
    expect(fetchToken).toHaveBeenCalledTimes(1);
  });

  it("finishes a pending callback with its original registered client across the switch", async () => {
    const scope=scopeOf(currentProvider()).split(/\s+/).sort().join(",");
    localStorage.setItem(`hearthroom.oauth.client.previous-service.${scope}`,"original-client");
    sessionStorage.setItem("hearthroom.oauth.pending",JSON.stringify({provider:"previous-service"}));
    sessionStorage.setItem("hearthroom.oauth.state","pending-state");
    sessionStorage.setItem("hearthroom.oauth.verifier","s".repeat(43));
    setProvider(currentProvider());
    const fetchToken=vi.fn(async (_url,init:RequestInit) => {
      const body=JSON.parse(String(init.body));
      expect(body.kind).toBe("code");
      expect(body.clientId).toBe("original-client");
      expect(body.verifier).toBe("s".repeat(43));
      return Response.json({access_token:"fresh",refresh_token:"rotated",expires_in:3600});
    });
    vi.stubGlobal("fetch",fetchToken);
    await expect(completeLogin(new URLSearchParams({state:"pending-state",code:"synthetic"})))
      .resolves.toMatchObject({provider:currentProvider(),token:{accessToken:"fresh",clientId:"original-client"}});
    expect(fetchToken).toHaveBeenCalledTimes(1);
  });
});


describe("same-origin browser grant exchange", () => {
  beforeEach(() => resetManagedAuthForTest(false, "previous-service", true));
  it("keeps a new login and its subsequent renewal on the current issuer", async () => {
    const provider = currentProvider();
    sessionStorage.setItem("hearthroom.oauth.pending", JSON.stringify({ provider, clientId: "current-client", issuer: "current" }));
    sessionStorage.setItem("hearthroom.oauth.state", "current-state");
    sessionStorage.setItem("hearthroom.oauth.verifier", "v".repeat(43));
    const upstream = vi.fn(async (url: string) => {
      expect(url).toMatch(/\/oauth\/token$/);
      return Response.json({ access_token: "current-access", refresh_token: "current-grant", expires_in: 3600 });
    });
    vi.stubGlobal("fetch", upstream);
    const login = await completeLogin(new URLSearchParams({ state: "current-state", code: "synthetic" }));
    expect(login).toHaveProperty("token");
    if (!("token" in login)) throw new Error("expected an interactive grant");
    persist(login.token, provider);
    await expect(refresh(provider)).resolves.toMatchObject({ issuer: "current", accessToken: "current-access" });
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it("allows a retry when the same-origin bridge rejected the request before dispatch", async () => {
    const provider = currentProvider();
    localStorage.setItem(`hearthroom.oauth.refresh.${provider}`, "before-cutover");
    localStorage.setItem(`hearthroom.oauth.grant_client.${provider}`, "registered-client");
    const upstream = vi.fn(async () => Response.json({ access_token: "fresh", refresh_token: "rotated", expires_in: 3600 }))
      .mockResolvedValueOnce(Response.json({ error: "auth_route_rate_limited" }, { status: 429 }));
    vi.stubGlobal("fetch", upstream);
    await expect(refresh()).rejects.toBeInstanceOf(AuthUnavailable);
    await expect(refresh()).resolves.toMatchObject({ issuer: "previous", refreshToken: "rotated" });
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it("keeps an unmarked grant offline when its namespace is configured but its issuer bridge is disabled", async () => {
    resetManagedAuthForTest(false, "previous-service");
    const provider = currentProvider();
    localStorage.setItem(`hearthroom.oauth.refresh.${provider}`, "before-cutover");
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    await expect(refresh()).resolves.toBeNull();
    expect(upstream).not.toHaveBeenCalled();
    expect(localStorage.getItem(`hearthroom.oauth.refresh.${provider}`)).toBe("before-cutover");
  });
  it("renews an unmarked grant already using the current storage namespace through the original issuer", async () => {
    const provider = currentProvider();
    localStorage.setItem(`hearthroom.oauth.refresh.${provider}`, "before-cutover");
    localStorage.setItem(`hearthroom.oauth.grant_client.${provider}`, "registered-client");
    const upstream = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe("/v1/auth/browser-grant");
      expect(JSON.parse(String(init.body))).toEqual({
        kind: "refresh", namespace: provider, clientId: "registered-client", refreshToken: "before-cutover",
      });
      return Response.json({ access_token: "fresh", refresh_token: "rotated", expires_in: 3600 });
    });
    vi.stubGlobal("fetch", upstream);
    await expect(refresh()).resolves.toMatchObject({ accessToken: "fresh", refreshToken: "rotated" });
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(`hearthroom.oauth.refresh.${provider}`)).toBe("rotated");
  });

  it("holds an ambiguous previous-issuer grant without retrying or clearing it", async () => {
    localStorage.setItem("hearthroom.oauth.refresh.previous-service", "unconfirmed");
    localStorage.setItem("hearthroom.oauth.grant_client.previous-service", "registered-client");
    const upstream = vi.fn(async () => Response.json({ error: "auth_provider_unavailable" }, { status: 503 }));
    vi.stubGlobal("fetch", upstream);
    await expect(refresh()).rejects.toBeInstanceOf(AuthUnavailable);
    await expect(refresh()).resolves.toBeNull();
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem("hearthroom.oauth.refresh.previous-service")).toBe("unconfirmed");
  });
});
