import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseAnnouncement, publication, publishVerified, remoteQuery } from "./announcements.mjs";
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

const config = {
  d1_databases: [
    { binding: "OTHER", database_id: "other" },
    { binding: "DB", database_id: "db" },
  ],
};
test("remote publish reuses one Wrangler session for bound write and readback after confirmation", async () => {
  const d = parseAnnouncement(draft());
  const { digest } = publication(d);
  let sessions = 0;
  const calls = [];
  const query = remoteQuery(config, {
    env: {},
    wranglerAuth: () => {
      sessions++;
      return {
        getOAuthTokenFromLocalState: async () => "session",
        getOrSelectAccountId: async (c) => {
          assert.equal(c, config);
          return "account";
        },
      };
    },
    request: async (url, options) => {
      assert.equal(url, "https://api.cloudflare.com/client/v4/accounts/account/d1/database/db/query");
      assert.equal(options.redirect, "error");
      assert.equal(options.headers.Authorization, "Bearer session");
      calls.push(JSON.parse(options.body));
      const result = calls.length === 1 ? { meta: { changes: 1 } } : { results: [{ matched: 1 }] };
      return Response.json({ success: true, result: [{ success: true, ...result }] });
    },
  });
  await assert.rejects(publishVerified(d, "wrong", true, query), /Preview/);
  await assert.rejects(publishVerified(d, digest, false, query), /Preview/);
  assert.equal(sessions, 0);
  assert.deepEqual(await publishVerified(d, digest, true, query), { matched: 1 });
  assert.equal(sessions, 1);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], publication(d, digest, true));
  assert.match(calls[1].sql, /SELECT category/);
  assert.deepEqual(calls[1].params, calls[0].params);
});
test("explicit token never switches to Wrangler on missing account or rejected write", async () => {
  let requests = 0;
  for (const account of [undefined, "operator"]) {
    const query = remoteQuery(config, {
      env: { CLOUDFLARE_API_TOKEN: "explicit", CLOUDFLARE_ACCOUNT_ID: account },
      wranglerAuth: () => assert.fail("unexpected login"),
      request: async (url, options) => {
        requests++;
        assert.match(url, /accounts\/operator\//);
        assert.equal(options.headers.Authorization, "Bearer explicit");
        return new Response(null, { status: 403 });
      },
    });
    await assert.rejects(query("SELECT 1", []), account ? /D1 request failed/ : /configuration/);
  }
  assert.equal(requests, 1);
});
test("no D1 request without an existing login and an unambiguous account", async () => {
  for (const token of [undefined, "session"]) {
    const query = remoteQuery(config, {
      env: {},
      wranglerAuth: () => ({
        getOAuthTokenFromLocalState: async () => token,
        getOrSelectAccountId: async () => {
          throw new Error("ambiguous");
        },
      }),
      request: () => assert.fail("unexpected request"),
    });
    await assert.rejects(query("SELECT 1", []), token ? /ambiguous/ : /login/);
  }
});

test("the Wrangler SDK loads in Node ESM and uses an isolated existing login", (t) => {
  const home = mkdtempSync(join(tmpdir(), "announcement-login-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, ".wrangler", "config");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "default.toml"), 'oauth_token = "fixture"\nexpiration_time = "2099-01-01T00:00:00Z"\n');
  writeFileSync(join(home, "wrangler-account.json"), JSON.stringify({ account: { id: "a".repeat(32) } }));
  const code = `
    import assert from "node:assert/strict";
    import { remoteQuery } from "${new URL("./announcements.mjs", import.meta.url).href}";
    const config = {
      configPath: process.cwd() + "/wrangler.toml",
      d1_databases: [{ binding: "DB", database_id: "test" }],
    };
    const query = remoteQuery(config, {
      request: async (url, options) => {
        assert.equal(options.headers.Authorization, "Bearer fixture");
        assert.ok(url.includes("a".repeat(32)));
        return Response.json({ success: true, result: [{ success: true }] });
      },
    });
    assert.deepEqual(await query("SELECT 1", []), { success: true });
    assert.equal(typeof globalThis.require, "undefined");
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", code], {
    cwd: home,
    env: { HOME: home, XDG_CONFIG_HOME: home, USERPROFILE: home, WRANGLER_CACHE_DIR: home },
    stdio: "pipe",
  });
});

test("overridden Wrangler endpoints are rejected before accessing the login", async () => {
  for (const name of [
    "CLOUDFLARE_API_BASE_URL",
    "CF_API_BASE_URL",
    "WRANGLER_AUTH_DOMAIN",
    "WRANGLER_AUTH_URL",
    "WRANGLER_TOKEN_URL",
    "WRANGLER_API_ENVIRONMENT",
  ]) {
    const query = remoteQuery(config, {
      env: { [name]: name === "WRANGLER_API_ENVIRONMENT" ? "staging" : "https://example.invalid" },
      wranglerAuth: () => assert.fail("unexpected login access"),
      request: () => assert.fail("unexpected request"),
    });
    await assert.rejects(query("SELECT 1", []), /endpoints/);
  }
});
