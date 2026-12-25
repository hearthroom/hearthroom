import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { auditStmtIfChanged } from "./audit";
import { cardsByIds, listed, toDiscoveryCard } from "./cards";
import { componentCacheKey, countComponentRead, readComponentCache, sharedComponentRead, writeComponentCache } from "./component-catalog-cache";
import { featureOn } from "./feature-gates";
import { readOwnGameReview } from "./game-cards";
import { indexComponent, indexPlatformSource, isPlatformCatalogSource, type IndexInput } from "./game-component-index";
import { findRepositoryId, README_LANGUAGES } from "./game-source-github";
import { githubCommit, githubSource, isRepositoryId, rememberRepositoryId, sourceBlockedSql } from "./game-github";
import { README_MEDIA_PATH, readmeMediaBase, serveReadmeMedia } from "./game-readme-media";
import { applyQAIdentity, assertHostingServiceKey, assertServiceKey, providerOf, requestIdentity, requireReviewer, viewerAllowsNsfw } from "./members";
import { DEFAULT_PROVIDER } from "./providers";
import { filterPublicRows, proveCachedPublicAggregates } from "./work-read";
import { HttpError, type Env } from "./types";
import { COMPONENT_ID, isComponentKind, isGameEngine, type ComponentManifest } from "./game-contract";

export const gameRoutes = new Hono<{ Bindings: Env }>();
const PRIVATE = { "Cache-Control": "private, no-store" };
const MAX_BODY = 512 * 1024;
// 邊緣與瀏覽器各留五分鐘：封鎖或下架一個來源後，截圖最久約十分鐘才看不到（文字約一分鐘）。
const MEDIA_TTL = 300;

const cleanReason = (value: unknown): string => typeof value === "string" ? value.trim() : "";
const validReason = (value: string) => value.length > 0 && value.length <= 1200;
const validId = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value);

function page(raw: string | undefined, fallback: number, high: number): number {
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 && raw !== undefined ? Math.min(value, high) : fallback;
}

const versionNotBlocked = `NOT ${sourceBlockedSql("s.owner", "s.repo", "v.commit_sha")}`;
const sourceFor = (owner: string, repo: string) => `github:${owner}/${repo}`;
const platformSource = isPlatformCatalogSource("s");
const currentSelection = `v.status='approved' AND s.delisted_at IS NULL AND ${platformSource} AND ${versionNotBlocked}`;

interface CatalogRow {
  review_id: string;
  component_id: string;
  version: string;
  version_order: string;
  directory: string;
  owner: string;
  repo: string;
  commit_sha: string;
  manifest_sha: string;
  manifest: string;
  media: string;
  declared_uses: number | null;
}

function publicComponent(row: CatalogRow, lang: string, detail: boolean) {
  const manifest = JSON.parse(row.manifest) as ComponentManifest;
  const media = (JSON.parse(row.media) as unknown[]).map((_, index) => `/v1/components/media/${row.review_id}/${index}`);
  return {
    id: row.component_id, version: row.version, kind: manifest.kind, engine: manifest.engine, rating: manifest.rating,
    title: manifest.title[lang] ?? manifest.title.en, summary: manifest.summary[lang] ?? manifest.summary.en,
    ...(manifest.keywords?.length ? { keywords: manifest.keywords } : {}),
    source: sourceFor(row.owner, row.repo), directory: row.directory, commit: row.commit_sha, manifestSha256: row.manifest_sha,
    license: manifest.license, authors: manifest.authors, cover: media[0], screenshots: media.slice(1),
    demoCard: manifest.demoCard, declaredUses: row.declared_uses,
    ...(detail ? { manifest } : {}),
  };
}

// A catalogue page counts only each selected component's declarations. Drive the
// joins from that component before applying current card visibility.
const DECLARATION_MATCH = `CROSS JOIN hosting_versions hv ON hv.version_id=d.version_id
  CROSS JOIN cards c ON c.id=hv.card_id AND c.approved_version_id=hv.version_id
  CROSS JOIN game_component_versions dv ON dv.component_id=d.id AND dv.version=d.component_version
  CROSS JOIN game_component_sources ds ON ds.name=dv.source_name`;
const DECLARATION_VISIBILITY = (adult: boolean) => `dv.status='approved' AND ds.delisted_at IS NULL AND ${isPlatformCatalogSource("ds")}
  AND d.source='github:'||ds.owner||'/'||ds.repo AND d.commit_sha=dv.commit_sha AND d.manifest_sha=dv.manifest_sha
  AND NOT ${sourceBlockedSql("ds.owner", "ds.repo", "dv.commit_sha")}
  AND c.provider='${DEFAULT_PROVIDER}' AND ${listed(adult)}`;
async function declarationProof(c: { env: Env; executionCtx: Pick<ExecutionContext,"waitUntil">; req: { url:string } }) {
  try {
    const revision = await (c.env.proofShadowDb ?? c.env.DB).prepare("SELECT revision FROM moderation_clock WHERE id=1").first<number>("revision");
    if (revision === null) return null;
    const proof = await proveCachedPublicAggregates(c.env,c.executionCtx,c.req.url,undefined,revision);
    return { revision, ...proof };
  } catch { return null; }
}

async function provedCounts(c: { env: Env }, rows: CatalogRow[], proof: Awaited<ReturnType<typeof declarationProof>>) {
  if (proof) {
    try {
      const current = await (c.env.proofShadowDb ?? c.env.DB).prepare("SELECT revision FROM moderation_clock WHERE id=1").first<number>("revision");
      if (current === proof.revision && Date.now() < proof.expiresAt) return rows;
    } catch { /* The same visibility proof must cover the returned counts. */ }
  }
  return rows.map(row => ({ ...row, declared_uses: null }));
}

const catalogLocale = (raw: string | undefined) => raw === undefined ? "zh-Hant" :
  ["zh-Hant","zh-Hans","en","ja","ko"].includes(raw) ? raw : "en";

/** 單一組件頁的分享預覽用：最新一版的名稱與摘要。找不到或是限制級回 null（抓取器沒有成人資格）。 */
export async function componentPreview(db: D1Database, id: string, locale: string) {
  const [row] = await listCatalog(db, { adult: false, id, limit: 1, offset: 0 });
  if (!row) return null;
  const { title, summary } = publicComponent(row, catalogLocale(locale), false);
  return { title, summary };
}

export async function usedGameComponents(db: D1Database, versionId: string | null, locale: string, viewerAdult: () => Promise<boolean>) {
  if (!versionId) return { items: [], adult: false };
  const rows = await db.prepare(`SELECT d.id,d.component_version AS version,v.review_id,v.manifest,v.media,v.rating
    FROM card_component_declarations d JOIN game_component_versions v ON v.component_id=d.id AND v.version=d.component_version
    JOIN game_component_sources s ON s.name=v.source_name
    WHERE d.version_id=? AND d.source='github:'||s.owner||'/'||s.repo AND d.commit_sha=v.commit_sha AND d.manifest_sha=v.manifest_sha
    AND ${currentSelection} ORDER BY d.id`).bind(versionId)
    .all<{ id: string; version: string; review_id: string; manifest: string; media: string; rating: string }>();
  // 有限制級組件才問看的人是不是成人；問了就代表回應因人而異，呼叫端不能給共用快取
  const varies = rows.results.some(row => row.rating === "R");
  const adult = varies && await viewerAdult();
  const lang = catalogLocale(locale === "zh" ? "zh-Hant" : locale);
  const items = rows.results.filter(row => adult || row.rating !== "R").map(row => {
    const manifest = JSON.parse(row.manifest) as ComponentManifest;
    return { id: row.id, version: row.version, title: manifest.title[lang] ?? manifest.title.en,
      ...(JSON.parse(row.media).length ? { cover: `/v1/components/media/${row.review_id}/0` } : {}) };
  });
  return { items, adult: varies };
}

function latestEligible() {
  return `NOT EXISTS(SELECT 1 FROM game_component_versions newer
    WHERE newer.component_id=v.component_id AND newer.status='approved'
      AND (newer.version_order>v.version_order OR
        (newer.version_order=v.version_order AND newer.version>v.version))
      AND NOT ${sourceBlockedSql("s.owner", "s.repo", "newer.commit_sha")})`;
}

/**
 * 目錄順序：一般卡也用得到的（介面、功能庫、素材包）在前，做整套遊戲才用的（範本、核心、引擎適配）在後；
 * 綁特定引擎的不論種類都排在不綁引擎的後面。同一組內照代號，分頁才穩定。
 */
const LIST_ORDER = (v: string) => `CASE WHEN ${v}.engine IN ('dom','none') THEN 0 ELSE 1 END,
  CASE ${v}.kind WHEN 'ui' THEN 0 WHEN 'library' THEN 1 WHEN 'asset-pack' THEN 2 WHEN 'template' THEN 3 WHEN 'core' THEN 4 ELSE 5 END, ${v}.component_id`;

async function listCatalog(db: D1Database, filters: {
  adult: boolean; id?: string; version?: string; kind?: string; engine?: string; source?: string; q?: string; limit: number; offset: number; excludedCardIds?: number[];
}) {
  const where = [currentSelection];
  const values: unknown[] = [];
  if (filters.id) { where.push("v.component_id=?"); values.push(filters.id); }
  if (filters.version) { where.push("v.version=?"); values.push(filters.version); }
  else where.push(latestEligible());
  if (!filters.adult) where.push("v.rating<>'R'");
  if (filters.kind) { where.push("v.kind=?"); values.push(filters.kind); }
  if (filters.engine) { where.push("v.engine=?"); values.push(filters.engine); }
  if (filters.source === "official") where.push("s.name='official'");
  if (filters.source === "community") where.push("s.name='community'");
  if (filters.q) {
    const terms = [filters.q];
    for (const part of filters.q.split(/\s+/)) {
      if (part.length >= 2 && !terms.includes(part) && terms.length < 4) terms.push(part);
    }
    const clauses: string[] = [];
    for (const term of terms) {
      clauses.push(`instr(lower(v.component_id),?)>0 OR EXISTS(
        SELECT 1 FROM json_each(v.manifest,'$.title') WHERE instr(lower(value),?)>0
      ) OR EXISTS(SELECT 1 FROM json_each(v.manifest,'$.summary') WHERE instr(lower(value),?)>0
      ) OR EXISTS(SELECT 1 FROM json_each(v.manifest,'$.keywords') WHERE instr(lower(value),?)>0 OR (length(value)>=2 AND instr(?,lower(value))>0))`);
      values.push(term, term, term, term, term);
    }
    where.push(`(${clauses.join(" OR ")})`);
  }
  const count = filters.excludedCardIds === undefined ? "NULL" :
    `(SELECT COUNT(*) FROM card_component_declarations d ${DECLARATION_MATCH}
      WHERE d.id=p.component_id AND ${DECLARATION_VISIBILITY(filters.adult)}
      ${filters.excludedCardIds.length ? "AND c.id NOT IN (SELECT value FROM json_each(?))" : ""})`;
  return (await db.prepare(`WITH selected AS (
    SELECT v.review_id,v.component_id,v.version,v.version_order,v.directory,s.owner,s.repo,v.commit_sha,v.manifest_sha,v.manifest,v.media,v.kind,v.engine
    FROM game_component_versions v JOIN game_component_sources s ON s.name=v.source_name
    WHERE ${where.join(" AND ")} ORDER BY ${LIST_ORDER("v")} LIMIT ? OFFSET ?
  )
  SELECT p.*, ${count} AS declared_uses FROM selected p ORDER BY ${LIST_ORDER("p")}`)
    .bind(...values, filters.limit, filters.offset, ...(filters.excludedCardIds?.length ? [JSON.stringify(filters.excludedCardIds)] : []))
    .all<CatalogRow>()).results;
}

gameRoutes.get("/v1/components", async c => {
  const { kind, engine, id, version, source } = c.req.query();
  if ((kind && !isComponentKind(kind)) || (engine !== undefined && !isGameEngine(engine)) ||
      (source && source !== "official" && source !== "community") ||
      (id && !COMPONENT_ID.test(id)) || (version && (!id || version.length > 256))) {
    throw new HttpError(400, "invalid_arguments");
  }
  const adult = await viewerAllowsNsfw(c);
  const q = (c.req.query("q") ?? "").trim().slice(0, 100).toLowerCase();
  const lang = catalogLocale(c.req.query("lang"));
  const limit = Math.max(1, page(c.req.query("limit"), 24, 100));
  const offset = page(c.req.query("offset"), 0, 10_000);
  // 使用張數來自遊戲卡的標示，只給遊戲測試名單內的人；名單外連查都不查
  const games = await featureOn(c, "games");
  const shared = !adult && !games && !q ? [lang, kind, engine, source, id, version, limit, offset] : null;
  return c.json(await sharedComponentRead(c, "list", shared, async () => {
    const proof = games ? await declarationProof(c) : null;
    const selected = await listCatalog(c.env.DB, { adult, id, version, kind, engine, source, q, limit: limit + 1, offset,
      excludedCardIds: proof?.excludedCardIds });
    const rows = await provedCounts(c,selected,proof);
    return { items: rows.slice(0, limit).map(row => publicComponent(row, lang, !!id)), limit, offset, hasNext: rows.length > limit };
  }), 200, PRIVATE);
});

gameRoutes.get("/v1/components/media/:reviewId/:index", async c => {
  const index = c.req.param("index");
  if (!validId(c.req.param("reviewId")) || !/^[0-4]$/.test(index)) throw new HttpError(404, "not_found");
  // 圖片在每個人看來都一樣，先看共用的那份；R 級的圖只給開了成人內容的人，從不放進去
  const key = componentCacheKey(["media", c.req.param("reviewId"), index]);
  const hit = await readComponentCache(key);
  if (hit) {
    countComponentRead(c, "media", "hit");
    return new Response(hit.body, { headers: hit.headers });
  }
  countComponentRead(c, "media", "miss");
  const adult = await viewerAllowsNsfw(c);
  const row = await c.env.DB.prepare(`SELECT v.media,v.rating FROM game_component_versions v JOIN game_component_sources s ON s.name=v.source_name
    WHERE v.review_id=? AND (? OR v.rating<>'R') AND ${currentSelection}`)
    .bind(c.req.param("reviewId"), adult ? 1 : 0).first<{media:string;rating:string}>();
  const media = row && (JSON.parse(row.media) as {key:string;type:string}[])[Number(index)];
  const file = media && await c.env.ASSET_ARCHIVE.get(media.key, "stream");
  if (!file) throw new HttpError(404,"not_found");
  const general = row.rating !== "R";
  const response = new Response(file, { headers: { ...(general ? { "Cache-Control": `public, max-age=${MEDIA_TTL}` } : PRIVATE),
    "Content-Type": media.type, "X-Content-Type-Options": "nosniff" } });
  if (general) c.executionCtx.waitUntil(writeComponentCache(key, response.clone()));
  return response;
});

function indexInput(input: Record<string, unknown> | null): IndexInput {
  if (!input || typeof input.source !== "string" || input.source.length > 151 ||
      typeof input.component !== "string" || typeof input.version !== "string" || input.version.length > 256 ||
      typeof input.commit !== "string") throw new HttpError(400, "invalid_arguments");
  const { expectedReadmes } = input;
  if (expectedReadmes !== undefined && (!Array.isArray(expectedReadmes) || expectedReadmes.length > README_LANGUAGES.length ||
      expectedReadmes.some(lang => !README_LANGUAGES.includes(lang)))) throw new HttpError(400, "invalid_arguments");
  return { source: input.source, component: input.component, version: input.version, commit: input.commit, expectedReadmes };
}

/** 另一個平台源的同名組件：官方版與社群版互相連過去。newer 照版本順序比，不比字串。讀不到（沒有、下架、被封鎖、限制級）就沒有。 */
async function counterpartOf(db: D1Database, item: CatalogRow, adult: boolean) {
  const [source, name] = item.component_id.split("/");
  const kind = source === "official" ? "community" : "official";
  const [other] = await listCatalog(db, { adult, id: `${kind}/${name}`, limit: 1, offset: 0 });
  return other ? { id: other.component_id, source: { kind }, version: other.version, newer: other.version_order > item.version_order } : null;
}

/** 回報問題的去處：官方版由社群版同步，兩邊都到社群源的倉庫；沒有社群源時到組件自己的倉庫。 */
async function issuesOf(db: D1Database, item: CatalogRow) {
  const home = await db.prepare("SELECT owner,repo FROM game_component_sources WHERE name='community' AND delisted_at IS NULL")
    .first<{ owner: string; repo: string }>();
  const { owner, repo } = home ?? item;
  return `https://github.com/${owner}/${repo}/issues`;
}

/** 使用此組件的遊戲卡：只給遊戲測試名單內的人。 */
async function gamesUsing(env: Env, id: string, lang: string, adult: boolean) {
  const usage = await env.DB.prepare(`SELECT CAST(c.id AS TEXT) AS id FROM card_component_declarations d ${DECLARATION_MATCH}
    WHERE d.id=? AND c.is_game=1 AND ${DECLARATION_VISIBILITY(adult)}
    ORDER BY c.heat DESC,c.id LIMIT 12`).bind(id).all<{id:string}>();
  const ids = usage.results.map(row => row.id);
  const result = await filterPublicRows(env, await cardsByIds(env.DB, ids), "list");
  const proved = new Map(result.rows.map(card => [String(card.id), card]));
  return ids.flatMap(id => {
    const card = proved.get(id);
    return card && (adult || card.rating !== "R") ? [toDiscoveryCard(card, lang)] : [];
  }).slice(0, 5);
}

gameRoutes.get("/v1/components/:source/:name", async c => {
  const source = c.req.param("source");
  const name = c.req.param("name");
  const id = `${source}/${name}`;
  const version = c.req.query("version");
  if (!COMPONENT_ID.test(id) || (version && version.length > 256)) throw new HttpError(400,"invalid_arguments");
  const adult = await viewerAllowsNsfw(c);
  const games = await featureOn(c, "games");
  const lang = catalogLocale(c.req.query("lang"));
  return c.json(await sharedComponentRead(c, "detail", adult || games ? null : [lang, id, version], async () => {
    const proof = games ? await declarationProof(c) : null;
    const selected = await listCatalog(c.env.DB, { adult, id, version, limit: 1, offset: 0, excludedCardIds: proof?.excludedCardIds });
    const [item] = await provedCounts(c,selected,proof);
    if (!item) throw new HttpError(404,"not_found");
    const [history, usingCards, readme, counterpart, issues] = await Promise.all([
      c.env.DB.prepare(`SELECT v.version,v.commit_sha AS "commit",v.manifest_sha AS manifestSha256
        FROM game_component_versions v JOIN game_component_sources s ON s.name=v.source_name
        WHERE v.component_id=? AND (? OR v.rating<>'R') AND ${currentSelection}
        ORDER BY v.version_order DESC,v.version DESC LIMIT 100`).bind(id, adult ? 1 : 0).all(),
      games ? gamesUsing(c.env, id, lang, adult) : [],
      c.env.DB.prepare(`SELECT lang,markdown FROM game_component_readmes
        WHERE review_id=? AND lang IN (?,'default') ORDER BY (lang=?) DESC LIMIT 1`)
        .bind(item.review_id, lang, lang).first<{lang:string;markdown:string}>(),
      counterpartOf(c.env.DB, item, adult), issuesOf(c.env.DB, item),
    ]);
    return { ...publicComponent(item, lang, true), versions: history.results, usingCards, issues, ...(counterpart ? { counterpart } : {}),
      readme: readme?.markdown ?? null, readmeLang: readme?.lang ?? null,
      readmeBase: { owner: item.owner, repo: item.repo, commit: item.commit_sha, dir: item.directory,
        media: await readmeMediaBase(c.env, item.owner, item.repo, item.commit_sha) } };
  }), 200, PRIVATE);
});

gameRoutes.on(["GET", "HEAD"], `${README_MEDIA_PATH}*`, c => serveReadmeMedia(c.req.raw, c.env, c.executionCtx));

const indexBodyLimit = bodyLimit({ maxSize: MAX_BODY, onError: c => c.json({ error: "payload_too_large" }, 413, PRIVATE) });

for (const kind of ["official", "community"] as const) {
  const authorize: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
    c.header("Cache-Control", PRIVATE["Cache-Control"]);
    const key = kind === "official" ? c.env.GAME_OFFICIAL_INDEX_KEY : c.env.GAME_COMMUNITY_INDEX_KEY;
    assertServiceKey(key, c.req.header("X-Component-Index-Key"));
    await next();
  };
  gameRoutes.post(`/internal/components/index-${kind}`, authorize, indexBodyLimit, async c => {
    const input = indexInput(await c.req.json<Record<string, unknown>>().catch(() => null));
    const { item, inserted } = await indexComponent(c.env, input, kind, c.req.url);
    // Actions cannot read the member-only preview. Confirm the durable, eligible
    // version here without returning Markdown or changing the public gate.
    const { results } = await c.env.DB.prepare(`SELECT v.commit_sha, r.lang
      FROM game_component_versions v JOIN game_component_sources s ON s.name=v.source_name
      LEFT JOIN game_component_readmes r ON r.review_id=v.review_id
      WHERE v.review_id=? AND v.component_id=? AND v.version=? AND v.source_name=? AND ${currentSelection}`)
      .bind(item.reviewId, item.id, item.version, kind).all<{ commit_sha: string; lang: string | null }>();
    if (results[0]?.commit_sha !== input.commit.toLowerCase()) throw new HttpError(409, "component_version_conflict");
    return c.json({ ...item, commit: results[0].commit_sha,
      readmeLanguages: results.flatMap(row => row.lang ? [row.lang] : []).sort() }, inserted ? 201 : 200, PRIVATE);
  });
  gameRoutes.post(`/internal/components/index-source/${kind}`, authorize, indexBodyLimit, async c => {
    const input = await c.req.json<{ source?: unknown; commit?: unknown }>().catch(() => null);
    if (typeof input?.source !== "string" || typeof input?.commit !== "string") throw new HttpError(400, "invalid_arguments");
    return c.json(await indexPlatformSource(c.env, { source: input.source, commit: input.commit }, kind, c.req.url), 200, PRIVATE);
  });
}
gameRoutes.post("/internal/components/index-source/:kind", c => c.json({ error: "invalid_arguments" }, 400, PRIVATE));

gameRoutes.post("/internal/components/check-blocks", bodyLimit({ maxSize: MAX_BODY }), async c => {
  c.header("Cache-Control", PRIVATE["Cache-Control"]);
  assertHostingServiceKey(c);
  const input = await c.req.json<{ sources?: unknown }>().catch(() => null);
  if (!Array.isArray(input?.sources)) throw new HttpError(400, "invalid_arguments");
  const identities: D1PreparedStatement[] = [];
  const sources = input.sources.map((item: { source?: unknown; commit?: unknown; repoId?: unknown } | null) => {
    const repo = typeof item?.source === "string" ? githubSource(item.source) : null;
    const commit = typeof item?.commit === "string" ? githubCommit(item.commit) : null;
    const id = item?.repoId;
    if (!repo || !commit || (id !== undefined && !isRepositoryId(id))) throw new HttpError(400, "invalid_arguments");
    if (id !== undefined) identities.push(...rememberRepositoryId(c.env.DB, repo.owner, repo.repo, id));
    return [repo.owner, repo.repo, commit];
  });
  try {
    if (identities.length) await c.env.DB.batch(identities);
    const blocked = await c.env.DB.prepare(`SELECT 1 FROM json_each(?) AS input
      WHERE ${sourceBlockedSql("json_extract(input.value,'$[0]')", "json_extract(input.value,'$[1]')", "json_extract(input.value,'$[2]')")} LIMIT 1`)
      .bind(JSON.stringify(sources)).first();
    return c.json({ blocked: !!blocked }, 200, PRIVATE);
  } catch {
    throw new HttpError(503, "component_block_status_unavailable");
  }
});

gameRoutes.get("/v1/me/cards/:roleId/game-review", async c => {
  c.header("Cache-Control", PRIVATE["Cache-Control"]);
  const bearer = c.req.header("Authorization")?.match(/^Bearer\s+(\S+)$/)?.[1];
  if (!bearer) throw new HttpError(401, "missing bearer token");
  const provider = providerOf(c);
  const me = await requestIdentity(c, bearer, provider);
  applyQAIdentity(c, me);
  const result = await readOwnGameReview(c.env.DB, provider, c.req.param("roleId"), me.accountNumId);
  if (!result) throw new HttpError(404, "card_not_found");
  return c.json(result);
});

async function relayBlockState(db: D1Database, owner: string, repo: string, commit: string) {
  return await db.prepare(`SELECT COALESCE((SELECT generation FROM game_relay_block_revisions WHERE owner=?1 AND repo=?2 AND commit_sha=?3),'0') AS generation,
    EXISTS(SELECT 1 FROM game_relay_blocks WHERE owner=?1 AND repo=?2 AND commit_sha=?3) AS blocked`)
    .bind(owner,repo,commit).first<{generation:string;blocked:number}>();
}

gameRoutes.get("/v1/review/relay-blocks", async c => {
  await requireReviewer(c);
  const repository = githubSource(c.req.query("source") ?? "");
  const ref = c.req.query("commit");
  const commit = ref ? githubCommit(ref) : "";
  if (!repository || commit === null) throw new HttpError(400,"invalid_arguments");
  const state = await relayBlockState(c.env.DB, repository.owner, repository.repo, commit);
  // 同一個倉庫或同一個提交可能是在另一個名字下封的；解除要對那個名字做。
  const others = await c.env.DB.prepare(`SELECT DISTINCT b.owner||'/'||b.repo AS name FROM game_relay_blocks b
    WHERE b.commit_sha=?3 AND NOT (b.owner=?1 AND b.repo=?2)
      AND (?3<>'' OR b.repo_id IN (SELECT repo_id FROM game_source_identities WHERE owner=?1 AND repo=?2))
    ORDER BY name`).bind(repository.owner, repository.repo, commit).all<{ name: string }>();
  return c.json({ generation: state?.generation ?? "0", blocked: state?.blocked === 1, blockedBy: others.results.map(row => row.name) },200,PRIVATE);
});

gameRoutes.use("/v1/review/relay-blocks", bodyLimit({ maxSize: 8192 }));
gameRoutes.post("/v1/review/relay-blocks", async c => {
  const reviewer = await requireReviewer(c);
  const input = await c.req.json<Record<string,unknown>>().catch(() => null);
  const repository = typeof input?.source === "string" ? githubSource(input.source) : null;
  const commit = input?.commit === undefined ? "" : typeof input.commit === "string" ? githubCommit(input.commit) : null;
  const reason = cleanReason(input?.reason);
  const action = input?.action;
  const generation = input?.generation;
  const repoId = input?.repoId;
  if (!repository || commit === null || (repoId !== undefined && (!isRepositoryId(repoId) || action !== "block" || commit)) || (action !== "block" && action !== "unblock") ||
      (generation !== "0" && !validId(generation)) || !validReason(reason)) throw new HttpError(400, "invalid_arguments");
  const { owner, repo } = repository;
  const db = c.env.DB;
  const next = crypto.randomUUID();
  const now = Date.now();
  const id = action === "block" && !commit ? await findRepositoryId(c.env, repository, repoId) : null;
  const updated = `EXISTS(SELECT 1 FROM game_relay_block_revisions WHERE owner=?1 AND repo=?2 AND commit_sha=?3 AND generation=?4)`;
  try {
    const [changed] = await db.batch([
      db.prepare(`INSERT INTO game_relay_block_revisions(owner,repo,commit_sha,generation) SELECT ?1,?2,?3,?4
        WHERE COALESCE((SELECT generation FROM game_relay_block_revisions WHERE owner=?1 AND repo=?2 AND commit_sha=?3),'0')=?5
        ON CONFLICT(owner,repo,commit_sha) DO UPDATE SET generation=excluded.generation`).bind(owner,repo,commit,next,generation),
      auditStmtIfChanged(db, { subjectKind: "game_relay_block", subjectId: `${owner}/${repo}${commit ? "@" + commit : ""}`,
        action, actorKind: "human", actorMemberId: reviewer.id, reason, operationId: next, now }),
      action === "block"
        ? db.prepare(`INSERT INTO game_relay_blocks(owner,repo,commit_sha,reason,created_at,repo_id) SELECT ?1,?2,?3,?5,?6,?7 WHERE ${updated}
          ON CONFLICT(owner,repo,commit_sha) DO UPDATE SET reason=excluded.reason,created_at=excluded.created_at,
            repo_id=COALESCE(excluded.repo_id,game_relay_blocks.repo_id)`)
          .bind(owner,repo,commit,next,reason,now,id)
        : db.prepare(`DELETE FROM game_relay_blocks WHERE owner=?1 AND repo=?2 AND commit_sha=?3 AND ${updated}`)
          .bind(owner,repo,commit,next),
    ]);
    if (!changed!.meta.changes) throw new HttpError(409, "relay_block_generation_changed");
    return c.json({ blocked: action === "block", generation: next,
      ...(action === "block" && !commit ? { identified: id !== null } : {}) },200,PRIVATE);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(503, "relay_block_unavailable");
  }
});
