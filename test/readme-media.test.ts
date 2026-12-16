/**
 * 組件 README 的圖從站內載（src/game-readme-media.ts）：只認伺服器簽過的倉庫＋commit、只收圖片、
 * 有大小上限、封鎖名單生效；同一個檔第二次從邊緣快取出。
 */
import { env, createExecutionContext, waitOnExecutionContext, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { readmeMediaBase } from "../src/game-readme-media";
import { renderReadme } from "../web/src/lib/card-readme";
import type { Env } from "../src/types";

const SECRET = "test-only-readme-media";
const settings = { ...env, GAME_RELAY_SECRET: SECRET } as Env;
const site = "https://sukisuki.ai";
let sequence = 0;
const commit = () => (++sequence).toString(16).padStart(40, "0");
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

async function get(path: string, init?: RequestInit) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request(site + path, init), settings, ctx);
  const bytes = new Uint8Array(await response.arrayBuffer());
  await waitOnExecutionContext(ctx);
  return { status: response.status, headers: response.headers, bytes };
}

afterEach(() => { vi.restoreAllMocks(); });

describe("README 圖片站內代理", () => {
  it("簽過的網址從 GitHub raw 取圖，型別依副檔名，之後走快取；SVG 帶 sandbox", async () => {
    const sha = commit();
    const base = (await readmeMediaBase(settings, "Hearthroom", "Components", sha))!;
    expect(base).toMatch(new RegExp(`^/v1/readme-media/hearthroom/components/${sha}/[A-Za-z0-9_-]{43}/$`));
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(PNG, { headers: { "Content-Type": "text/plain" } }));
    const first = await get(`${base}official/game-core/docs/%E6%B5%81%E7%A8%8B.png?r=2`);
    expect(first.status).toBe(200);
    expect(first.headers.get("Content-Type")).toBe("image/png");
    expect(first.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(first.headers.get("Cache-Control")).toContain("immutable");
    expect([...first.bytes]).toEqual([...PNG]);
    expect(String(fetch.mock.calls[0]![0])).toBe(`https://raw.githubusercontent.com/hearthroom/components/${sha}/official/game-core/docs/%E6%B5%81%E7%A8%8B.png`);
    const second = await get(`${base}official/game-core/docs/%E6%B5%81%E7%A8%8B.png`);
    expect(second.status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(1);

    const svg = await get(`${base}a.svg`);
    expect(svg.headers.get("Content-Type")).toBe("image/svg+xml");
    expect(svg.headers.get("Content-Security-Policy")).toContain("sandbox");
  });

  it("沒簽、簽錯、換倉庫、非圖片、不認得的參數都不往外抓", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected fetch"));
    const sha = commit();
    const base = (await readmeMediaBase(settings, "hearthroom", "components", sha))!;
    const signature = base.split("/").at(-2)!;
    for (const [path, status] of [
      [`/v1/readme-media/hearthroom/components/${sha}/${"A".repeat(43)}/a.png`, 403],
      [`/v1/readme-media/someone/else/${sha}/${signature}/a.png`, 403],
      [`/v1/readme-media/hearthroom/components/${commit()}/${signature}/a.png`, 403],
      [`${base}page.html`, 400],
      [`${base}script.js`, 400],
      [`${base}a.png?x=1`, 400],
      [`${base}../secret.png`, 400],
      [`/v1/readme-media/hearthroom/components/main/${signature}/a.png`, 400],
    ] as const) {
      expect((await get(path)).status, path).toBe(status);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("沒設金鑰就不發代理網址（前端退回直連 GitHub）", async () => {
    expect(await readmeMediaBase({ GAME_RELAY_SECRET: undefined }, "hearthroom", "components", commit())).toBeUndefined();
    expect(await readmeMediaBase(settings, "hearthroom", "components", "main")).toBeUndefined();
  });

  it("超過 10 MiB 不轉；上游 404 回 404；封鎖的 commit 回 451；結果記進指標", async () => {
    const big = commit();
    const bigBase = (await readmeMediaBase(settings, "hearthroom", "components", big))!;
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("x", { headers: { "Content-Length": String(11 * 1024 * 1024) } }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    expect((await get(`${bigBase}huge.png`)).status).toBe(413);
    expect((await get(`${bigBase}gone.png`)).status).toBe(404);

    const blocked = commit();
    await env.DB.prepare("INSERT INTO game_relay_blocks(owner,repo,commit_sha,reason,created_at) VALUES('hearthroom','components',?,'test',0)")
      .bind(blocked).run();
    const blockedBase = (await readmeMediaBase(settings, "hearthroom", "components", blocked))!;
    expect((await get(`${blockedBase}a.png`)).status).toBe(451);

    const metrics = await SELF.fetch(`${site}/metrics`).then(r => r.text());
    for (const outcome of ["too_large", "missing", "rejected"]) {
      expect(metrics).toContain(`hearthroom_readme_media_total{operation="fetch",outcome="${outcome}"}`);
    }
  });
  it("網頁渲染出的圖片網址（子資料夾、空白、中文檔名、../）原樣打得通代理", async () => {
    const sha = commit();
    const media = (await readmeMediaBase(settings, "Hearthroom", "Components", sha))!;
    const html = renderReadme("![流程](<docs/流 程 圖.png>)\n\n![共用](../shared/a.svg)",
      { owner: "Hearthroom", repo: "Components", commit: sha, dir: "official/game-core", media }, { docs: true });
    const srcs = [...html.matchAll(/<img src="([^"]+)"/g)].map(m => m[1]!.replaceAll("&amp;", "&"));
    expect(srcs).toHaveLength(2);
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(PNG));
    for (const src of srcs) expect((await get(src)).status).toBe(200);
    expect(fetch.mock.calls.map(c => String(c[0]))).toEqual([
      `https://raw.githubusercontent.com/hearthroom/components/${sha}/official/game-core/docs/%E6%B5%81%20%E7%A8%8B%20%E5%9C%96.png`,
      `https://raw.githubusercontent.com/hearthroom/components/${sha}/official/shared/a.svg`,
    ]);
  });
});
