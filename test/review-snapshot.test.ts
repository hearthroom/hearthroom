import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CANONICAL_ASSET_ORIGIN, LEGACY_ASSET_ORIGIN } from "../src/asset-origin";
import { HttpError } from "../src/types";
import { cardRewardFeatures, estimateTokens, matchesPublicHash, publicHash, readForReview, readSealedBundleForReview, readSealedForReview, REWARD_DISPLAY_RULE, REWARD_WORLDBOOK } from "../src/review-snapshot";
import { role } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

const own = {
  characterRoleId: "role-1", accountNumId: 10001, roleName: "夜行偵探", roleDesc: "民國背景推理",
  roleDetailDesc: "作者的詳細設定", customInstructions: "自訂指示", roleWelcome: "開場白",
  welcomeAlternates: JSON.stringify(["備選一", ""]), roleTag: ["推理"], language: "zh-Hans", talkExample: [],
};

/** 假供應商：照路徑回應，順手記下每個請求帶了什麼。 */
function provider(routes: Record<string, unknown | number>) {
  const seen: { path: string; auth: string | null }[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    seen.push({ path: u.pathname, auth: new Headers(init?.headers).get("Authorization") });
    const hit = routes[u.pathname];
    if (typeof hit === "number") return new Response("{}", { status: hit });
    if (hit === undefined) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify(hit), { status: 200 });
  });
  return seen;
}

describe("送審時讀整份設定", () => {
  it("只用作者的 token、只打公開契約的讀取路徑；組成審核頁要的形狀", async () => {
    const seen = provider({
      "/open/v1/role/detail": own,
      "/open/v1/worldbook/bindings": { bindings: [{ worldbookId: "wb-1" }] },
      "/open/v1/worldbook/detail": { name: "世界書", description: "說明", format: "arkolink" },
      "/open/v1/worldbook/entry/list": { entries: [
        { name: "常駐", content: "常駐內容", keywords: ["a"], isConstant: true },
        { name: "停用", content: "停用內容", isEnabled: false },
      ] },
      "/open/v1/role/author-asset": 404,
    });
    const d = (await readForReview(env, "author-token", "role-1", "arkolink")) as any;
    expect(seen.every((r) => r.auth === "Bearer author-token")).toBe(true);
    expect(seen.map((r) => r.path)).toEqual([
      "/open/v1/role/detail", "/open/v1/worldbook/bindings", "/open/v1/worldbook/detail", "/open/v1/worldbook/entry/list", "/open/v1/role/author-asset",
    ]);
    expect(d.document).toMatchObject({ roleName: "夜行偵探", roleDetailDesc: "作者的詳細設定", customInstructions: "自訂指示" });
    expect(d.greetings).toEqual({ welcome: "開場白", alternates: ["備選一"], prologue: [] });
    expect(d.worldbook).toMatchObject({ worldbookId: "wb-1", name: "世界書" });
    expect(d.worldbook.entries).toHaveLength(2);
    expect(d.authorAsset).toMatchObject({ rules: [], pageMode: "classic" });
    expect(d.costProfile).toMatchObject({ worldbookEntryCount: 2, worldbookEnabledCount: 1, worldbookConstantCount: 1 });
    expect(d.hashes.content).toMatch(/^sha256:[0-9a-f]{64}$/);
    // 作者身分不進快照（盲審）
    expect(JSON.stringify(d)).not.toContain("10001");
  });

  it("創作季只計啟用綁定中的啟用條目，保留原有的快照指紋口徑", async () => {
    const routes = {
      "/open/v1/role/detail": own,
      "/open/v1/worldbook/detail": { name: "世界書", description: "", format: "arkolink" },
      "/open/v1/worldbook/entry/list": { entries: [{ name: "條目", content: "封存內容" }] },
      "/open/v1/role/author-asset": { rules: [{ find: "opening", replace: "chapter" }] },
    };
    provider({...routes,"/open/v1/worldbook/bindings":{bindings:[{worldbookId:"wb-1",isActive:false}]}});
    const inactive = await readForReview(env,"author-token","role-1","arkolink");
    expect(cardRewardFeatures(inactive)).toBe(REWARD_DISPLAY_RULE);
    provider({...routes,"/open/v1/worldbook/bindings":{bindings:[{worldbookId:"wb-1",isActive:true}]}});
    const active = await readForReview(env,"author-token","role-1","arkolink");
    expect(cardRewardFeatures(active)).toBe(REWARD_DISPLAY_RULE | REWARD_WORLDBOOK);
    expect(inactive.hashes).toEqual(active.hashes);
  });

  it("同一份設定算兩次雜湊一樣；改了設定就不一樣", async () => {
    const routes = { "/open/v1/role/detail": own, "/open/v1/worldbook/bindings": { bindings: [] } };
    provider(routes);
    const a = await readForReview(env, "t", "role-1", "arkolink");
    const b = await readForReview(env, "t", "role-1", "arkolink");
    expect(a.hashes).toEqual(b.hashes);
    provider({ ...routes, "/open/v1/role/detail": { ...own, roleDetailDesc: "改過了" } });
    const c = await readForReview(env, "t", "role-1", "arkolink");
    expect(c.hashes.content).not.toBe(a.hashes.content);
    expect(c.hashes.welcome).toBe(a.hashes.welcome);
  });

  it("讀回來沒有私有設定（不是作者本人）→ 409；token 被拒 → 401", async () => {
    const { roleDetailDesc: _private, ...publicOnly } = own;
    provider({ "/open/v1/role/detail": publicOnly });
    await expect(readForReview(env, "t", "role-1", "arkolink")).rejects.toMatchObject({ status: 409 });
    provider({ "/open/v1/role/detail": 403 });
    const err = await readForReview(env, "t", "role-1", "arkolink").catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err.status).toBe(401);
  });

  it("封存版讀取保留開場網頁、開局呈現與開場選項供審核頁與試玩使用", async () => {
    provider({
      "/open/v1/hosting/revisions/rev-fy/review": {
        responses: {
          "/role/detail?roleId=rev-fy": { ...own, roleWelcome: "", rolePrologue: ["推開門", "敲門"] },
          "/worldbook/bindings?roleId=rev-fy": { bindings: [] },
          "/role/author-asset?roleId=rev-fy": {
            rules: [{ find: "[intro]", replace: "<p>場景</p>", targets: ["user"], promptOnly: true, trimStrings: [" "] }],
            mountTrigger: "", mountLayer: "over", pageMode: "sandbox",
            cardFormat: "fengyue", openingPage: "<section>風月介紹</section>", status: "passed", version: 2,
          },
        },
      },
    });
    const d = (await readSealedForReview({ ...env, HOSTING_SERVICE_KEY: "k" }, "rev-fy", "arkolink")) as any;
    expect(d.reviewDisplayRules).toMatchObject([{ targets: ["user"], promptOnly: true, trimStrings: [" "] }]);
    expect(d.greetings).toEqual({ welcome: "", alternates: ["備選一"], prologue: ["推開門", "敲門"] });
    expect(d.authorAsset).toMatchObject({
      pageMode: "sandbox",
      cardFormat: "fengyue",
      openingPage: "<section>風月介紹</section>",
      status: "passed",
      version: 2,
    });
  });

  it.each(["classic", "sandbox"])("引擎素材引用隨 %s 卡片封存，審核只讀設定，不下載或改寫素材", async (pageMode) => {
    const files = ["scene.glb", "avatar.vrm", "texture.ktx2", "sky.hdr"];
    const library = files.map(name => `https://media.example/u/fixture/${name}`);
    const relay = files.map(name =>
      `https://sandbox.example/gh/owner/game/${"a".repeat(40)}/${name}?h=${"b".repeat(64)}&n=1024&s=fixture`);
    const asset = {
      pageMode, openingPage: `<script>const assets = ${JSON.stringify(library)}</script>`,
      rules: [{ find: "scene", replace: JSON.stringify(relay) }],
    };
    const bindings = { bindings: [] };
    const seen = provider({
      "/open/v1/role/detail": own,
      "/open/v1/worldbook/bindings": bindings,
      "/open/v1/role/author-asset": asset,
      "/open/v1/hosting/revisions/rev/review": { responses: {
        "/role/detail?roleId=rev": own,
        "/worldbook/bindings?roleId=rev": bindings,
        "/role/author-asset?roleId=rev": asset,
      } },
    });
    const draft = await readForReview(env, "author", "draft", "arkolink");
    const service = { ...env, HOSTING_SERVICE_KEY: "fixture" };
    const { settings } = await readSealedBundleForReview(service, "rev", "arkolink");
    const detail = await readSealedForReview(service, "rev", "arkolink");
    expect(detail.authorAsset).toMatchObject(asset);
    expect(settings.authorAsset).toEqual(detail.authorAsset);
    expect(settings.hashes).toEqual(draft.hashes);
    expect(detail.hashes).toEqual(draft.hashes);
    expect(seen.map(r => r.path)).toEqual([
      "/open/v1/role/detail", "/open/v1/worldbook/bindings", "/open/v1/role/author-asset",
      "/open/v1/hosting/revisions/rev/review", "/open/v1/hosting/revisions/rev/review",
    ]);
    for (const url of [...library, ...relay]) {
      const changed = structuredClone(asset);
      const updated = url.replace("/fixture/", "/fixture/v2/").replace("a".repeat(40), "c".repeat(40));
      changed.openingPage = changed.openingPage.replace(url, updated);
      changed.rules[0]!.replace = changed.rules[0]!.replace.replace(url, updated);
      provider({ "/open/v1/role/detail": own, "/open/v1/worldbook/bindings": bindings, "/open/v1/role/author-asset": changed });
      const next = await readForReview(env, "author", "draft", "arkolink");
      expect(next.hashes.authorAsset).not.toBe(detail.hashes.authorAsset);
      expect(next.hashes.content).not.toBe(detail.hashes.content);
    }
  });

  it("分段讀取與作者端產生相同的內容指紋及審核投影", async () => {
    const revisionId = "rev-stream";
    const replacement = "x".repeat(32767) + "🙂 雙引號 \"、反斜線 \\、換行\n";
    const detail = { ...own, roleDetailDesc: "合成設定\ud83d", customInstructions: "\ude42" };
    const bindings = { bindings: [{ worldbookId: "wb-1" }] };
    const book = { name: "測試世界書", description: "設定" };
    const entries = { entries: [{ name: "條目", content: "條目🙂", keywords: ["測試"] }] };
    const promoImages = ["https://media.example/promo.webp"];
    const asset = {
      rules: [{ find: "fixture", replace: replacement, trimStrings: ["\n"] }],
      game: { howToPlay: "Legacy reviewer instructions", promoImages },
    };
    provider({
      "/open/v1/role/detail": detail,
      "/open/v1/worldbook/bindings": bindings,
      "/open/v1/worldbook/detail": book,
      "/open/v1/worldbook/entry/list": entries,
      "/open/v1/role/author-asset": asset,
    });
    const draft = await readForReview(env, "test-author", revisionId, "arkolink");

    const bytes = new TextEncoder().encode(JSON.stringify({ responses: {
      [`/role/detail?roleId=${revisionId}`]: detail,
      [`/worldbook/bindings?roleId=${revisionId}`]: bindings,
      "/worldbook/detail?worldbookId=wb-1": book,
      "/worldbook/entry/list?worldbookId=wb-1": entries,
      [`/role/author-asset?roleId=${revisionId}`]: asset,
    } }));
    vi.stubGlobal("fetch", async () => {
      let offset = 0;
      return new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          if (offset >= bytes.length) {
            controller.close();
            return;
          }
          controller.enqueue(bytes.subarray(offset, offset + 67));
          offset += 67;
        },
      }));
    });

    const sealed = await readSealedForReview({ ...env, HOSTING_SERVICE_KEY: "k" }, revisionId, "arkolink");
    expect(sealed).toEqual(draft);
    expect(sealed.promoImages).toEqual(promoImages);
    expect(sealed).not.toHaveProperty("gameHowToPlay");
  });

  it("封存回應尚未完整結束時回 502", async () => {
    vi.stubGlobal("fetch", async () => new Response('{"responses":{}'));
    await expect(readSealedForReview({ ...env, HOSTING_SERVICE_KEY: "k" }, "rev-broken", "arkolink"))
      .rejects.toMatchObject({ status: 502, message: "sealed revision read failed" });
  });

  it("keeps the sealed opening's truncation marker out of the content fingerprint", async () => {
    async function read(truncated: boolean) {
      provider({
        "/open/v1/hosting/revisions/rev-opening/review": {
          responses: {
            "/role/detail?roleId=rev-opening": { ...own, roleWelcome: "" },
            "/worldbook/bindings?roleId=rev-opening": { bindings: [] },
            "/role/author-asset?roleId=rev-opening": {
              rules: [], openingMode: "page", openingPage: "<button>Open</button>",
              ...(truncated ? { openingPageTruncated: true, openingPageBytes: 524300 } : {}),
            },
          },
        },
      });
      return readSealedForReview({ ...env, HOSTING_SERVICE_KEY: "k" }, "rev-opening", "arkolink");
    }

    const complete = await read(false);
    const prefix = await read(true);
    expect(prefix.authorAsset).toMatchObject({ openingPageTruncated: true });
    expect(complete.authorAsset).not.toHaveProperty("openingPageTruncated");
    expect(prefix.hashes).toEqual(complete.hashes);
  });
});

describe("公開指紋", () => {
  const legacyCard = {
    ...role({ roleId: "role-1", tags: ["推理"] }),
    avatarUrl: "https://assets.harperharbor.com/cover.png",
    backgroundUrl: "https://assets.harperharbor.com/bg.png",
  };
  it("只看訪客看得到的欄位：熱度變了不算，名字變了才算", async () => {
    const base = role({ roleId: "role-1" });
    const h = await publicHash(base);
    expect(h).toMatch(/^pub1:[0-9a-f]{64}$/);
    expect(await publicHash({ ...base, talkNum: 999, followNum: 9 })).toBe(h);
    expect(await publicHash({ ...base, names: { ...base.names, zh: "改名了" } })).not.toBe(h);
    expect(await publicHash({ ...base, avatarUrl: "https://assets.arkolink.com/other.png" })).not.toBe(h);
  });

  it("分享圖只在有的時候才進指紋：沒有分享圖的卡，指紋一個位元都不變", async () => {
    const base = legacyCard;
    // 釘死正規化為 Arkolink 後的基準值，同時保留切換前舊網域基準值的相容比對
    const pinned = "pub1:bd4c9ce283e265aba5bf3053d708a265d6aac50a4ce6496f6615160194e20e9b";
    const legacyPinned = "pub1:137d3e63e0a417b0852ce648af23eda094768a0eea54aa772ea1620c14a361a6";
    expect(await publicHash(base)).toBe(pinned);
    expect(await publicHash({ ...base, shareImageUrl: null })).toBe(pinned);
    expect(await publicHash({ ...base, shareImageUrl: "" })).toBe(pinned);
    expect(await matchesPublicHash(base, legacyPinned)).toBe(true);
    expect(await matchesPublicHash({ ...base, avatarUrl: "https://assets.arkolink.com/cover.png", backgroundUrl: "https://assets.arkolink.com/bg.png" }, legacyPinned)).toBe(true);
    const withShare = await publicHash({ ...base, shareImageUrl: "https://assets.arkolink.com/share.png" });
    expect(withShare).not.toBe(pinned);
    expect(await publicHash({ ...base, shareImageUrl: "https://assets.arkolink.com/other-share.png" })).not.toBe(withShare);
  });

  it("橫式背景同理：沒有就不進指紋，有才算", async () => {
    const base = legacyCard;
    const pinned = "pub1:bd4c9ce283e265aba5bf3053d708a265d6aac50a4ce6496f6615160194e20e9b";
    expect(await publicHash({ ...base, backgroundLandscapeUrl: null })).toBe(pinned);
    expect(await publicHash({ ...base, backgroundLandscapeUrl: "" })).toBe(pinned);
    const withLandscape = await publicHash({ ...base, backgroundLandscapeUrl: "https://assets.arkolink.com/land.png" });
    expect(withLandscape).not.toBe(pinned);
    // 兩個欄位各有各的位置：同一個網址放在分享圖或橫式背景，指紋不同
    expect(await publicHash({ ...base, shareImageUrl: "https://assets.arkolink.com/land.png" })).not.toBe(withLandscape);
  });

  it("同桶雙網域（舊素材網域與 assets.arkolink.com）算出同一個公開指紋；換路徑才變", async () => {
    const oldBg = `${LEGACY_ASSET_ORIGIN}card-media/11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222`;
    const newBg = `${CANONICAL_ASSET_ORIGIN}card-media/11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222`;
    const oldLand = `${LEGACY_ASSET_ORIGIN}card-media/11111111-1111-1111-1111-111111111111/33333333-3333-3333-3333-333333333333`;
    const newLand = `${CANONICAL_ASSET_ORIGIN}card-media/11111111-1111-1111-1111-111111111111/33333333-3333-3333-3333-333333333333`;
    const oldShare = `${LEGACY_ASSET_ORIGIN}card-media/11111111-1111-1111-1111-111111111111/44444444-4444-4444-4444-444444444444`;
    const newShare = `${CANONICAL_ASSET_ORIGIN}card-media/11111111-1111-1111-1111-111111111111/44444444-4444-4444-4444-444444444444`;
    const hOld = await publicHash({ ...legacyCard, avatarUrl: oldBg, backgroundUrl: oldBg, backgroundLandscapeUrl: oldLand, shareImageUrl: oldShare });
    const hNew = await publicHash({ ...legacyCard, avatarUrl: newBg, backgroundUrl: newBg, backgroundLandscapeUrl: newLand, shareImageUrl: newShare });
    expect(hNew).toBe(hOld);
    expect(await publicHash({ ...legacyCard, avatarUrl: newBg, backgroundUrl: "https://assets.arkolink.com/card-media/11111111-1111-1111-1111-111111111111/99999999-9999-9999-9999-999999999999", backgroundLandscapeUrl: newLand, shareImageUrl: newShare })).not.toBe(hNew);
  });
});

describe("token 估算", () => {
  it("中日韓一字一個，其餘四個字元一個", () => {
    expect(estimateTokens("夜行偵探")).toBe(4);
    expect(estimateTokens("abcdefgh")).toBe(2);
    expect(estimateTokens("")).toBe(0);
  });
});

// 審核副本存進 D1（單列上限 2 MB）。大型世界模擬卡的原文超過 1.5 MB 很常見（例：205 條世界書 + 作者版面），
// 但文字壓縮後遠小於此；以前存原文，這類卡一送審就 card_too_large_for_review。
import { loadSnapshot, saveSnapshotStatement, SNAPSHOT_MAX_BYTES } from "../src/review-snapshot";
describe("審核副本的大小", () => {
  const big = () => ({ document: { roleDetailDesc: "角色設定".repeat(20_000) }, worldbooks: [{ entries: Array.from({ length: 200 }, (_, i) => ({ name: `條目${i}`, content: "世界設定的一段描述，".repeat(400) })) }] });
  it("存得下原文超過上限、但壓縮後不大的卡，讀回完全一樣", async () => {
    const detail = big();
    expect(new TextEncoder().encode(JSON.stringify(detail)).length).toBeGreaterThan(SNAPSHOT_MAX_BYTES);
    await env.DB.prepare("DELETE FROM review_snapshots").run();
    await (await saveSnapshotStatement(env.DB, "sub-big", detail as never, 1)).run();
    expect(await loadSnapshot(env.DB, "sub-big")).toEqual(detail);
  });
  it("舊的未壓縮副本照樣讀得回來", async () => {
    await env.DB.prepare("INSERT INTO review_snapshots (submission_id, detail, created_at) VALUES ('sub-old', ?, 1)").bind(JSON.stringify({ a: 1 })).run();
    expect(await loadSnapshot(env.DB, "sub-old")).toEqual({ a: 1 });
  });
  it("壓縮後仍然太大才拒絕", async () => {
    const noise = Array.from({ length: 1_600_000 }, () => String.fromCharCode(33 + Math.floor(Math.random() * 90))).join("");
    await expect(saveSnapshotStatement(env.DB, "sub-noise", { document: { roleDetailDesc: noise } } as never, 1)).rejects.toMatchObject({ message: "card_too_large_for_review" });
  });
});

it('keeps sealed variable instructions and reply defaults exclusive to moderation without changing hashes', async () => {
  provider({
    "/open/v1/hosting/revisions/sealed/review": { responses: {
      "/role/detail?roleId=sealed": {
        ...own, nickname: "Detective",
        state: { data: { clues: 0 }, rules: { text: "Track clues", paths: { clues: "Count witnesses" } }, panel: { template: "omit" } },
        responseDefaults: { customStyle: "First person", style: "custom", extra: "omit" },
      },
      "/worldbook/bindings?roleId=sealed": { bindings: [] },
    }},
  });
  const { moderationSettings } = await import("../shared/moderation-settings");
  const service = { ...env, HOSTING_SERVICE_KEY: "k" };
  const ordinary = await readSealedForReview(service, "sealed", "arkolink");
  const selected = await readSealedForReview(service, "sealed", "arkolink", "moderation");
  expect(selected.hashes).toEqual(ordinary.hashes);
  expect(JSON.stringify(ordinary)).not.toContain("Track clues");
  const view = moderationSettings(selected);
  expect(view).toMatchObject({
    nickname: "Detective", stateRules: "Track clues", pathRules: { clues: "Count witnesses" },
    responseDefaults: { customStyle: "First person" },
  });
  expect(JSON.stringify(view)).not.toContain("omit");
});

it.each([
  [{}, ""],
  [{ roleSpeech: null }, ""],
  [{ roleSpeech: "soft" }, "soft"],
  [{ roleSpeech: '""' }, '""'],
  [{ roleSpeech: { voice: "soft" } }, '{"voice":"soft"}'],
] as const)("shows missing speech as empty in suspension settings and retains supplied speech %j", async (speech, expected) => {
  provider({
    "/open/v1/hosting/revisions/sealed/review": { responses: {
      "/role/detail?roleId=sealed": { ...own, ...speech },
      "/worldbook/bindings?roleId=sealed": { bindings: [] },
    }},
  });
  const { moderationSettings } = await import("../shared/moderation-settings");
  const service = { ...env, HOSTING_SERVICE_KEY: "k" };
  const ordinary = await readSealedForReview(service, "sealed", "arkolink");
  const selected = await readSealedForReview(service, "sealed", "arkolink", "moderation");
  expect(moderationSettings(selected).document.roleSpeech).toBe(expected);
  expect(selected.hashes).toEqual(ordinary.hashes);
});

import { contentFingerprint } from "../src/review-v2";
import { diffSettings } from "../src/review-diff";
import { aiCardInput } from "../src/review-ai";
import { moderationSettings } from "../shared/moderation-settings";
import { encodeSnapshot, reviewRecord } from "../src/review-snapshot";

it("projects public introductions after hashing, from draft and sealed versions", async () => {
  const bindings = { bindings: [] };
  const read = async (extra: object) => {
    provider({ "/open/v1/role/detail": { ...own, ...extra }, "/open/v1/worldbook/bindings": bindings });
    return readForReview(env, "fixture", "draft", "arkolink");
  };
  const old = await read({});
  const empty = await read({ roleReadme: " ", roleDescJa: "", roleDetailDescEn: "private" });
  expect(JSON.stringify(empty)).toBe(JSON.stringify(old));
  const intro = { roleReadme: "## Start", roleNameEn: "Name", roleDescJa: "要約", roleWelcomeKo: "시작", roleReadmeEn: "Start" };
  const draft = await read(intro);
  expect(draft.hashes).toEqual(old.hashes);
  const fingerprint = (settings: typeof old) => contentFingerprint(settings, role({ roleId: "test", authorNumId: 1 }), { ratingAnswers: "{}", fandomKey: "" });
  expect(await fingerprint(old)).toBe("fp1:10a29b30729237996e9d2605e713d937a717c64a1b4fd056c7428a21ea09a0c2");
  expect(await fingerprint(empty)).toBe(await fingerprint(old));
  expect(await fingerprint(draft)).not.toBe(await fingerprint(old));
  const document = { ...(draft.document as object), readmeMedia: {} };
  expect(await fingerprint({ ...draft, document })).toBe(await fingerprint(draft));
  expect(reviewRecord(draft)).toEqual(reviewRecord(old));
  provider({ "/open/v1/hosting/revisions/rev/review": { responses: {
    "/role/detail?roleId=rev": { ...own, ...intro, roleDetailDescEn: "private" },
    "/worldbook/bindings?roleId=rev": bindings,
  } } });
  const sealed = await readSealedForReview({ ...env, HOSTING_SERVICE_KEY: "fixture" }, "rev", "arkolink");
  expect(sealed.document).toMatchObject(intro);
  expect(sealed.document).not.toHaveProperty("roleDetailDescEn");
  expect(sealed.document).toEqual(draft.document);
  expect(sealed.hashes).toEqual(old.hashes);
  expect(moderationSettings(sealed).document).toMatchObject(intro);
  const diff = diffSettings(old, sealed);
  expect(diff.summary.unchanged).toBe(false);
  expect(diff.fields).toHaveLength(5);
  expect(diffSettings(await read({ roleReadme: "old" }), await read({ roleReadme: "new" })).fields)
    .toEqual([{ key: "roleReadme", before: "old", after: "new" }]);
  expect(diffSettings(sealed, old).fields.some(f => f.before === "Start" && !f.after)).toBe(true);
});

it("reads all introduction media and continues Markdown at Unicode characters", () => {
  const tail = "🌻 [visit](https://example.org) ![real][sun] ![](http://unused.test/x)\n\n[sun]: https://img.test/s\n\n`![](https://unused.test)`";
  const source = "🌙".repeat(12000) + tail;
  const settings = { document: { roleReadme: source, roleReadmeJa: "日本語", roleNameEn: "Title", roleWelcomeKo: "Hello" } };
  const meta = { tags: [], fandom: "" };
  const first = aiCardInput(settings, meta).card;
  expect(first).toMatchObject({ readme: { clipped: true, nextOffset: 12000, imageCount: 1, externalLinks: ["https://example.org"] },
    translations: { ja: { readme: { text: "日本語" } }, en: { name: "Title" }, ko: { welcome: "Hello" } } });
  expect(aiCardInput(settings, meta, { readmeOffset: 12000 }).card).toMatchObject({ readme: { text: tail, clipped: false, nextOffset: null } });
  expect(aiCardInput({}, meta).card).not.toHaveProperty("readme");
  expect(aiCardInput({}, meta).card).not.toHaveProperty("translations");
});

it("measures four maximum length introductions with the existing snapshot limit", async () => {
  let seed = 57;
  const random = (n: number) => Array.from({ length: n }, () => String.fromCodePoint(0x20000 + ((seed = Math.imul(seed, 1664525) + 1013904223 | 0) >>> 16))).join("");
  const fields = { roleReadme: random(20000), roleReadmeEn: random(40000), roleReadmeJa: random(20000), roleReadmeKo: random(20000) };
  provider({ "/open/v1/role/detail": { ...own, ...fields }, "/open/v1/worldbook/bindings": { bindings: [] } });
  const settings = await readForReview(env, "fixture", "draft", "arkolink");
  expect(Object.keys(settings.document as object)).toEqual(expect.arrayContaining(Object.keys(fields)));
  const bytes = (await encodeSnapshot(settings)).length;
  expect((await encodeSnapshot(reviewRecord(settings))).length).toBeLessThan(bytes);
  expect(bytes).toBeLessThan(SNAPSHOT_MAX_BYTES);
});
