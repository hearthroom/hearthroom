// @vitest-environment node
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PRIMARY_HOST } from "../../shared/site-hosts";

const robots = readFileSync(new URL("../public/robots.txt", import.meta.url), "utf8");
const groups = robots.split(/\r?\n\s*\r?\n/);

it("explicitly allows search and AI search crawlers with the public crawl rules", () => {
  const search = groups.find((group) => group.split(/\r?\n/).includes("User-agent: *"));
  expect(search).toBeDefined();
  for (const agent of ["OAI-SearchBot", "ChatGPT-User", "PerplexityBot", "Perplexity-User", "Claude-SearchBot", "Claude-User"]) {
    expect(search, agent).toContain(`User-agent: ${agent}\n`);
  }
  expect(search).toContain("Allow: /\n");
  for (const privatePath of ["/auth/", "/mine", "/wallet", "/create"]) {
    expect(search).toContain(`Disallow: ${privatePath}`);
  }
  expect(robots).toContain(`Sitemap: https://${PRIMARY_HOST}/sitemap.xml`);
});

it("explicitly disallows training crawlers", () => {
  const training = groups.find((group) => group.split(/\r?\n/).includes("User-agent: GPTBot"));
  expect(training).toBeDefined();
  for (const agent of ["GPTBot", "ClaudeBot", "Google-Extended", "Applebot-Extended", "CCBot", "Bytespider"]) {
    expect(training, agent).toContain(`User-agent: ${agent}\n`);
  }
  expect(training?.trim().endsWith("Disallow: /")).toBe(true);
});
