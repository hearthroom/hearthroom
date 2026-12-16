# Announcement center

The header bell shows personal notifications, site announcements and model updates. Guests see the two public sections. The maintenance dialog, site notice strip and release notes have independent lifecycles.

## Prepare a publication

Only site operators with D1 write access may publish. Keep the JSON and preview outside the checkout and outside public directories. Have a second person review the recipients, schedule, links and all five renderings before publication. Obtain the site's approval for the message and its audience. There is no public write API or admin page.

Use a unique lowercase slug of up to 64 letters, digits or hyphens. Use Unix milliseconds for the inclusive start and optional exclusive end. The two categories are `news` and `models`. The audiences are `everyone`, `members` and `list`. For a list supply `targets` as an array of unique public eight-letter member handles. Omit it for the other audiences. The database resolves handles at publication. A missing handle aborts the entire insert.

The following Node snippet creates a local example with the required fields. Replace the sample copy and dates before review.

```js
const title = {
  "zh-Hant": "維護預告", "zh-Hans": "维护预告", en: "Maintenance notice",
  ja: "メンテナンスのお知らせ", ko: "점검 안내"
};
const draft = {
  id: "example-maintenance", category: "news", audience: "everyone",
  startsAt: Date.now(), endsAt: Date.now() + 86400000, popup: false,
  content: Object.fromEntries(Object.entries(title).map(([lang, text]) => [lang, {
    title: text, summary: text, body: [{type: "paragraph", text}]
  }]))
};
```

Each locale requires a title (40 characters), summary (60 CJK or 120 Latin characters) and nonempty body. Use plain text. Blocks accept `paragraph`, `heading` or `bullet` with `text`, `link` with `text` and `href`, or `image` with `src` and `alt`. Links use a site path without a locale prefix or an HTTPS URL. Use a 16:9 `cover` with `src` and `alt` if needed. Match each cover and inline image across locales in order and write localized alt text. Use approved HTTPS or site-hosted WebP, AVIF, PNG or JPEG files, at most 2 MiB per image. Review image size and crop at the asset source. The script checks references, format and alt text, and limits the serialized publication to under 1 MB. Media URLs must be safe to share separately from the text. Site-relative preview images resolve against the public site. Buttons and HTML are unsupported.

## Preview and publish

Run from the repository root after installing dependencies and applying migration 0213 locally. The example uses a private directory named by `DRAFT_DIR`. Choose a new preview file name for each revision.

```sh
node scripts/announcements.mjs preview "$DRAFT_DIR/input.json" "$DRAFT_DIR/preview.html"
node scripts/announcements.mjs publish "$DRAFT_DIR/input.json" --local "$DIGEST"
```

Inspect the HTML file in a browser. Set `DIGEST` to the digest printed by the preview command. Changing any publication field requires a new digest. For `popup: true` also append `--confirm-popup`. The popup shows the first three blocks. Place essential details first. When the next popup starts it supersedes the preceding popup across audiences. The old announcement remains in the bell.

For an approved live publication, select `--remote` in place of `--local`. With `CLOUDFLARE_API_TOKEN` set, supply `CLOUDFLARE_ACCOUNT_ID` as well. A failed request never switches identities or retries automatically.

Without an API token, the tool uses the existing Wrangler login for this project. Wrangler handles session refresh. Do not copy credentials or create a token. Set `CLOUDFLARE_ACCOUNT_ID` if Wrangler cannot determine a single account. Use the default public Cloudflare endpoints. The tool stops if endpoints are overridden, there is no login, another Cloudflare credential conflicts, or account selection requires a prompt.

The script resolves the DB binding from wrangler.toml and issues a parameterized insert, then checks the stored schedule, content and exact recipient set. Keep the digest and readback with the private release record. If confirmation fails, inspect the existing slug and its schedule before retrying. Never reuse an existing slug to change a message.

## Verify delivery

Open `/?announcement=<slug>` as an eligible reader and check an ineligible reader separately. The latter must receive no restricted content or audience information. Guest reads stay in that browser. Member reads persist across devices. Only announcements that started within 14 days count as unread. Mark all applies to the current tab.

Monitor `sum by (operation,outcome) (rate(hearthroom_announcement_requests_total[5m]))`. Operations are summary, list and read. Outcomes are success, denied and error. Operator publishing is outside the Worker and uses the explicit D1 readback.
