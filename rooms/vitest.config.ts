import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

/** 主站的 vitest.config.ts 會把這一份當成其中一組一起跑；也能在這個資料夾裡單獨跑。 */
export default defineConfig({
  plugins: [cloudflareTest({ main: "./test/worker.ts", wrangler: { configPath: "./wrangler.dev.toml" } })],
  test: {
    name: "rooms",
    include: ["test/**/*.test.ts"],
    // 真的連線、真的資料表，跟主站其他測試一起跑時會變慢；時間長短不是這裡要驗的
    testTimeout: 20_000,
    // 「存不進去就重建」那一條會真的重置物件，執行環境一定會把原因再往外丟一次
    onUnhandledError: (error) => (error.message === "room state could not be saved" ? false : undefined),
  },
});
