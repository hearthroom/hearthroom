# Card events

The `events` feature gate defaults to the `events-preview` test group. Gate membership
controls access to signup and management. Each edition's `rehearsal` flag controls whether
approved entries will be published. Check both settings before inviting authors.

Code: `src/card-events.ts` (rules), `src/card-event-routes.ts` (HTTP), `src/card-event-list.ts`
(public list), `shared/card-events.ts` (phases), `web/src/pages/EventsPage.vue`,
`web/src/pages/ReviewEventsPage.vue`, `web/src/pages/ReviewEventEditPage.vue`, migration `migrations/0228_card_events.sql`.

## Who sees what

| Who | Sees |
|---|---|
| Not in the test group (or gate off) | Nothing. `/events`, `/review/events`, `/review/entries` and every `/v1/card-events…`, `/v1/review/card-events…`, `/v1/me/card-events…` route return the ordinary not-found (`404 {"error":"not_found"}`); the navigation is unchanged. |
| Test group member | The Events page (`/events`), the entry picker, My entries, the enrollment panel in the card editor, and the optional event choice in the submission dialog. |
| Reviewer in the group | An Entries queue with the edition name on each submission and its review detail, plus read access to event management. Manual review keeps priority. |
| App administrator in the group who is also a community reviewer | Creates, edits, opens, groups and ends editions (the staff routes check reviewer first, then app administrator). |

The staff roster shows the site's stable card number, including for private entries.
Search matches part of the visible title or a complete number with an optional `#`.
Until submission, new entries use the title and age classification recorded at signup.
Returning or withdrawing a card clears that snapshot.

## Two kinds of edition

- **Window editions** (`entry_mode = window`) list ordinary publications within the window.
- **Signup editions** (`entry_mode = signup`) require authors to enter a private card and
  submit it for review. Entering alone never publishes a card. Single-group editions assign
  the group at signup. Staff assign groups in multi-group rehearsals.
- **Rehearsals** (`rehearsal = 1`) only show how many cards would be released.
  Staff-created editions still default to rehearsal.

## Christmas 2026

Migration `0232_xmas_signup.sql` converts `xmas-2026` to a live signup edition with a fixed schedule.
Ordinary cards that previously appeared in the window keep their regular publication status.
Only explicit entries count toward the event list, standings and awards.

- Signup opens on December 20 at 04:00 UTC+8. Each author may enter one card.
- Signup, swaps and withdrawals close on December 25 at 04:00 UTC+8. The review window runs
  until 08:00 UTC+8, when approved entries are released. Updates are paused from release
  until December 31 at 04:00 UTC+8. Normal editing resumes automatically at that instant.
- The minute job processes up to ten held approvals per run using the normal publication
  checks. The boards admit the group together after all initial attempts. A failed attempt
  has a five-minute grace period, then goes through ordinary publication recovery.
  Hidden or deleted cards stay private.
- Early approvals share the group's release time for ranking. Later approvals use their
  decision time. Updates preserve the initial publication time. The Christmas pick includes
  first publications before December 31 at 04:00 UTC+8 and keeps the seven-day scoring window.
  See `shared/xmas-2026.ts` for settlement and reward settings.

## Christmas awards: list, check, release, pay

At `XMAS_2026.pick.settle` (`XMAS2026=on`) the minute job writes one frozen list of candidates to
`event_award_lists`. Nothing is shown, awarded or paid at that point; the Events page says the
ranks are under review and shows `card_events.results_expected_at`.

Staff work on `/review/events/xmas-2026/awards` (`/v1/review/card-events/:id/awards`):

| Step | Who | Rule |
|---|---|---|
| Propose an exclusion or restoration | reviewer or administrator | needs a reason; the author reads the reason of an exclusion |
| Confirm it | another administrator | the proposer is refused by the route and by a table constraint; the author is notified and has 2 days to appeal |
| Withdraw / decline | the proposer / an administrator | nothing is sent |
| Mark an appeal opened / resolved | administrator | an open appeal blocks the release; a resolved one can be opened again |
| Mark the list checked | reviewer or administrator | valid only for the same list revision, confirmed marks and result; any change asks for a new check |
| Recalculate | administrator | reads heat again into a new revision; earlier ones stay. A card that is no longer eligible stays on the list, unranked and unpaid, so its proposal or appeal can still be closed |
| Release | administrator | writes ranks, badges, looks and payments in one batch, or nothing |

Ranks move up when a card is excluded, delisted, hidden or withdrawn before the release. After the
release the list, ranks and amounts no longer follow the card. The agent reviewer cannot open or
use any of this. Between the list and the release, returning an entry from the roster answers 409
`event_awards_in_review`; use an exclusion.

Rewards are a rank reward (`rankCredits`) plus an entry reward (`entryCredits`) for every listed
card. A payment above 1,000,000 credits is split into equal parts, because the pool refuses larger
ones. The pool's per-payout limit must be at least the largest part: 750,000 for `xmas-2026`, where
first place is two parts of 750,000. A lower limit pays nothing wrong; the larger parts wait. Raise it
right after the release. If it is raised later, a waiting part is sent at its next retry, up to an
hour away. Put the limit back once the list page shows everything as paid.

### Payments

`event_payouts` keeps one row per payment; its id is the Provider `key`
(`pick-<event>-<card>[-<part>]`, `entry-<event>-<card>`), so a retry never pays twice. The minute
job sends up to five every third minute, entry rewards first, from the `default` pool with `expectedUsageScope: agent_only` and no
`validityDays`, and accepts only a receipt with the same recipient, amount, pool, usage and no
expiry. The author is notified once, after every part is paid.

| Result | What happens | What to do |
|---|---|---|
| `over_limit` | that part waits, the rest continue | raise the per-payout limit in the pool settings |
| `usage_mismatch`, `pool_disabled`, `pool_not_configured`, `pool_insufficient`, `unauthorized` | the run stops and is tried again | correct the pool settings, balance or service client |
| `unavailable` | tried again with a growing delay | nothing, unless `overdue` appears |
| `account_not_found`, `key_conflict` | that part needs staff, the rest continue | settle it, then "Pay again" on the list page |
| `rejected` | that part needs staff and the event stops | find out why the Provider refuses the request, then "Pay again" |
| `terms_mismatch` | the credits are already in the account, with other terms than promised; the event stops | see below; "Pay again" is not offered because it returns the same receipt |

For `terms_mismatch`, look the key up with `GET /open/v1/campaign-pool/payouts/{key}` and let the
owner decide how to make the author whole. Then record the part as settled, so the others continue:
set `status='paid'`, `reason=NULL` and `paid_at` to the receipt's time on that one `event_payouts` row,
with an `audit_log` row, through the reviewed production-write path. The winner notice is not sent by
that correction; tell the author by hand if this was the last part.

The Provider must support `expectedUsageScope` before this Worker is released; an older one ignores
the field, and the receipt check is then the only guard.

Metrics: `hearthroom_rank_settlements_total{operation="pick",outcome="list_pending_review"}` counts
new lists. For payments, `operation="payout"` has `usage_mismatch`, `manual`, and `overdue` (waiting
longer than a day):

```promql
sum by (outcome) (increase(hearthroom_rank_settlements_total{operation="payout",outcome=~"usage_mismatch|manual|overdue|error"}[1h])) > 0
```

MCP is not applicable: the list and the release are staff actions on rewards.

## Phases of a signup edition

Group 1 defaults to four hours after signup closes. Staff can adjust release times. The update
pause has its own start and end, independent of the release and scoring phase. All dates in
the management form use UTC+8.
| Phase | Between | Author | Staff | Public (members) |
|---|---|---|---|---|
| draft | created, not opened | — | edit everything; open | not listed |
| upcoming | opened, before entries open | can't enter yet (`event_signup_not_open`) | edit any time that hasn't passed (deadlines may still move earlier) | banner "coming soon" |
| signup | entries open → entries close | enter, swap, withdraw (limit per author); submit for review | edit; deadlines only later | banner with "Enter a card" |
| closed | entries close → content locks | no enter/swap/withdraw (`event_signup_closed`); still edit and submit for review | assign groups | listed |
| locked | content locks → group 1 release | can't edit or submit the entered card (`event_content_locked`) | assign groups, move unreleased group times | listed |
| running | group 1 release → last release + scoring days | normal editing outside the pause | rehearsal count per released group | listed |
| ended | after that, or settled | normal editing outside the pause | — | listed |
| cancelled | staff ended the trial / cancelled | cards come back one by one (see below) | — | — |

Entered cards must never have been public and must be set to Only me
(`event_card_public`, `event_card_shared`). One card can be in one edition at a time
(`event_card_taken`).

## Hold and locks

- **Hold.** Approval before a live release records the decision and queues the version in
  `card_event_release_queue`. The card stays private. Rehearsal approvals stay private indefinitely.
  Triggers on the queue mirror it into `cards.event_release_held`; public lists and ranking
  capture read that column. At release, a card under a draft-transfer gate stays queued until
  the gate is released; the rest of its group goes out on time.
  Each held approval bumps `hearthroom_card_event_total{operation="hold",outcome="held"}`.
- **Share lock.** An entered card can't be shared by link (`event_entry_locked`), because a link
  serves the latest saved draft and would bypass the update pause. Once the card has gone public
  with its group, an author who set it to Only me can make it public again under the same rules as
  any other card: unchanged content comes back at once, changed content needs a review. This holds
  during the update pause and after the edition ends. Scoring time keeps running while it is private.
- **Automatic review.** Entrants complete a missing rating questionnaire at signup.
  At signup close the minute job sends eligible private drafts to the managed seal queue.
  It uses the saved rating, the normal quota and the sealed contents, without saving login
  credentials. Existing pending, approved or rejected reviews are left alone. Check the
  entry list for failures, including insufficient quota and invalid content.
- **Update pause.** The interval includes `content_until` and excludes `content_resume_at`.
  An administrator can grant or revoke individual update credits during signup or before the
  pause ends. Saving a draft does not spend one. A successful submission during the pause
  consumes one in the same database transaction, even for asynchronous sealing.
- **Unmanaged approval.** If an entered card is approved somewhere that can't hold it, the
  approval is refused (`event_entry_unmanaged`); outside the test group it shows as
  `review_approval_unavailable`.
- Withdrawing or swapping cancels any review in progress; the card stays Only me and never
  goes public by itself.

- Application administrators can remove an entry from the roster, including Christmas entries.
  A reason is required and recorded. Pending reviews and held approvals are cancelled. The
  released version keeps its visibility. Returning a card allows a new signup before the
  cutoff. An optional ban blocks that card in this edition until an administrator lifts it.
  Lifting the ban leaves the card outside the roster until the author signs up again.

## Browsing editions

The Events page selects all editions in signup, closed, locked or running phases on a fresh
visit. The menu groups current editions ahead of past editions, newest first. The `editions`
query holds an explicit selection and `edition` focuses one of those editions. The cards API
accepts comma-separated edition IDs in the existing ID path. It applies visibility and release
rules per edition, then deduplicates, sorts and paginates across the selection. Groups and final
ranks only apply to a single edition.

## Error codes

| Code | HTTP | Who meets it |
|---|---|---|
| `event_signup_not_open` | 409 | author, entering before entries open |
| `event_signup_closed` | 409 | author, entering, swapping or withdrawing after entries close |
| `event_entry_limit` | 409 | author, entering more cards than the per-author limit |
| `event_entry_removed` | 409 | author, re-entering a card banned from this edition |
| `event_card_public` | 409 | author, entering a card that was ever public or whose approval is still being published |
| `event_card_shared` | 409 | author, entering a card not set to Only me |
| `event_card_taken` | 409 | author, entering a card already in another edition |
| `event_replace_invalid` | 409 | author, swapping out a card that is no longer entered |
| `event_entry_locked` | 409 | author, sharing an entered card, or making it public before it was released |
| `event_content_locked` | 409 | author, editing or submitting during a pause with no update credits |
| `event_operation_repeated` | 409 | staff, reusing an operation id with different content (status change, entry removal) |
| `event_entry_unmanaged` | 409 | reviewer, approving an entered card where it can't be held |
| `event_entry_hidden` | 409 | staff, removing an entry whose card a reviewer hid |
| `event_invalid` | 400 | staff, a malformed field (`field` names it) or body over 128 KB; author, a malformed `roleId` or `replaceRoleId` |
| `event_query_invalid` | 400 | anyone in the group, a malformed list query |
| `event_times_invalid` | 400 | staff, times out of order (open < close ≤ both content lock and group 1) |
| `event_score_days_invalid` | 400 | staff, scoring days outside 1–30 |
| `event_exists` | 409 | staff, URL name already used |
| `event_revision_conflict` | 409 | staff, saving over someone else's newer change |
| `event_read_only` | 409 | staff, changing a window edition or the Christmas schedule |
| `event_phase_conflict` | 409 | staff, an action the current phase doesn't allow |
| `event_signup_started` | 409 | staff, moving the opening time after entries opened |
| `event_deadline_earlier` | 409 | staff, moving a deadline earlier after opening |
| `event_group_released` | 409 | staff, changing a released group or moving one into the past |
| `event_group_in_use` | 409 | staff, deleting a group that still has cards |
| `event_group_invalid` | 400 | staff, assigning to a missing group or a card that left |

## Feature switch and test group

All through `scripts/test-group.mjs` (writes an audit row per change; uses site member ids,
prints no account numbers). Add `--local` for the local database.

```bash
node scripts/test-group.mjs add events-preview <account number>
node scripts/test-group.mjs remove events-preview <account number>
node scripts/test-group.mjs count events-preview
node scripts/test-group.mjs gate events group events-preview   # preview only (migration default)
node scripts/test-group.mjs gate events off                    # hide every entry point at once
```

A member must have signed in to Hearthroom once before being added.

## Ending the trial and rolling back

Turning off the gate hides signup and management. **Live releases continue on schedule.**
The following procedure applies to rehearsals only.

1. `node scripts/test-group.mjs gate events off` hides the entry points. Rehearsal cards stay held.
2. To give cards back, switch the gate back to the group if needed, then press **End trial**
   (**Cancel event** for a real edition) on the edition's staff page.
3. Wait for the minute sweep to retire every entry (about 5 cards a minute; each retirement
   bumps `operation="retire",outcome="success"`). The staff table shows when none are left.
4. Switch off again. Returned cards stay private; authors submit them for review again to
   publish them as usual.

Ending the trial at its natural end uses the same order.

**Rolling back the Worker drops the hold.** The hold, the share lock and the content lock live
only in the events Worker (`src/work-publication.ts`, `src/work-sharing-commands.ts`,
`assertEntryEditable`). On a Worker from before events, entries stay `entered` but nothing checks
them: an entered card approved there is published at once, and entered cards can be shared or
edited after content lock. Before rolling the Worker back for any reason during a trial, either
end the trial and wait until the sweep has retired every entry, or pause approvals of entered
cards until the events Worker is back.

## Release order

Apply all migrations through `0232_xmas_signup.sql` **before** deploying the Worker. Ordinary
board reads also depend on the release queue. Keep the minute cron enabled. A rollback to
a Worker without live releases will leave held approvals waiting for a compatible Worker.

## Prerequisites

Entering a card needs `WORK_SHARING_ENABLED=true` on the Worker and a `HOSTING_SERVICE_KEY`
shared with the provider (which also needs `HOSTING_AUTHORITY_URL`). Without them the entry
picker fails with 409 `visibility_disabled` or 503 `visibility_provider_unavailable`. Neither is
in `wrangler.toml`; read both back in production before adding members to the group.

## Observability

Counter `hearthroom_card_event_total{operation,outcome}` (`src/ops-metrics.ts`), operations
`hold` and `retire`, outcomes `held`, `success`, `error`. No ids in labels.

```promql
increase(hearthroom_card_event_total{outcome="error"}[1h])          # should stay 0
increase(hearthroom_card_event_total{operation="hold"}[1d])         # held approvals
increase(hearthroom_card_event_total{operation="retire",outcome="success"}[1h])
```

A non-zero `retire` error means the cancelled-edition sweep failed and will retry next minute.

## MCP and CLI

Signup is available through the website. When events
open to everyone, add the event choice to the MCP/CLI submission path ("which edition") using
the same service rules, and update the public guidance.

## Known limits
- An author can still make a card private or cancel review during the pause. Resubmission
  requires an update credit or waiting for the pause to end.
- Pending game-tag reviews of held cards all surface at release.
- Resubmitting with the same operation id after content lock gets 409.
- A cancelled non-rehearsal edition still lists released cards until retired;
  summaries read every edition's roster.
- Group label on card covers; event strings and the route are visible in the public bundle.
- The sweep returns 5 cards a minute; revisit before a large real edition.
- The staff card table with 1,000 entries and 20 groups takes ~180–200 ms per change;
  add `v-memo` or paging before a large real edition.
- The automatic review sweep queues up to ten entries per minute. The shared seal queue
  processes up to five jobs per minute. Allow extra lead time for large events.
- The "cards entered so far" count is a 60-second snapshot.
