import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { siteNoticeCommand } from "./site-notice.mjs";

const now = Date.parse("2026-12-08T09:00:00Z");
const input = {
  id: "maintenance-dec",
  startsAt: "2026-12-08T16:00:00+08:00",
  endsAt: "2026-12-09T03:00:00+08:00",
  messages: { "zh-Hant": "12 月 9 日 03:00 (UTC+8) 維護", en: "We'll be back after maintenance." },
  link: "/blog/maintenance",
};

test("set, status, and clear use the same local D1 setting with readback", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE community_settings (key TEXT PRIMARY KEY, value TEXT, updated_by TEXT, updated_at INTEGER)");
  const set = siteNoticeCommand(["set", "--local", "--file", "notice.json"], now, () => JSON.stringify(input));
  assert.equal(set.target, "--local");
  db.exec(set.sql);
  const status = siteNoticeCommand(["status", "--local"], now);
  const row = db.prepare(status.sql).get();
  assert.deepEqual(JSON.parse(row.value), {
    ...input,
    startsAt: Date.parse(input.startsAt),
    endsAt: Date.parse(input.endsAt),
  });
  assert.equal(row.updated_at, now);
  db.exec(siteNoticeCommand(["clear", "--local"], now).sql);
  assert.equal(db.prepare(status.sql).get(), undefined);
  db.close();
});

test("rejects ambiguous targeting, empty or oversized copy, timezone-less windows and invalid links", () => {
  const set = input => siteNoticeCommand(["set", "--remote", "--file", "notice.json"], now, () => JSON.stringify(input));
  assert.throws(() => siteNoticeCommand(["status"], now), /--local or --remote/);
  assert.throws(() => siteNoticeCommand(["clear", "--remote", "--local"], now), /--local or --remote/);
  for (const messages of [{}, { en: " " }, { en: "a".repeat(201) }, { fr: "Unsupported locale" }]) {
    assert.throws(() => set({ ...input, messages }), /message/i);
  }
  for (const link of ["javascript:alert(1)", "//outside.example", "/\\outside.example", "http://example.com"]) {
    assert.throws(() => set({ ...input, link }), /link/i);
  }
  assert.throws(() => set({ ...input, startsAt: "2026-12-08T16:00:00" }), /timezone/);
  assert.throws(() => set({ ...input, endsAt: input.startsAt }), /window/);
  assert.throws(() => set({ ...input, endsAt: "2027-02-30T12:00:00Z" }), /calendar date/);
  assert.doesNotThrow(() => set({ ...input, messages: { ja: "🌙".repeat(200) }, link: "https://example.com/details" }));
});
