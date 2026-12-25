import { existsSync } from "node:fs";
import { basename } from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { type Request, Response } from "miniflare";
import { configDefaults, defineConfig } from "vitest/config";

const migrations = await readD1Migrations("./migrations");
const catalogMigrations = await readD1Migrations("./catalog-migrations");

// One recorder per Worker pool instance. A caught fetch error must still fail the test.
function blockExternalRequests() {
  const requests: string[] = [];
  return {
    outboundService(request: Request) {
      const { origin, pathname } = new URL(request.url);
      requests.push(`${request.method} ${origin}${pathname}`);
      return new Response("Unmocked outbound request", { status: 503 });
    },
    serviceBindings: {
      TEST_OUTBOUND: () => new Response(requests.splice(0).join("\n")),
    },
  };
}

// 這四組測試會連續讀寫 D1。搶用同一台 runner 時容易逾時，
// 甚至在測試還原模擬上游後仍有請求執行。保留原時限及所有端到端步驟。
const serialD1 = [
  "test/card-reward-approval-path.test.ts",
  "test/card-reward-device-cap.test.ts",
  "test/game-review.test.ts",
  "test/workshop-outbox-cron.test.ts",
];

// 房間服務跟卡片畫布共用同一份規則（stage 子模組）。公開 CI 沒有 stage 原始碼，那裡跑不了。
const roomTests = existsSync("./stage/src/common/room-engine.ts") ? ["./rooms/vitest.config.ts"] : [];

export default defineConfig({
  plugins: [
    cloudflareTest(() => ({
      wrangler: { configPath: "./wrangler.toml" },
      miniflare: {
        ...blockExternalRequests(),
        // 房間服務在另一個 Worker（rooms/，自己有測試）；這裡只要綁得上，要用房間的測試自己帶假的。
        workers: [{ name: "hearthroom-rooms", modules: true, compatibilityDate: "2026-08-22", durableObjects: { ROOMS: "Room" },
          script: 'import { DurableObject } from "cloudflare:workers"; export class Room extends DurableObject {} export default {};' }],
        d1Databases: ["TEST_PUBLIC_CATALOG"],
        bindings: {
          TEST_MIGRATIONS: migrations,
          TEST_CATALOG_MIGRATIONS: catalogMigrations,
          SHORTCUT_SECRET: "test-shortcut-secret",
          SHARE_VISITOR_SECRET: "test-share-visitor-secret",
          REWARD_DEVICE_SECRET: "test-reward-device-secret",
          // 本機 .dev.vars 可能放了接真 Harbor 用的應用憑證與託管金鑰；測試一律當沒設，要的測試自己帶
          ARKOLINK_REWARDS_CLIENT_ID: "",
          ARKOLINK_REWARDS_CLIENT_SECRET: "",
          HOSTING_SERVICE_KEY: "",
          BLOG_PUBLISHER_CONFIG: "",
          // 第二家供應商只在測試裡設定：wrangler.toml 是正式部署的設定檔，
          // 在那裡加上位址就等於直接對線上開放這一家。
          ARKOLINK_API_BASE: "https://api.previous-provider.test",
          PREVIOUS_PROVIDER_API_ORIGIN: "https://api.previous-provider.test",
          PREVIOUS_CREDENTIAL_AUDIENCE: "harbor",
          AUTH_PREVIOUS_PROVIDER_NAMESPACE: process.env.HEARTHROOM_TEST_PREVIOUS_NAMESPACE ?? "harbor",
          PREVIOUS_MEDIA_ART_ALIAS: "previous-media",
          PREVIOUS_OBJECTS_ART_ALIAS: "previous-objects",
          ARKOLINK_AUTHORIZATION_ORIGIN: "",
          CREDENTIAL_ENVELOPE_V2: "false",
          // 正式設定按比例把開放 API 分到 Arkolink；測試固定全走 Harbor，要分流的測試自己帶比例。
          ARKOLINK_OPEN_API_PERCENT: "0",
          // 測試預設不審核（大多數測試走登記即上榜）；審核測試自己打開。
          REVIEW_ENABLED: "false",
          // 正式發布可開啟 GA；測試明確預設停用，需要時由個案開啟。
          GA4_ENABLED: "false",
          // Keep unaffected fixtures independent of the one-time production duration.
          NOV_20_DAILY_RANK_EXTENSION_MINUTES: "0",
          RANK_OUTAGE_EXPOSURE_ENABLED: "false",
          // Keep existing tests synchronous unless a test explicitly enables metrics batching.
          METRICS_FLUSH_MS: "0",
          // Visibility tests explicitly opt into the short response cache when relevant.
          PUBLIC_LIST_RESPONSE_CACHE_TTL_SECONDS: "0",
          PUBLIC_TAG_COUNTS_RESPONSE_CACHE_TTL_SECONDS: "0",
          PUBLIC_AGGREGATE_PROOF_INTERVAL_MINUTES: "0",
          PUBLIC_CATALOG_SYNC_ENABLED: "false",
          // Keep existing hosting/review tests synchronous unless a test explicitly enables async sealing.
          ASYNC_SEAL_ENABLED: "false",
        },
      },
    })),
  ],
  test: {
    // 只跑 Worker 自己的測試。前端在 web/ 有自己的 vitest（環境與別名都不同），
    // 不限定範圍的話這裡會把它掃進來，然後在 workerd 裡解不開 @/ 別名而爆掉。
    projects: [
      {
        extends: true,
        test: { name: "workers", include: ["test/**/*.test.ts"], exclude: [...configDefaults.exclude, ...serialD1] },
      },
      // 一檔一組，避免與其他檔案同時執行。VITEST_MAX_WORKERS 會覆蓋 fileParallelism 的單工限制。
      ...serialD1.map((file, index) => ({
        extends: true as const,
        test: { name: basename(file, ".test.ts"), include: [file], sequence: { groupOrder: index + 1 } },
      })),
      ...roomTests,
    ],
    // 房間服務有一條測試會真的重置物件，執行環境一定會把原因再往外丟一次。只能在最外層設，所以認完整的那一句
    onUnhandledError: (error) => (error.message === "room state could not be saved" ? false : undefined),
    setupFiles: ["./test/apply-migrations.ts", "./test/no-network.ts"],
    // 私倉 Linux runner 的跨路由與排名維護整合測試曾超過 5 秒。
    ...(process.env.HEARTHROOM_PRIVATE_RELEASE_TESTS === "1" ? { testTimeout: 15_000 } : {}),
  },
});
