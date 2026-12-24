# Analytics reports: blog and campaign events

Example Analytics Engine queries for the official blog and the share campaign. The event
catalogue and the privacy reasoning live in [architecture.zh-Hant.md](architecture.zh-Hant.md)
(Traditional Chinese); the write format is defined by `src/analytics.ts`.

Numbers that come from D1 (attribution, retention, spend) are not in Analytics Engine. Read
them on the staff dashboard at `/review/campaign/stats`.

## Data point layout

Dataset: `hearthroom_events` (the `EVENTS` binding in `wrangler.toml`). One data point per event.

| Column | Holds |
|---|---|
| `index1` | event name (same value as `blob1`; Analytics Engine samples per index, so rare events are not drowned by frequent ones) |
| `blob1` | event |
| `blob2` | surface the event was fired from (`from`): `blog`, `campaign`, `board`, `card`, ... else `direct` |
| `blob3` | route template (set for server events; empty for the blog and campaign beacons) |
| `blob4` | UI locale (for example `zh-Hant`), not the locale of the post |
| `blob6` | country |
| `blob7` | external referrer host (HTML loads only, so empty for beacon events) |
| `blob11` | subject: blog post slug or campaign slug for the events below |
| `blob12` | outcome: `ok` or `error` |
| `blob14` | detail: for `blog_share`, one of `share_web`, `share_clipboard`, `share_abort` |
| `blob15` | client: `server`, `beacon` or `bot` |
| `blob16` | registered promotional `utm_campaign` on a successful GET HTML response; otherwise empty. Added after blob15 so old queries keep their layout. |
| `blob17` | bounded public aggregate proof outcome for aggregate reads, or chat visibility's existing first flag for chat events |
| `double1..4` | duration ms, result count, offset, HTTP status (all 0 for beacon events) |
| `blob18` | On tag counts only, the proof source is scheduled, shared (in-flight waiter), cached (zone), or cold. Independent of response cache hits and blob17. Chat fields remain unchanged. |
| `double6..8` | On tag counts with blob18, milliseconds for parallel viewer access and revision, aggregate proof, and response cache lookup. A revision or expiry retry records the last attempt here. Total duration still covers both attempts. |
| `double9` | On public aggregate reads, milliseconds remaining on the aggregate proof when acquired (`0` when no proof was acquired). A revision or expiry retry records the last attempt here. |
| `double5` | `talk_updated`: rows whose talk count changed in a successful `heat_sync` batch; 0 for other events. `resultCount` counts rows with either counter changed. |

A `heat_sync` event records each scheduled run. Double2 is the count of cards with changed counters, double3 is the count scanned, and double4 is the count of failed Harbor batches. `busy` means a prior run still held the lease.

A `heat_sync_cycle` event records a completed pass through the catalog. Double1 measures elapsed time across scheduled runs, double2 counts scanned cards, and double4 totals failed Harbor batches. A partial cycle kept the last value for failed batches and will revisit them during the next pass.

The blog and campaign events are beacon events (`POST /v1/e`): they are fired by the browser,
so `blob15` is `beacon`, or `bot` if the user agent looks like a crawler. Beacon numbers can be
forged by anyone, so use them for trends and comparisons, not for billing or ranking.

| Event | Fired when | `subject` |
|---|---|---|
| `blog_view` | a post page loads (not in preview) | post slug |
| `blog_read_end` | the end of the post scrolls into view, once per page load | post slug |
| `blog_cta` | the campaign block inside a post is clicked | post slug |
| `blog_share` | share button used; `detail` says how | post slug |
| `campaign_view` | campaign page loads, once per slug per page session | campaign slug |
| `campaign_apply` | apply action on the campaign page | campaign slug |
| `campaign_share` | a share link is copied | campaign slug |
| `promo_redirect` | non-bot GET `/go/<code>` redirects; `detail` is `get`, `outcome` is `success`, `unknown` or `invalid` | configured short code; empty for unknown input |
| `promo_signup` | server: a member whose account was created after clicking a registered post link signs in and is attributed to that post (once per member, test accounts excluded); `blob15 = 'server'` | registered `utm_campaign` |
| `promo_first_play` | server: that attributed member opens their first chat | registered `utm_campaign` |

Promotional landing campaigns are accepted only when registered in `config/promo-links.json`,
matching `[a-z0-9][a-z0-9-]{0,63}`, with exactly one `utm_campaign` parameter. Register a
campaign there even if a post uses the full destination URL. Referral codes, arbitrary query
values, complete URLs and identities are not copied into blob16; beacons cannot set it.
HEAD and classified bots keep their existing events but do not get the new promotional
event or campaign dimension; excluded QA contexts keep analytics disabled.

For per-post counts, query `page_html` with `blob16 = '<registered-campaign>'` and successful
HTTP status, or `promo_redirect` with `blob11 = '<configured-code>'`, `blob12 = 'success'`,
`blob14 = 'get'`, HTTP 302. Exclude `blob15 = 'bot'` and sum `_sample_interval`. These are
estimated requests, not unique visitors or registration attribution. No historical per-code
or per-campaign values can be reconstructed from events written before these dimensions
were enabled. Always declare the actual start of measurement; never report an unmeasured
historical interval as zero.

`blog_share` with `detail = 'share_abort'` is a dismissed share sheet, not a share. The
queries below leave it out.

## Counting rule

Always `SUM(_sample_interval)`, never `COUNT(*)`. Analytics Engine samples under high
volume and `_sample_interval` is the number of real events each stored row stands for; summing
it is the documented way to get an estimate. See the Cloudflare docs on
[querying sampled data](https://developers.cloudflare.com/analytics/analytics-engine/sql-api/). Today the two are equal, but `COUNT(*)` would silently go wrong once
sampling starts.

## 1. Per blog post

Views, read-to-end, campaign block clicks and shares per post over 7 days:

```sql
SELECT blob11 AS post,
       SUM(IF(blob1 = 'blog_view', _sample_interval, 0))     AS views,
       SUM(IF(blob1 = 'blog_read_end', _sample_interval, 0)) AS read_end,
       SUM(IF(blob1 = 'blog_cta', _sample_interval, 0))      AS cta,
       SUM(IF(blob1 = 'blog_share' AND blob14 != 'share_abort', _sample_interval, 0)) AS shares
FROM hearthroom_events
WHERE timestamp > NOW() - INTERVAL '7' DAY
  AND blob1 IN ('blog_view', 'blog_read_end', 'blog_cta', 'blog_share')
  AND blob15 != 'bot'
GROUP BY post
ORDER BY views DESC
FORMAT JSON
```

Change `'7'` to the number of days you want. `read_end / views` is a trend indicator, not an
exact completion rate: the numerator and denominator are independent beacons.

Caveat: `(column_id, slug)` is unique in D1, not `slug` alone, and events carry only the
slug. Two posts with the same slug in different columns are counted together. Keep slugs
unique across columns if you rely on these numbers.

## 2. Per blog column

Events do not carry the column, so Analytics Engine cannot group by column. Run query 1,
then join its result with D1 post metadata outside the query (a script or a spreadsheet),
and sum per `column_slug`.

D1 query for the slug-to-column mapping:

```sql
SELECT p.slug AS post, c.slug AS column_slug
FROM blog_posts p
JOIN blog_columns c ON c.id = p.column_id
WHERE p.status IN ('published', 'unpublished');
```

Drop the `WHERE` to include drafts. The two result sets are only joinable on the slug, which
is why the slug caveat in section 1 matters here too.

## 3. Per campaign

```sql
SELECT blob11 AS campaign,
       SUM(IF(blob1 = 'campaign_view', _sample_interval, 0))  AS views,
       SUM(IF(blob1 = 'campaign_apply', _sample_interval, 0)) AS applies,
       SUM(IF(blob1 = 'campaign_share', _sample_interval, 0)) AS shares
FROM hearthroom_events
WHERE timestamp > NOW() - INTERVAL '7' DAY
  AND blob1 IN ('campaign_view', 'campaign_apply', 'campaign_share')
  AND blob15 != 'bot'
GROUP BY campaign
ORDER BY views DESC
FORMAT JSON
```

`campaign_apply` counts clicks of the apply action, not accepted applications. Accepted
applications, attribution and spend are D1 numbers: use `/review/campaign/stats`.

## 4. Surface breakdown for campaign and blog traffic

`blob2` is the page the browser was on when the event fired (set by the router), not an
external referrer. What happens while people are on the blog and campaign pages:

```sql
SELECT blob2 AS surface, blob1 AS event,
       SUM(_sample_interval) AS n
FROM hearthroom_events
WHERE timestamp > NOW() - INTERVAL '7' DAY
  AND blob2 IN ('blog', 'campaign')
  AND blob15 != 'bot'
GROUP BY surface, event
ORDER BY surface, n DESC
FORMAT JSON
```

Server events (`blob15 = 'server'`) are included: for them `blob2` is the page that made the
API call, which is how blog and campaign page loads show up as API traffic. To restrict the
result to the named blog and campaign events, add the `blob1 IN (...)` lists from sections 1
and 3.

Where blog and campaign events came from, by country and UI language:

```sql
SELECT blob6 AS country, blob4 AS locale, SUM(_sample_interval) AS views
FROM hearthroom_events
WHERE timestamp > NOW() - INTERVAL '7' DAY
  AND blob1 IN ('blog_view', 'campaign_view')
  AND blob15 != 'bot'
GROUP BY country, locale
ORDER BY views DESC
LIMIT 50
FORMAT JSON
```

External referrers (`blob7`) are recorded only on HTML loads, which beacon events are not, so
this dataset cannot say which external site sent a blog reader. Use Cloudflare Web Analytics
for that.

## 5. Per promotion post: clicks, sign-ups, first chats

Each post's code is its registered `utm_campaign`. A signed-out visitor's browser keeps the
last code it landed with (first click time, 30 days); after sign-in it is bound once on the
server, only for an account created after that click. Counts are a lower bound: a click in an
in-app browser followed by sign-up in another browser is not attributed, as with referral
codes. Referral rewards and share-season attribution are unchanged.

```sql
SELECT blob11 AS post,
       SUM(IF(blob1 = 'promo_signup', _sample_interval, 0))     AS signups,
       SUM(IF(blob1 = 'promo_first_play', _sample_interval, 0)) AS first_chats
FROM hearthroom_events
WHERE timestamp > NOW() - INTERVAL '30' DAY
  AND blob1 IN ('promo_signup', 'promo_first_play')
GROUP BY post
ORDER BY signups DESC
FORMAT JSON
```

Clicks for the same post come from section "Data point layout" above: `page_html` with
`blob16 = '<post>'` (landings) or `promo_redirect` with `blob11 = '<short code>'`. The
durable record is the D1 table `promo_attributions` (one row per attributed member: code and
times only); reconcile with an aggregate only, for example
`SELECT campaign, COUNT(*) AS signups, COUNT(first_play_at) AS first_chats FROM promo_attributions GROUP BY campaign`.
Measurement starts when this release went live; earlier posts have no sign-up rows.

## Play Stage saved-draft warning

`chat_draft_restored` is emitted once when Play Stage displays the generic saved-draft
warning. The fixed reason in `blob14` distinguishes local payload validation, ticket
HTTP/authentication, WebSocket open/ready, dispatch, and stored draft recovery. The event
has no route, subject, message, account, card, conversation, credential, or exception data.
It counts displayed warnings, including reload recovery, and has no attempt denominator.

```sql
SELECT toStartOfFiveMinute(timestamp) AS bucket, blob2 AS surface, blob14 AS reason,
       SUM(_sample_interval) AS warnings
FROM hearthroom_events
WHERE timestamp > NOW() - INTERVAL '1' HOUR
  AND blob1 = 'chat_draft_restored' AND blob15 = 'beacon'
GROUP BY bucket, surface, reason
ORDER BY bucket, surface, reason
FORMAT JSON
```

## Play Stage: leaving a card's full stage

`stage_left_full` is emitted each time Back closes a card's full stage. `blob14` says who gives
the way back in: `card` (the card listens for the closing), `platform` (the stage shows its own
button) or `none` (the stage was empty). It has no route, subject, account, card or conversation.
A large share of `card` with complaints about games that cannot be reopened means cards listen
without giving a way back.

```sql
SELECT blob14 AS way_back, SUM(_sample_interval) AS times
FROM hearthroom_events
WHERE timestamp > NOW() - INTERVAL '7' DAY
  AND blob1 = 'stage_left_full' AND blob15 = 'beacon'
GROUP BY way_back
FORMAT JSON
```

## Managed publication recovery

The five-minute job retries up to four unfenced publication permits with a saved review
decision at least five minutes old. A claimed retry also has a five-minute delay before
its next attempt. It uses the same Provider operation and publication guards as approval.

`work_publication_failure` carries the stage in `blob14` and the classified outcome in
`blob12`. `work_publication_retry` carries the attempted retry outcome in `blob12`.
Both events use fixed values and carry no work or account identifiers.

```sql
SELECT toStartOfFiveMinute(timestamp) AS bucket, blob1 AS event,
       blob14 AS stage, blob12 AS outcome, SUM(_sample_interval) AS events
FROM hearthroom_events
WHERE timestamp >= NOW() - INTERVAL '1' HOUR AND blob15 = 'server'
  AND blob1 IN ('work_publication_failure', 'work_publication_retry')
GROUP BY bucket, event, stage, outcome
ORDER BY bucket, event, stage, outcome
FORMAT JSON
```

The same measurements are available as Prometheus counters. Analytics Engine can
still count an error if the D1 write for the Prometheus counter has also failed.

```promql
sum by (stage, outcome) (increase(hearthroom_work_publication_failures_total[1h]))
sum by (outcome) (increase(hearthroom_visibility_operations_total{operation="publish_retry"}[1h]))
```

## Public aggregate proof availability

`blob14` continues to carry the public read failure category. `blob17` records
`revision_recovered` on a completed revision retry, `expired_recovered` on a completed
expiry retry, `revision_changed` when the revision still
disagrees, `expired` for an expired receipt, `budget` for an exceeded proof budget,
`unconfirmed` for an unresolved policy result, or `authority_unavailable` when the
authority cannot provide a result. `double9` records milliseconds remaining on the proof
when acquired. These are fixed outcomes on the existing request
event. A retry adds no event, D1 metrics write, or identifier.

```sql
SELECT blob3 AS route, double4 AS status, blob14 AS category, blob17 AS proof_outcome,
       SUM(_sample_interval) AS requests
FROM hearthroom_events
WHERE timestamp > NOW() - INTERVAL '15' MINUTE
  AND blob17 IN ('revision_recovered','expired_recovered','revision_changed','expired','budget','unconfirmed','authority_unavailable')
GROUP BY route, status, category, proof_outcome
```

## Card event entry refusals

Every request already writes one `api` point. On `PUT /v1/me/card-events/:id/entry`
(`blob3 = '/v1/me/card-events/:id/entry'`), a refused entry also fills `blob14` (detail) with
one of: `signup_not_open`, `signup_closed`, `entry_removed`, `card_public`, `card_shared`,
`replace_invalid`, `card_taken`, `entry_limit`, `sync_pending`; any other failure is `other`.
A successful entry leaves `detail` empty. No card id, member id or account id is recorded.
`double4` is the HTTP status. Use it to see whether `card_shared` falls after the one-step
switch to Only me shipped on the event page, the submission dialog and the editor.

```sql
SELECT toStartOfDay(timestamp) AS day, blob14 AS reason, SUM(_sample_interval) AS refusals
FROM hearthroom_events
WHERE blob1 = 'api' AND blob3 = '/v1/me/card-events/:id/entry' AND double4 >= 400
  AND timestamp > NOW() - INTERVAL '14' DAY
GROUP BY day, reason
ORDER BY day, reason
```

## Running the queries

Use the account-level Analytics Engine SQL API:

```sh
curl "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/analytics_engine/sql" \
  -H "Authorization: Bearer $CF_API_TOKEN" \
  --data-binary @query.sql
```

The token needs the Account Analytics Read permission. Keep the token and the account id in
your shell or secret store; they never go into this repository. Dataset tables are queried by
name (`hearthroom_events`); `timestamp` is the write time.

## Privacy boundary

Events carry slugs only. Post and campaign slugs are public; the beacon endpoint never
receives member ids, content ids or free text, and `subject` is restricted to
`[A-Za-z0-9_-]` and 64 characters. Do not add a member id, account id or email to these events
or to a query's `GROUP BY`. Anything that needs a person (attribution, retention, spend) is
computed from D1 on the staff dashboard `/review/campaign/stats`.
