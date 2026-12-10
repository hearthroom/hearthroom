import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import worker from "../src/index";
import { ADULT_CONSENT_VERSION } from "../shared/adult-consent";
import { getCard, upsertCard } from "../src/cards";
import { envWithAssets, identities, makeMember, resetDb, restoreUpstream, role, rolesOnProviders } from "./helpers";

const origin = "https://sukisuki.ai";
const configKey = "short-links:v1";
const limit = vi.fn(async (_: { key: string }) => ({ success: true }));

beforeEach(async () => {
  await resetDb();
  rolesOnProviders({});
  await env.CACHE.put(configKey, JSON.stringify({
    shareOrigins: ["https://one.test"], siteOrigin: origin,
  }));
});
afterEach(async () => {
  await env.CACHE.delete(configKey);
  vi.unstubAllGlobals();
  restoreUpstream();
});

async function post(body: unknown, source = origin, bearer?: string) {
  const ctx = createExecutionContext();
  const request = new Request(origin + "/v1/short-links", {
    method: "POST",
    headers: { Origin: source, "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify(body),
  });
  const res = await worker.fetch(request, { ...envWithAssets(), SHORT_MINT_LIMIT: { limit } }, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

it("allows anonymous short links for a readable general-audience card", async () => {
  await upsertCard(env.DB, role({ roleId: "short-link-general" }), Date.now());
  const card = (await getCard(env.DB, "short-link-general"))!;
  const response = await post({ kind: "card", cardId: card.id });
  expect(response.status).toBe(200);
  expect((await response.json() as { url: string }).url).toMatch(/^https:\/\/one\.test\/[A-Za-z0-9]{8}$/);
});

it("preserves the adult gate and requires authentication for invites", async () => {
  await upsertCard(env.DB, role({ roleId: "short-link-adult" }), Date.now());
  const card = (await getCard(env.DB, "short-link-adult"))!;
  await env.DB.prepare("UPDATE cards SET rating='R' WHERE id=?").bind(card.id).run();
  expect((await post({ kind: "card", cardId: card.id })).status).toBe(403);
  expect((await post({ kind: "invite" })).status).toBe(401);
});

it("rejects cross-origin issuance and unsupported destinations", async () => {
  expect((await post({ kind: "invite" }, "https://other.test")).status).toBe(403);
  expect((await post({ kind: "card", cardId: "//other.test" })).status).toBe(400);
});

it("uses the signed-in member's referral and ignores caller-supplied attribution", async () => {
  identities({ alice: 101, bob: 102 });
  const upstream = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("https://api.previous-provider.test/open/v1/me/referral");
    const code = new Headers(init.headers).get("Authorization") === "Bearer alice" ? "ALICE123" : "BOB01234";
    return Response.json({ enabled: true, code });
  });
  vi.stubGlobal("fetch", upstream);
  const minted = async (bearer: string) => {
    const res = await post({ kind: "invite", ref: "SPOOF123" }, origin, bearer);
    expect(res.status).toBe(200);
    return (await res.json() as { url: string }).url;
  };
  const alice = await minted("alice");
  const bob = await minted("bob");
  expect(alice).not.toBe(bob);
  expect(await minted("alice")).toBe(alice);
  const selectRef = async (url: string) => env.DB.prepare("SELECT referral_code FROM short_links WHERE code=?")
    .bind(new URL(url).pathname.slice(1)).first("referral_code");
  expect(await selectRef(alice)).toBe("ALICE123");
  expect(await selectRef(bob)).toBe("BOB01234");
});

it("rejects a referral endpoint redirect without following it with the member credential", async () => {
  identities({ alice: 101 });
  const upstream = vi.fn(async (_url: string, _init: RequestInit) =>
    new Response(null, { status: 302, headers: { Location: "https://redirect.test/referral" } }));
  vi.stubGlobal("fetch", upstream);
  const res = await post({ kind: "invite" }, origin, "alice");
  expect(res.status).toBe(503);
  expect(upstream).toHaveBeenCalledExactlyOnceWith(
    "https://api.previous-provider.test/open/v1/me/referral",
    expect.objectContaining({ redirect: "manual" }),
  );
});

it("requires adult access at issuance and only carries an existing campaign code for its owner and card", async () => {
  identities({ alice: 101, bob: 102 });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ enabled: true, code: "REF01234" })));
  const alice = await makeMember(101);
  const bob = await makeMember(102);
  await upsertCard(env.DB, role({ roleId: "short-link-adult-campaign" }), Date.now());
  const card = (await getCard(env.DB, "short-link-adult-campaign"))!;
  const s = "POST0123";
  const mint = async (bearer: string) => post({ kind: "card", cardId: card.id, s }, origin, bearer);
  await env.DB.batch([
    env.DB.prepare("UPDATE cards SET rating='R' WHERE id=?").bind(card.id),
    env.DB.prepare("INSERT INTO campaigns(id,slug,title,created_by,created_at,updated_at) VALUES ('short-test','short-test','{}',?,1,1)").bind(alice),
    env.DB.prepare(`INSERT INTO share_contents (id,campaign_id,member_id,recipient_account_no,card_id,title,share_code,created_at,updated_at)
      VALUES ('short-post','short-test',?,101,?,'Fixture',?,1,1)`).bind(alice, card.num, s),
  ]);
  expect((await mint("alice")).status).toBe(403);
  await env.DB.prepare("UPDATE members SET country_region='TW',show_nsfw=1,age_verified_at=1,adult_consent_version=? WHERE id IN (?,?)")
    .bind(ADULT_CONSENT_VERSION, alice, bob).run();
  const campaignCode = async (bearer: string) => {
    const res = await mint(bearer);
    expect(res.status).toBe(200);
    const { url } = await res.json() as { url: string };
    return env.DB.prepare("SELECT campaign_code FROM short_links WHERE code=?").bind(new URL(url).pathname.slice(1)).first("campaign_code");
  };
  expect(await campaignCode("alice")).toBe(s);
  expect(await campaignCode("bob")).toBe("");
  await env.DB.prepare("UPDATE share_contents SET card_id=NULL WHERE share_code=?").bind(s).run();
  expect(await campaignCode("alice")).toBe("");
});

it("refreshes referral state on reissue without changing the existing card code", async () => {
  identities({ alice: 101 });
  let referral = { enabled: false, code: "" };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(referral)));
  await upsertCard(env.DB, role({ roleId: "short-link-ref-changed" }), Date.now());
  const card = (await getCard(env.DB, "short-link-ref-changed"))!;
  const mint = async () => {
    const res = await post({ kind: "card", cardId: card.id }, origin, "alice");
    expect(res.status).toBe(200);
    return (await res.json() as { url: string }).url;
  };
  const original = await mint();
  const savedRef = () => env.DB.prepare("SELECT referral_code FROM short_links WHERE code=?")
    .bind(new URL(original).pathname.slice(1)).first("referral_code");
  expect(await savedRef()).toBe("");
  referral = { enabled: true, code: "REF01234" };
  expect(await mint()).toBe(original);
  expect(await savedRef()).toBe(referral.code);
  referral = { enabled: false, code: "" };
  expect(await mint()).toBe(original);
  expect(await savedRef()).toBe("");
});
