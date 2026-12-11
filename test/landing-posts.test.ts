import { SELF, env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { saveColumn, savePost, setPostState } from "../src/blog";
import { landingPosts } from "../src/landing-posts";
import { makeReviewer, resetDb } from "./helpers";

const op = () => crypto.randomUUID();
let editor = "";
let columnId = "";
const actor = () => ({ memberId: editor, kind: "human" as const });

async function post(over: Record<string, unknown>, publishAt: number | null = 1000) {
  const p = await savePost(env.DB, { columnId, slug: "hello", locale: "zh-Hant", title: "開站了", excerpt: "第一篇", bodyMd: "內容", ...over }, actor(), op(), 10);
  if (publishAt !== null) await setPostState(env.DB, p.id, { status: "published", publishAt }, actor(), op(), publishAt);
  return p;
}

beforeEach(async () => {
  await resetDb();
  editor = await makeReviewer(50001);
  await env.DB.prepare("UPDATE reviewers SET role='manager' WHERE member_id=?").bind(editor).run();
  const group = (await saveColumn(env.DB, { slug: "official", name: { "zh-Hant": "官方消息" }, description: { "zh-Hant": "官方" }, sort: 0, enabled: true, parentId: null }, actor(), op(), 1)).id;
  columnId = (await saveColumn(env.DB, { slug: "news", name: { "zh-Hant": "最新消息" }, description: { "zh-Hant": "新消息" }, sort: 0, enabled: true, parentId: group }, actor(), op(), 1)).id;
});

it("lists only the pinned posts, in order, at most three, skipping unpublished ones", async () => {
  const a = await post({ slug: "a", title: "甲" });
  const b = await post({ slug: "b", title: "乙" });
  const draft = await post({ slug: "draft", title: "草稿" }, null);
  const c = await post({ slug: "c", title: "丙" });
  const d = await post({ slug: "d", title: "丁" });
  const got = await landingPosts(env.DB, "zh-Hant", 5000, [b.id, draft.id, "missing", a.id, c.id, d.id]);
  expect(got.map((p) => p.title)).toEqual(["乙", "甲", "丙"]);
  expect(got[0]).toMatchObject({ url: "/blog/news/b", publishedAt: 1000, locale: "zh-Hant" });
  expect(await landingPosts(env.DB, "zh-Hant", 5000, [])).toEqual([]);
});

it("shows a post only in languages it has a version in, never falling back", async () => {
  const zh = await post({ slug: "hello", title: "開站了" });
  await post({ slug: "hello-en", locale: "en", title: "We are open", translationOfPostId: zh.id });
  expect((await landingPosts(env.DB, "en", 5000, [zh.id]))[0]).toMatchObject({ title: "We are open", url: "/en/blog/news/hello-en" });
  expect((await landingPosts(env.DB, "zh-Hant", 5000, [zh.id]))[0]).toMatchObject({ title: "開站了", url: "/blog/news/hello" });
  expect(await landingPosts(env.DB, "ja", 5000, [zh.id])).toEqual([]);
});

it("serves an empty list when none of the pinned posts is live", async () => {
  const res = await SELF.fetch("https://c.test/v1/landing/posts?locale=en");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ items: [] });
});
