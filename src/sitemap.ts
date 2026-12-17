import { PRIMARY_HOST } from "../shared/site-hosts";
import { columnTree, matchesBlogLocale, LOCALES, recentPosts, type Post } from "./blog";
import { blogGroupUrl, blogUrl } from "./blog-head";
import { listPublicCampaigns } from "./campaign";
import { listRewardCampaigns } from "./card-reward";
import { campaignUrl } from "./campaign-head";
import { LANDING_AT_ROOT } from "../shared/landing-switch";
import { indexedListed, NOT_A_COPY, UPDATED_AT } from "./cards";
import { bumpOp } from "./ops-metrics";
import { DEFAULT_PROVIDER } from "./providers";
import { EXCLUDED_AUTHOR_CTES } from "./test-accounts";
import type { Env } from "./types";
import { filterPublicRows, WORK_READ_BUDGET, type PublicVisibilityRow } from "./work-read";

/**
 * /sitemap.xml 是索引，底下兩種：
 * - /sitemap-pages.xml：首頁、成就榜、更新頁、部落格（首頁、分組、欄目、文章）、活動總覽與公開活動頁。
 * - /sitemap-cards-N.xml：卡片頁，每小時排程算好名單放 KV，請求只讀 KV。
 * 放在根目錄是因為協定規定一份 sitemap 只能列自己目錄底下的網址。
 * 網址一律主網域；文章用自己的語言前綴，跟 canonical 一致。
 */
const origin = `https://${PRIMARY_HOST}`;
const prefix = (l: string) => (l === "zh-Hant" ? "" : `/${l}`);
/** 一份 sitemap 的上限是五萬個網址；文章遠少於此，這裡只是防呆 */
const POST_LIMIT = 5000;
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const entry = (loc: string, lastmod?: number | null, translations: Post[] = []) => `<url><loc>${esc(loc)}</loc>${lastmod ? `<lastmod>${new Date(lastmod).toISOString()}</lastmod>` : ""}${translations.map(p=>`<xhtml:link rel="alternate" hreflang="${p.locale}" href="${esc(blogUrl(p.locale,p.columnSlug,p.slug))}"/>`).join("")}</url>`;

const XML = '<?xml version="1.0" encoding="UTF-8"?>\n';
const urlset = (urls: string[]) => `${XML}<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${urls.join("")}</urlset>\n`;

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
  return urlset(out);
}

/** 一份放幾張卡；每張五個語言版本各一個網址（各自的 canonical 都指自己），離五萬個的上限很遠 */
export const CARDS_PER_SITEMAP = 1000;
export const CARD_SITEMAP_KEY = "sitemap:cards:v1";
/** 排程連續失敗兩天就不再列卡片，免得一直送出早就不準的名單 */
const CARD_LIST_TTL = 2 * 86_400;
type CardEntry = [id: number, updatedAt: number];

/**
 * 重算要列的卡（每小時）。跟卡片頁可不可索引同一套判斷：在榜、非成人、作者與作品可公開，
 * 再逐批問 Provider 目前的可見性。任何一批問不到就整次放棄，沿用上一份。
 * 名單最多落後一小時；這段時間內被收回的卡，卡片頁自己會回 noindex 或 404。
 */
export async function refreshCardSitemap(env: Env): Promise<void> {
  try {
    const { results } = await env.DB.prepare(
      `WITH ${EXCLUDED_AUTHOR_CTES}
       SELECT CAST(c.id AS TEXT) AS id,c.provider,c.author_num_id,c.source_role_id,c.status,c.board_hidden,c.public_blocked,
         c.provider_public_blocked,c.approved_hosted_role_id,c.rating,${UPDATED_AT} AS updated_at
       FROM cards c WHERE ${indexedListed(false)} AND ${NOT_A_COPY("c")} AND c.provider='${DEFAULT_PROVIDER}' ORDER BY c.id`,
    ).all<PublicVisibilityRow & { updated_at: number }>();
    const cards: CardEntry[] = [];
    for (let i = 0; i < results.length; i += WORK_READ_BUDGET) {
      const { rows } = await filterPublicRows(env, results.slice(i, i + WORK_READ_BUDGET), "aggregate");
      for (const row of rows) cards.push([Number(row.id), row.updated_at]);
    }
    await env.CACHE.put(CARD_SITEMAP_KEY, JSON.stringify(cards), { expirationTtl: CARD_LIST_TTL });
    await bumpOp(env.DB, "card_sitemap", "build", cards.length ? "success" : "empty");
  } catch (error) {
    await bumpOp(env.DB, "card_sitemap", "build", "error");
    throw error;
  }
}

const cardList = async (cache: KVNamespace) => (await cache.get<CardEntry[]>(CARD_SITEMAP_KEY, "json")) ?? [];

export async function sitemapIndexXml(cache: KVNamespace): Promise<string> {
  const pages = Math.ceil((await cardList(cache)).length / CARDS_PER_SITEMAP);
  const files = ["pages", ...Array.from({ length: pages }, (_, i) => `cards-${i + 1}`)];
  return `${XML}<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${files.map((f) => `<sitemap><loc>${origin}/sitemap-${f}.xml</loc></sitemap>`).join("")}</sitemapindex>\n`;
}

/** 第 page 份卡片頁（從 1 起）；沒有這一份是 null */
export async function cardSitemapXml(cache: KVNamespace, page: number): Promise<string | null> {
  const cards = (await cardList(cache)).slice((page - 1) * CARDS_PER_SITEMAP, page * CARDS_PER_SITEMAP);
  if (!cards.length) return null;
  return urlset(cards.flatMap(([id, updatedAt]) => LOCALES.map((l) => entry(`${origin}${prefix(l)}/cards/${id}`, updatedAt))));
}
