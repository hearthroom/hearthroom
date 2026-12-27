import { SELF, createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { BEACON_DETAILS, BEACON_EVENTS, clientKind, refHostOf, safeSubject, shapeTerm, surfaceOf } from "../src/analytics";
import { ALIAS_HOSTS, HOST, canonicalUrl, isSelfHost } from "../src/site";
import { upsertCard } from "../src/cards";
import { envWithAssets, resetDb, restoreUpstream, rolesOnProviders, role } from "./helpers";

/**
 * 埋點測的是「呼叫契約」：事件名、欄位、hit/miss。
 * 不測真的寫進 Analytics Engine——它的查詢介面是遠端 HTTP API，本地讀不回來。
 */
type Point = { indexes: string[]; blobs: string[]; doubles: number[] };
let points: Point[];

/** blob 的順序跟 src/analytics.ts 的 BLOBS 一致。 */
const F = (p: Point) => ({
  event: p.blobs[0], from: p.blobs[1], route: p.blobs[2], locale: p.blobs[3],
  zoneScope: p.blobs[4], country: p.blobs[5], refHost: p.blobs[6], sortKey: p.blobs[7],
  tag: p.blobs[8], term: p.blobs[9], subject: p.blobs[10], outcome: p.blobs[11],
  cache: p.blobs[12], detail: p.blobs[13], client: p.blobs[14],
  durationMs: p.doubles[0], resultCount: p.doubles[1], offset: p.doubles[2], status: p.doubles[3],
});
const seen = (event: string) => points.map(F).filter((p) => p.event === event);


beforeEach(async () => {
  await resetDb();
  rolesOnProviders({});
  points = [];
  env.EVENTS = { writeDataPoint: (p: Point) => points.push(p) } as unknown as AnalyticsEngineDataset;
  await upsertCard(env.DB, role({ roleId: "r-1", name: "夜行偵探", tags: ["推理"], authorNumId: 7 }), Date.now());
});
afterEach(restoreUpstream);

/** 走 SELF 才會經過中間件；waitUntil 的寫入要等它排完。 */
async function hit(path: string, init?: RequestInit) {
  const res = await SELF.fetch(`https://c.test${path}`, init);
  await res.arrayBuffer();
  return res;
}

describe("服務端事件", () => {
  it("榜單記成 list，帶排序鍵、結果數與翻頁深度", async () => {
    await hit("/v1/cards?sort=new&offset=24", { headers: { "X-From": "board" } });
    const [ev] = seen("list");
    expect(ev).toBeDefined();
    expect(ev!.from).toBe("board");
    expect(ev!.route).toBe("/v1/cards");
    expect(ev!.sortKey).toBe("new");
    expect(ev!.offset).toBe(24);
    expect(ev!.status).toBe(200);
    expect(ev!.cache).toBe("miss");
  });

  it("帶 q 就記成 search，零結果看得出來", async () => {
    await hit("/v1/cards?q=完全沒有這種東西");
    const [ev] = seen("search");
    expect(ev!.term).toBe("完全沒有這種東西");
    expect(ev!.resultCount).toBe(0);
    expect(ev!.outcome).toBe("empty");
  });

  it("快取命中一樣記一條，cache 標成 hit", async () => {
    await hit("/v1/cards?sort=top");
    points = [];
    await hit("/v1/cards?sort=top");
    const [ev] = seen("list");
    expect(ev!.cache).toBe("hit");
  });

  it("卡片瀏覽只在 /v1/cards/:id 記一次，帶 roleId", async () => {
    await hit("/v1/cards/r-1", { headers: { "X-From": "search" } });
    const views = seen("card_view");
    expect(views).toHaveLength(1);
    expect(views[0]!.subject).toBe("r-1");
    expect(views[0]!.from).toBe("search");
  });

  it("作者頁替卡片頁發的副請求不算一次卡片瀏覽", async () => {
    await hit("/v1/cards?author=7", { headers: { "X-From": "card" } });
    expect(seen("card_view")).toHaveLength(0);
    expect(seen("list")[0]!.from).toBe("card");
  });

  it("找不到的卡記成 not_found，不是 ok", async () => {
    await hit("/v1/cards/nope");
    const [ev] = seen("card_view").concat(seen("api"));
    expect(ev!.outcome).toBe("not_found");
    expect(ev!.status).toBe(404);
  });

  it("HTML 殼記成 page_html，帶站外來源網域", async () => {
    const ctx = createExecutionContext();
    const testEnv = envWithAssets();
    const res = await worker.fetch(new Request("https://c.test/cards/r-1", { headers: { Referer: "https://discord.com/channels/1" } }), testEnv, ctx);
    await res.text();
    await waitOnExecutionContext(ctx);
    const [ev] = seen("page_html");
    expect(ev!.refHost).toBe("discord.com");
    expect(ev!.subject).toBe("r-1");
  });

  it("健康檢查不記", async () => {
    await hit("/v1/health");
    expect(points).toHaveLength(0);
  });

  it("綁定沒配時整站照常，不會 500", async () => {
    env.EVENTS = undefined as unknown as AnalyticsEngineDataset;
    const res = await hit("/v1/cards");
    expect(res.status).toBe(200);
  });

  it("開關關掉就一條都不發", async () => {
    const spy = vi.fn();
    const ctx = createExecutionContext();
    const off = { ...env, ANALYTICS_ENABLED: "false", EVENTS: { writeDataPoint: spy } as unknown as AnalyticsEngineDataset };
    const res = await worker.fetch(new Request("https://c.test/v1/cards"), off, ctx);
    await res.arrayBuffer();
    await waitOnExecutionContext(ctx);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("搬家", () => {
  it("別名主機整條路徑原樣 301 到正本，查詢字串跟著走", async () => {
    const res = await SELF.fetch(`https://www.${HOST}/zh-Hans/cards/r-1?x=1`, { redirect: "manual" });
    await res.arrayBuffer();
    expect(res.status).toBe(301);
    expect(res.headers.get("Location")).toBe(`https://${HOST}/zh-Hans/cards/r-1?x=1`);
  });

  it("API 也轉，不留兩個能寫入的入口", async () => {
    const res = await SELF.fetch(`https://www.${HOST}/v1/cards?zone=zh`, { redirect: "manual" });
    await res.arrayBuffer();
    expect(res.status).toBe(301);
    expect(res.headers.get("Location")).toContain(`${HOST}/v1/cards`);
  });

  it("轉址記一筆並標出來源主機", async () => {
    const res = await SELF.fetch(`https://www.${HOST}/`, { redirect: "manual" });
    await res.arrayBuffer();
    const [ev] = seen("host_redirect");
    expect(ev!.detail).toBe(`www.${HOST}`);
    expect(ev!.status).toBe(301);
  });

  it("www 也 301 到正本——一個站只該有一個正本網址", async () => {
    const res = await SELF.fetch(`https://www.${HOST}/cards/r-1?x=1`, { redirect: "manual" });
    await res.arrayBuffer();
    expect(res.status).toBe(301);
    expect(res.headers.get("Location")).toBe(`https://${HOST}/cards/r-1?x=1`);
    expect(seen("host_redirect")[0]!.detail).toBe(`www.${HOST}`);
  });

  it("新網域不會被轉", async () => {
    const res = await SELF.fetch(`https://${HOST}/v1/cards?zone=zh`, { redirect: "manual" });
    await res.arrayBuffer();
    expect(res.status).toBe(200);
  });

  it("正本與別名都算自己人，referer 才不會把自己記成外部流量；別的主機不算", () => {
    expect(isSelfHost(HOST)).toBe(true);
    expect(isSelfHost(`www.${HOST}`)).toBe(true);
    expect(isSelfHost("community.example.net")).toBe(false);
    expect(isSelfHost("discord.com")).toBe(false);
    expect(refHostOf(`https://${HOST}/`, HOST)).toBe("");
    expect(refHostOf("https://discord.com/x", HOST)).toBe("discord.com");
  });

  it("canonical 永遠指正本，不跟著請求進來的主機走", () => {
    for (const h of [`www.${HOST}`, HOST]) {
      expect(canonicalUrl(new URL(`https://${h}/cards/r-1?x=1`))).toBe(`https://${HOST}/cards/r-1`);
    }
  });

  it("別名與搬家前的主機都算自己人，referer 才不會把自己記成外部流量", () => {
    for (const h of [HOST, ...ALIAS_HOSTS]) expect(isSelfHost(h)).toBe(true);
    expect(isSelfHost("discord.com")).toBe(false);
    expect(refHostOf(`https://www.${HOST}/`, HOST)).toBe("");
    expect(refHostOf("https://discord.com/x", HOST)).toBe("discord.com");
  });

  it("靜態資源原樣交回資源層，不會拿到 HTML 殼", async () => {
    const ctx = createExecutionContext();
    const testEnv = envWithAssets({ "/assets/index-abc.js": "console.log(1)" });
    const res = await worker.fetch(new Request("https://hearthroom.club/assets/index-abc.js"), testEnv, ctx);
    const body = await res.text();
    await waitOnExecutionContext(ctx);
    expect(body).toBe("console.log(1)");
    expect(body).not.toContain("<html");
  });
});

describe("beacon 端點", () => {
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    hit("/v1/e", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

  it("收白名單裡的事件", async () => {
    await post([{ event: "cta", subject: "r-1", from: "card" }]);
    const [ev] = seen("cta");
    expect(ev!.subject).toBe("r-1");
    expect(ev!.client).toBe("beacon");
  });

  it("writes only the allowed board action, page and layout, with no account, card or free text", async () => {
    await post([
      { event: "board_tab_click", detail: "week", subject: "home_narrow", from: "board", accountId: "fixture-member", cardId: "fixture-card", route: "/private", locale: "arbitrary" },
      { event: "board_control_click", detail: "browse_today", subject: "board_wide" },
      { event: "board_control_click", detail: "week", subject: "board_wide" },
      { event: "board_tab_click", detail: "browse_today", subject: "home_wide" },
      { event: "board_tab_click", detail: "month", subject: "home_narrow_fixture-member" },
      { event: "board_tab_click", detail: "fixture-card", subject: "board_narrow" },
    ]);
    expect(points.map(p => p.blobs.filter(Boolean))).toEqual([
      ["board_tab_click", "home", "narrow", "ok", "week", "beacon"],
      ["board_control_click", "board", "wide", "ok", "browse_today", "beacon"],
    ]);
  });

  it("卡內分享情境：三種結果都收得下，帶 roleId、不帶情境碼", async () => {
    await post(["delivered", "invalid", "disabled"].map((detail) => ({ event: "share_context", subject: "r-1", detail })));
    expect(seen("share_context").map((e) => [e.detail, e.subject])).toEqual([["delivered", "r-1"], ["invalid", "r-1"], ["disabled", "r-1"]]);
  });

  it("counts a display-rule timeout with a fixed detail and no subject", async () => {
    await post([{ event: "error", detail: "display_rule_timeout", ok: false }]);
    expect(seen("error")).toEqual([expect.objectContaining({
      detail: "display_rule_timeout", route: "", subject: "", outcome: "error", client: "beacon",
    })]);
  });

  it("只收畫布草稿復原的固定原因，不寫入任意路徑或識別碼", async () => {
    await post([
      { event: "chat_draft_restored", from: "play", detail: "ticket_unauthorized", route: "/private", subject: "player-id", locale: "raw-value" },
      { event: "chat_draft_restored", from: "play", detail: "clicked", subject: "freeform" },
    ]);
    const rows = seen("chat_draft_restored");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ from: "play", detail: "ticket_unauthorized", route: "", subject: "", locale: "", outcome: "error", client: "beacon" });
  });

  it("離開全螢幕只收三種固定結果，不寫入任意路徑或識別碼", async () => {
    await post([
      { event: "stage_left_full", from: "play", detail: "platform", route: "/private", subject: "player-id", locale: "raw-value" },
      { event: "stage_left_full", from: "play", detail: "anything", subject: "freeform" },
    ]);
    const rows = seen("stage_left_full");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ from: "play", detail: "platform", route: "", subject: "", locale: "", outcome: "ok", client: "beacon" });
  });

  it("卡片用麥克風只收固定結果，不寫入卡片或任意文字", async () => {
    await post([
      { event: "card_mic", from: "play", detail: "denied", route: "/private", subject: "player-id", locale: "raw-value" },
      { event: "card_mic", from: "play", detail: "stop_player" },
      { event: "card_mic", from: "play", detail: "platform", subject: "freeform" },
    ]);
    const rows = seen("card_mic");
    expect(rows.map((row) => row.detail)).toEqual(["denied", "stop_player"]);
    expect(rows[0]).toMatchObject({ from: "play", route: "", subject: "", locale: "", outcome: "ok", client: "beacon" });
  });

  it("畫布會回報的每一種麥克風結果都收得到", async () => {
    const results = ["allowed", "denied", "blocked", "unsupported", "no_gesture", "undeclared", "unanswered", "no_device", "failed_device", "failed_sound", "move_failed",
      "stop_card", "stop_player", "stop_hidden", "stop_device", "stop_left", "stop_fullscreen"];
    await post(results.map((detail) => ({ event: "card_mic", from: "play", detail })));
    expect(seen("card_mic").map((row) => row.detail)).toEqual(results);
  });

  it("只把正文空白事件的五個固定分類寫入 AE", async () => {
    const signal = {
      event: "chat_body_missing",
      modelFamily: "gemini",
      hasDisplayRules: true,
      hasCardCss: false,
      pageMode: "sandbox",
      hasThinking: true,
    };
    await post([
      { ...signal, subject: "chat-private", route: "/play/private", body: "private text", rules: "private rules" },
      { ...signal, modelFamily: "arbitrary-model" },
      { ...signal, pageMode: "arbitrary-mode" },
      { ...signal, hasThinking: "true" },
    ]);
    const rows = points.filter(point => point.indexes[0] === signal.event);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.blobs.filter(Boolean)).toEqual([signal.event, "gemini", "true", "false", "sandbox", "true"]);
    expect(rows[0]!.blobs.slice(16)).toEqual(["true", "false", "sandbox", "true"]);
  });

  it("白名單外的事件直接丟掉，不記成 unknown", async () => {
    await post([{ event: "刷榜", subject: "r-1" }, { event: "cta" }]);
    expect(points).toHaveLength(1);
    expect(seen("cta")).toHaveLength(1);
  });

  it("裝到主畫面的三個事件收得下：站台提示卡的安裝／以後再說、卡片頁的加到主畫面", async () => {
    await post([{ event: "pwa_install_click" }, { event: "pwa_install_later" }, { event: "pwa_card_install_click", subject: "r-1" }]);
    expect(points).toHaveLength(3);
    expect(seen("pwa_card_install_click")[0]!.subject).toBe("r-1");
  });

  it("「讓 AI Agent 幫你寫卡」收得下：detail 分複製成功與要手動複製，subject 是按鈕所在的頁", async () => {
    await post([
      { event: "agent_onboard", detail: "onboard_copied", subject: "guide" },
      { event: "agent_onboard", detail: "onboard_manual", subject: "mine" },
    ]);
    expect(seen("agent_onboard").map((e) => [e.detail, e.subject])).toEqual([["onboard_copied", "guide"], ["onboard_manual", "mine"]]);
  });

  it("分享活動的三個事件收得下，來源記成 campaign，subject 是活動 slug", async () => {
    await post([
      { event: "campaign_view", subject: "launch", from: "campaign" },
      { event: "campaign_apply", subject: "launch", from: "campaign" },
      { event: "campaign_share", subject: "launch", from: "mine" },
    ]);
    expect(points).toHaveLength(3);
    expect(seen("campaign_view").map((e) => [e.subject, e.from])).toEqual([["launch", "campaign"]]);
    expect(seen("campaign_share")[0]!.from).toBe("mine");
  });

  it("跨站來的一律靜默丟棄", async () => {
    const res = await post([{ event: "cta" }], { Origin: "https://evil.example" });
    expect(res.status).toBe(204);
    expect(points).toHaveLength(0);
  });

  it("一次最多收 20 條", async () => {
    await post(Array.from({ length: 50 }, () => ({ event: "cta" })));
    expect(points).toHaveLength(20);
  });

  it("壞掉的 body 不會炸", async () => {
    const res = await hit("/v1/e", { method: "POST", body: "not json" });
    expect(res.status).toBe(204);
    expect(points).toHaveLength(0);
  });

  it("收得下打上游那些服務端看不到的事件", async () => {
    // 評論、建卡、編輯、錢包、外觀、語言都是跨域或純前端，服務端那條路記不到
    const events = ["comment_tab", "comment_post", "comment_like", "comment_delete",
      "card_create", "card_edit", "wallet_view", "topup_click", "appearance", "locale_switch",
      "logout", "page_404"];
    await post(events.map((event) => ({ event })));
    expect(points).toHaveLength(events.length);
    for (const e of events) expect(seen(e)).toHaveLength(1);
  });

  it("月卡入口記得是從哪按的：積分頁、新手第 7 天", async () => {
    await post(["wallet", "newcomer"].map((detail) => ({ event: "plan_click", detail })));
    expect(seen("plan_click").map((e) => e.detail)).toEqual(["wallet", "newcomer"]);
  });

  it("外觀記的是哪一套：類別進 detail，實際選擇進 subject", async () => {
    await post([{ event: "appearance", detail: "theme", subject: "violet" }]);
    const [ev] = seen("appearance");
    expect(ev!.detail).toBe("theme");
    expect(ev!.subject).toBe("violet");
  });

  it("subject 只收安全字元，擋掉塞進來的任意字串", async () => {
    await post([{ event: "cta", subject: "<script>x</script>" }]);
    expect(seen("cta")[0]!.subject).toBe("scriptxscript");
  });

  it("失敗的建卡記成 error，成功的記成 ok", async () => {
    await post([{ event: "card_create", ok: false }, { event: "card_edit", subject: "r-1" }]);
    expect(seen("card_create")[0]!.outcome).toBe("error");
    expect(seen("card_edit")[0]!.outcome).toBe("ok");
  });

  it("beacon 端點本身不記 api 事件", async () => {
    await post([{ event: "share", detail: "share_web" }]);
    expect(seen("api")).toHaveLength(0);
    expect(seen("share")).toHaveLength(1);
  });
});

describe("欄位過濾", () => {
  it("搜尋詞：截斷、丟掉信箱網址與長數字", () => {
    expect(shapeTerm("  修仙  ")).toBe("修仙");
    expect(shapeTerm("a@b.com")).toBe("");
    expect(shapeTerm("https://x.test/y")).toBe("");
    expect(shapeTerm("訂單 123456789")).toBe("");
    expect(shapeTerm("x".repeat(200))).toHaveLength(64);
    expect(shapeTerm(undefined)).toBe("");
  });

  it("來源網域：只留站外的", () => {
    expect(refHostOf("https://discord.com/a", "c.test")).toBe("discord.com");
    expect(refHostOf("https://c.test/board", "c.test")).toBe("");
    expect(refHostOf("garbage", "c.test")).toBe("");
    expect(refHostOf(undefined, "c.test")).toBe("");
  });

  it("來源標記走白名單", () => {
    expect(surfaceOf("board")).toBe("board");
    expect(surfaceOf("blog")).toBe("blog");
    expect(surfaceOf("campaign")).toBe("campaign");
    expect(surfaceOf("checkin")).toBe("checkin");
    expect(surfaceOf("plan")).toBe("plan");
    expect(surfaceOf("<script>")).toBe("direct");
    expect(surfaceOf(undefined)).toBe("direct");
  });

  it("subject 淨化：只留安全字元、截到 64", () => {
    expect(safeSubject("46bb0c4b-b19a-4e62-911f-935a71813ee1")).toBe("46bb0c4b-b19a-4e62-911f-935a71813ee1");
    expect(safeSubject("zh-Hant")).toBe("zh-Hant");
    expect(safeSubject("a b<>'\"c")).toBe("abc");
    expect(safeSubject("x".repeat(200))).toHaveLength(64);
    expect(safeSubject(123)).toBe("");
  });

  it("白名單涵蓋所有打上游或純前端的功能", () => {
    for (const e of ["comment_post", "comment_like", "comment_delete", "comment_tab",
      "card_create", "card_edit", "wallet_view", "topup_click",
      "appearance", "locale_switch", "logout", "page_404",
      "blog_view", "blog_read_end", "blog_share", "blog_cta",
      "campaign_view", "campaign_apply", "campaign_share"]) {
      expect(BEACON_EVENTS.has(e)).toBe(true);
    }
  });

  it("遊玩畫布「積分不夠」：卡片顯示與兩條路的落地都收（PM 2026-10-20，B7 讀回）", () => {
    expect(BEACON_EVENTS.has("credits_shortfall_shown")).toBe(true);
    expect(BEACON_EVENTS.has("credits_shortfall_click")).toBe(true);
    expect(BEACON_DETAILS.has("checkin")).toBe(true);
    expect(BEACON_DETAILS.has("plan")).toBe(true);
  });

  it("線路提示、清單與換手過場頁的結果都收，subject 只剩線路編號", () => {
    for (const e of ["routes_prompt", "routes_dialog", "routes_handoff", "login_silent"]) expect(BEACON_EVENTS.has(e)).toBe(true);
    for (const d of ["shown", "switch", "all", "dismissed", "opened", "switched", "failed", "arrived", "issue_failed", "complete_failed"]) expect(BEACON_DETAILS.has(d)).toBe(true);
    expect(safeSubject("3")).toBe("3");
  });

  it("接收網站確認有會話後的登入回呼恢復事件", () => {
    expect(BEACON_EVENTS.has("login_recovered")).toBe(true);
    expect(BEACON_DETAILS.has("oauth_state_after_session")).toBe(true);
  });

  it("作者 Discord 入口沿用 cta + discord，subject 標出 my-cards 與 editor", () => {
    expect(BEACON_EVENTS.has("cta")).toBe(true);
    expect(BEACON_DETAILS.has("discord")).toBe(true);
    expect(safeSubject("my-cards")).toBe("my-cards");
    expect(safeSubject("editor")).toBe("editor");
  });

  it("認得抓取器", () => {
    expect(clientKind("Discordbot/2.0")).toBe("bot");
    expect(clientKind("Mozilla/5.0 (Macintosh)")).toBe("server");
    expect(clientKind(undefined)).toBe("server");
  });
});

it.each(['sukisuki.ai', 'sukisuki.chat'])('keeps %s pages and redirects www to that same root', async root => {
 const res = await SELF.fetch(`https://www.${root}/login?returnTo=%2Fme`, {redirect:'manual'});
 await res.arrayBuffer();
 expect(res.status).toBe(301);
 expect(res.headers.get('location')).toBe(`https://${root}/login?returnTo=%2Fme`);
 const direct = await SELF.fetch(`https://${root}/v1/cards`, {redirect:'manual'});
 await direct.arrayBuffer();
 expect(direct.status).toBe(200);
});
