import {approveFixtureResponse} from './hosted-fixture';
import { SELF, createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { boardCache } from "../src/index";
import { sealAuth } from "../src/account-auth";
import { ADULT_CONSENT_VERSION } from "../shared/adult-consent";
import { bearer, identities, ratingBody, resetDb, restoreUpstream, rolesOnMainSite } from "./helpers";

const AUTHOR = 10001;
const origin = "https://hearthroom.club";
const authEnv = () => ({ ...env, AUTH_ENABLED: "true", AUTH_ALLOWED_ORIGINS: origin,
  AUTH_METRICS_SECRET: "fixture-secret",
  AUTH_KEYRING: JSON.stringify({ active: "test", keys: { test: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" } }) });
let cookies: Record<string, string> = {};
const cookieHeader = () => Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ");

async function call(path: string, init: { method?: string; body?: unknown } = {}) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request(origin + path, {
    method: init.method ?? "GET",
    headers: { Origin: origin, "X-Hearthroom-Request": "1", Cookie: cookieHeader(), "Content-Type": "application/json" },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  }), authEnv(), ctx);
  await waitOnExecutionContext(ctx);
  for (const c of response.headers.getSetCookie()) {
    const pair = c.split(";")[0]; const eq = pair.indexOf("=");
    const value = pair.slice(eq + 1);
    if (value) cookies[pair.slice(0, eq)] = value; else delete cookies[pair.slice(0, eq)];
  }
  return response;
}
const adult = (body: Record<string, unknown>) => call("/v1/auth/adult", { method: "POST", body });
const json = async (res: Response) => (await res.json()) as any;
const ids = (b: { items: { sourceRoleId: string }[] }) => b.items.map((i) => i.sourceRoleId).sort();
const adultBirthdate = () => `${new Date().getUTCFullYear() - 20}-01-01`;

const submit = (roleId: string, nsfw: boolean) =>
  SELF.fetch("https://c.test/v1/cards", { method: "POST", headers: { "Content-Type": "application/json", ...bearer("author-token") },
    body: JSON.stringify({ operationId: crypto.randomUUID(), roleId, ...ratingBody(nsfw) }) });
async function listTwo() {
  expect((await approveFixtureResponse(await submit("role-safe", false))).status).toBe(201);
  expect((await approveFixtureResponse(await submit("role-adult", true))).status).toBe(201);
}

beforeEach(async () => {
  await resetDb();
  cookies = {};
  boardCache.namespace = `board-${Math.random()}`;
  identities({ "author-token": AUTHOR });
  rolesOnMainSite({ roleId: "role-safe", authorNumId: AUTHOR, name: "白天的卡" }, { roleId: "role-adult", authorNumId: AUTHOR, name: "深夜的卡" });
});
afterEach(() => { vi.restoreAllMocks(); restoreUpstream(); });

it("rejects legacy guest writes and reports the guest switch as off", async () => {
  const on = await adult({ showNsfw: true, birthdate: adultBirthdate(), consentVersion: ADULT_CONSENT_VERSION });
  expect(on.status).toBe(401);
  expect((await json(on)).error).toBe("site_session_required");
  expect(cookies["__Host-hr-adult"]).toBeUndefined();
  expect(await json(await adult({}))).toEqual({ showNsfw: false, ageVerified: false, adultConsent: false });
  const ctx = createExecutionContext();
  const metrics = await worker.fetch(new Request(origin + "/internal/auth/metrics", {
    headers: { Authorization: "Bearer fixture-secret" },
  }), authEnv(), ctx);
  await waitOnExecutionContext(ctx);
  expect(metrics.status).toBe(200);
  expect(await metrics.text()).toContain('hearthroom_auth_operations_total{operation="adult",provider="guest",outcome="login_required"} 1');
});

it("ignores a genuine current-version legacy cookie on the board, search and direct card read", async () => {
  await listTwo();
  cookies["__Host-hr-adult"] = encodeURIComponent(await sealAuth(authEnv(), "guest-adult", {
    consentVersion: ADULT_CONSENT_VERSION, verifiedAt: Date.now(), show: true,
  }));
  expect(await json(await adult({}))).toEqual({ showNsfw: false, ageVerified: false, adultConsent: false });
  expect(ids(await json(await call("/v1/cards?zone=all&nsfw=1")))).toEqual(["role-safe"]);
  expect(ids(await json(await call("/v1/cards?zone=all&q=" + encodeURIComponent("深夜的卡"))))).toEqual([]);
  const card = await env.DB.prepare("SELECT id FROM cards WHERE source_role_id = 'role-adult'").first<{ id: string }>();
  const res = await call(`/v1/cards/${card!.id}`);
  expect(res.status).toBe(403);
  expect((await json(res)).error).toBe("adult_content");
});

it("still rejects cross-origin requests to the legacy endpoint", async () => {
  const res = await worker.fetch(new Request(origin + "/v1/auth/adult", {
    method: "POST", headers: { Origin: "https://attacker.test", "X-Hearthroom-Request": "1", "Content-Type": "application/json" },
    body: JSON.stringify({ showNsfw: true }),
  }), authEnv(), createExecutionContext());
  expect(res.status).toBe(403);
});
