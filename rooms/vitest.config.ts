import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

/** 主站的 vitest.config.ts 會把這一份當成其中一組一起跑；也能在這個資料夾裡單獨跑。 */
export default defineConfig({
  plugins: [cloudflareTest({ main: "./test/worker.ts", wrangler: { configPath: "./wrangler.dev.toml" } })],
  test: {
    name: "rooms",
    include: ["test/**/*.test.ts"],
    // 從主站一起跑時排在最後單獨一組：這裡用真的連線，要等訊息都送完才往下走，跟幾百個檔案搶同一台電腦會等不到
    sequence: { groupOrder: 100 },
    // 平常最慢兩三秒。電腦忙的時候整個程序會停住十幾秒，這段時間也算在裡面
    testTimeout: 60_000,
    // 一次最多跑兩個檔案，不多搶電腦
    maxWorkers: 2,
    // 「存不進去就重建」那一條會真的重置物件，執行環境一定會把原因再往外丟一次
    onUnhandledError: (error) => (error.message === "room state could not be saved" ? false : undefined),
  },
});
