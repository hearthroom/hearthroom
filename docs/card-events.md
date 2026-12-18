# Card events (preview, step 1)

Operator notes for card events: contests that authors enter with cards that have never been
public, the trial edition run with the events preview group, and how to end or roll it back.
Step 1 ships only to the `events-preview` test group, and its signup editions are rehearsals:
no entered card is ever made public by an event in this step.

Code: `src/card-events.ts` (rules), `src/card-event-routes.ts` (HTTP), `src/card-event-list.ts`
(public list), `shared/card-events.ts` (phases), `web/src/pages/EventsPage.vue`,
`web/src/pages/ReviewEventsPage.vue`, `web/src/pages/ReviewEventEditPage.vue`, migration `migrations/0226_card_events.sql`.

## Who sees what

| Who | Sees |
|---|---|
| Not in the test group (or gate off) | Nothing. `/events`, `/review/events` and every `/v1/card-events…`, `/v1/review/card-events…`, `/v1/me/card-events…` route return the ordinary not-found (`404 {"error":"not_found"}`); the navigation is unchanged. |
| Test group member | The Events page (`/events`), the entry picker, My entries, and the "enter this card in an event?" step in the submission dialog. |
| Reviewer in the group | Also the Events tab in Community management (read only). |
| App administrator in the group who is also a community reviewer | Creates, edits, opens, groups and ends editions (the staff routes check reviewer first, then app administrator). |

## Two kinds of edition

- **Window edition** (`entry_mode = window`, for example the Christmas edition `xmas-2026`):
  set up by the migration, read only in the staff UI (`event_read_only`). Any card that becomes
  public through ordinary review inside the window is listed under it. Nothing is held.
- **Signup edition** (`entry_mode = signup`): authors enter cards; approved entries are held
  private until their group is released. In step 1 every signup edition is a rehearsal
  (`rehearsal = 1`): at release the staff page shows how many cards *would* be published,
  and nothing is published.

## Phases of a signup edition

Phase comes from the times (`eventPhase` in `shared/card-events.ts`), all in Taiwan time.

| Phase | Between | Author | Staff | Public (members) |
|---|---|---|---|---|
| draft | created, not opened | — | edit everything; open | not listed |
| upcoming | opened, before entries open | can't enter yet (`event_signup_not_open`) | edit any time that hasn't passed (deadlines may still move earlier) | banner "coming soon" |
| signup | entries open → entries close | enter, swap, withdraw (limit per author); submit for review | edit; deadlines only later | banner with "Enter a card" |
| closed | entries close → content locks | no enter/swap/withdraw (`event_signup_closed`); still edit and submit for review | assign groups | listed |
| locked | content locks → group 1 release | can't edit or submit the entered card (`event_content_locked`) | assign groups, move unreleased group times | listed |
| running | group 1 release → last release + scoring days | locked | rehearsal count per released group | listed |
| ended | after that, or settled | locked until the staff end it | — | listed |
| cancelled | staff ended the trial / cancelled | cards come back one by one (see below) | — | — |

Entered cards must never have been public and must be set to Only me
(`event_card_public`, `event_card_shared`). One card can be in one edition at a time
(`event_card_taken`).

## Hold and locks

- **Hold.** Approving an entered card records the approval but keeps the card private
  ("This card is in an event and stays private until it is released"). Every path that could
  publish a card (publication, share link, review approval) checks `activeEntry` first.
  Each held approval bumps `hearthroom_card_event_total{operation="hold",outcome="held"}`.
- **Share lock.** An entered card can't be shared by link (`event_entry_locked`).
- **Content lock.** From content lock on, the entered card can't be edited or submitted
  (`event_content_locked`) until the staff end its entry.
- **Unmanaged approval.** If an entered card is approved somewhere that can't hold it, the
  approval is refused (`event_entry_unmanaged`); outside the test group it shows as
  `review_approval_unavailable`.
- Withdrawing or swapping cancels any review in progress; the card stays Only me and never
  goes public by itself.

## Error codes

| Code | HTTP | Who meets it |
|---|---|---|
| `event_signup_not_open` | 409 | author, entering before entries open |
| `event_signup_closed` | 409 | author, entering, swapping or withdrawing after entries close |
| `event_entry_limit` | 409 | author, entering more cards than the per-author limit |
| `event_entry_removed` | 409 | author, re-entering a card the staff removed |
| `event_card_public` | 409 | author, entering a card that was ever public or whose approval is still being published |
| `event_card_shared` | 409 | author, entering a card not set to Only me |
| `event_card_taken` | 409 | author, entering a card already in another edition |
| `event_replace_invalid` | 409 | author, swapping out a card that is no longer entered |
| `event_entry_locked` | 409 | author, sharing an entered card |
| `event_content_locked` | 409 | author, editing or submitting an entered card after content lock |
| `event_operation_repeated` | 409 | staff, reusing an operation id with different content (status change, entry removal) |
| `event_entry_unmanaged` | 409 | reviewer, approving an entered card where it can't be held |
| `event_entry_hidden` | 409 | staff, removing an entry whose card a reviewer hid |
| `event_invalid` | 400 | staff, a malformed field (`field` names it) or body over 128 KB; author, a malformed `roleId` or `replaceRoleId` |
| `event_query_invalid` | 400 | anyone in the group, a malformed list query |
| `event_times_invalid` | 400 | staff, times out of order (open < close ≤ content lock ≤ group 1) |
| `event_score_days_invalid` | 400 | staff, scoring days outside 1–30 |
| `event_exists` | 409 | staff, URL name already used |
| `event_revision_conflict` | 409 | staff, saving over someone else's newer change |
| `event_read_only` | 409 | staff, changing a window edition |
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

1. `node scripts/test-group.mjs gate events off` — every entry point disappears at once for
   everyone. Entered cards **stay held**: switching off does not give cards back.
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

The migration itself is safe to leave in place under any Worker: it only adds tables, the gate
row and the `events-preview` group, and rebuilds `feature_gates` keeping existing rows (the
`games` gate keeps its value).

## Release order

Apply migration `0226_card_events.sql` **before** deploying the Worker. `activeEntry` runs on
every publication, share, edit and submission; a Worker without the tables would fail those
ordinary paths, not just events.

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

Not applicable in step 1: only the preview group (three people) can see events. When events
open to everyone, add the event choice to the MCP/CLI submission path ("which edition") using
the same service rules, and update the public guidance.

## Known limits carried to step 2

- Release must decide what `registered_at` becomes (today it is the submission time).
- Unmanaged submission of an entered card is refused only at approval; after content lock an
  author can still go private or cancel review and can't recover the entry.
- Pending game-tag reviews of held cards all surface at release.
- Resubmitting with the same operation id after content lock gets 409.
- A cancelled non-rehearsal edition still lists released cards until retired;
  `XMAS_AWARDS` applies to every window edition; summaries read every edition's roster.
- Group label on card covers; event strings and the route are visible in the public bundle.
- The sweep returns 5 cards a minute; revisit before a large real edition.
- The staff card table with 1,000 entries and 20 groups takes ~180–200 ms per change;
  add `v-memo` or paging before a large real edition.
- The content-lock default (24 hours before group 1) can fall before entries close when the
  windows are short; staff must set it by hand.
- The "cards entered so far" count is a 60-second snapshot.
