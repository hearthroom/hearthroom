import { parse } from "semver";
import { RATINGS, type Rating } from "../shared/content-rating";
import { isGameTagId } from "../shared/game-tag-catalog";
import { encodeGitPath, githubCommit, githubSource, SHA256 } from "./game-github";

const ENGINES = ["phaser", "three", "godot", "dom", "none"] as const;
const KINDS = ["core", "engine-adapter", "ui", "template", "asset-pack", "library"] as const;
const CAPABILITIES = ["contexts", "cardTools", "saves", "archive", "shared", "rooms"] as const;
export type Engine = typeof ENGINES[number];
export const isGameEngine = (value: unknown): value is Engine => ENGINES.includes(value as Engine);
export const isComponentKind = (value: unknown): value is typeof KINDS[number] => KINDS.includes(value as typeof KINDS[number]);
type Localized = Record<string, string> & { en: string; "zh-Hant": string };

export interface SourceManifest {
  protocol: 1;
  name: string;
  title: Localized;
  owner: string;
  contact: string;
  license: string;
  components: string[];
}

export interface ComponentManifest {
  id: string;
  version: string;
  kind: typeof KINDS[number];
  engine: Engine;
  rating: Rating;
  license?: string;
  authors: string[];
  title: Localized;
  summary: Localized;
  keywords?: string[];
  cover: string;
  screenshots?: string[];
  demoCard?: string;
  entry?: string;
  requires: { protocol: 1 | 2 | 3; capabilities: string[]; components: Record<string, string> };
  files: { path: string; bytes: number; sha256: string; license?: string }[];
  provides: { commands: string[]; events: string[]; contexts: string[]; tools: string[]; variables: string | null };
  saveVersion: number;
  agentGuide: string;
}

const RELEASE = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)/;
export const COMPONENT_ID = /^[a-z0-9-]{2,32}\/[a-z0-9-]{2,48}$/;
const propertyObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const path = (value: unknown): value is string => text(value) && !!encodeGitPath(value.split("/"));
const fields = (value: Record<string, unknown>, allowed: string[]) => Object.keys(value).every(key => allowed.includes(key));
const declared = (value: unknown, pattern: RegExp): value is string => text(value) && !/[\r\n]/.test(value) && pattern.test(value);
const list = <T>(value: unknown, check: (item: unknown) => item is T, max = Infinity): value is T[] =>
  Array.isArray(value) && value.length <= max && new Set(value).size === value.length && value.every(check);

function translation(value: unknown): value is Localized {
  return propertyObject(value) && Object.hasOwn(value, "en") && Object.hasOwn(value, "zh-Hant") &&
    Object.values(value).every(text);
}

export function isSourceManifest(value: unknown): value is SourceManifest {
  if (!propertyObject(value) || !fields(value, ["protocol", "name", "title", "owner", "contact", "license", "components"])) return false;
  return value.protocol === 1 && declared(value.name, /^[a-z0-9-]{2,32}$/) && translation(value.title) &&
    text(value.owner) && declared(value.contact, /^https:\/\/[A-Za-z0-9.-]+(?::[0-9]+)?(?:\/[^\s\\]*)?$/) &&
    text(value.license) && list(value.components, path, 200);
}

function isFile(value: unknown): value is ComponentManifest["files"][number] {
  return propertyObject(value) && fields(value, ["path", "bytes", "sha256", "license"]) && path(value.path) &&
    Number.isInteger(value.bytes) && (value.bytes as number) >= 0 && (value.bytes as number) <= 20 * 1024 * 1024 &&
    declared(value.sha256, /^[0-9a-f]{64}$/) && (value.license === undefined || text(value.license));
}

const isKeyword = (value: unknown): value is string => text(value) && !/[\r\n]/.test(value) && [...value].length <= 40;

export function isComponentManifest(value: unknown): value is ComponentManifest {
  if (!propertyObject(value) || !fields(value, [
    "id", "version", "kind", "engine", "rating", "license", "authors", "title", "summary", "keywords", "cover",
    "screenshots", "demoCard", "entry", "requires", "files", "provides", "saveVersion", "agentGuide",
  ])) return false;
  const { requires, provides } = value;
  if (!propertyObject(requires) || !fields(requires, ["protocol", "capabilities", "components"]) ||
      !propertyObject(provides) || !fields(provides, ["commands", "events", "contexts", "tools", "variables"])) return false;
  const capabilities = (item: unknown): item is string => CAPABILITIES.includes(item as typeof CAPABILITIES[number]);
  return declared(value.id, COMPONENT_ID) && declared(value.version, RELEASE) && parse(value.version)?.raw === value.version &&
    isComponentKind(value.kind) && isGameEngine(value.engine) && RATINGS.includes(value.rating as Rating) &&
    (value.license === undefined || text(value.license)) && list(value.authors, text) && value.authors.length > 0 &&
    translation(value.title) && translation(value.summary) &&
    (value.keywords === undefined || list(value.keywords, isKeyword, 20)) && path(value.cover) &&
    (value.screenshots === undefined || list(value.screenshots, path, 4)) &&
    (value.demoCard === undefined || declared(value.demoCard, /^[1-9]\d*$/)) &&
    (value.kind === "asset-pack" || value.kind === "template" ? value.entry === undefined || path(value.entry) : path(value.entry)) &&
    [1, 2, 3].includes(requires.protocol as number) && list(requires.capabilities, capabilities) && propertyObject(requires.components) &&
    Object.entries(requires.components).every(([id, range]) => declared(id, COMPONENT_ID) && text(range)) &&
    list(value.files, isFile) && value.files.length > 0 && list(provides.commands, text) && list(provides.events, text) &&
    list(provides.contexts, path) && list(provides.tools, path) && (provides.variables === null || path(provides.variables)) &&
    Number.isInteger(value.saveVersion) && (value.saveVersion as number) >= 1 && path(value.agentGuide);
}

export interface ComponentIndexEntry {
  id: string;
  version: string;
  kind: ComponentManifest["kind"];
  engine: Engine;
  rating: Rating;
  title: Localized;
  summary: Localized;
  keywords?: string[];
  license: string;
  dir: string;
}

/** 之後的契約版本可能新增的分類值：形狀對，只是這一版還不認得。 */
const KIND_TOKEN = /^[a-z0-9-]{2,32}$/;

/**
 * 索引檔只有一種情況略過單筆而不整份拒收：那一筆其他欄位都對，只有 `kind` 是這一版不認得的值
 * （spec 2026-12-14-game-mode-design §1.2，PM 12/17）。被略過的那筆仍占用它的 id 與資料夾，
 * 所以 id 重複、資料夾對不上照舊整份拒收；`kind` 缺漏或不是分類值的形狀，也照舊整份拒收。
 * 被略過的不回傳：不列出、不登記、不給安裝。
 */
export function projectComponentIndex(value: unknown, manifest: SourceManifest,
  onUnknownKind?: (kind: string) => void): ComponentIndexEntry[] | null {
  if (!propertyObject(value) || !fields(value, ["protocol", "components"]) || value.protocol !== 1 ||
      !Array.isArray(value.components) || value.components.length > 200) return null;
  const ids = new Set<string>();
  const directories = new Set(manifest.components);
  const entries: ComponentIndexEntry[] = [];
  const unknown: string[] = [];
  for (const item of value.components) {
    if (!propertyObject(item) || !fields(item, ["id", "version", "kind", "engine", "rating", "title", "summary", "keywords", "license", "dir"]) ||
        !declared(item.id, COMPONENT_ID) || !item.id.startsWith(`${manifest.name}/`) || ids.has(item.id) ||
        !declared(item.version, RELEASE) || parse(item.version)?.raw !== item.version ||
        !declared(item.kind, KIND_TOKEN) || !isGameEngine(item.engine) || !RATINGS.includes(item.rating as Rating) ||
        !translation(item.title) || !translation(item.summary) ||
        (item.keywords !== undefined && !list(item.keywords, isKeyword, 20)) ||
        !text(item.license) || !text(item.dir) || !directories.delete(item.dir)) return null;
    ids.add(item.id);
    if (isComponentKind(item.kind)) entries.push(item as unknown as ComponentIndexEntry);
    else unknown.push(item.kind);
  }
  // 整份檢查完才回報，整份拒收的索引檔不算略過。
  for (const kind of unknown) onUnknownKind?.(kind);
  return entries;
}

type Declaration = { id: string; version: string; source: string; commit: string; manifestSha256: string };
export interface GameRoleProjection {
  eligible?: boolean;
  engine?: Engine;
  components: Declaration[];
  promoImages?: string[];
  gameTags?: number[];
}

function isPromoImageUrl(value: unknown): value is string {
  if (typeof value !== "string" || !/^https:\/\//i.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch { return false; }
}

export function projectPromoImages(raw: unknown): string[] {
  return list(raw, isPromoImageUrl, 8) ? raw : [];
}

export function projectGameRole(raw: Record<string, unknown>): GameRoleProjection | undefined {
  if (typeof raw.isGame !== "boolean" && !Array.isArray(raw.components)) return;
  const components = new Map<string, Declaration>();
  if (Array.isArray(raw.components)) {
    for (const item of raw.components) {
      if (!item || typeof item.id !== "string" || !COMPONENT_ID.test(item.id) ||
          typeof item.version !== "string" || typeof item.source !== "string" ||
          typeof item.commit !== "string" || typeof item.manifestSha256 !== "string" || !SHA256.test(item.manifestSha256)) continue;
      const repo = githubSource(item.source);
      const commit = githubCommit(item.commit);
      if (repo && commit) components.set(item.id, { id: item.id, version: item.version, source: `github:${repo.owner}/${repo.repo}`,
        commit, manifestSha256: item.manifestSha256.toLowerCase() });
    }
  }
  return { eligible: typeof raw.isGame === "boolean" ? raw.isGame : undefined,
    engine: isGameEngine(raw.engine) ? raw.engine : undefined, components: [...components.values()],
    ...(raw.promoImages !== undefined ? { promoImages: projectPromoImages(raw.promoImages) } : {}),
    ...(raw.gameTags !== undefined ? { gameTags: list(raw.gameTags, isGameTagId, 20) ? raw.gameTags : [] } : {}),
  };
}
