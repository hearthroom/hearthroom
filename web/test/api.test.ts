import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerCard, unregisterCard, createRole, fetchLibraryImages, fetchWorldbookEntries, readKeywordList } from "../src/lib/api";

/** 上游真實回應的形狀（2026-09-06 線上抓的）：`list` 而不是 `entries`，關鍵詞是 JSON 字串。 */
const UPSTREAM_ROW = {
  id: 424561, entryId: "e-1", worldbookId: "wb-1", name: "eldoria",
  content: "A forest.", keywords: '["eldoria","wood","forest"]', category: "custom",
  isEnabled: true, isConstant: false, triggerRegion: "both", priority: 60, sortOrder: 0, activationCount: 0,
};

afterEach(() => vi.unstubAllGlobals());

describe("fetchWorldbookEntries", () => {
  it("讀上游的 list 與 JSON 字串關鍵詞", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ list: [UPSTREAM_ROW] }), { status: 200 })));
    const entries = await fetchWorldbookEntries("wb-1", "tok");
    expect(entries).toEqual([
      { entryId: "e-1", name: "eldoria", content: "A forest.", keywords: ["eldoria", "wood", "forest"], secondaryKeywords: [], isEnabled: true, isConstant: false, semanticRecall: true, category: "custom", triggerRegion: "both", activationCount: 0 },
    ]);
  });

  it("也吃 entries 陣列那種形狀，關鍵詞已是陣列就原樣用", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ entries: [{ ...UPSTREAM_ROW, keywords: ["a"] }] }), { status: 200 })));
    expect((await fetchWorldbookEntries("wb-1", "tok"))[0].keywords).toEqual(["a"]);
  });
});

describe("readKeywordList", () => {
  it("JSON 字串、陣列、逗號分隔、空值", () => {
    expect(readKeywordList('["a"," b "]')).toEqual(["a", "b"]);
    expect(readKeywordList(["x", ""])).toEqual(["x"]);
    expect(readKeywordList("甲、乙, 丙")).toEqual(["甲", "乙", "丙"]);
    expect(readKeywordList("")).toEqual([]);
    expect(readKeywordList(null)).toEqual([]);
  });
});

describe("createRole", () => {
  it("建卡自報 origin=hearthroom：上游記在卡上，本站只認這種卡", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ roleId: "r1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await createRole({ roleName: "阿芙拉", language: "zh-Hant" }, "tok");
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(JSON.parse(String(init.body))).toEqual({ roleName: "阿芙拉", language: "zh-Hant", origin: "hearthroom", visibility: "unlisted" });
  });
});

describe("fetchLibraryImages", () => {
  it("明說 kind（上游不給就只看圖片），拆 {code,data} 殼，存量圖沒 kind 當圖片", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ code: 0, data: { total: 1, quota: 10000, usedBytes: 5, byteQuota: 500 << 20, imageList: [{ id: 9, imageUrl: "https://cdn.test/9.png", moderationState: "legacy" }] } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const page = await fetchLibraryImages({ kind: "unfiled" }, 2, 24, "tok", "font");
    expect(String((fetchMock.mock.calls[0] as unknown as [string])[0])).toContain("/open/v1/image/list?scope=unfiled&kind=font&pageNum=2&pageSize=24");
    expect(page.items[0]).toMatchObject({ id: 9, kind: "image", byteSize: 0 });
    expect(page.byteQuota).toBe(500 << 20);
  });
});

describe("錯誤訊息給人看", () => {
  it("作品處置的自審拒絕沿用產品說明，不顯示內部錯誤碼", async () => {
    const { describeApiError } = await import("../src/lib/api");
    const { i18n, loadLocale, LOCALE_CODES } = await import("../src/lib/i18n");
    const initial=i18n.global.locale.value;
    try {
      for(const locale of LOCALE_CODES){
        await loadLocale(locale);i18n.global.locale.value=locale as never;
        expect(describeApiError(403, "moderation_self_review")).toBe(i18n.global.t("moderation.error.moderation_self_review"));
        expect(describeApiError(403, "moderation_self_review")).not.toContain("moderation_self_review");
      }
    } finally { i18n.global.locale.value=initial; }
  });

  it("認得的錯誤碼各有一句人話；不認得的碼附在後面；伺服器寫給人看的句子原樣講", async () => {
    const { describeApiError } = await import("../src/lib/api");
    const { i18n } = await import("../src/lib/i18n");
    expect(describeApiError(400, "role_in_review")).toBe(i18n.global.t("error.roleInReview"));
    expect(describeApiError(400, "invalid_arguments")).toBe(i18n.global.t("error.invalidArguments"));
    expect(describeApiError(400, "weird_code")).toBe(`${i18n.global.t("state.requestFailed")} (weird_code)`);
    expect(describeApiError(400, "內容包含不適當字詞")).toBe("內容包含不適當字詞");
    expect(describeApiError(502, "")).toBe(i18n.global.t("state.serverBusy"));
  });

  // 2026-09-11 一位作者存 1.18 MB 的規則只看到「請求失敗 (validate_reject)」。
  // 上游現在附 detail：有就講出多大、上限多少、第幾條叫什麼；沒有就退回通用那句。
  // 開場網頁的上限以 MB 講（契約放寬到 100 MB）；卡片樣式仍以 KB 講。
  it.each([
    ["openingPage", "開場網頁", "開局", 100_000_000, 120_000_000, "120.*100"],
    ["openingPage", "開場網頁", "開局", 512 * 1024, 700 * 1024, "0\\.7.*0\\.5"],
    ["cardCss", "卡片樣式", "進階", 512 * 1024, 512 * 1024 + 1, "513.*512"],
  ])("validate_reject 的 %s 明細保留原因和修改入口", async (reason, label, section, max, actual, sizes) => {
    const { json } = await import("../src/lib/api");
    const res = new Response(JSON.stringify({
      error: "validate_reject",
      detail: { reason, index: -1, max, actual },
    }), { status: 400 });
    await expect(json(res)).rejects.toMatchObject({
      reason,
      message: expect.stringMatching(new RegExp(`${label}.*${sizes}.*${section}`)),
    });
  });

  it("validate_reject 帶明細就照明細講", async () => {
    const { describeApiError } = await import("../src/lib/api");
    const { i18n } = await import("../src/lib/i18n");
    const whole = describeApiError(400, "validate_reject", { reason: "rulesTotal", index: -1, name: "", max: 32 * 1024 * 1024, actual: 34 * 1024 * 1024, unit: "bytes" });
    expect(whole).toBe(i18n.global.t("error.validateReject.rulesTotal", { sizeMB: "34", maxMB: 32, index: 0, name: "", sizeKB: 34816, maxKB: 32768 }));
    expect(whole).toContain("34");
    expect(whole).toContain("32");
    const one = describeApiError(400, "validate_reject", { reason: "ruleReplace", index: 1, name: "特化庫", max: 131072, actual: 131073, unit: "bytes" });
    expect(one).toContain("2");
    expect(one).toContain("特化庫");
    expect(one).toContain("129");
    expect(describeApiError(400, "validate_reject")).toBe(i18n.global.t("error.validateReject"));
    expect(describeApiError(400, "validate_reject", { reason: "mountLayer" })).toBe(i18n.global.t("error.validateReject"));
    expect(describeApiError(413, "")).toBe(i18n.global.t("error.payloadTooLarge"));
  });

  // 2026-09-11 作者的額外指示超過 500 字，畫面寫「服務暫時無法回應 (jailbreak_too_long)」。
  it("角色欄位超長：帶 detail.field 就說哪個欄位、幾個字、上限多少", async () => {
    const { describeApiError } = await import("../src/lib/api");
    const { i18n } = await import("../src/lib/i18n");
    const msg = describeApiError(400, "jailbreak_too_long", { field: "jailbreak", max: 500, actual: 812, unit: "chars" });
    expect(msg).toContain("812");
    expect(msg).toContain("500");
    expect(msg).not.toContain("jailbreak_too_long");
    expect(describeApiError(400, "role_welcome_too_long")).toBe(i18n.global.t("error.fieldTooLong"));
  });
});

describe("使用者設定（全局人設）", () => {
  it("讀回上游的人設與暱稱；存檔只送動到的欄位", async () => {
    const { fetchPlayerPersona, savePlayerPersona } = await import("../src/lib/api");
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/player/persona")) return new Response(JSON.stringify({ userName: "小明", userSex: "man", userDefine: "", nickName: "阿強", exists: true }), { status: 200 });
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual({ userDefine: "高二學生" });
      return new Response(JSON.stringify({ userName: "小明", userSex: "man", userDefine: "高二學生" }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const p = await fetchPlayerPersona("tok");
    expect(p).toEqual({ userName: "小明", userSex: "man", userDefine: "", nickName: "阿強", exists: true });
    const saved = await savePlayerPersona({ userDefine: "高二學生" }, "tok");
    expect(saved.userDefine).toBe("高二學生");
    vi.unstubAllGlobals();
  });
});

// 2026-09-11 上傳走直傳：意向 → PUT 到儲存 → 完成。舊路只在上游沒有這條路、或儲存連不上時才用。
describe("uploadImage", () => {
  class FakeXHR {
    static instances: FakeXHR[] = [];
    static behave: "ok" | "unreachable" | "rejected" = "ok";
    status = 0;
    upload = { onprogress: null as null | ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) };
    onload: null | (() => void) = null;
    onerror: null | (() => void) = null;
    onabort: null | (() => void) = null;
    url = "";
    method = "";
    body: unknown = null;
    headers: Record<string, string> = {};
    open(method: string, url: string) { this.method = method; this.url = url; }
    setRequestHeader(k: string, v: string) { this.headers[k] = v; }
    send(body: unknown) {
      this.body = body;
      FakeXHR.instances.push(this);
      queueMicrotask(() => {
        if (FakeXHR.behave === "unreachable") { this.onerror?.(); return; }
        this.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 10 });
        this.status = FakeXHR.behave === "ok" ? 200 : 403;
        this.onload?.();
      });
    }
  }
  const file = new File([new Uint8Array(10)], "a.wav");
  const ok = (data: unknown) => new Response(JSON.stringify({ code: 0, data }), { status: 200 });
  let calls: Array<{ url: string; body: unknown }>;
  const stubFetch = (handler: (url: string, init?: RequestInit) => Response) => {
    calls = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { calls.push({ url, body: init?.body }); return handler(url, init); }));
  };
  beforeEach(() => { FakeXHR.instances = []; FakeXHR.behave = "ok"; vi.stubGlobal("XMLHttpRequest", FakeXHR); });
  afterEach(() => vi.unstubAllGlobals());

  it("直傳：意向、PUT 到簽名網址、完成；回登記後的網址並回報進度", async () => {
    const { uploadImage } = await import("../src/lib/api");
    stubFetch((url) => url.endsWith("/uploadIntent") ? ok({ uploadId: "cred", uploadUrl: "https://storage.test/put", contentType: "application/octet-stream" }) : ok({ imageUrl: "https://cdn.test/a.wav" }));
    const progress: number[] = [];
    expect(await uploadImage(file, "tok", undefined, ["f-1"], (f) => progress.push(f))).toBe("https://cdn.test/a.wav");
    expect(FakeXHR.instances.map((x) => [x.method, x.url])).toEqual([["PUT", "https://storage.test/put"]]);
    // 型別送上游指定的、不送 file.type：它和大小一起簽在網址裡
    expect(FakeXHR.instances[0].headers["Content-Type"]).toBe("application/octet-stream");
    expect(calls.map((c) => c.url.split("/open/v1/image/")[1])).toEqual(["uploadIntent", "uploadComplete"]);
    expect(JSON.parse(String(calls[1].body))).toEqual({ uploadId: "cred", fileName: "a.wav", folderIds: ["f-1"] });
    expect(progress).toEqual([0.5, 1]);
  });

  it.each([404, 426])("card images never fall back to the personal library after status %s", async status => {
    const { uploadImage } = await import("../src/lib/api");
    const png = new File(["synthetic PNG"], "same.png", { type: "image/png" });
    stubFetch((url) => url.endsWith("/uploadIntent") ? ok({ uploadId: "card-upload", uploadUrl: "https://storage.test/staging", contentType: "image/png" }) : ok({ imageUrl: "https://cdn.test/card-media/source/unique" }));
    expect(await uploadImage(png, "tok", "role-1")).toBe("https://cdn.test/card-media/source/unique");
    expect(calls.map(c => c.url.split("/open/v1/")[1])).toEqual(["role/role-1/images/uploadIntent", "role/role-1/images/uploadComplete"]);
    expect(JSON.parse(String(calls[1].body))).toEqual({ uploadId: "card-upload" });
    expect(FakeXHR.instances[0].body).toBe(png);

    stubFetch(() => new Response(JSON.stringify({ error: status === 404 ? "not_found" : "page_outdated" }), { status }));
    await expect(uploadImage(png, "tok", "role-1")).rejects.toMatchObject({ status });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("/role/role-1/images/uploadIntent");
  });

  it("retries the same card upload ticket after losing the complete response", async () => {
    const { uploadImage } = await import("../src/lib/api");
    const image = new File(["unique retry fixture"], "retry.png", { type: "image/png" });
    let intents=0, completes=0;
    stubFetch(url => {
      if (url.endsWith("/uploadIntent")) { intents++; return ok({uploadId:"stable-ticket",uploadUrl:"https://storage.test/retry",contentType:"image/png"}); }
      completes++;
      if(completes===1) throw new TypeError("reply lost");
      return ok({imageUrl:"https://cdn.test/card-media/stable"});
    });
    await expect(uploadImage(image,"tok","card-retry")).rejects.toThrow("reply lost");
    expect(await uploadImage(image,"tok","card-retry")).toContain("/card-media/");
    expect(intents).toBe(1);
    expect(completes).toBe(2);
    expect(FakeXHR.instances).toHaveLength(1);
  });

  it("意向帶上檔案的型別，SVG 不會被當成 PNG", async () => {
    const { uploadImage } = await import("../src/lib/api");
    stubFetch((url) => url.endsWith("/uploadIntent") ? ok({ uploadId: "svg", uploadUrl: "https://storage.test/put", contentType: "image/svg+xml" }) : ok({ imageUrl: "https://cdn.test/icon.svg" }));
    await uploadImage(new File(["<svg/>"], "icon.svg"), "tok");
    expect(JSON.parse(String(calls[0].body))).toEqual({ byteSize: 6, contentType: "image/svg+xml" });
    expect(FakeXHR.instances[0].headers["Content-Type"]).toBe("image/svg+xml");
  });

  it("GIF 原檔直接送到儲存，保留檔名且不轉成靜態圖片", async () => {
    const { uploadImage } = await import("../src/lib/api");
    const animated = new File(["GIF89a synthetic animation bytes"], "avatar.gif", { type: "image/gif" });
    stubFetch((url) => url.endsWith("/uploadIntent")
      ? ok({ uploadId: "gif-upload", uploadUrl: "https://storage.test/put" })
      : ok({ imageUrl: "https://assets.lunatalk.ai/u/test/avatar.gif" }));
    await uploadImage(animated, "tok");
    expect(FakeXHR.instances[0].body).toBe(animated);
    expect(JSON.parse(String(calls[1].body)).fileName).toBe("avatar.gif");
  });

  it("上游沒有這條路（404）就走舊的一次送上去", async () => {
    const { uploadImage } = await import("../src/lib/api");
    stubFetch((url) => url.endsWith("/uploadIntent") ? new Response("", { status: 404 }) : ok({ imageUrl: "https://cdn.test/legacy.wav" }));
    expect(await uploadImage(file, "tok")).toBe("https://cdn.test/legacy.wav");
    expect(FakeXHR.instances).toEqual([]);
    expect(calls.map((c) => c.url.split("/open/v1/image/")[1])).toEqual(["uploadIntent", "upload"]);
  });

  it("儲存連不上（狀態 0）才備援；儲存拒收（有狀態碼）就報錯，不會傳第二次", async () => {
    const { uploadImage } = await import("../src/lib/api");
    stubFetch((url) => url.endsWith("/uploadIntent") ? ok({ uploadId: "cred", uploadUrl: "https://storage.test/put" }) : ok({ imageUrl: "https://cdn.test/legacy.wav" }));
    FakeXHR.behave = "unreachable";
    expect(await uploadImage(file, "tok")).toBe("https://cdn.test/legacy.wav");
    expect(calls.map((c) => c.url.split("/open/v1/image/")[1])).toEqual(["uploadIntent", "upload"]);

    FakeXHR.behave = "rejected";
    stubFetch((url) => url.endsWith("/uploadIntent") ? ok({ uploadId: "cred", uploadUrl: "https://storage.test/put" }) : ok({ imageUrl: "x" }));
    await expect(uploadImage(file, "tok")).rejects.toThrow();
    expect(calls.map((c) => c.url.split("/open/v1/image/")[1])).toEqual(["uploadIntent"]);
  });

  it("意向就被配額擋下：錯誤說人話，不碰儲存", async () => {
    const { uploadImage } = await import("../src/lib/api");
    const { i18n } = await import("../src/lib/i18n");
    stubFetch(() => new Response(JSON.stringify({ error: "quota_bytes_exceeded" }), { status: 400 }));
    await expect(uploadImage(file, "tok")).rejects.toThrow(i18n.global.t("error.quotaBytesExceeded"));
    expect(FakeXHR.instances).toEqual([]);
  });
});

it("建立上游設定只送協定欄位，不把社群分級一起帶去", async () => {
 const fetchMock=vi.fn(async()=>new Response(JSON.stringify({roleId:"r1"}),{status:200}));vi.stubGlobal("fetch",fetchMock);
 const draft={roleName:"Support",language:"en",contentRatingIntent:"r18",contentRating:"R18",isR18:true,nsfw:true,rating:"R"};
 await createRole(draft,"token");
 const init=(fetchMock.mock.calls[0] as unknown as [string,RequestInit])[1];
 expect(JSON.parse(String(init.body))).toEqual({roleName:"Support",language:"en",origin:"hearthroom",visibility:"unlisted"});
});

it("sends customInstructions while keeping the editor draft intact", async () => {
  const { patchRoleDocument } = await import("../src/lib/api");
  const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  const draft = { jailbreak: "", roleDesc: "keep" };
  await patchRoleDocument("r1", draft, "tok");
  const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
  expect(JSON.parse(String(init.body))).toEqual({ fields: { customInstructions: "", roleDesc: "keep" } });
  expect(draft).toEqual({ jailbreak: "", roleDesc: "keep" });
});

it('normalizes Arkolink wallet balances without treating reserved credits as spendable',async()=>{
  const {setProvider}=await import('../src/lib/provider');
  const {fetchWallet}=await import('../src/lib/api');
  setProvider('arkolink');
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({available:120,permanent:100,expiring:40,reserved:20,ledger:[]}))));
  try {expect(await fetchWallet('fixture')).toEqual({score:80,tempScore:40,plans:[],expiries:[]});}finally{setProvider('retired')}
});

it('Arkolink wallet in the contract shape (score, tempScore, expiries) is taken as is, earliest batch first',async()=>{
  const {setProvider}=await import('../src/lib/provider');
  const {fetchWallet}=await import('../src/lib/api');
  setProvider('arkolink');
  const expiries=[{amount:150,expiresAt:'2026-10-23T04:00:00+08:00',kind:'checkin'},{amount:300,expiresAt:'2026-10-22T04:00:00+08:00',kind:'task'}];
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({score:100,tempScore:450,plans:[],expiries}))));
  try {expect(await fetchWallet('fixture')).toEqual({score:100,tempScore:450,plans:[],expiries:[expiries[1],expiries[0]]});}finally{setProvider('retired')}
});

it('Arkolink wallet: time-limited credits and their batches, earliest first, capped by what is spendable',async()=>{
  const {setProvider}=await import('../src/lib/provider');
  const {fetchWallet}=await import('../src/lib/api');
  setProvider('arkolink');
  const expiries=[{amount:150,expiresAt:'2026-10-23T04:00:00+08:00',kind:'checkin'},{amount:300,expiresAt:'2026-10-22T04:00:00+08:00',kind:'task'}];
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({available:30,permanent:0,expiring:450,reserved:420,expiries}))));
  try {expect(await fetchWallet('fixture')).toEqual({score:0,tempScore:30,plans:[],expiries:[expiries[1],expiries[0]]});}finally{setProvider('retired')}
});

 it("routes publication writes to the selected original provider, independently of the active account",async()=>{
 const request=vi.fn(async()=>new Response(JSON.stringify({status:'pending'}),{status:200}));
 vi.stubGlobal('fetch',request);
 await registerCard('original','harbor-token',false,[],'arkolink');
 await unregisterCard('original','harbor-token','arkolink');
 for(const call of request.mock.calls){const headers=new Headers((call as unknown as [string,RequestInit])[1].headers);expect(headers.get('X-Provider')).toBe('arkolink');expect(headers.get('Authorization')).toBe('Bearer harbor-token');}
 });

it('reuses the publication operation after a lost response and starts a new one after success',async()=>{
 const requests:string[]=[];
 vi.stubGlobal('fetch',vi.fn(async(_url,init)=>{requests.push(JSON.parse(init.body).operationId);if(requests.length===1)throw new Error('network');return new Response('{}',{status:200})}));
 await expect(registerCard('retry-operation','proof',false,[],'retired')).rejects.toThrow('network');
 await registerCard('retry-operation','proof',false,[],'retired');
 await registerCard('retry-operation','proof',false,[],'retired');
 expect(requests[1]).toBe(requests[0]);expect(requests[2]).not.toBe(requests[1]);
});

it('retains the original publication consent with its operation after an unknown result',async()=>{
 const bodies:any[]=[],reads:string[]=[];
 vi.stubGlobal('fetch',vi.fn(async(url,init)=>{if(init.method==='GET'){reads.push(String(url));return Response.json({operation:{state:'pending',operationId:bodies[0].operationId}});}bodies.push(JSON.parse(init.body));if(bodies.length===1)throw new Error('network');return Response.json({});}));
 const original={policyRevision:'original-policy-cas',approvalRevision:'original-approval-cas'},later={policyRevision:'later-policy-cas',approvalRevision:'later-approval-cas'};
 await expect(registerCard('consent-retry','proof',false,[],'arkolink',undefined,undefined,original)).rejects.toThrow('network');
 await registerCard('consent-retry','proof',false,[],'arkolink',undefined,undefined,later);
 expect(bodies[1]).toMatchObject({operationId:bodies[0].operationId,expectedPolicyRevision:original.policyRevision,expectedApprovalRevision:original.approvalRevision});
 expect(reads).toHaveLength(1);expect(reads[0]).toContain('/publication/operations/'+bodies[0].operationId);
 await registerCard('consent-retry','proof',false,[],'arkolink',undefined,undefined,later);expect(bodies[2].expectedPolicyRevision).toBe(later.policyRevision);expect(bodies[2].operationId).not.toBe(bodies[1].operationId);
});

it.each(['complete','conflict','ordinary404','offline','changed'])('does not POST over a publication readback that is %s',async mode=>{
 const id='readback-'+mode,expected={policyRevision:'original-policy-cas',approvalRevision:'original-approval-cas'},bodies:any[]=[];
 const fetcher=vi.fn(async(_url,init)=>{
  if(init.method==='POST'){bodies.push(JSON.parse(init.body));if(bodies.length===1)throw new Error('network');return Response.json({});}
  if(mode==='offline')return Response.json({error:'temporarily_unavailable'},{status:503});
  if(mode==='ordinary404')return Response.json({error:'card_not_found'},{status:404});
  if(mode==='changed')return Response.json({error:'publication_operation_not_found',workVisibility:{policyRevision:'new-policy',approvalRevision:expected.approvalRevision,syncState:'complete',actions:['submit_review']}},{status:404});
  return Response.json({operation:{operationId:bodies[0].operationId,state:mode},...(mode==='complete'?{card:{id:'100001',status:'pending'}}:{})});
 });vi.stubGlobal('fetch',fetcher);
 await expect(registerCard(id,'proof',false,[],'arkolink',undefined,undefined,expected)).rejects.toThrow('network');
 if(mode==='complete')expect(await registerCard(id,'proof',false,[],'arkolink',undefined,undefined,expected)).toMatchObject({id:'100001',status:'pending'});
 else await expect(registerCard(id,'proof',false,[],'arkolink',undefined,undefined,expected)).rejects.toMatchObject({status:mode==='ordinary404'?404:mode==='offline'?503:409});
 expect(bodies).toHaveLength(1);
 if(mode==='conflict'||mode==='changed'){
  // A new consent alone cannot discard an unfinished durable operation.
  await expect(registerCard(id,'proof',false,[],'arkolink',undefined,undefined,{...expected,policyRevision:'new-explicit-consent'})).rejects.toMatchObject({status:409});
  const prior=fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async(url,init)=>String(url).endsWith('/edit')?Response.json({resubmit:false}):prior(url,init));
  const {beginCardEdit}=await import('../src/lib/api');
  await beginCardEdit(id,'proof','arkolink');
  await registerCard(id,'proof',false,[],'arkolink',undefined,undefined,{...expected,policyRevision:'new-explicit-consent'});
  expect(bodies[1].operationId).not.toBe(bodies[0].operationId);expect(bodies[1].expectedPolicyRevision).toBe('new-explicit-consent');
 }
});

describe("semantic recall readback", () => {
  it("reads explicit off and defaults old entries to on", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ entries: [{ ...UPSTREAM_ROW, semanticRecall: false }, UPSTREAM_ROW] }), { status: 200 })));
    expect((await fetchWorldbookEntries("wb-1", "tok")).map(e => e.semanticRecall)).toEqual([false, true]);
  });
});


describe('fetchEditorCardReference', () => {
  it('uses the authenticated owner lookup instead of the public card route', async () => {
    const expected={num:100021,provider:'arkolink',sourceRoleId:'synthetic-source'};
    const fetchMock=vi.fn(async()=>Response.json(expected));vi.stubGlobal('fetch',fetchMock);
    const {fetchEditorCardReference}=await import('../src/lib/api');
    expect(await fetchEditorCardReference('100021','synthetic-token','arkolink')).toEqual(expected);
    const [url,init]=fetchMock.mock.calls[0] as unknown as [string,RequestInit];
    expect(new URL(url,'https://fixture.test').pathname).toBe('/v1/me/cards/100021/author-reference');
    expect(new URL(url,'https://fixture.test').searchParams.get('lang')).toBeTruthy();
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer synthetic-token');
    expect(new Headers(init.headers).get('X-Provider')).toBe('arkolink');
    expect(init.method??'GET').toBe('GET');expect(init.body).toBeUndefined();
  });
});

// 開場網頁的原始上傳與整份讀取（任務 2026-11-25-opening-page-object-storage）
describe("uploadOpeningPage／fetchOpeningPage", () => {
  class PageXHR {
    static last: PageXHR | null = null;
    static reply: { status: number; body: string } | "hang" = { status: 200, body: "{}" };
    status = 0; responseText = ""; url = ""; method = ""; body: unknown = null; headers: Record<string, string> = {};
    upload = { onprogress: null as null | ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) };
    onload: null | (() => void) = null; onerror: null | (() => void) = null; onabort: null | (() => void) = null;
    open(method: string, url: string) { this.method = method; this.url = url; }
    setRequestHeader(k: string, v: string) { this.headers[k] = v; }
    abort() { queueMicrotask(() => this.onabort?.()); }
    send(body: unknown) {
      this.body = body; PageXHR.last = this;
      const reply = PageXHR.reply;
      if (reply === "hang") return;
      queueMicrotask(() => {
        this.upload.onprogress?.({ lengthComputable: true, loaded: 3, total: 6 });
        this.status = reply.status; this.responseText = reply.body; this.onload?.();
      });
    }
  }
  beforeEach(() => { PageXHR.last = null; PageXHR.reply = { status: 200, body: "{}" }; vi.stubGlobal("XMLHttpRequest", PageXHR); });

  it("PUT 原始 HTML：帶版本與 token，本體就是那個 Blob，回報進度、回新版本與大小", async () => {
    const { uploadOpeningPage } = await import("../src/lib/api");
    const { UPSTREAM_API } = await import("../src/lib/config");
    PageXHR.reply = { status: 200, body: JSON.stringify({ rules: [], openingPage: "", openingPageBytes: 6, openingPageUrl: "/open/v1/role/author-asset/opening?roleId=r%201", status: "passed", version: 8 }) };
    const page = new Blob(["<p>x</p>"]);
    const progress: number[][] = [];
    const saved = await uploadOpeningPage("r 1", page, 7, "tok", { onProgress: (a, b) => progress.push([a, b]) });
    expect(PageXHR.last!.method).toBe("PUT");
    expect(PageXHR.last!.url).toBe(`${UPSTREAM_API}/open/v1/role/r%201/opening-page?version=7`);
    expect(PageXHR.last!.headers).toMatchObject({ Authorization: "Bearer tok", "Content-Type": "text/html; charset=utf-8" });
    expect(PageXHR.last!.body).toBe(page);
    expect(progress).toEqual([[3, 6]]);
    expect(saved).toMatchObject({ version: 8, openingPageBytes: 6, openingPageUrl: "/open/v1/role/author-asset/opening?roleId=r%201", openingPage: "" });
  });

  it("上游拒收照一般的錯誤翻譯（版本衝突、太大）", async () => {
    const { uploadOpeningPage, ApiError } = await import("../src/lib/api");
    PageXHR.reply = { status: 409, body: JSON.stringify({ error: "version_conflict" }) };
    await expect(uploadOpeningPage("r1", new Blob(["x"]), 1, "tok")).rejects.toMatchObject({ status: 409, code: "version_conflict" });
    PageXHR.reply = { status: 413, body: JSON.stringify({ error: "file_too_large" }) };
    const err = await uploadOpeningPage("r1", new Blob(["x"]), 1, "tok").catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(413);
  });

  it("取消：中止上傳、丟 AbortError", async () => {
    const { uploadOpeningPage } = await import("../src/lib/api");
    const { isAbortError } = await import("../src/lib/opening-page");
    PageXHR.reply = "hang";
    const abort = new AbortController();
    const pending = uploadOpeningPage("r1", new Blob(["x"]), 1, "tok", { signal: abort.signal });
    abort.abort();
    await expect(pending).rejects.toSatisfy(isAbortError);
  });

  it("讀整份：相對路徑接在上游前面、帶 token，邊讀邊回報進度（分母用作者資產的大小）", async () => {
    const { fetchOpeningPage } = await import("../src/lib/api");
    const { UPSTREAM_API } = await import("../src/lib/config");
    const fetchMock = vi.fn(async () => new Response(new ReadableStream({
      start(c) { c.enqueue(new TextEncoder().encode("<p>")); c.enqueue(new TextEncoder().encode("hi</p>")); c.close(); },
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const progress: number[][] = [];
    const blob = await fetchOpeningPage("/open/v1/role/author-asset/opening?roleId=r1", "tok", { total: 9, onProgress: (a, b) => progress.push([a, b]) });
    expect(fetchMock).toHaveBeenCalledWith(`${UPSTREAM_API}/open/v1/role/author-asset/opening?roleId=r1`, expect.objectContaining({ headers: { Authorization: "Bearer tok" } }));
    expect(await blob.text()).toBe("<p>hi</p>");
    expect(progress).toEqual([[3, 9], [9, 9]]);
  });

  it("讀不到（沒有頁面、舊版本不保留）丟出帶狀態碼的錯誤", async () => {
    const { fetchOpeningPage } = await import("../src/lib/api");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "opening_page_expired" }), { status: 410 })));
    await expect(fetchOpeningPage("/x", "tok")).rejects.toMatchObject({ status: 410, code: "opening_page_expired" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "role_not_found" }), { status: 404 })));
    await expect(fetchOpeningPage("/x", "tok")).rejects.toMatchObject({ status: 404 });
  });
});
