import config from "../../wrangler.toml?raw";
import { expect, it } from "vitest";
it("routes signed bridge requests and protected metrics to the Worker before SPA assets", () => {
  const paths = config.match(/run_worker_first\s*=\s*\[([\s\S]*?)\]/)?.[1] ?? "";
  expect(paths).toContain('"/internal/*"');
});
it("routes the games zone through the Worker so other-source pages get their noindex shell", () => {
  const paths = config.match(/run_worker_first\s*=\s*\[([\s\S]*?)\]/)?.[1] ?? "";
  expect(paths).toContain('"/games"');
  expect(paths).toContain('"/games/*"');
});
