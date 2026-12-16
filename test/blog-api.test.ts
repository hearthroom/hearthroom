import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { sealAuth } from "../src/account-auth";
import { cleanAvatars } from "../src/community-profile";
import type { Env } from "../src/types";
import { appAdmins, bearer, identities, makeAgent, makeMember, makeReviewer, resetDb, restoreUpstream } from "./helpers";
import { upstream } from "../src/upstream";

// 部落格 API：寫作權限、版本衝突、定時發布、預覽碼、短網址、圖片上傳與清理、指標、稽核。
const EDITOR = 60001, MEMBER = 60002, REVIEWER = 60003, AGENT = 60004;
const KEYRING = JSON.stringify({ active: "test", keys: { test: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" } });

const objects = new Map<string, ArrayBuffer>();
const bucket = {
  put: vi.fn(async (k: string, v: ArrayBuffer) => { objects.set(k, v); }),
  delete: vi.fn(async (k: string) => { objects.delete(k); }),
  get: vi.fn(async (k: string) => (objects.has(k) ? { body: objects.get(k) } : null)),
};
const images = {
  info: vi.fn(async (_s: ReadableStream<Uint8Array>) => ({ format: "image/png", width: 3000, height: 2000, fileSize: 8 })),
  input: vi.fn(() => ({ transform: () => ({ output: async () => ({ response: () => new Response("converted-webp") }) }) })),
};
const fixture = (over: Record<string, unknown> = {}) => ({ ...env, AVATARS: bucket, IMAGES: images, AUTH_KEYRING: KEYRING, ...over }) as unknown as Env;

async function call(path: string, init: { method?: string; token?: string; body?: unknown; form?: FormData } = {}, over: Record<string, unknown> = {}) {
  const headers: Record<string, string> = init.token ? bearer(init.token) : {};
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request("https://c.test" + path, {
    method: init.method ?? "GET", headers, body: init.form ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
  }), fixture(over), ctx);
  await waitOnExecutionContext(ctx);
  return res;
}
const json = async (r: Response) => (await r.json()) as any;
const op = () => crypto.randomUUID();
const count = async (sql: string, ...b: unknown[]) => (await env.DB.prepare(sql).bind(...b).first<{ n: number }>())!.n;

let columnId = "";
let groupId = "";
const newPost = async (over: Record<string, unknown> = {}) =>
  json(await call("/v1/blog/admin/posts", { method: "POST", token: "editor", body: { columnId, slug: "hello", locale: "zh-Hant", title: "開站了", excerpt: "第一篇", bodyMd: "內容", operationId: op(), ...over } }));
const state = (id: string, change: Record<string, unknown>) => call(`/v1/blog/admin/posts/${id}/state`, { method: "POST", token: "editor", body: { change, operationId: op() } });

beforeEach(async () => {
  await resetDb();
  objects.clear();
  vi.clearAllMocks();
  identities({ editor: EDITOR, member: MEMBER, reviewer: REVIEWER, agent: AGENT });
  // 寫部落格看供應商的應用團隊（owner／admin），不看本站的審核角色：editor 只是一般成員，卻是應用管理員；
  // reviewer 是本站 owner，卻不是應用管理員；AI 帳號就算是應用管理員也不能寫。
  appAdmins("editor", "agent");
  await makeMember(EDITOR);
  await makeMember(MEMBER);
  const owner = await makeReviewer(REVIEWER);
  await env.DB.prepare("UPDATE reviewers SET role='owner' WHERE member_id=?").bind(owner).run();
  await makeAgent(AGENT);
  groupId = (await json(await call("/v1/blog/admin/columns", { method: "POST", token: "editor", body: { slug: "official", name: { "zh-Hant": "官方消息" }, description: {}, sort: 0, enabled: true, parentId: null, operationId: op() } }))).id;
  const col = await call("/v1/blog/admin/columns", { method: "POST", token: "editor", body: { slug: "news", name: { "zh-Hant": "最新消息" }, description: {}, sort: 0, enabled: true, parentId: groupId, operationId: op() } });
  columnId = (await json(col)).id;
});
afterEach(() => restoreUpstream());

describe("權限", () => {
  it("沒有寫作權限的人呼叫管理路由一律 403；沒登入 401；管理回應不快取", async () => {
    const routes: [string, string][] = [
      ["GET", "/v1/blog/admin/posts"], ["GET", "/v1/blog/admin/posts/x"], ["POST", "/v1/blog/admin/posts"], ["PUT", "/v1/blog/admin/posts/x"],
      ["POST", "/v1/blog/admin/posts/x/state"], ["GET", "/v1/blog/admin/posts/x/revisions"], ["POST", "/v1/blog/admin/posts/x/revisions/r/restore"],
      ["POST", "/v1/blog/admin/posts/x/preview"], ["GET", "/v1/blog/admin/columns"], ["POST", "/v1/blog/admin/columns"], ["PUT", "/v1/blog/admin/columns/x"],
      ["POST", "/v1/blog/admin/images"],
    ];
    for (const [method, path] of routes) {
      for (const token of ["member", "reviewer", "agent"]) {
        const r = await call(path, { method, token, body: method === "GET" ? undefined : { operationId: op() } });
        expect([path, token, r.status]).toEqual([path, token, 403]);
        expect((await json(r)).error).toBe("blog_write_forbidden");
        expect(r.headers.get("Cache-Control")).toBe("private, no-store");
      }
      expect((await call(path, { method, body: method === "GET" ? undefined : {} })).status).toBe(401);
    }
    const metrics = await (await call("/metrics")).text();
    expect(metrics).toContain('hearthroom_blog_operations_total{operation="save",outcome="denied"}');
  });

  it("供應商問不到時回 503，不說成沒有權限", async () => {
    upstream.fetchCommunityStatus = async () => { throw new Error("offline"); };
    const r = await call("/v1/blog/admin/posts", { token: "editor" });
    expect(r.status).toBe(503);
    expect((await json(r)).error).toBe("community_admin_unavailable");
  });
});

describe("文章生命週期", () => {
  it("建立、舊版本存檔衝突、定時發布到點才公開；公開回應不帶成員 id", async () => {
    const created = await newPost();
    expect(created.version).toBe(1);
    expect(created.authorMemberId).toBeUndefined();
    expect(created.authorHandle).toBeTruthy();
    const save = (expectedVersion: number) => call(`/v1/blog/admin/posts/${created.id}`, { method: "PUT", token: "editor", body: { columnId, slug: "hello", locale: "zh-Hant", title: "改標題", excerpt: "", bodyMd: "新內容", expectedVersion, operationId: op() } });
    const saved = await save(1);
    expect(saved.status).toBe(200);
    expect(saved.headers.get("Cache-Control")).toBe("private, no-store");
    expect((await json(saved)).version).toBe(2);
    const stale = await save(1);
    expect(stale.status).toBe(409);
    expect(await json(stale)).toMatchObject({ error: "blog_version_conflict", version: 2 });
    expect((await call("/v1/blog/admin/posts/x", { method: "PUT", token: "editor", body: { columnId, slug: "a", locale: "zh-Hant", title: "t", excerpt: "", bodyMd: "", expectedVersion: 1, operationId: "bad" } })).status).toBe(400);

    expect((await state(created.id, { status: "published", publishAt: Date.now() + 3600_000 })).status).toBe(200);
    expect((await json(await call("/v1/blog/posts"))).total).toBe(0);
    expect((await call("/v1/blog/posts/news/hello")).status).toBe(404);

    await env.DB.prepare("UPDATE blog_posts SET publish_at = ? WHERE id = ?").bind(Date.now() - 1000, created.id).run();
    const list = await call("/v1/blog/posts?column=news");
    expect(list.headers.get("Cache-Control")).toBe("public, max-age=60");
    const body = await json(list);
    expect(body.total).toBe(1);
    expect(body.items[0].slug).toBe("hello");
    const page = await call("/v1/blog/posts/news/hello");
    expect(page.status).toBe(200);
    expect(page.headers.get("Cache-Control")).toBe("public, max-age=60");
    const read = await json(page);
    expect(read.post.title).toBe("改標題");
    expect(read.post.official).toBe(true);
    expect(read.post.readMinutes).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(read)).not.toContain("member-");
    expect(read.adjacent).toEqual({ prev: null, next: null });
    expect(read.related).toEqual([]);

    const admin = await json(await call(`/v1/blog/admin/posts?status=published`, { token: "editor" }));
    expect(admin.total).toBe(1);
    expect(admin.items[0]).toMatchObject({ id: created.id, status: "published", editorHandle: created.authorHandle });
    expect(admin.items[0].version).toBeGreaterThan(2);
    const revisions = await json(await call(`/v1/blog/admin/posts/${created.id}/revisions`, { token: "editor" }));
    expect(revisions.items).toHaveLength(2);
    const restored = await call(`/v1/blog/admin/posts/${created.id}/revisions/${revisions.items[1].id}/restore`, { method: "POST", token: "editor", body: { operationId: op() } });
    expect((await json(restored)).title).toBe("開站了");
  });

  it("單一修訂讀得到當時的內文；別篇的修訂 404", async () => {
    const created = await newPost({ bodyMd: "第一版內文" });
    const [rev] = (await json(await call(`/v1/blog/admin/posts/${created.id}/revisions`, { token: "editor" }))).items;
    const one = await call(`/v1/blog/admin/posts/${created.id}/revisions/${rev.id}`, { token: "editor" });
    expect(one.status).toBe(200);
    expect(await json(one)).toMatchObject({ id: rev.id, title: "開站了", bodyMd: "第一版內文", editorHandle: rev.editorHandle });
    expect((await call(`/v1/blog/admin/posts/other/revisions/${rev.id}`, { token: "editor" })).status).toBe(404);
    expect((await call(`/v1/blog/admin/posts/${created.id}/revisions/${rev.id}`, { token: "member" })).status).toBe(403);
  });

  it("欄目：公開只列啟用的，管理列全部；欄目 slug 撞名 409", async () => {
    const off = await call("/v1/blog/admin/columns", { method: "POST", token: "editor", body: { slug: "hidden", name: { "zh-Hant": "隱藏" }, description: {}, sort: 1, enabled: false, parentId: groupId, operationId: op() } });
    const hidden = await json(off);
    expect((await json(await call("/v1/blog/columns"))).items.map((g: any) => g.columns.map((c: any) => c.slug))).toEqual([["news"]]);
    expect((await json(await call("/v1/blog/admin/columns", { token: "editor" }))).items[0].columns).toHaveLength(2);
    const dup = await call(`/v1/blog/admin/columns/${hidden.id}`, { method: "PUT", token: "editor", body: { slug: "news", name: { "zh-Hant": "隱藏" }, description: {}, sort: 1, enabled: false, parentId: groupId, operationId: op() } });
    expect(dup.status).toBe(409);
    expect((await json(dup)).error).toBe("blog_column_slug_taken");
  });

  it("短網址：公開的回欄目與 slug，草稿 404", async () => {
    const p = await newPost();
    expect((await call(`/v1/blog/p/${p.id}`)).status).toBe(404);
    await state(p.id, { status: "published" });
    expect(await json(await call(`/v1/blog/p/${p.id}`))).toEqual({ column: "news", slug: "hello",locale:"zh-Hant" });
  });

  it("稽核：發布、撤下、置頂、關閉留言各一筆，都是 human", async () => {
    const p = await newPost();
    for (const change of [{ status: "published" }, { pinned: true }, { commentsClosed: true }, { status: "unpublished" }]) expect((await state(p.id, change)).status).toBe(200);
    const rows = await env.DB.prepare("SELECT action, actor_kind FROM audit_log WHERE subject_id = ? AND action IN ('publish','unpublish','pin','comments_close') ORDER BY action").bind(p.id).all();
    expect(rows.results).toEqual([
      { action: "comments_close", actor_kind: "human" }, { action: "pin", actor_kind: "human" },
      { action: "publish", actor_kind: "human" }, { action: "unpublish", actor_kind: "human" },
    ]);
    const metrics = await (await call("/metrics")).text();
    expect(metrics).toContain('hearthroom_blog_operations_total{operation="save",outcome="success"}');
    expect(metrics).toContain('hearthroom_blog_operations_total{operation="publish",outcome="success"} 1');
  });
});

describe("關聯活動", () => {
  const DAY = 86400_000;
  const campaign = async (slug: string, status: string, startsAt: number, endsAt: number) => {
    const id = crypto.randomUUID(), now = Date.now();
    await env.DB.prepare(
      `INSERT INTO campaigns (id, slug, title, starts_at, ends_at, timezone, tiers, status, created_by, created_at, updated_at)
       VALUES (?, ?, '{"zh-Hant":"開站分享"}', ?, ?, 'Asia/Tokyo', '{}', ?, 'test', ?, ?)`,
    ).bind(id, slug, startsAt, endsAt, status, now, now).run();
    return id;
  };
  const live = async (slug: string, campaignId: string | null) => {
    const p = await newPost({ slug, campaignId });
    expect((await state(p.id, { status: "published", publishAt: Date.now() - 1000 })).status).toBe(200);
    return p;
  };

  it("公開文章與卡片帶活動摘要，不帶原始 campaignId；草稿活動與不存在的活動是 null；管理端仍有 campaignId", async () => {
    const now = Date.now();
    const open = await campaign("launch", "active", now - DAY, now + DAY);
    const draft = await campaign("secret", "draft", now - DAY, now + DAY);
    const withCampaign = await live("with", open);
    await live("draft", draft);
    await live("ghost", "no-such-campaign");
    await live("plain", null);

    const read = await json(await call("/v1/blog/posts/news/with"));
    expect(read.post.campaign).toEqual({ slug: "launch", title: { "zh-Hant": "開站分享" }, phase: "open", startsAt: now - DAY, endsAt: now + DAY, timezone: "Asia/Tokyo" });
    expect(read.post).not.toHaveProperty("campaignId");
    expect(JSON.stringify(read)).not.toContain(open);
    for (const slug of ["draft", "ghost", "plain"]) {
      const other = await json(await call(`/v1/blog/posts/news/${slug}`));
      expect(other.post.campaign).toBeNull();
      expect(other.post).not.toHaveProperty("campaignId");
      expect(JSON.stringify(other)).not.toContain("secret");
      for (const card of [...other.related, other.adjacent.prev, other.adjacent.next].filter(Boolean)) expect(card).not.toHaveProperty("campaignId");
    }

    const list = await json(await call("/v1/blog/posts"));
    const cards = [...list.pinned, ...list.items];
    expect(cards).toHaveLength(4);
    for (const card of cards) expect(card).not.toHaveProperty("campaignId");
    expect(Object.fromEntries(cards.map((c: any) => [c.slug, c.campaign?.slug ?? null]))).toEqual({ with: "launch", draft: null, ghost: null, plain: null });
    expect(cards.find((c: any) => c.slug === "with").campaign).toMatchObject({ phase: "open", timezone: "Asia/Tokyo" });
    expect(JSON.stringify(list)).not.toContain("secret");

    const admin = await json(await call(`/v1/blog/admin/posts/${withCampaign.id}`, { token: "editor" }));
    expect(admin.campaignId).toBe(open);
  });

  it("卡片的活動階段：未開始、進行中、已結束", async () => {
    const now = Date.now();
    await live("a", await campaign("soon", "active", now + DAY, now + 2 * DAY));
    await live("b", await campaign("done", "ended", now - 2 * DAY, now - DAY));
    await live("c", await campaign("late", "active", now - 2 * DAY, now - DAY));
    const list = await json(await call("/v1/blog/posts"));
    expect(Object.fromEntries(list.items.map((c: any) => [c.slug, c.campaign.phase]))).toEqual({ a: "upcoming", b: "ended", c: "ended" });
  });
});

describe("預覽", () => {
  it("草稿用預覽碼讀得到且不快取；過期、竄改、換一篇都 404", async () => {
    const p = await newPost();
    const other = await newPost({ slug: "other" });
    const issued = await call(`/v1/blog/admin/posts/${p.id}/preview`, { method: "POST", token: "editor", body: {} });
    expect(issued.status).toBe(200);
    const { token, url } = await json(issued);
    expect(url).toBe(`/blog/news/hello?preview=${encodeURIComponent(token)}`);
    const read = await call(`/v1/blog/posts/news/hello?preview=${encodeURIComponent(token)}`);
    expect(read.status).toBe(200);
    expect(read.headers.get("Cache-Control")).toBe("private, no-store");
    expect((await json(read)).post.status).toBe("draft");

    expect((await call(`/v1/blog/posts/news/other?preview=${encodeURIComponent(token)}`)).status).toBe(404);
    expect(other.id).toBeTruthy();
    const tampered = JSON.stringify({ ...JSON.parse(token), data: btoa("x".repeat(40)) });
    expect((await call(`/v1/blog/posts/news/hello?preview=${encodeURIComponent(tampered)}`)).status).toBe(404);
    const expired = await sealAuth(fixture(), "blog-preview", { postId: p.id, exp: Date.now() - 1 });
    expect((await call(`/v1/blog/posts/news/hello?preview=${encodeURIComponent(expired)}`)).status).toBe(404);
    const wrongPurpose = await sealAuth(fixture(), "guest-adult", { postId: p.id, exp: Date.now() + 60_000 });
    expect((await call(`/v1/blog/posts/news/hello?preview=${encodeURIComponent(wrongPurpose)}`)).status).toBe(404);
  });

  it("沒設金鑰時發不出預覽碼", async () => {
    const p = await newPost();
    const r = await call(`/v1/blog/admin/posts/${p.id}/preview`, { method: "POST", token: "editor", body: {} }, { AUTH_KEYRING: undefined });
    expect(r.status).toBe(503);
    expect((await json(r)).error).toBe("blog_preview_unavailable");
  });
});

describe("圖片", () => {
  const upload = (file: File) => { const f = new FormData(); f.set("file", file); return call("/v1/blog/admin/images", { method: "POST", token: "editor", form: f }); };
  const png = () => new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "a.png", { type: "image/png" });

  it("非圖片 400；上傳轉 WebP、最長邊 1600，24 小時內讀得到", async () => {
    const bad = await upload(new File(["<svg/>"], "a.svg", { type: "image/svg+xml" }));
    expect(bad.status).toBe(400);
    expect((await json(bad)).error).toBe("blog_image_invalid");
    images.info.mockRejectedValueOnce(new Error("not an image"));
    expect((await upload(png())).status).toBe(400);

    const r = await upload(png());
    expect(r.status).toBe(200);
    const { key, url } = await json(r);
    expect(key).toMatch(/^blog\/[-a-f0-9]{36}\.webp$/);
    expect(url).toBe(`/v1/blog/images/${key.slice(5)}`);
    expect(objects.has(key)).toBe(true);
    const got = await call(url);
    expect(got.status).toBe(200);
    expect(got.headers.get("Content-Type")).toBe("image/webp");
    expect(got.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    expect((await call("/v1/blog/images/not-there.webp")).status).toBe(404);
    expect((await call(`/v1/avatars/blog/${key.slice(5)}`)).status).toBe(404);
  });

  it("沒被引用又過了 24 小時的圖會被清掉；被封面或內文引用的不會", async () => {
    const keys: string[] = [];
    for (let i = 0; i < 3; i++) keys.push((await json(await upload(png()))).key);
    const [orphan, cover, inline] = keys as [string, string, string];
    await newPost({ coverKey: cover, bodyMd: `圖：![x](/v1/blog/images/${inline.slice(5)})` });
    expect(await count("SELECT COUNT(*) AS n FROM avatar_cleanup")).toBe(1);
    // 存檔前就到期的那一刻（清理和存檔撞在一起）也不能刪掉被引用的圖
    await env.DB.prepare("INSERT OR REPLACE INTO avatar_cleanup(key, delete_after) VALUES (?, 0)").bind(cover).run();
    await env.DB.prepare("UPDATE avatar_cleanup SET delete_after = 0").run();
    await cleanAvatars(fixture());
    expect(objects.has(orphan)).toBe(false);
    expect((await call(`/v1/blog/images/${orphan.slice(5)}`)).status).toBe(404);
    for (const k of [cover, inline]) {
      expect(objects.has(k)).toBe(true);
      expect((await call(`/v1/blog/images/${k.slice(5)}`)).status).toBe(200);
    }
    const metrics = await (await call("/metrics")).text();
    expect(metrics).toContain('hearthroom_blog_operations_total{operation="image",outcome="success"} 3');
  });
});

describe("誰看得到部落格入口", () => {
  it("/v1/review/me 的 blogWriter 跟寫入權限同一個來源：應用管理員才有，AI 帳號沒有；結果快取一小時", async () => {
    let asked = 0;
    const real = upstream.fetchCommunityStatus;
    upstream.fetchCommunityStatus = async (...a) => { asked++; return real(...a); };
    const me = async (token: string) => json(await call("/v1/review/me", { token }));
    expect(await me("editor")).toMatchObject({ reviewer: false, blogWriter: true });
    expect(await me("member")).toMatchObject({ reviewer: false, blogWriter: false });
    expect(await me("reviewer")).toMatchObject({ reviewer: true, role: "owner", blogWriter: false });
    expect(await me("agent")).toMatchObject({ blogWriter: false });
    const before = asked;
    await me("member"); await me("editor");
    expect(asked).toBe(before);
  });
});

describe("分組", () => {
  const post = (body: Record<string, unknown>) => call("/v1/blog/admin/columns", { method: "POST", token: "editor", body: { description: {}, sort: 1, enabled: true, operationId: op(), ...body } });

  it("公開列表可以只看一個分組；分組與欄目都帶時以欄目為準", async () => {
    const other = await json(await post({ slug: "creators", name: { "zh-Hant": "創作指南" }, parentId: null }));
    const guides = await json(await post({ slug: "guides", name: { "zh-Hant": "寫卡教程" }, parentId: other.id }));
    const a = await newPost();
    const b = await newPost({ columnId: guides.id, slug: "how-to" });
    for (const p of [a, b]) await state(p.id, { status: "published" });
    const slugs = async (q: string) => (await json(await call(`/v1/blog/posts?${q}`))).items.map((p: any) => p.slug);
    expect(await slugs("group=creators")).toEqual(["how-to"]);
    expect(await slugs("group=official")).toEqual(["hello"]);
    expect(await slugs("group=official&column=guides")).toEqual(["how-to"]);
    expect(await slugs("group=nope")).toEqual([]);
  });

  it("管理列表可以依分組 id 篩選", async () => {
    const other = await json(await post({ slug: "creators", name: { "zh-Hant": "創作指南" }, parentId: null }));
    const guides = await json(await post({ slug: "guides", name: { "zh-Hant": "寫卡教程" }, parentId: other.id }));
    await newPost();
    await newPost({ columnId: guides.id, slug: "how-to" });
    const rows = await json(await call(`/v1/blog/admin/posts?group=${other.id}`, { token: "editor" }));
    expect(rows.items.map((p: any) => p.slug)).toEqual(["how-to"]);
  });

  it("把有文章的欄目移到別的分組：網址不變，新分組列得到它", async () => {
    const other = await json(await post({ slug: "creators", name: { "zh-Hant": "創作指南" }, parentId: null }));
    const p = await newPost();
    await state(p.id, { status: "published" });
    const moved = await call(`/v1/blog/admin/columns/${columnId}`, { method: "PUT", token: "editor", body: { slug: "news", name: { "zh-Hant": "最新消息" }, description: {}, sort: 0, enabled: true, parentId: other.id, operationId: op() } });
    expect(moved.status).toBe(200);
    expect((await call("/v1/blog/posts/news/hello")).status).toBe(200);
    expect((await json(await call("/v1/blog/posts?group=creators"))).items.map((x: any) => x.slug)).toEqual(["hello"]);
  });

  it("刪除：空的可以刪，有東西 409；沒有權限 403；計入 column 指標", async () => {
    const empty = await json(await post({ slug: "empty", name: { "zh-Hant": "空" }, parentId: groupId }));
    await newPost();
    const del = (id: string, token = "editor") => call(`/v1/blog/admin/columns/${id}`, { method: "DELETE", token, body: { operationId: op() } });
    expect((await del(empty.id, "member")).status).toBe(403);
    expect((await del(columnId)).status).toBe(409);
    expect((await json(await del(groupId))).error).toBe("blog_column_not_empty");
    const ok = await del(empty.id);
    expect([ok.status, (await json(ok)).id]).toEqual([200, empty.id]);
    expect((await json(await call("/v1/blog/admin/columns", { token: "editor" }))).items[0].columns.map((c: any) => c.slug)).toEqual(["news"]);
    expect(await (await call("/metrics")).text()).toContain('hearthroom_blog_operations_total{operation="column",outcome="denied"}');
  });
});
it('attributes translation creation denials to the translation metric',async()=>{
 const source=await newPost();const res=await call('/v1/blog/admin/posts',{method:'POST',token:'editor',body:{columnId,slug:'duplicate-language',locale:'zh-Hant',title:'Duplicate',excerpt:'',bodyMd:'',translationOfPostId:source.id,operationId:op()}});expect(res.status).toBe(409);
 expect((await env.DB.prepare("SELECT value FROM ops_metrics WHERE metric='blog' AND operation='translation' AND outcome='denied'").first<{value:number}>())?.value).toBe(1);
});

it('shares public list reads by normalized page but isolates filters', async () => {
  const posts=vi.spyOn(await import('../src/blog'),'publicPosts');
  const path='/v1/blog/posts?column=cache-test&locale=en';
  expect((await call(path)).status).toBe(200);
  expect((await call(path+'&page=1&group=ignored')).status).toBe(200);
  expect(posts).toHaveBeenCalledTimes(1);
  await call(path+'&page=2');
  await call(path.replace('en','ja'));
  expect(posts).toHaveBeenCalledTimes(3);
});
