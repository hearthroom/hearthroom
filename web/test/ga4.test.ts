import { describe, expect, it } from "vitest";
import { gaPage, gaEvent, gaCampaign, appShell } from "../src/lib/ga4-payload";

describe("GA4 outbound privacy boundary", () => {
  it.each([
    ["/en/cards/123?ref=PRIVATE&s=SHARE123&q=secret#private", "/en/cards/_", "card"],
    ["/authors/private-handle", "/authors/_", "author"],
    ["/play/private-role?conversationId=private", "/play/_", "play"],
    ["/cards/private-role/edit", "/cards/_/edit", "editor"],
    ["/search?q=secret", "/search", "search"],
    ["/auth/callback?code=private&state=private", "/auth/callback", "login"],
    ["/me/notifications", "/me/notifications", "me"],
    ["/unknown/private-data", "/404", "404"],
  ])("masks %s", (path, clean, type) => {
    const page = gaPage(`https://sukisuki.ai${path}`, "https://sukisuki.chat/auth/callback?code=private");
    expect(page).toEqual({ page_location: `https://sukisuki.ai${clean}`, page_title: type, page_type: type,
      page_referrer: "https://sukisuki.chat/auth/callback" });
  });

  it("handles card-app hosts and strips external referrer paths and credentials", () => {
    expect(gaPage("https://play.sukisuki.ai/private-role/?ref=PRIVATE", "https://user:pass@example.com/private?q=secret"))
      .toEqual({ page_location: "https://play.sukisuki.ai/_/", page_title: "play", page_type: "play", page_referrer: "https://example.com/" });
    expect(gaPage("https://c123.sukisuki.ai/private")).toBeNull();
    expect(gaPage("https://console.arkolink.com/me/billing")).toBeNull();
    expect(gaPage("invalid")).toBeNull();
    expect(gaPage("https://sukisuki.ai/review/members/private")).toBeNull();
  });

  it("maps only known successful events and never forwards subjects or arbitrary details", () => {
    expect(gaEvent("share", { detail: "share_clipboard", subject: "private-role" }, "card"))
      .toEqual({ name: "share", params: { method: "clipboard", content_type: "card" } });
    expect(gaEvent("share", { detail: "share_abort", ok: false }, "card")).toBeNull();
    expect(gaEvent("share", { detail: "share_private-handle" }, "card")).toBeNull();
    expect(gaEvent("error", { subject: "private" }, "card")).toBeNull();
    expect(gaEvent("plan_click", { detail: "wallet" }, "wallet"))
      .toEqual({ name: "begin_checkout", params: { item_category: "plan", entry: "wallet" } });
    expect(gaEvent("checkin_claim", { detail: "daily" }, "checkin"))
      .toEqual({ name: "checkin_claim", params: { kind: "daily" } });
  });

  it("forwards the landing page actions and names the about page", () => {
    expect(gaEvent("landing", { detail: "start", subject: "about" }, "about"))
      .toEqual({ name: "landing_cta", params: { action: "start", where: "about" } });
    expect(gaEvent("landing", { detail: "wall", subject: "root" }, "board"))
      .toEqual({ name: "landing_cta", params: { action: "wall", where: "root" } });
    expect(gaEvent("landing", { detail: "anything-else", subject: "about" }, "about")).toBeNull();
    expect(gaEvent("landing", { detail: "make_play", subject: "about" }, "about"))
      .toEqual({ name: "landing_cta", params: { action: "make_play", where: "about" } });
    expect(gaEvent("landing", { detail: "faq", subject: "2" }, "about")).toEqual({ name: "landing_faq", params: { question: 2 } });
    expect(gaEvent("landing", { detail: "post", subject: "3" }, "about")).toEqual({ name: "landing_post", params: { position: 3 } });
    expect(gaEvent("landing", { detail: "faq", subject: "abc" }, "about")).toBeNull();
    expect(gaEvent("landing", { detail: "seen_make", subject: "about" }, "about")).toEqual({ name: "landing_scene_end", params: { scene: "make" } });
    expect(gaEvent("landing", { detail: "updates_arrow", subject: "about" }, "about")).toEqual({ name: "landing_updates", params: { action: "arrow" } });
    expect(gaPage("https://sukisuki.ai/en/about")).toMatchObject({ page_type: "about", page_location: "https://sukisuki.ai/en/about" });
  });

  it("recognizes referral categories without exporting codes and gives UTM precedence", () => {
    expect(gaCampaign("https://sukisuki.ai/cards/123?ref=PRIVATE"))
      .toEqual({ campaign_source: "card_share", campaign_medium: "referral" });
    expect(gaCampaign("https://sukisuki.ai/?s=PRIVATE"))
      .toEqual({ campaign_source: "campaign_share", campaign_medium: "referral" });
    expect(gaCampaign("https://sukisuki.ai/?ref=PRIVATE&utm_source=discord&utm_medium=community&utm_campaign=launch"))
      .toEqual({ campaign_source: "discord", campaign_medium: "community", campaign_name: "launch" });
    expect(gaCampaign("https://sukisuki.ai/?utm_source=private@example.com&utm_term=secret"))
      .toEqual({});
  });

  it.each([
    ['bahamut', 'cabin'],
    ['vocus', 'blog'],
    ['dcard', 'social'],
    ['x', 'social'],
  ])('preserves the approved %s/%s campaign without exporting private input', (source, medium) => {
    const result = gaCampaign(`https://sukisuki.ai/guide?ref=PRIVATE&utm_source=${source}&utm_medium=${medium}&utm_campaign=public-launch&utm_term=PRIVATE`);
    expect(result).toEqual({ campaign_source: source, campaign_medium: medium, campaign_name: 'public-launch' });
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
  });

  it("distinguishes the four supported app shells", () => {
    expect(appShell({ userAgent: "Android HearthroomApp/1.0" })).toBe("webview");
    expect(appShell({ referrer: "android-app://club.hearthroom.app" })).toBe("twa");
    expect(appShell({ referrer: "android-app://club.hearthroom.app/", standalone: true })).toBe("twa");
    expect(appShell({ referrer: "android-app://club.hearthroom.app.other/", standalone: true })).toBe("pwa");
    expect(appShell({ twa: true })).toBe("twa");
    expect(appShell({ standalone: true })).toBe("pwa");
    expect(appShell({})).toBe("web");
  });
  it.each([
    ["blog_share", "share_web", "blog", "share", { method: "web", content_type: "blog" }],
    ["campaign_share", "", "me", "share", { method: "clipboard", content_type: "campaign" }],
    ["invite_click", "invite_copy", "wallet", "share", { method: "clipboard", content_type: "invite" }],
    ["pwa_card_install_click", "", "card", "pwa_install", { outcome: "click", where: "card" }],
  ])("maps the natural %s caller", (event, detail, page, name, params) => {
    expect(gaEvent(event, { detail, subject: "PRIVATE" }, page)).toEqual({ name, params });
  });
});

it("maps shortfall top-up to the checkout funnel", () => {
 expect(gaEvent("credits_shortfall_click", {detail:"topup"}, "topup")).toEqual({name:"begin_checkout",params:{item_category:"topup",entry:"shortfall"}});
});

it("uses the current sign-in method for login and signup attribution", () => {
  expect(gaEvent("ga_login", {}, "login")).toEqual({ name: "login", params: { method: "arkolink" } });
  expect(gaEvent("ga_sign_up", { detail: "invite" }, "login")).toEqual({
    name: "sign_up", params: { method: "arkolink", signup_via: "invite" },
  });
});
