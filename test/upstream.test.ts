import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpError } from "../src/types";
import { buildSearchBody, buildSearchName, buildSearchText, projectRole, upstream } from "../src/upstream";

/** 上游角色詳情的回應形狀。 */
const mainSiteRole = {
  characterRoleId: "role-1",
  accountNumId: 10001,
  authorName: "月光",
  authorAvatar: "https://assets.harperharbor.com/author.png",
  roleName: "夜行偵探",
  roleNameEn: "Night Detective",
  roleNameJa: "夜行探偵",
  roleNameKo: "",
  roleDesc: "民國背景推理",
  roleDescEn: "Republic-era mystery",
  roleDescJa: "",
  roleDescKo: "",
  roleAvatar: "https://assets.harperharbor.com/cover.png",
  roleBackground: "https://assets.harperharbor.com/bg.png",
  slug: "night-detective",
  roleTag: ["推理", "民國"],
  talkNum: 1200,
  followNum: 88,
  // 以下都不屬於社群
  roleDetailDesc: "作者的詳細設定",
  jailbreak: "破限詞",
  roleWelcome: "開場白",
  accountId: "internal-uuid",
};

afterEach(() => vi.unstubAllGlobals());

it("reads batch talk counts without turning missing or invalid counts into zero", async () => {
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ heat: { a: 8 }, talkNum: { a: 12, zero: 0, negative: -1, text: "3", fraction: 1.5 } })));
  expect(await upstream.fetchHeats(env, ["a", "zero", "missing"])).toEqual({ heat: { a: 8 }, talkNum: { a: 12, zero: 0 } });
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ heat: { a: 8 } })));
  expect(await upstream.fetchHeats(env, ["a"])).toEqual({ heat: { a: 8 }, talkNum: {} });
});

describe("語區判定", () => {
  it("簡繁體併成 zh，其餘三種各自一區", () => {
    expect(projectRole({ ...mainSiteRole, language: "zh-Hans" }).zone).toBe("zh");
    expect(projectRole({ ...mainSiteRole, language: "zh-Hant" }).zone).toBe("zh");
    expect(projectRole({ ...mainSiteRole, language: "en" }).zone).toBe("en");
    expect(projectRole({ ...mainSiteRole, language: "ja" }).zone).toBe("ja");
    expect(projectRole({ ...mainSiteRole, language: "ko" }).zone).toBe("ko");
  });

  it("沒標或標了不認得的值 → all：寧可每區都看得到，不要憑空消失", () => {
    expect(projectRole({ ...mainSiteRole, language: "all" }).zone).toBe("all");
    expect(projectRole({ ...mainSiteRole, language: "" }).zone).toBe("all");
    expect(projectRole({ ...mainSiteRole, language: undefined }).zone).toBe("all");
    expect(projectRole({ ...mainSiteRole, language: "fr" }).zone).toBe("all");
  });
});

describe("白名單投影", () => {
  it("只取列出的欄位，其餘一律不帶走", () => {
    const projected = projectRole({ ...mainSiteRole, someFieldAddedLater: "leak-me" });
    const serialized = JSON.stringify(projected);

    expect(serialized).not.toContain("leak-me");
    expect(serialized).not.toContain("internal-uuid");
    expect(serialized).not.toContain("作者的詳細設定");
    expect(serialized).not.toContain("破限詞");
  });

  it("開場白是公開的（訪客在角色頁就看得到），拿來當搜尋線索——放在開場白那一欄，正規化成簡體", () => {
    expect(projectRole(mainSiteRole).welcome).toBe("開場白");
    expect(buildSearchBody(projectRole(mainSiteRole))).toBe("开场白");
    expect(buildSearchText(projectRole(mainSiteRole))).not.toContain("开场白");
  });

  it("四個語言版本各自保留", () => {
    const p = projectRole(mainSiteRole);
    expect(p.names).toEqual({ zh: "夜行偵探", en: "Night Detective", ja: "夜行探偵", ko: "" });
    expect(p.summaries.en).toBe("Republic-era mystery");
  });

  it("標籤同時吃字串陣列與物件陣列", () => {
    expect(projectRole(mainSiteRole).tags).toEqual(["推理", "民國"]);
    expect(projectRole({ ...mainSiteRole, roleTag: [{ tagName: "科幻" }] }).tags).toEqual(["科幻"]);
    // 線上實際回的是這個形狀；漏認它等於整站沒有標籤
    expect(projectRole({ ...mainSiteRole, roleTag: [{ icon: "", text: "修仙", type: 2 }, { text: " 養成 " }] }).tags).toEqual(["修仙", "養成"]);
    expect(projectRole({ ...mainSiteRole, roleTag: null }).tags).toEqual([]);
  });

  it("計數欄位髒了也不會炸，退成 0", () => {
    const p = projectRole({ ...mainSiteRole, talkNum: "not-a-number", followNum: -5 });
    expect(p.talkNum).toBe(0);
    expect(p.followNum).toBe(0);
  });

  it("名稱一欄、簡介與標籤一欄；存的是正規化後的字（繁→簡、小寫）", () => {
    const name = buildSearchName(projectRole(mainSiteRole));
    for (const term of ["夜行侦探", "night detective", "夜行探侦"]) expect(name).toContain(term);
    expect(name).not.toContain("夜行偵探");
    const text = buildSearchText(projectRole(mainSiteRole));
    for (const term of ["民国背景推理", "推理"]) expect(text).toContain(term);
    expect(text).not.toContain("夜行侦探");
  });
});

describe("上游呼叫的 HTTP 形狀", () => {
  it("問身分時帶 Bearer，讀卡片時不帶任何憑證", async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
      const body = String(url).includes("/me") ? { accountNumId: 10001 } : mainSiteRole;
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    });

    await upstream.fetchMe(env, "secret-token");
    await upstream.fetchRole(env, "role-1");

    expect(calls[0].url).toBe(`${env.PROVIDER_API_BASE_HARBOR}/open/v1/me`);
    expect(calls[0].headers.Authorization).toBe("Bearer secret-token");
    // 同步跑在排程裡，那時沒有使用者在線——讀卡片這條路不該需要任何人的憑證。
    expect(calls[1].url).toBe(`${env.PROVIDER_API_BASE_HARBOR}/open/v1/role/detail?roleId=role-1`);
    expect(calls[1].headers.Authorization).toBeUndefined();
    // 上游掛在 Cloudflare 後面，沒有 User-Agent 會被 bot 防護擋成 403。
    for (const call of calls) expect(call.headers["User-Agent"]).toContain("Personae");
  });

  it("我的卡片只向上游要本站建的那一組（creationMethod=hearthroom）", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(String(url));
      return new Response(JSON.stringify({ roleList: [], total: 0, hasNextPage: false }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    await upstream.fetchMyRoles(env, "tok", 1, 24);
    expect(calls[0]).toBe(`${env.PROVIDER_API_BASE_HARBOR}/open/v1/role/mine?pageNum=1&pageSize=24&creationMethod=hearthroom`);
  });

  it("角色詳情帶出建卡來源，登記時靠它分本站與主站", () => {
    expect(projectRole({ ...mainSiteRole, creationMethod: "hearthroom" }).creationMethod).toBe("hearthroom");
    expect(projectRole(mainSiteRole).creationMethod).toBe("");
  });

  it("roleId 有特殊字元也不會拼壞 URL", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      seen.push(String(url));
      return new Response(JSON.stringify(mainSiteRole), { status: 200 });
    });
    await upstream.fetchRole(env, "a b&c=d");
    expect(seen[0]).toContain("roleId=a%20b%26c%3Dd");
  });

  it("上游狀態碼對應到社群自己的錯誤語意", async () => {
    const cases: [number, number][] = [
      [401, 401],
      [403, 401],
      [404, 404],
      [500, 502],
      [503, 502],
    ];
    for (const [upstreamStatus, want] of cases) {
      vi.stubGlobal("fetch", async () => new Response("{}", { status: upstreamStatus }));
      await expect(upstream.fetchRole(env, "role-1")).rejects.toMatchObject({ status: want });
    }
  });

  it("主站用 400 record not found 回答不存在的卡：算找不到，不算上游故障", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "record not found" }), { status: 400 }));
    await expect(upstream.fetchRole(env, "role-1")).rejects.toMatchObject({ status: 404 });
    // 同一支處理函式連資料庫出錯也回 400；那種仍是上游故障，不能說成卡不存在。
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "dial tcp: connection refused" }), { status: 400 }));
    await expect(upstream.fetchRole(env, "role-1")).rejects.toMatchObject({ status: 502 });
  });

  it("上游沒回公開數字 ID 就不算通過驗證", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ nickName: "月光" }), { status: 200 }));
    await expect(upstream.fetchMe(env, "t")).rejects.toBeInstanceOf(HttpError);
  });
});


it.each(['harbor', 'harbor'] as const)('keeps the portrait background in %s author lists without exposing private fields', async (provider) => {
 vi.stubGlobal('fetch', async () => new Response(JSON.stringify({roleList:[{...mainSiteRole, roleBackgroundLandscape:'https://cdn.example.test/landscape.png'}], total:1, hasNextPage:false})));
 const page = await upstream.fetchMyRoles(env, 'fixture-token', 1, 24, provider);
 expect(page.items[0]).toMatchObject({avatarUrl:mainSiteRole.roleBackground, backgroundUrl:mainSiteRole.roleBackground});
 expect(page.items[0]).not.toHaveProperty('roleBackgroundLandscape');
 expect(page.items[0]).not.toHaveProperty('roleDetailDesc');
});

it('carries the last content edit time into author lists and drops the provider zero time', async () => {
 vi.stubGlobal('fetch', async () => new Response(JSON.stringify({roleList:[
  {...mainSiteRole, contentLastEditedAt:'2026-11-26T08:30:00Z'},
  {...mainSiteRole, characterRoleId:'role-zero', contentLastEditedAt:'0001-01-01T00:00:00Z'},
  {...mainSiteRole, characterRoleId:'role-none'},
 ], total:3, hasNextPage:false})));
 const page = await upstream.fetchMyRoles(env, 'fixture-token', 1, 24, 'harbor');
 expect(page.items[0].editedAt).toBe(Date.parse('2026-11-26T08:30:00Z'));
 expect(page.items[1]).not.toHaveProperty('editedAt');
 expect(page.items[2]).not.toHaveProperty('editedAt');
});

it("uses the portrait for card images and falls back for legacy avatar-only cards", () => {
  expect(projectRole(mainSiteRole).avatarUrl).toBe(mainSiteRole.roleBackground);
  expect(projectRole({...mainSiteRole, roleBackground: ""}).backgroundUrl).toBe(mainSiteRole.roleAvatar);
});

// 內容版本（Harbor role.content_hash）：「我的卡片」靠它比過審那一版與草稿現在的版本。
// 這裡驗的是兩個 repo 之間那一跳：供應商回的原始 JSON 真的被讀進來，沒回就不憑空生一個。
describe("內容版本", () => {
  it("我的卡片清單讀得到每張卡的 contentHash；供應商沒回就沒有這個欄位", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ roleList: [{ ...mainSiteRole, contentHash: "h-draft" }, { ...mainSiteRole, characterRoleId: "role-2" }], total: 2, hasNextPage: false })));
    const page = await upstream.fetchMyRoles(env, "tok", 1, 24);
    expect(page.items[0].contentHash).toBe("h-draft");
    expect(page.items[1]).not.toHaveProperty("contentHash");
  });

  it("卡片詳情的投影帶著 contentHash（封存版過審時記下的就是它）", () => {
    expect(projectRole({ ...mainSiteRole, contentHash: "h-sealed" }).contentHash).toBe("h-sealed");
    expect(projectRole(mainSiteRole)).not.toHaveProperty("contentHash");
  });

  it("逐張讀草稿版本用作者自己的 token；讀不到的那張就不回", async () => {
    const auth: (string | null)[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      auth.push(new Headers(init?.headers).get("Authorization"));
      const id = new URL(url).searchParams.get("roleId");
      if (id === "broken") return new Response("{}", { status: 500 });
      return new Response(JSON.stringify({ ...mainSiteRole, characterRoleId: id, contentHash: `h-${id}` }));
    });
    const found = await upstream.fetchContentHashes(env, "author-token", ["a", "broken", "b"]);
    expect([...found]).toEqual([["a", "h-a"], ["b", "h-b"]]);
    expect(auth.every((value) => value === "Bearer author-token")).toBe(true);
  });
});

it("reads the author-drawn share image into the public role, and keeps it out of author lists", async () => {
  expect(projectRole({...mainSiteRole, roleShareImage: "https://assets.harperharbor.com/share.png"}).shareImageUrl).toBe("https://assets.harperharbor.com/share.png");
  // 供應商沒設時回 ""：當作沒有，不寫進封存的 public_role（指紋與觸發器都靠「沒有這個鍵」）
  expect(projectRole({...mainSiteRole, roleShareImage: ""})).not.toHaveProperty("shareImageUrl");
  expect(projectRole(mainSiteRole)).not.toHaveProperty("shareImageUrl");
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({roleList:[{...mainSiteRole, roleShareImage:'https://cdn.example.test/share.png'}], total:1, hasNextPage:false})));
  const page = await upstream.fetchMyRoles(env, 'fixture-token', 1, 24, 'harbor');
  expect(page.items[0]).not.toHaveProperty('roleShareImage');
  expect(page.items[0]).not.toHaveProperty('shareImageUrl');
});

it("reads the landscape background into the public role only when the provider sets one", () => {
  expect(projectRole({...mainSiteRole, roleBackgroundLandscape: "https://assets.harperharbor.com/land.png"}).backgroundLandscapeUrl).toBe("https://assets.harperharbor.com/land.png");
  expect(projectRole({...mainSiteRole, roleBackgroundLandscape: ""})).not.toHaveProperty("backgroundLandscapeUrl");
  expect(projectRole(mainSiteRole)).not.toHaveProperty("backgroundLandscapeUrl");
});

describe("活動點數池發放的 HTTP 形狀", () => {
  const stub = (res: () => Response | Promise<Response>) => {
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => { calls.push({ url: String(url), init }); return res(); });
    return calls;
  };
  const body = { key: "pay-1", accountNo: 63001, amount: 3000, campaignRef: "camp-1", contentRef: "content-1" };
  const paid = { key: "pay-1", accountNo: 63001, amount: 3000, entryId: "entry-1", paidAt: "2026-10-15T00:00:00Z", expiresAt: null, usageScope: "all", replayed: false };

  it("payCampaign 帶操作者令牌 POST /open/v1/campaign-pool/payouts，本體原樣、有逾時；200 → paid（含 replayed）", async () => {
    const calls = stub(() => Response.json(paid));
    expect(await upstream.payCampaign(env, "tok-1", body, "harbor")).toEqual({ kind: "paid", entryId: "entry-1", paidAt: "2026-10-15T00:00:00Z", replayed: false });
    expect(calls[0]!.url).toBe(`${env.PROVIDER_API_BASE_HARBOR}/open/v1/campaign-pool/payouts`);
    expect(calls[0]!.init!.method).toBe("POST");
    const headers = calls[0]!.init!.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer tok-1");
    expect(headers["User-Agent"]).toContain("Personae");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(String(calls[0]!.init!.body))).toEqual(body);
    expect(calls[0]!.init!.signal).toBeInstanceOf(AbortSignal);
    stub(() => Response.json({ ...paid, replayed: true }));
    expect(await upstream.payCampaign(env, "tok-1", body, "harbor")).toMatchObject({ kind: "paid", replayed: true });
  });

  it("payCampaign：池不足 → insufficient；Provider 沒寫入的拒絕 → rejected＋代碼；5xx、斷線、逾時、本體不是 JSON → unknown", async () => {
    stub(() => Response.json({ error: "pool_insufficient" }, { status: 409 }));
    expect(await upstream.payCampaign(env, "t", body, "harbor")).toEqual({ kind: "insufficient" });
    for (const [s, code] of [[400, "invalid_request"], [401, "unauthorized"], [403, "forbidden"], [404, "account_not_found"], [409, "pool_not_configured"], [409, "pool_disabled"], [409, "payout_over_limit"], [409, "idempotency_conflict"]] as const) {
      stub(() => Response.json({ error: code }, { status: s }));
      expect([s, await upstream.payCampaign(env, "t", body, "harbor")]).toEqual([s, { kind: "rejected", code }]);
    }
    for (const res of [() => Response.json({ error: "temporarily_unavailable" }, { status: 503 }), () => new Response("boom", { status: 500 }), () => new Response("<html>", { status: 200 }),
      () => Response.json({ ok: true }), () => new Response("<html>challenge</html>", { status: 403 }), () => Response.json({ error: "rate limited, try later" }, { status: 429 })]) {
      stub(res);
      expect(await upstream.payCampaign(env, "t", body, "harbor")).toEqual({ kind: "unknown" });
    }
    vi.stubGlobal("fetch", async () => { throw new TypeError("network down"); });
    expect(await upstream.payCampaign(env, "t", body, "harbor")).toEqual({ kind: "unknown" });
    vi.stubGlobal("fetch", async () => { throw new DOMException("timed out", "TimeoutError"); });
    expect(await upstream.payCampaign(env, "t", body, "harbor")).toEqual({ kind: "unknown" });
  });

  it("getCampaignPayout 帶令牌 GET 並把 key 編進路徑；200 → paid、404 not_found → absent、其餘 → unknown", async () => {
    const calls = stub(() => Response.json(paid));
    expect(await upstream.getCampaignPayout(env, "tok-2", "a/b", "harbor")).toEqual({ kind: "paid", entryId: "entry-1", paidAt: "2026-10-15T00:00:00Z" });
    expect(calls[0]!.url).toBe(`${env.PROVIDER_API_BASE_HARBOR}/open/v1/campaign-pool/payouts/a%2Fb`);
    expect(calls[0]!.init!.method ?? "GET").toBe("GET");
    expect((calls[0]!.init!.headers as Record<string, string>).Authorization).toBe("Bearer tok-2");
    expect(calls[0]!.init!.signal).toBeInstanceOf(AbortSignal);
    stub(() => Response.json({ error: "not_found" }, { status: 404 }));
    expect(await upstream.getCampaignPayout(env, "t", "k", "harbor")).toEqual({ kind: "absent" });
    for (const res of [() => new Response("nope", { status: 404 }), () => Response.json({ error: "forbidden" }, { status: 403 }), () => Response.json({ error: "temporarily_unavailable" }, { status: 503 }), () => new Response("x", { status: 200 })]) {
      stub(res);
      expect(await upstream.getCampaignPayout(env, "t", "k", "harbor")).toEqual({ kind: "unknown" });
    }
    vi.stubGlobal("fetch", async () => { throw new DOMException("timed out", "TimeoutError"); });
    expect(await upstream.getCampaignPayout(env, "t", "k", "harbor")).toEqual({ kind: "unknown" });
  });
});
