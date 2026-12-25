/**
 * 遊戲專區的資料介面（spec 2026-12-14-game-mode-design §5；第二輪形狀見任務
 * 2026-12-14-game-zone-frontend 的 api-contract.md）。站台 Worker、同源。
 *
 * 組件分三類源：官方源 official、社群源 community（兩者公開，`/v1/components`），
 * 以及使用者自己加的其他源（存在帳號設定，只能登入讀，`/v1/me/component-sources`，用倉庫定址）。
 */
import type { ReadmeBase } from "./card-readme";
import { COMMUNITY_API } from "./config";
import { authHeaders, from, gamesAccess, json } from "./api";
import { rememberCards } from "./card-memory";
import { cliSiteUrl } from "./agent-setup";
import type { CommunityCard, GameTagVote, GameVoteState } from "./types";

export type ComponentKind = "core" | "engine-adapter" | "ui" | "library" | "template" | "asset-pack";
export type Engine = "phaser" | "three" | "godot" | "dom" | "none";
/** 篩選列的順序：一般卡也用得到的介面與功能庫在前（任務 2026-12-24-component-library-entry 的設計稿）。 */
export const COMPONENT_KINDS: readonly ComponentKind[] = ["ui", "library", "core", "engine-adapter", "template", "asset-pack"];
export const ENGINES: readonly Engine[] = ["phaser", "three", "godot", "dom", "none"];
export type ComponentCapability = "contexts" | "cardTools" | "saves" | "archive" | "shared" | "rooms";

/** 平台源：官方源與社群源 */
export type PlatformSource = "official" | "community";

export interface ComponentManifest {
  id: string;
  version: string;
  kind: ComponentKind;
  engine: Engine;
  license?: string;
  authors?: string[];
  rating?: string;
  demoCard?: string;
  entry?: string;
  requires?: { protocol?: number; capabilities?: ComponentCapability[]; components?: Record<string, string> };
  files?: Array<{ path: string; bytes: number }>;
  provides?: { commands?: string[]; events?: string[]; contexts?: string[]; tools?: string[]; variables?: string | null };
  /** 依 spec §1.2 可能還有其他欄位；畫面只用上面這些 */
  [key: string]: unknown;
}

/** 組件目錄的一筆（三類源共用的最小形狀） */
export interface ComponentItem {
  id: string;
  version: string;
  kind: ComponentKind;
  engine: Engine;
  rating: string;
  title: string;
  summary: string;
  license?: string;
  /** 官方與社群源有；其他源沒有封面（平台不代抓圖片） */
  cover?: string;
  /** 哪一類源；其他源另帶 owner/repo */
  source: SourceRef;
}

export type SourceRef = { kind: PlatformSource } | { kind: "other"; owner: string; repo: string; name: string };

export interface ComponentDetail extends ComponentItem {
  authors?: string[];
  screenshots: string[];
  demoCard?: string;
  manifest: ComponentManifest;
  versions: Array<{ version: string }>;
  usingCards: CommunityCard[];
  /** 倉庫位置 github:owner/repo */
  repo: string;
  /** README（Markdown，Worker 已依語言取檔；沒有時 null） */
  readme?: string | null;
  /** 實際給的是哪一份：五語之一，或 default（README.md）；沒有 README 時 null */
  readmeLang?: string | null;
  /** README 的倉庫、commit、資料夾：相對連結與圖用 */
  readmeBase?: ReadmeBase;
  /** 另一個平台源的同名組件（官方版與社群版互連）；newer＝比現在看的這版新 */
  counterpart?: { id: string; source: { kind: PlatformSource }; version: string; newer: boolean };
  /** 回報問題的網址；其他源沒有這一欄，用它自己的倉庫 */
  issues?: string;
  /** 其他源：本人有沒有加入這個源；false＝預覽，沒有安裝指令 */
  added?: boolean;
}

export interface ComponentPage { items: ComponentItem[]; hasNext: boolean; offset: number; limit: number }

export interface ComponentQuery { source?: PlatformSource; kind?: ComponentKind; engine?: Engine; q?: string; offset?: number; limit?: number; lang?: string }

/** 平台目錄的一筆（第一輪 handler 的形狀） */
interface RawPlatformComponent {
  id: string; version: string; kind: ComponentKind; engine: Engine; rating: string; title: string; summary: string;
  source: string; license?: string; authors?: string[]; cover?: string; screenshots?: string[]; demoCard?: string;
  manifest?: ComponentManifest; versions?: Array<{ version: string }>; usingCards?: CommunityCard[];
}

/** 組件 id 的前綴就是源的代號：official/x、community/x */
export function platformSourceOf(id: string): PlatformSource {
  return id.startsWith("official/") ? "official" : "community";
}

function fromPlatform(raw: RawPlatformComponent): ComponentItem {
  return {
    id: raw.id, version: raw.version, kind: raw.kind, engine: raw.engine, rating: raw.rating,
    title: raw.title, summary: raw.summary, license: raw.license, cover: raw.cover,
    source: { kind: platformSourceOf(raw.id) },
  };
}

async function viewer(params: URLSearchParams): Promise<Record<string, string>> {
  const access = await gamesAccess();
  if (access.param) params.set("nsfw", "1");
  return { ...from(), ...access.headers };
}

export async function fetchComponents(query: ComponentQuery): Promise<ComponentPage> {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== "") params.set(k, String(v));
  const headers = await viewer(params);
  const res = await fetch(`${COMMUNITY_API}/components?${params}`, { headers });
  const page = await json<{ items: RawPlatformComponent[]; hasNext: boolean; offset: number; limit: number }>(res);
  return { ...page, items: page.items.map(fromPlatform) };
}

export async function fetchComponent(id: string, opts: { version?: string; lang?: string } = {}): Promise<ComponentDetail> {
  const params = new URLSearchParams();
  if (opts.version) params.set("version", opts.version);
  if (opts.lang) params.set("lang", opts.lang);
  const headers = await viewer(params);
  const [source, name] = id.split("/");
  const res = await fetch(`${COMMUNITY_API}/components/${encodeURIComponent(source)}/${encodeURIComponent(name)}?${params}`, { headers });
  const raw = await json<RawPlatformComponent & { manifest: ComponentManifest; readme?: string | null; readmeLang?: string | null; readmeBase?: ReadmeBase } & Pick<ComponentDetail, "counterpart" | "issues">>(res);
  rememberCards(raw.usingCards ?? []);
  return {
    ...fromPlatform(raw),
    authors: raw.authors, screenshots: raw.screenshots ?? [], demoCard: raw.demoCard, manifest: raw.manifest,
    versions: raw.versions ?? [], usingCards: raw.usingCards ?? [], repo: raw.source,
    readme: raw.readme ?? null, readmeLang: raw.readmeLang ?? null, readmeBase: raw.readmeBase,
    counterpart: raw.counterpart, issues: raw.issues,
  };
}

// ---- 源 ----------------------------------------------------------------

export interface PlatformSourcePage {
  name: PlatformSource;
  repo: string;
  title: string;
  contact?: string;
  /** README 讀自哪個 commit：相對連結與圖照它換成 GitHub 網址 */
  commit?: string;
  readme: string | null;
  /** 官方源與社群源的 README 圖片改從站內載的網址前綴（沒有就直連 GitHub） */
  readmeMedia?: string;
  submitUrl: string;
}

export async function fetchPlatformSource(name: PlatformSource, lang: string): Promise<PlatformSourcePage> {
  const res = await fetch(`${COMMUNITY_API}/component-sources/${name}?${new URLSearchParams({ lang })}`, { headers: { ...from(), ...(await gamesAccess()).headers } });
  return json<PlatformSourcePage>(res);
}

export interface OtherSource {
  owner: string;
  repo: string;
  /** 源清單檔的代號；同一帳號內不重複，全站不唯一 */
  name: string;
  title: string;
  contact?: string;
  addedAt: number;
  status: "ok" | "blocked";
}

export const SOURCE_LIMIT = 20;

export async function fetchMySources(token: string): Promise<{ items: OtherSource[]; max: number }> {
  const res = await fetch(`${COMMUNITY_API}/me/component-sources`, { headers: { ...from(), ...authHeaders(token) }, cache: "no-store" });
  return json<{ items: OtherSource[]; max: number }>(res);
}

export async function addSource(repo: string, token: string): Promise<OtherSource> {
  const res = await fetch(`${COMMUNITY_API}/me/component-sources`, {
    method: "POST", headers: { ...from(), ...authHeaders(token), "Content-Type": "application/json" }, body: JSON.stringify({ repo }),
  });
  return (await json<{ item: OtherSource }>(res)).item;
}

export async function removeSource(owner: string, repo: string, token: string): Promise<void> {
  const res = await fetch(`${COMMUNITY_API}/me/component-sources/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, {
    method: "DELETE", headers: { ...from(), ...authHeaders(token) },
  });
  if (!res.ok) await json(res);
}

interface RawIndexEntry { id: string; version: string; kind: ComponentKind; engine: Engine; rating: string; title: string; summary: string; license: string; dir: string }

export interface OtherSourcePage {
  owner: string; repo: string; name: string; title: string; contact?: string; commit: string;
  added: boolean;
  readme: string | null;
  components: ComponentItem[];
}

const otherRef = (owner: string, repo: string, name: string): SourceRef => ({ kind: "other", owner, repo, name });
const fromIndex = (entry: RawIndexEntry, ref: SourceRef): ComponentItem => ({
  id: entry.id, version: entry.version, kind: entry.kind, engine: entry.engine, rating: entry.rating,
  title: entry.title, summary: entry.summary, license: entry.license, source: ref,
});

const sourcePath = (owner: string, repo: string) => `${COMMUNITY_API}/me/component-sources/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

/** 其他源的頁面：已加入的看完整內容；沒加的是預覽（每帳號每小時限量）。要登入。 */
export async function fetchOtherSource(owner: string, repo: string, lang: string, token: string): Promise<OtherSourcePage> {
  const res = await fetch(`${sourcePath(owner, repo)}?${new URLSearchParams({ lang })}`, { headers: { ...from(), ...authHeaders(token) }, cache: "no-store" });
  const raw = await json<Omit<OtherSourcePage, "components"> & { components: RawIndexEntry[] }>(res);
  return { ...raw, components: raw.components.map((c) => fromIndex(c, otherRef(raw.owner, raw.repo, raw.name))) };
}

/** 目錄頁「全部源／其他源」：一個已加入的源的組件（一個源讀不到只影響它自己） */
export async function fetchOtherSourceComponents(source: OtherSource, query: { kind?: ComponentKind; engine?: Engine; lang: string }, token: string): Promise<ComponentItem[]> {
  const params = new URLSearchParams({ lang: query.lang });
  if (query.kind) params.set("kind", query.kind);
  if (query.engine) params.set("engine", query.engine);
  const res = await fetch(`${sourcePath(source.owner, source.repo)}/components?${params}`, { headers: { ...from(), ...authHeaders(token) }, cache: "no-store" });
  const raw = await json<{ items: RawIndexEntry[] }>(res);
  return raw.items.map((c) => fromIndex(c, otherRef(source.owner, source.repo, source.name)));
}

export async function fetchOtherComponent(owner: string, repo: string, name: string, lang: string, token: string): Promise<ComponentDetail> {
  const res = await fetch(`${sourcePath(owner, repo)}/components/${encodeURIComponent(name)}?${new URLSearchParams({ lang })}`, { headers: { ...from(), ...authHeaders(token) }, cache: "no-store" });
  const raw = await json<RawIndexEntry & { sourceName: string; commit: string; added: boolean; readme: string | null; readmeLang?: string | null; manifest: ComponentManifest }>(res);
  return {
    ...fromIndex(raw, otherRef(owner, repo, raw.sourceName ?? raw.id.split("/")[0])),
    screenshots: [], manifest: raw.manifest, versions: [{ version: raw.version }], usingCards: [],
    repo: `github:${owner}/${repo}`, readme: raw.readme, readmeLang: raw.readmeLang ?? null, readmeBase: { owner, repo, commit: raw.commit, dir: raw.dir }, added: raw.added, authors: raw.manifest?.authors,
  };
}

/**
 * 使用者貼進來的源：`github:擁有者/倉庫`、GitHub 倉庫網址、或這個源在站上的頁面網址。
 * 只做格式整理給伺服器，最後以伺服器的檢查為準；格式明顯不對就不送（回 null）。
 */
const GH_NAME = /^[A-Za-z0-9-]{1,39}$/;
const GH_REPO = /^[A-Za-z0-9._-]{1,100}$/;
export function parseSourceInput(raw: string): { owner: string; repo: string } | null {
  const text = raw.trim();
  let m = /^github:([^/\s]+)\/([^/\s]+)$/i.exec(text);
  m ??= /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s?#]+?)(?:\.git)?\/?(?:[?#].*)?$/i.exec(text);
  m ??= /\/components\/sources\/gh\/([^/\s]+)\/([^/\s?#]+)\/?(?:[?#].*)?$/.exec(text);
  if (!m) return null;
  const [owner, repo] = [m[1], m[2].replace(/\.git$/i, "")];
  return GH_NAME.test(owner) && GH_REPO.test(repo) && repo !== "." && repo !== ".." ? { owner, repo } : null;
}

/** 加入失敗的錯誤碼 → 文案槽（api-contract §4.2） */
export const ADD_SOURCE_ERRORS: Record<string, string> = {
  invalid_source: "games.src.add.err.invalid",
  source_unreachable: "games.src.add.err.unreachable",
  not_a_source: "games.src.add.err.notSource",
  source_reserved: "games.src.add.err.reserved",
  source_duplicate: "games.src.add.err.dup",
  source_limit: "games.src.add.err.limit",
  source_blocked: "games.src.add.err.blocked",
  rate_limited: "games.src.add.err.rate",
  // 是我們讀 GitHub 太頻繁，不是作者填錯：不能叫他去檢查倉庫
  github_rate_limited: "games.src.err.rate",
};

/** 讀取其他源失敗的錯誤碼 → 文案槽（api-contract §4.3）；沒對上的當成讀不到 */
export function sourceReadError(code: string): { key: string; retry: boolean } {
  if (code === "source_blocked") return { key: "games.src.err.blocked", retry: false };
  // 加入後上游改了源代號（409）：重試沒用，要移除再加入
  if (code === "source_changed") return { key: "games.src.err.changed", retry: false };
  if (code === "github_rate_limited") return { key: "games.src.err.rate", retry: true };
  if (code === "preview_limit") return { key: "games.srcpage.err.rate", retry: true };
  return { key: "games.src.err.missing", retry: true };
}

// ---- 遊戲類型標籤 ------------------------------------------------------------

/** 每個標籤命中幾張公開遊戲卡：遊戲榜的類型列取前 8 */
/**
 * 源宣告的聯絡方式只收 https: 與 mailto:——其他源的內容來自第三方倉庫，`javascript:` 之類點下去會在本站執行。
 * 回傳 { href, label }；不合格回 null（整列不畫）。
 */
export function safeContact(raw: string | undefined): { href: string; label: string } | null {
  if (!raw) return null;
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return null; }
  if (url.protocol === "https:") return { href: url.href, label: url.href.replace(/^https:\/\//, "").replace(/\/$/, "") };
  if (url.protocol === "mailto:" && url.pathname) return { href: url.href, label: decodeURIComponent(url.pathname) };
  return null;
}

export async function fetchGameTagCounts(rating?: string): Promise<Record<string, number>> {
  const params = new URLSearchParams();
  if (rating) params.set("rating", rating);
  const headers = await viewer(params);
  const res = await fetch(`${COMMUNITY_API}/game-tags/counts?${params}`, { headers });
  return (await json<{ counts: Record<string, number> }>(res)).counts;
}

export async function voteGameTag(cardId: string, tagId: number, on: boolean, token: string): Promise<{ gameTagVotes: GameTagVote[]; gameVote: GameVoteState }> {
  const res = await fetch(`${COMMUNITY_API}/cards/${encodeURIComponent(cardId)}/game-tags/${tagId}`, {
    method: on ? "PUT" : "DELETE", headers: { ...from(), ...authHeaders(token) },
  });
  return json(res);
}

// ---- 檢舉 ---------------------------------------------------------------

export type ComponentReportReason = "rating" | "malicious" | "copyright" | "other";
export const REPORT_REASONS: readonly ComponentReportReason[] = ["rating", "malicious", "copyright", "other"];

export async function reportComponent(input: { component: string; source: string; version: string; reason: ComponentReportReason; note?: string }, token: string): Promise<void> {
  const res = await fetch(`${COMMUNITY_API}/component-reports`, {
    method: "POST", headers: { ...from(), ...authHeaders(token), "Content-Type": "application/json" }, body: JSON.stringify(input),
  });
  if (!res.ok) await json(res);
}

// ---- 網址 ---------------------------------------------------------------

export const GAMES_PATH = "/games";
export const COMPONENTS_PATH = "/components";

/**
 * 說明站的遊戲卡與源說明頁，跟著訪客正在用的網域（cli.sukisuki.ai、cli.hearthroom.club⋯，見 cliSiteUrl）。
 * 內容隨 CLI 站部署；12/16 五語讀回後打開 GUIDE_DOCS_LIVE（說明站撤下時改回 false，連結就不顯示）。英文沒有語言前綴；anchor 指到源說明的「建立源」「提交組件」段。
 */
export const GUIDE_DOCS_LIVE = true;
export function guideDocUrl(page: "games" | "sources", locale: string, anchor?: "create" | "submit", live = GUIDE_DOCS_LIVE, hostname = location.hostname): string | null {
  if (!live) return null;
  const prefix = ["zh-Hant", "zh-Hans", "ja", "ko"].includes(locale) ? `/${locale}` : "";
  return `${cliSiteUrl(hostname).replace(/\/$/, "")}${prefix}/guides/${page}/${anchor ? `#${anchor}` : ""}`;
}

export function componentPath(item: Pick<ComponentItem, "id" | "source">): string {
  const name = item.id.split("/")[1] ?? item.id;
  return item.source.kind === "other"
    ? `${COMPONENTS_PATH}/gh/${item.source.owner}/${item.source.repo}/${name}`
    : `${COMPONENTS_PATH}/${item.id}`;
}

export function sourcePagePath(source: SourceRef): string {
  return source.kind === "other" ? `${COMPONENTS_PATH}/sources/gh/${source.owner}/${source.repo}` : `${COMPONENTS_PATH}/sources/${source.kind}`;
}

export const sourceCommand = (owner: string, repo: string) => `hearthroom component source add github:${owner}/${repo}`;
export const installCommand = (id: string, version: string) => `hearthroom component add ${id}@${version}`;

/** 檔案大小：KB／MB，一位小數 */
export function formatBytes(bytes: number, locale: string): string {
  const mb = bytes / 1_000_000;
  const fmt = (n: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(n);
  return mb >= 1 ? `${fmt(mb)} MB` : `${fmt(Math.max(bytes / 1000, 0.1))} KB`;
}
