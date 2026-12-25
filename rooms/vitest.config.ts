import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [cloudflareTest({ main: "./test/worker.ts", wrangler: { configPath: "./wrangler.dev.toml" } })],
  test: {
    include: ["test/**/*.test.ts"],
    // 「存不進去就重建」那一條會真的重置物件，執行環境一定會把原因再往外丟一次
    onUnhandledError: (error) => (error.message === "room state could not be saved" ? false : undefined),
  },
});
