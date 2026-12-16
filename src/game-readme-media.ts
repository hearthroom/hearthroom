/**
 * 組件 README 裡的圖，從站內載（任務 2026-12-17-component-readme-rendering；PM 12/17 同意）。
 *
 * 為什麼：README 的相對路徑圖原本直連 raw.githubusercontent.com，中國大陸常連不上。
 * 範圍：只有官方源與社群源（平台自己的倉庫，內容經過審核）。其他源是任何人的 GitHub 倉庫，
 * 平台不代管它們的圖（遊戲專區 spec §1.4「源的 README」），照舊由瀏覽器直連。
 *
 * 怎麼擋成開放代理：網址帶伺服器簽的「倉庫＋commit」簽章，只有回 README 的接口會發；
 * 只收圖片副檔名，型別由副檔名決定（不信上游的 Content-Type），SVG 帶 sandbox CSP；
 * 大小上限 10 MiB；封鎖名單（game_relay_blocks）照樣生效。
 *
 * 為什麼不像 game relay 那樣把非中國大陸的請求 302 回 GitHub：raw.githubusercontent.com
 * 把 SVG 當純文字送，<img> 畫不出來；而且 302 一樣要叫一次 Worker，省不到什麼。
 * commit 固定，同一個網址的內容不會變，所以邊緣快取一年。
 */
import { PRIMARY_HOST } from "../shared/site-hosts";
import { discardBody, encodeGitPath, githubBlockQuery, githubCommit, githubRepository, GITHUB_RAW } from "./game-github";
import { bumpOp } from "./ops-metrics";
import type { Env } from "./types";

export const README_MEDIA_PATH = "/v1/readme-media/";
const MAX_BYTES = 10 * 1024 * 1024;
const ONE_YEAR = 31_536_000;
const CACHE_NAME = "hr-readme-media-v1";
const IMAGE: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", svg: "image/svg+xml",
};
export type ReadmeMediaOutcome = "hit" | "miss" | "rejected" | "missing" | "too_large" | "error";

const encoder = new TextEncoder();
const signedText = (owner: string, repo: string, commit: string) => encoder.encode(`readme-media\n${owner}/${repo}/${commit}`);
const base64url = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const hmacKey = (secret: string, use: "sign" | "verify") =>
  crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [use]);

/**
 * README 的圖片網址前綴（回 README 的接口附在 readmeBase.media）；前端把倉庫內的路徑接在後面。
 * 沒設簽章金鑰或倉庫、commit 不合格時不給，前端退回直連 GitHub。
 */
export async function readmeMediaBase(env: Pick<Env, "GAME_RELAY_SECRET">, owner: string, repo: string, commit: string): Promise<string | undefined> {
  const repository = githubRepository(owner, repo);
  const pinned = githubCommit(commit);
  if (!env.GAME_RELAY_SECRET || !repository || !pinned) return undefined;
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(env.GAME_RELAY_SECRET, "sign"), signedText(repository.owner, repository.repo, pinned));
  return `${README_MEDIA_PATH}${repository.owner}/${repository.repo}/${pinned}/${base64url(signature)}/`;
}

async function verified(secret: string | undefined, owner: string, repo: string, commit: string, signature: string) {
  if (!secret || !/^[A-Za-z0-9_-]{43}$/.test(signature)) return false;
  const bytes = Uint8Array.from(atob(signature.replaceAll("-", "+").replaceAll("_", "/") + "="), ch => ch.charCodeAt(0));
  return crypto.subtle.verify("HMAC", await hmacKey(secret, "verify"), bytes, signedText(owner, repo, commit));
}

function parse(url: URL) {
  if (url.pathname.length > 2048 || [...url.searchParams.keys()].some(key => key !== "r")) return null;
  const [owner, repo, rawCommit, signature, ...parts] = url.pathname.slice(README_MEDIA_PATH.length).split("/");
  if (!owner || !repo || !rawCommit || !signature || !parts.length) return null;
  const repository = githubRepository(owner, repo);
  const commit = githubCommit(rawCommit);
  let decoded: string[];
  try { decoded = parts.map(decodeURIComponent); } catch { return null; }
  const file = encodeGitPath(decoded);
  const extension = /\.([^.]+)$/.exec(decoded.at(-1) ?? "")?.[1]?.toLowerCase() ?? "";
  const mime = Object.hasOwn(IMAGE, extension) ? IMAGE[extension] : undefined;
  if (!repository || !commit || !file || !mime) return null;
  return { ...repository, commit, file, signature, mime };
}

function headers(mime: string): Headers {
  const out = new Headers({
    "Content-Type": mime, "X-Content-Type-Options": "nosniff",
    "Cache-Control": `public, max-age=${ONE_YEAR}, immutable`, "Cross-Origin-Resource-Policy": "cross-origin",
  });
  // 直接打開 SVG 網址時也不能跑任何腳本
  if (mime === "image/svg+xml") out.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  return out;
}

const failure = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });

async function readLimited(body: ReadableStream<Uint8Array>): Promise<Uint8Array | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) { out.set(chunk, at); at += chunk.byteLength; }
  return out;
}

export async function serveReadmeMedia(request: Request, env: Env, ctx: Pick<ExecutionContext, "waitUntil">): Promise<Response> {
  const count = (outcome: ReadmeMediaOutcome) => ctx.waitUntil(bumpOp(env.DB, "readme_media", "fetch", outcome).catch(() => {}));
  const asset = request.method === "GET" || request.method === "HEAD" ? parse(new URL(request.url)) : null;
  if (!asset || !await verified(env.GAME_RELAY_SECRET, asset.owner, asset.repo, asset.commit, asset.signature)) {
    count("rejected");
    return failure(asset ? 403 : 400);
  }
  try {
    const cache = await caches.open(CACHE_NAME);
    const blockKey = new Request(`https://${PRIMARY_HOST}/.readme-media/blocked/${asset.owner}/${asset.repo}/${asset.commit}`);
    const block = await cache.match(blockKey);
    const isBlocked = block ? (await block.text()) === "1" : !!await githubBlockQuery(env.DB, asset.owner, asset.repo, asset.commit).first();
    if (!block) ctx.waitUntil(cache.put(blockKey, new Response(isBlocked ? "1" : "0", { headers: { "Cache-Control": "public, max-age=60" } })).catch(() => {}));
    if (isBlocked) { count("rejected"); return failure(451); }

    // 快取鍵不含簽章與重試參數：同一個 commit 的同一個檔只存一份
    const key = new Request(`https://${PRIMARY_HOST}/.readme-media/file/${asset.owner}/${asset.repo}/${asset.commit}/${asset.file}`);
    const hit = await cache.match(key);
    if (hit) {
      count("hit");
      return new Response(request.method === "HEAD" ? null : hit.body, { headers: headers(asset.mime) });
    }
    const upstream = await fetch(`${GITHUB_RAW}/${asset.owner}/${asset.repo}/${asset.commit}/${asset.file}`, {
      redirect: "manual", signal: AbortSignal.timeout(20_000), cf: { cacheTtlByStatus: { "200-299": 86_400, "404": 60, "500-599": 0 } },
    });
    if (upstream.status !== 200 || !upstream.body) {
      await discardBody(upstream);
      count(upstream.status === 404 ? "missing" : "error");
      return failure(upstream.status === 404 ? 404 : 502);
    }
    const declared = Number(upstream.headers.get("Content-Length"));
    const bytes = declared > MAX_BYTES ? null : await readLimited(upstream.body);
    if (!bytes) {
      if (declared > MAX_BYTES) await discardBody(upstream);
      count("too_large");
      return failure(413);
    }
    ctx.waitUntil(cache.put(key, new Response(bytes, { headers: { "Cache-Control": `public, max-age=${ONE_YEAR}` } })).catch(() => {}));
    count("miss");
    return new Response(request.method === "HEAD" ? null : bytes, { headers: headers(asset.mime) });
  } catch {
    count("error");
    return failure(502);
  }
}
