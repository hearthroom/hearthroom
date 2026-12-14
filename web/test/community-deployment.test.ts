import config from "../../wrangler.toml?raw";
import { expect, it } from "vitest";
it("routes signed community bridge requests to the Worker before SPA assets", () => {
  const paths = config.match(/run_worker_first\s*=\s*\[([\s\S]*?)\]/)?.[1] ?? "";
  expect(paths).toContain('"/internal/community/*"');
});
it("routes protected authorization metrics to the Worker before SPA assets", () => {
  const paths = config.match(/run_worker_first\s*=\s*\[([\s\S]*?)\]/)?.[1] ?? "";
  expect(paths).toContain('"/internal/auth/*"');
});
it("routes the games zone through the Worker so other-source pages get their noindex shell", () => {
  const paths = config.match(/run_worker_first\s*=\s*\[([\s\S]*?)\]/)?.[1] ?? "";
  expect(paths).toContain('"/games"');
  expect(paths).toContain('"/games/*"');
});
