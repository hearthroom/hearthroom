import { afterEach, expect, it } from "vitest";
import { updateHreflang } from "../src/lib/i18n";
afterEach(() => document.head.querySelectorAll('link[data-hreflang]').forEach(e => e.remove()));
it("keeps five-language list alternates but clears them for single-language articles", () => {
  for (const path of ["/blog", "/blog/news", "/blog/g/official"]) {
    updateHreflang(path);
    expect(document.head.querySelectorAll('link[data-hreflang]')).toHaveLength(6);
    updateHreflang("/blog/news/guide-en");
    expect(document.head.querySelectorAll('link[data-hreflang]')).toHaveLength(0);
  }
  updateHreflang("/guide");
  expect(document.head.querySelectorAll('link[data-hreflang]')).toHaveLength(6);
});

it("keeps the Worker alternates on initial navigation, including the resolved card identity", () => {
  const canonical = document.createElement("link");
  canonical.rel = "canonical";
  canonical.href = "https://sukisuki.ai/en/cards/490001";
  const en = document.createElement("link");
  en.rel = "alternate";
  en.hreflang = "en";
  en.href = canonical.href;
  en.dataset.hreflang = "1";
  document.head.append(canonical, en);
  try {
    updateHreflang("/cards/legacy-id", true);
    expect(document.head.querySelector('link[hreflang="en"]')).toBe(en);
  } finally {
    canonical.remove();
  }
});

it("uses the primary site and canonical slash format for client-generated alternates", () => {
  updateHreflang("/achievements/");
  expect(document.head.querySelector('link[hreflang="en"]')?.getAttribute("href"))
    .toBe("https://sukisuki.ai/en/achievements");
  updateHreflang("/play/490001");
  expect(document.head.querySelectorAll("link[hreflang]")).toHaveLength(0);
});

it("drops document metadata when navigating to a different page in the SPA", () => {
  const canonical = document.createElement("link");
  canonical.rel = "canonical";
  canonical.href = "https://sukisuki.ai/en/campaigns";
  const ogUrl = document.createElement("meta");
  ogUrl.setAttribute("property", "og:url");
  ogUrl.content = canonical.href;
  document.head.append(canonical, ogUrl);
  try {
    updateHreflang("/campaign/creator-season");
    expect(document.head.querySelector('link[rel="canonical"]')).toBeNull();
    expect(document.head.querySelector('meta[property="og:url"]')).toBeNull();
    expect(document.head.querySelector('link[hreflang="en"]')?.getAttribute("href"))
      .toBe("https://sukisuki.ai/en/campaign/creator-season");
  } finally {
    canonical.remove();
    ogUrl.remove();
  }
});

it("keeps noindex on a missing card, then releases it when returning to the public board", () => {
  const robots = document.createElement("meta");
  robots.name = "robots";
  robots.content = "noindex, nofollow";
  robots.dataset.cardNotFound = "";
  document.head.append(robots);
  try {
    updateHreflang("/cards/missing", true);
    expect(document.head.querySelector('meta[name="robots"]')).toBe(robots);
    expect(document.head.querySelectorAll("link[hreflang]")).toHaveLength(0);
    updateHreflang("/");
    expect(document.head.querySelector('meta[name="robots"]')).toBeNull();
    expect(document.head.querySelector('link[hreflang="en"]')?.getAttribute("href"))
      .toBe("https://sukisuki.ai/en");
  } finally {
    robots.remove();
  }
});
