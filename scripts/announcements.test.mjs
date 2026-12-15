import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAnnouncement, publication } from "./announcements.mjs";
const draft = () => ({
  id: "launch",
  category: "news",
  audience: "list",
  targets: ["abcdefgh"],
  startsAt: Date.now(),
  popup: true,
  content: Object.fromEntries(
    ["en", "zh-Hans", "zh-Hant", "ja", "ko"].map((lang) => [
      lang,
      {
        title: "News",
        summary: "Read this",
        body: [{ type: "paragraph", text: "Hello" }],
        cover: { src: "/announcements/demo.webp", alt: "Cover" },
      },
    ]),
  ),
});
test("requires complete, safe localized material and an exact preview confirmation", () => {
  const valid = parseAnnouncement(draft());
  const { digest, html } = publication(valid);
  assert.doesNotMatch(html, /<button/);
  assert.match(html, /Hello/);
  assert.match(html, /Cover/);
  assert.throws(() => publication(valid, "wrong", true));
  assert.throws(() => publication(valid, digest, false));
  assert.match(publication(valid, digest, true).sql, /INSERT INTO announcements/);
  for (const mutate of [
    (d) => delete d.content.ko,
    (d) => delete d.content.ja.cover.alt,
    (d) => (d.content.en.title = "a".repeat(41)),
    (d) => (d.content.en.summary = "字".repeat(61)),
    (d) => (d.content.en.button = { label: "View", href: "/updates" }),
    ...["//bad.test", "/\\bad.test"].map((href) => (d) => (d.content.en.body = [{ type: "link", text: "link", href }])),
    (d) => (d.content.en.body = [{ type: "link", text: "link", href: "javascript:alert(1)" }]),
    (d) => (d.content.en.body = [{ type: "html", text: "<script>" }]),
    (d) => (d.targets = []),
    (d) => (d.endsAt = d.startsAt),
  ]) {
    const value = draft();
    mutate(value);
    assert.throws(() => parseAnnouncement(value));
  }
});
test("remote publication uses bound D1 queries, never an import, and fails closed on stale readback", async () => {
  const { publishVerified } = await import("./announcements.mjs");
  const d = parseAnnouncement(draft());
  const { digest } = publication(d);
  const calls = [];
  await assert.rejects(
    publishVerified(d, digest, true, async (sql, params) => {
      calls.push({ sql, params });
      return { success: true, meta: { changes: 1 }, results: [{ matched: 0 }] };
    }),
    /readback/,
  );
  assert.equal(calls.length, 2);
  assert.ok(!calls[0].sql.includes("abcdefgh"));
  assert.ok(calls[0].params.includes(JSON.stringify(d.targets)));
});
test("covers and body images have alternatives in every language and resolve in offline preview", () => {
  const d = draft();
  assert.match(publication(parseAnnouncement(d)).html, /https:\/\/sukisuki.ai\/announcements\/demo.webp/);
  delete d.content.ja.cover;
  assert.throws(() => parseAnnouncement(d));
  const other = draft();
  other.content.en.body.push({ type: "image", src: "/announcements/test.webp", alt: "pic" });
  assert.throws(() => parseAnnouncement(other));
});
