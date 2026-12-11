import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error 產生器是純 JS 腳本
import { build } from "../../scripts/landing-seo-copy.mjs";

describe("landing page text the server writes into the HTML", () => {
  it("is the same text the page shows: rerun scripts/landing-seo-copy.mjs after changing landing copy", () => {
    const root = pathToFileURL(resolve(__dirname, "../..") + "/");
    const committed = JSON.parse(readFileSync(new URL("shared/landing-seo-copy.json", root), "utf8"));
    expect(committed).toEqual(build(root));
  });
});
