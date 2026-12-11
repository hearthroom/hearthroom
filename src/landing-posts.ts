import { blogLocale, postById, resolveArticleRoute } from "./blog";
import { blogUrl } from "./blog-head";
import { LANDING_POST_IDS, LANDING_POST_LIMIT } from "../shared/landing-posts";

export interface LandingPost { title: string; coverUrl: string | null; url: string; publishedAt: number | null; locale: string }

/**
 * 介紹頁的置頂文章：照清單順序，每篇挑介面語言的譯本（沒有就原文），
 * 不公開或找不到的跳過，最多 LANDING_POST_LIMIT 篇。封面用文章自己的封面。
 */
export async function landingPosts(db: D1Database, locale: string, now: number, ids: readonly string[] = LANDING_POST_IDS): Promise<LandingPost[]> {
  const out: LandingPost[] = [];
  for (const id of ids) {
    if (out.length >= LANDING_POST_LIMIT) break;
    const post = await postById(db, id);
    const resolved = post ? await resolveArticleRoute(db, { post, now, preferredLocale: blogLocale(locale) }) : null;
    if (!resolved) continue;
    const p = resolved.post;
    out.push({ title: p.title, coverUrl: p.coverUrl, url: new URL(blogUrl(p.locale, p.columnSlug, p.slug)).pathname, publishedAt: p.firstPublishedAt, locale: p.locale });
  }
  return out;
}
