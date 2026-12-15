import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { PRIMARY_HOST } from "../shared/site-hosts";
import { envWithAssets } from "./helpers";

// 遊戲專區（任務 2026-12-14-game-zone-frontend）：其他源是使用者自己加的 GitHub 倉庫，
// 它的源頁與組件頁不給搜尋引擎收錄、不進共用快取；官方源、社群源與遊戲榜照一般頁面。
const testEnv = envWithAssets({}, { etag: '"shell-v1"' });
async function page(path: string) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`https://${PRIMARY_HOST}${path}`), testEnv, ctx);
  await waitOnExecutionContext(ctx);
  return { status: res.status, html: await res.text(), headers: res.headers };
}

describe("遊戲專區的頁面殼", () => {
  it.each([
    "/games/components/sources/gh/alice/pixel-kit",
    "/en/games/components/sources/gh/alice/pixel-kit",
    "/games/components/gh/alice/pixel-kit/shake",
    "/ko/games/components/gh/alice/pixel-kit/shake",
  ])("其他源 %s：noindex、private no-store、不帶殼的驗證器", async (path) => {
    const { status, html, headers } = await page(path);
    expect(status).toBe(200);
    expect(headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect(headers.get("Cache-Control")).toBe("private, no-store");
    expect(headers.get("etag")).toBeNull();
    expect(html).toContain('<div id="app"></div>');
  });

  it.each([
    "/games",
    "/games/components",
    "/games/components/sources/official",
    "/games/components/official/game-core",
  ])("站方的頁面 %s 照一般頁面，可收錄", async (path) => {
    const { status, headers } = await page(path);
    expect(status).toBe(200);
    expect(headers.get("X-Robots-Tag")).toBeNull();
  });
});
