# Site notice

The site notice reads one `site_notice` row from Cloudflare D1 `community_settings`. Operators can publish, replace or clear it without a deployment. The public `GET /v1/site-notice` first follows the maintenance gate, then serves the active notice to site and play hosts. It returns `{"notice":null}` when the setting is absent or outside its display window.

Each Cloudflare data center shares a 60-second snapshot across the site and play hosts. If a refresh fails, the Worker uses the last valid snapshot in that data center while the notice is still within its display window. The edge cache can retain the snapshot for up to 24 hours. Without an active cached notice, the Worker returns HTTP 200 with `{"notice":null}`. After a failure, the data center waits 15 seconds before another refresh. Client responses remain `no-store`.

## Publish and read back

Run the commands from the released Hearthroom checkout with Node.js 22.18 or later and its installed dependencies. Production `set` and `clear` require the site's production write authorization and the Cloudflare operator role. Use `--local` for a worktree's QA database.

Save a JSON file using a fresh ID for each new announcement. Keep the same ID for corrections so people who closed that notice keep their preference. Supply at least one supported language. Provide all five (`zh-Hant`, `zh-Hans`, `en`, `ja`, `ko`) for a site-wide announcement. Messages can contain up to 200 characters each. An omitted translation falls back to Traditional Chinese when available. The optional link opens details and accepts an HTTPS URL or a path starting with a single slash. Use ISO timestamps with an explicit offset. Include the UTC offset in the displayed message whenever it gives a time.

```json
{
  "id": "maintenance-example",
  "startsAt": "2026-12-09T03:00:00+08:00",
  "endsAt": "2026-12-10T03:00:00+08:00",
  "messages": {
    "zh-Hant": "綺夢社將於 12 月 10 日 03:00–05:00 (UTC+8) 維護。維護期間暫停對話。",
    "zh-Hans": "绮梦社将于 12 月 10 日 03:00–05:00 (UTC+8) 维护，期间暂时无法对话。",
    "en": "Scheduled maintenance on December 10 from 03:00 to 05:00 (UTC+8). Chat will be unavailable.",
    "ja": "12月10日 03:00〜05:00 (UTC+8) にメンテナンスを行います。この間はチャットをご利用いただけません。",
    "ko": "12월 10일 03:00~05:00 (UTC+8)에 점검해요. 점검 중에는 대화를 할 수 없어요."
  }
}
```

```sh
node scripts/site-notice.mjs set --remote --file notice.json
node scripts/site-notice.mjs status --remote
node scripts/site-notice.mjs clear --remote
```

Each write prints a D1 readback. If the command exits unsuccessfully or the outcome is unclear, run `status` before sending another write. Allow 60 seconds for an existing edge snapshot to expire before reading back a change on the public site and active play hosts. If refreshes are failing, check the metrics below for degraded responses. Open tabs check on page load, focus or foreground return and every five minutes while visible. The banner expires on its own. For scheduled maintenance, publish the notice a day ahead and operate the maintenance screen independently with [the maintenance command](maintenance-mode.md). The maintenance screen takes over when maintenance starts. After recovery, a notice within its display window appears again for users who have not dismissed it.

## Observability

- Analytics Engine event `site_notice` records the announcement ID and one of `shown`, `dismissed`, `clicked`. `shown` is counted once per ID per page load. Clients with tracking disabled retain that preference.
- The Prometheus counter `hearthroom_site_notice_requests_total{operation="refresh"}` records each D1 refresh with a bounded outcome: `ok`, `invalid_config`, `d1_overloaded`, `d1_timeout`, `d1_reset`, `d1_connection`, or `d1_other`. Refresh failures also increment the existing `{operation="status",outcome="error"}` series. Degraded responses increment `{operation="status",outcome="stale"}` or `{operation="status",outcome="empty"}`. Fresh cache hits skip the metric write.
- After deployment, compare the public route's HTTP outcomes over equivalent traffic windows, accounting for intentional maintenance responses. Check `sum by (outcome) (increase(hearthroom_site_notice_requests_total{operation="refresh"}[10m]))` and the number of executions for the notice query `SELECT value FROM community_settings WHERE key=? LIMIT 1` in D1 Query Insights. Before this release, the notice route attempted one D1 read on every request that reached its handler, and the old SQL shape also served other settings.

MCP and public AI-client guidance do not apply to this announcement. Only the site operator publishes it, and its public read endpoint grants no account or author access.
