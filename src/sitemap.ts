import { PRIMARY_HOST } from "../shared/site-hosts";
import { columnTree, matchesBlogLocale, LOCALES, recentPosts, type Post } from "./blog";
import { blogGroupUrl, blogUrl } from "./blog-head";
import { listPublicCampaigns } from "./campaign";
import { listRewardCampaigns } from "./card-reward";
import { campaignUrl } from "./campaign-head";
import { LANDING_AT_ROOT } from "../shared/landing-switch";

/**
 * /sitemap.xml：首頁、成就榜、更新頁、部落格（首頁、分組、欄目、文章）、活動總覽
 * 與公開活動頁。卡片頁數量多、要分頁，另做。網址一律主網域；文章用自己的語言前綴，跟 canonical 一致。
 */
const origin = `https://${PRIMARY_HOST}`;
const prefix = (l: string) => (l === "zh-Hant" ? "" : `/${l}`);
/** 一份 sitemap 的上限是五萬個網址；文章遠少於此，這裡只是防呆 */
const POST_LIMIT = 5000;
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const entry = (loc: string, lastmod?: number | null, translations: Post[] = []) => `<url><loc>${esc(loc)}</loc>${lastmod ? `<lastmod>${new Date(lastmod).toISOString()}</lastmod>` : ""}${translations.map(p=>`<xhtml:link rel="alternate" hreflang="${p.locale}" href="${esc(blogUrl(p.locale,p.columnSlug,p.slug))}"/>`).join("")}</url>`;

export async function sitemapXml(db: D1Database, now: number, landingAtRoot = LANDING_AT_ROOT): Promise<string> {
  const [tree, posts, campaigns, rewardCampaigns] = await Promise.all([
    columnTree(db, { admin: false }), recentPosts(db, now, POST_LIMIT), listPublicCampaigns(db), listRewardCampaigns(db),
  ]);
  const newest = (keep: (p: Post) => boolean) => Math.max(0, ...posts.filter(keep).map((p) => p.contentUpdatedAt)) || null;
  const out: string[] = [];
  for (const l of LOCALES) {
    const base = `${origin}${prefix(l)}`;
    out.push(entry(prefix(l) ? base : `${base}/`), entry(`${base}/updates`),
      entry(`${base}/campaigns`), entry(`${base}/achievements`), entry(blogUrl(l), newest(p => matchesBlogLocale(p, l))));
    // 根網址分流打開後榜單在 /discover（shared/landing-switch.ts）
    if (landingAtRoot) out.push(entry(`${base}/discover`));
    for (const g of tree) {
      const inGroup = new Set(g.columns.map((c) => c.slug));
      out.push(entry(blogGroupUrl(l, g.slug), newest((p) => matchesBlogLocale(p, l) && inGroup.has(p.columnSlug))));
      for (const c of g.columns) out.push(entry(blogUrl(l, c.slug), newest((p) => matchesBlogLocale(p, l) && p.columnSlug === c.slug)));
    }
  }
  for (const p of posts) out.push(entry(blogUrl(p.locale, p.columnSlug, p.slug), p.contentUpdatedAt, posts.filter(q=>q.translationGroupId===p.translationGroupId)));
  const campaignSlugs = new Set(campaigns.map((c) => c.slug));
  for (const c of campaigns) out.push(entry(campaignUrl(undefined, c.slug), c.updatedAt));
  for (const c of rewardCampaigns) {
    if (!campaignSlugs.has(c.slug)) out.push(entry(campaignUrl(undefined, c.slug)));
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${out.join("")}</urlset>\n`;
}
