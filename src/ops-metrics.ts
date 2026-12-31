import { CARD_MODERATION_ACTIONS } from '../shared/card-moderation-notice';
import { CARD_REPORT_REASONS } from "../shared/card-reports";
import { cardRewardBacklog } from "./card-reward-service";
import { BADGE_REWARD_OVERDUE_REASONS, badgeRewardOverdueSummary } from "./community/badge-rewards";
import { allowedApiProxyRequest, PROXY_ROUTES, proxyRoute } from './api-proxy';
import { flushMetrics, recordOpsMetric } from "./metrics-buffer";
import { ROOM_ALERT_SIGNALS, readRoomAlertFiringState } from "./room-alerts";

/**
 * 各功能的操作計數，共用一張表、依 metric 分開輸出。每個 metric 列舉自己的合法值，
 * 表裡多出來的列（舊版本、手動寫入）不會變成 Prometheus 標籤。
 */
const METRICS = {
  edge_identity: {
    name: "hearthroom_edge_identity_total", help: "Client identity decisions on API proxy requests from the configured edge.",
    label: "route", operations: ["proxy"], outcomes: ["verified", "fallback"],
  },
  route_5xx: {
    name: "hearthroom_route_5xx_total", help: "HTTP 5xx returned by the router, by route template and failure class.",
    label: "route",
    operations: [
      "/v1/cards", "/v1/cards/:id", "/v1/cards/:id/leaderboard", "/v1/cards/:roleId/platforms",
      "/v1/tags", "/v1/tags/counts", "/v1/authors", "/v1/fandoms", "/v1/suggest",
      "/v1/me/conversations", "/v1/me/cards", "/v1/me/header-summary", "/v1/me/community/notifications/summary",
      "/v1/updates", "/v1/announcements", "/v1/me/suki/visit", "/v1/auth/start", "/v1/auth/token",
      "/internal/workshop/default-attach-access", "/internal/cards/restricted", "other",
    ],
    outcomes: ["d1_overloaded", "d1_timeout", "d1_reset", "d1_connection", "d1_other", "other"],
  },
  card_report_requests: {
    name: "hearthroom_card_report_requests_total",
    help: "Staff report queue and assignment requests.",
    label: "operation", operations: ["queue", "claim", "takeover"], outcomes: ["success", "denied", "error"],
  },
  card_report_alerts: {
    name: "hearthroom_card_report_alerts_total",
    help: "Priority card report webhook alert deliveries by outcome.",
    label: "operation", operations: ["alert"], outcomes: ["sent", "error"],
  },
  member_blocks: {
    name: "hearthroom_member_blocks_total",
    help: "Player-to-player block list reads, updates, and live room mute syncs by outcome.",
    label: "operation", operations: ["list", "block", "unblock", "room_sync"], outcomes: ["success", "denied", "limit_reached", "error"],
  },
  room_reports: {
    name: "hearthroom_room_reports_total",
    help: "Multiplayer room report submissions, follow-up appends, dedup, overdue alerts, and retention purges.",
    label: "operation",
    operations: ["submit", "append", "replace", "dedup", "purge", "expiring_open", "overdue_open", "unreviewable_open"],
    outcomes: ["success", "denied", "rate_limited", "alerted", "error"],
  },
  room_entry: {
    name: "hearthroom_room_entry_total",
    help: "Multiplayer room opening, invite reads, entry and next-room requests at the site gate, by outcome.",
    label: "operation", operations: ["open", "extensions", "invite", "enter", "next", "attend", "touch"], outcomes: ["success", "denied", "error"],
  },
  room_runtime: {
    name: "hearthroom_room_runtime_total",
    help: "Throttled multiplayer room runtime signals reported internally by the rooms Worker (resume, message faults, lead pauses).",
    label: "event",
    operations: ["resume", "message", "lead"],
    outcomes: ["ok", "refused", "room_unhealthy", "room_message_failed", "paused"],
  },
  room_alerts: {
    name: "hearthroom_room_alerts_total",
    help: "Multiplayer room anomaly evaluations, internal telemetry ingests, threshold setting updates, and overdue report reminders.",
    label: "operation",
    operations: ["evaluate", "report_reminder", "telemetry_ingest", "settings"],
    outcomes: ["success", "firing", "sent", "skipped", "cooldown", "denied", "error"],
  },
  room_moderation: {
    name: "hearthroom_room_moderation_total",
    help: "Human staff room-report moderation reads, claims, closures, and room-mute updates.",
    label: "operation",
    operations: ["queue", "view", "claim", "close", "mute", "unmute"],
    outcomes: ["success", "denied", "conflict", "error"],
  },
  room_text_rules: {
    name: "hearthroom_room_text_rules_total",
    help: "Multiplayer room pre-delivery text rule snapshots, settings updates, and block categories.",
    label: "operation",
    operations: ["snapshot", "settings", "words", "link", "repeat", "invisible", "rate_limited"],
    outcomes: ["success", "unchanged", "blocked", "degraded", "error"],
  },
  moderation_proposal: {
    name:"hearthroom_moderation_proposals_total",help:"Moderation proposals, decisions and issuer reconciliation.",
    label:"operation",operations:["propose","approve","reject","withdraw","make_private","delete","restore"],
    outcomes:["accepted","applied","failed","retry"],
  },
  moderation_case_view: {
    name:"hearthroom_moderation_case_views_total",help:"Human reviewer reads of sealed case details.",
    label:"operation",operations:["proposal","report","card"],outcomes:["success","denied","unavailable","error"],
  },
  card_reports: {
    name: "hearthroom_card_reports_total",
    help: "Committed reports, closure and first SLA breach by reason.",
    label: "reason", operations: CARD_REPORT_REASONS, outcomes: ["created", "closed", "overdue"],
  },
  discovery_cache: {
    name: "hearthroom_discovery_cache_requests_total",
    help: "Visibility-verified public discovery cache lookups and shared fills.",
    label: "operation", operations: ["tags", "fandoms", "suggest"], outcomes: ["hit", "miss", "coalesced"],
  },
  announcement: {
    name: "hearthroom_announcement_requests_total", help: "Announcement delivery and read-state requests.",
    label: "operation", operations: ["summary", "list", "read"], outcomes: ["success", "denied", "error"],
  },
  site_notice: {
    name: "hearthroom_site_notice_requests_total",
    help: "Public site notice refresh results and degraded responses.",
    label: "operation", operations: ["refresh", "status"],
    outcomes: ["ok", "d1_overloaded", "d1_timeout", "d1_reset", "d1_connection", "d1_other", "invalid_config", "error", "stale", "empty"],
  },
  card_quality_length: {
    name: 'hearthroom_card_quality_length_total',
    help: 'Rounded card length snapshots computed by outcome.',
    label: 'operation', operations: ['backfill'], outcomes: ['success', 'error'],
  },
  card_quality_length_ms: {
    name: 'hearthroom_card_quality_length_duration_milliseconds_total',
    help: 'Total time spent in card length backfill batches that attempted calculation.',
    label: 'operation', operations: ['backfill'], outcomes: ['elapsed'],
  },
  card_moderation_notice:{name:'hearthroom_card_moderation_notices_total',help:'Effective card moderation actions by author inbox delivery outcome.',label:'action',operations:CARD_MODERATION_ACTIONS,outcomes:['delivered','no_recipient']},
  card_moderation_webhook:{name:'hearthroom_card_moderation_webhooks_total',help:'Provider card moderation webhook requests by outcome.',label:'operation',operations:['receive'],outcomes:['accepted','ignored','denied','invalid','error']},
  cover_sensitive:{name:'hearthroom_cover_sensitive_flag_total',help:'Committed sensitive cover flag changes.',label:'source',operations:['author','review'],outcomes:['set','clear']},
  cover_alternate:{name:'hearthroom_cover_alternate_total',help:'Alternate cover operations and legacy cover tag migration by bounded outcome.',label:'operation',operations:['mode','upload','compose','migration'],outcomes:['set','clear','success','error']},
  review_status:{name:'hearthroom_review_status_reads_total',help:'Author-only review summary reads.',label:'operation',operations:['read'],outcomes:['success','denied','unavailable','error']},
  review_withdraw:{name:'hearthroom_review_withdrawals_total',help:'Author pending review submission withdrawals.',label:'operation',operations:['withdraw'],outcomes:['success','no_pending','pending','denied','error']},
  hosting_seal_queue:{name:'hearthroom_hosting_seal_queue_total',help:'Async hosting seal queue enqueues, background processing outcomes, and failure alert deliveries.',label:'operation',operations:['enqueue','process','alert'],outcomes:['queued','replayed','success','retry','superseded','failed','sent','skipped','error']},
  author_card_pin: {
    name: "hearthroom_author_card_pins_total", help: "Author profile pin order requests by action and result.",
    label: "action", operations: ["pin","unpin","reorder","replace","save"], outcomes: ["ok","full","conflict","denied","error"],
  },
  comment_pin:{name:'hearthroom_comment_pins_total',help:'Card author pin and unpin requests by bounded result.',label:'action',operations:['pin','unpin'],outcomes:['ok','limit','forbidden','error']},
  promo_attribution:{name:'hearthroom_promo_attributions_total',help:'Per-post promotion attribution: login binding of a registered post campaign and the attributed member\'s first chat; no campaign or member identifiers.',label:'operation',operations:['bind','first_play'],outcomes:['bound','unknown','existing','not_new','excluded','recorded']},
  promo_redirect: {name:'hearthroom_promo_redirects_total',help:'Temporary promotion redirects by bounded outcome; no campaign or referral identifiers.',label:'operation',operations:['redirect'],outcomes:['success','unknown','invalid']},
  short_link: {name:'hearthroom_short_link_requests_total',help:'Short link redirects by bounded outcome.',label:'operation',operations:['resolve'],outcomes:['hit','not_found','limited','unavailable']},
  score_admission: {name:'hearthroom_score_admissions_total',help:'Verified card rating qualification before score writes.',label:'operation',operations:['set'],outcomes:['allowed','denied','unavailable']},
  country_region:{name:'hearthroom_country_region_operations_total',help:'First country/region defaults, settings saves and region policy denials.',label:'operation',operations:['initialize','save','admission'],outcomes:['success','denied','error']},
  badge_reward:{name:'hearthroom_badge_rewards_total',help:'Badge credit reward claims and pool payouts by bounded outcome.',label:'operation',operations:['claim','payout'],outcomes:['success','pending','denied','error']},
  achievement_board:{name:'hearthroom_achievement_board_refreshes_total',help:'Scheduled achievement board precomputes (author and overall, all time and this month) by outcome.',label:'operation',operations:['refresh'],outcomes:['success','error']},
  badge_stats:{name:'hearthroom_badge_stats_total',help:'Private badge qualification refresh outcomes.',label:'operation',operations:['refresh','backfill','first','self'],outcomes:['success','pending','error','throttled']},
  card_event:{name:'hearthroom_card_event_total',help:'Card event entries: approvals held back from publication, entries of cancelled events retired, and entries waiting for submission quota.',label:'operation',operations:['hold','retire','quota_wait'],outcomes:['held','success','error','expired','edited']},
  card_sitemap:{name:'hearthroom_card_sitemap_total',help:'Hourly builds of the card list behind the sitemap (success, no listed card, error).',label:'operation',operations:['build'],outcomes:['success','empty','error']},
  landing_showcase:{name:'hearthroom_landing_showcase_total',help:'Landing page card wall: daily list builds (success, fewer than twelve, error) and toggles of the per-card exclusion.',label:'operation',operations:['build','exclude','include'],outcomes:['success','few','error']},
  rank_settlement:{name:'hearthroom_rank_settlements_total',help:'Durable rank cohort settlement, award payment and exposure activation outcomes.',label:'operation',operations:['day','week','month','year','pick','payout','run','exposure'],outcomes:['success','pending','held','error','list_pending_review','usage_mismatch','manual','overdue']},
  card_reward_publication:{name:'hearthroom_card_reward_publication_checks_total',help:'Fresh legacy community publication checks for retained reward payments.',label:'operation',operations:['admission'],outcomes:['allow','denied','unavailable']},
  card_reward_auto: {name:"hearthroom_card_reward_auto_total",help:"Automatic service payment attempts after approval and scheduled retry.",label:"operation",operations:["approval","retry"],outcomes:["paid","pending","unavailable"]},
  spend_leaderboard:{name:'hearthroom_spend_leaderboard_total',help:'Card spend ranking reads and atomic privacy saves.',label:'operation',operations:['read','save'],outcomes:['success','conflict','error']},
  review_length: {name:'hearthroom_review_length_checks_total',help:'Effective publication length checks against the draft preflight, sealed revision, and reviewer approval (unknown: no recorded length).',label:'phase',operations:['draft','sealed','stamp'],outcomes:['eligible','insufficient','unknown','exempt']},
  publication_cover: {name:'hearthroom_publication_cover_checks_total',help:'Portrait cover checks before public submission or restoration.',label:'phase',operations:['draft','sealed','restore'],outcomes:['present','missing']},
  preset_tag: {name:'hearthroom_preset_tag_checks_total',help:'Preset category tag admission checks on draft submission, sealed revision, and public restoration.',label:'phase',operations:['draft','sealed','restore'],outcomes:['eligible','missing']},
  review_length_exemption:{name:'hearthroom_review_length_exemption_operations_total',help:'Reviewer publication length exemption operations.',label:'operation',operations:['enable','disable','read'],outcomes:['success','replay','denied','conflict','error']},
  review_hold:{name:'hearthroom_review_holds_total',help:'Reviewer hold (freeze for discussion) operations: hold places one, release lifts it (any reviewer).',label:'operation',operations:['hold','release'],outcomes:['success','denied','conflict']},
  review_reopen:{name:'hearthroom_review_reopens_total',help:'Re-reviews of published cards: open (all sources), open_public (public snapshots), withdraw, keep (all), keep_metadata (with published metadata changes), reject and provider_block (paused by Provider).',label:'operation',operations:['open','open_public','withdraw','keep','keep_metadata','reject','provider_block'],outcomes:['success','denied','conflict','error']},
  review_drop:{name:'hearthroom_review_drops_total',help:'Review V2 not-accepted (drop) operations: drop and restore by any reviewer, batch and restore_batch by managers; partial means some cards were skipped.',label:'operation',operations:['drop','restore','batch','restore_batch'],outcomes:['success','noop','partial','conflict','denied']},
  review_ai:{name:'hearthroom_review_ai_operations_total',help:'AI shadow review operations, including evidence reads, suggestions, arbitration and reference export.',label:'operation',operations:['queue','read','suggest','tag','reveal','inaccurate','report','arbitration_list','arbitration_read','arbitrate','persuade','references','notes','originality','author','author_cards','card','author_note_read','author_note_write','opening','precedents','author_history','update_diff'],outcomes:['success','denied','rejected','unavailable','error']},
  review_agent_key:{name:'hearthroom_review_agent_key_admissions_total',help:'AI shadow reviewer fixed-key admissions on review-ai routes; denied covers wrong key, browser origin, missing config and revoked identity.',label:'operation',operations:['admission'],outcomes:['allow','denied','error']},
  rating_correction:{name:'hearthroom_rating_correction_total',help:'Human reviewer rating corrections, author rating floor adjustments and R18 downgrade rejections.',label:'operation',operations:['correct','floor','draft','submit'],outcomes:['applied','unchanged','raised','denied','conflict','error']},
  review_two_stage:{name:'hearthroom_review_two_stage_total',help:'Review finals by source: ai = finalized as the AI suggested, modified = changed the AI suggestion, human_no_ai = no AI suggestion to compare.',label:'operation',operations:['final'],outcomes:['ai','modified','human_no_ai']},
  review_author_activity:{name:'hearthroom_review_author_activity_total',help:'Reviewer reads of the author activity panel on the review page; denied covers missing claim, non-reviewers and unknown authors.',label:'operation',operations:['read'],outcomes:['success','denied','error']},
  review_retention:{name:'hearthroom_review_retention_purged_total',help:'Review snapshots deleted after their post-decision retention window (7 days, up to 14 while an AI disagreement awaits arbitration).',label:'operation',operations:['purge'],outcomes:['deleted','error']},
  review_ai_verdict:{name:'hearthroom_review_ai_verdicts_total',help:'AI shadow review verdicts written; shadow = card still pending, backfill = already decided (trial run).',label:'verdict',operations:['pass','reject','handoff'],outcomes:['shadow','backfill']},
  review_new_card_route:{name:'hearthroom_review_new_card_route_total',help:'First submission review routing and effective decisions.',label:'operation',operations:['route'],outcomes:['ai_handover','manual','approved','rejected']},
  reviewer_card_deletion:{name:'hearthroom_reviewer_card_deletion_total',help:'Reviewer card deletion lifecycle operations.',label:'operation',operations:['delete','restore','purge'],outcomes:['success','error']},
  review_detail_load:{name:'hearthroom_review_detail_load_total',help:'Sealed reviewer detail payload loads.',label:'operation',operations:['sealed'],outcomes:['success','error']},
  review_ai_new_card_pause:{name:'hearthroom_review_ai_new_card_pause_total',help:'First submissions blocked by the internal AI review pause.',label:'operation',operations:['read','write'],outcomes:['blocked']},
  review_ai_unsure:{name:'hearthroom_review_ai_unsure_total',help:'Handoffs submitted by the AI reviewer with cause unsure: saved with an allowed reason, or rejected for an invalid or missing reason.',label:'operation',operations:['suggest'],outcomes:['saved','invalid_reason']},
  review_author_mark:{name:'hearthroom_review_author_marks_total',help:'Reviewer overrides of automatic author marks (tier, suspected batch).',label:'operation',operations:['tier','batch'],outcomes:['success']},
  review_stamp:{name:'hearthroom_review_stamps_total',help:'Reviewer verdicts on author submissions; conflict covers claim, hold, drop and author withdrawal guards.',label:'operation',operations:['approve','reject'],outcomes:['success','conflict','denied']},
  component_catalog:{name:'hearthroom_component_catalog_total',help:'Component library reads: hit (shared edge copy), miss (read from storage), limited (per-address limit). Images served from the edge copy count as media hits.',label:'operation',operations:['list','detail','source','media'],outcomes:['hit','miss','limited']},
  readme_media:{name:'hearthroom_readme_media_total',help:'Images in official and community component READMEs served from the site instead of GitHub: hit (edge cache), miss (fetched and cached), rejected (bad URL, signature or blocked), missing (404 upstream), too_large, error.',label:'operation',operations:['fetch'],outcomes:['hit','miss','rejected','missing','too_large','error']},
  review_stats:{name:'hearthroom_review_stats_total',help:'Manager review statistics reads and aggregate CSV exports; denied covers non-managers.',label:'operation',operations:['read','export'],outcomes:['success','denied','error']},
  review_diff:{name:'hearthroom_review_diffs_total',help:'Update diff against the base sealed version: summary (after submit or scheduled) and view (reviewer opens the diff); no_base and unreadable show as cannot compare.',label:'operation',operations:['summary','view'],outcomes:['success','no_base','unreadable','error']},
  review_flip:{name:'hearthroom_review_flip_total',help:'Rejected submissions changed to approved: start opens a correction review on the same sealed version (replay = same operation), approve publishes it, withdraw keeps the original rejection, retire ends it because the author resubmitted.',label:'operation',operations:['start','approve','withdraw','retire'],outcomes:['success','replay','denied','conflict','superseded']},
  review_fast_track:{name:'hearthroom_review_fast_track_total',help:'AI review fast track evaluations after the AI reviewer records a verdict on a pending submission: approved = AI approval recorded; ineligible_status = publication or flow guard, ineligible_rating = legacy fast-track rating or descriptors differ from the live version, ineligible_verdict = not a current-criteria pass, ineligible_flags = review flags present, ineligible_duplicate = a recorded cross-author fingerprint handoff, skipped_decided = a reviewer already claimed or decided it; paused_new_card = first review paused.',label:'operation',operations:['evaluate'],outcomes:['approved','ineligible_status','ineligible_rating','ineligible_flags','ineligible_verdict','ineligible_duplicate','skipped_decided','paused_new_card','error']},
  review_ai_auto_approve:{name:'hearthroom_review_ai_auto_approve_total',help:'Effective AI publications (including legacy fast track) and distinct verdict evaluations sent to a human under the expanded flag, by submission kind.',label:'kind',operations:['new_card','update'],outcomes:['published','manual']},
  review_fast_track_revoke:{name:'hearthroom_review_fast_track_revokes_total',help:'Fast-track approvals a manager revoked through a completed review correction (approved to rejected).',label:'operation',operations:['revoke'],outcomes:['success']},
  review_correction:{name:'hearthroom_review_corrections_total',help:'Durable review correction outcomes; success counts completed corrections.',label:'operation',operations:['correct'],outcomes:['success','replay','denied','conflict','pending','error']},
  publication_recovery: {
    name:'hearthroom_publication_recovery_total',
    help:'Publication readback, submission recovery (including seal timeouts), and author-initiated cancellation outcomes.',
    label:'operation', operations:['read','submit','cancel'], outcomes:['complete','pending','conflict','error','seal_timeout'],
  },
  submission_revisions: {name:'hearthroom_submission_revisions_total',help:'Card submissions recorded, by who supplied the visibility revisions: named by the client, or filled in by the site for clients that omit them.',label:'operation',operations:['submit'],outcomes:['named','filled']},
  review_play: {name:'hearthroom_review_play_checks_total',help:'Fresh issuer review playback authorization checks.',label:'operation',operations:['admission'],outcomes:['allow','denied','unavailable']},
  room_review: {name:'hearthroom_room_review_total',help:'Scheduled review of active rooms: rooms told to close, suspended accounts removed, text rules delivered.',label:'operation',operations:['cards','accounts','text'],outcomes:['acted','error']},
  room_card_version: {name:'hearthroom_room_card_version_total',help:'Room card version capture, deduplicated snapshot reuse, member proxy reads, DLC list availability, and snapshot cleanup outcomes.',label:'operation',operations:['capture','read','release','sweep','dlc_list'],outcomes:['created','reused','too_large','allowed','denied','unavailable','not_found','deleted','retained','error']},
  enforcement_notice: {name:'hearthroom_enforcement_notices_total',help:'Upstream account notices (account action, appeal result) dropped into member notifications; dry_run is the language lookup, update changes the link and deadline of an existing notice.',label:'operation',operations:['notice','result','dry_run','update'],outcomes:['delivered','updated','no_notice','mismatch','duplicate','no_member','dry_run','denied','invalid','error']},
  card_update: {
    name:'hearthroom_card_update_notifications_total',
    help:'Card update publication events and notification cooldown admission blocks; queued counts events, not device delivery.',
    label:'operation', operations:['publish','admission'], outcomes:['queued','minor','cooldown','error'],
  },
  maintenance: {
    name:'hearthroom_maintenance_requests_total',
    help:'Site maintenance admission blocks and status read failures.',
    label:'surface', operations:['page','api','status'], outcomes:['blocked','error'],
  },
  follow_list: {
    name:'hearthroom_follow_list_reads_total',
    help:'Author following/followers list reads; not_public means the author keeps that list to a count.',
    label:'kind', operations:['following','followers','own_followers','own_following'], outcomes:['success','not_public','not_found','error'],
  },
  visibility_read: {
    name:'hearthroom_visibility_reads_total',
    help:'Current work policy checks before returning data; adult and social rules apply separately.',
    label:'surface',
    operations:['list','detail','social','library','metadata','aggregate','private_detail','private_metadata','owner_inventory'],
    outcomes:['allow','denied','unavailable'],
  },
  provider_takedown_projection: {
    name:'hearthroom_provider_takedown_projection_total',
    help:'Changes to the D1 public exclusion derived from Provider moderation receipts.',
    label:'operation',operations:['apply'],outcomes:['blocked','cleared'],
  },
  aggregate_proof_exclusions: {
    name:'hearthroom_aggregate_proof_exclusions_total',
    help:'Current Provider denials removed from verified catalog aggregations.',
    label:'source',operations:['request','scheduled'],outcomes:['confirmed'],
  },
  aggregate_proof_shadow: {
    name:'hearthroom_aggregate_proof_shadow_total',
    help:'Sampled legacy cold aggregate producers and background receipt outcomes.',
    label:'operation',operations:['build'],outcomes:['sampled','not_claimed','success','stopped'],
  },
  aggregate_proof_shadow_failure: {
    name:'hearthroom_aggregate_proof_shadow_failures_total',
    help:'Background aggregate proof failures by fixed cause.',
    label:'operation',operations:['build'],
    outcomes:['observation_error','setting_read_error','d1_claim_error','d1_release_error','authority_denied','budget','lease_deadline','d1_scan_error','other_scan_error','d1_publish_error',
      'publish_revision_changed','publish_lease_lost','publish_lease_expired','publish_rejected','publish_state_unavailable',
      'provider_timeout','provider_transport','provider_http_5xx','provider_http_4xx','provider_http_429','provider_http_other','provider_invalid_response','provider_missing_key'],
  },
  visibility_provider_failure: {
    name:'hearthroom_visibility_provider_failures_total',help:'Failed current public policy read attempts by bounded cause; no work identities.',
    label:'attempt',operations:['initial','retry','delayed'],outcomes:['timeout','transport','http_5xx','http_4xx','http_429','http_other','invalid_response','missing_key'],
  },
  visibility_provider_retry: {
    name:'hearthroom_visibility_provider_retries_total',help:'Bounded fresh authority retry outcomes; recovered includes a valid denial.',
    label:'operation',operations:['public_batch','public_batch_delayed'],outcomes:['recovered','exhausted'],
  },
  work_access: {
    name:'hearthroom_visibility_operations_total',
    help:'Durable work policy requests and publication finalization outcomes.',
    label:'operation',
    operations:['bind','private','unlisted','restore','prepare','cancel','restrict','publish','reconcile','fence_recovery','publish_retry'],
    outcomes:['success','confirmed','replay','pending','conflict','error'],
  },
  work_reconcile_runs: {
    name:'hearthroom_work_reconcile_runs_total',
    help:'Scheduled work access recovery rounds by terminal outcome.',
    label:'operation', operations:['run'], outcomes:['ok','partial','timeout','error'],
  },
  work_reconcile_rows: {
    name:'hearthroom_work_reconcile_rows_total',
    help:'Scheduled work access attempts by phase and outcome, excluding deferred work.',
    label:'operation', operations:['reconcile','refresh'], outcomes:['success','failed'],
  },
  work_publication_failure: {
    name:'hearthroom_work_publication_failures_total',
    help:'Managed publication failures by stage and bounded cause.',
    label:'stage',
    operations:['approval_batch','lookup','eligibility','hold','notification','fence','provider_receipt','provider_commit','provider_state','local_commit','retry_pick','retry_claim'],
    outcomes:['d1_overloaded','d1_timeout','d1_reset','d1_connection','d1_other','conflict','denied','unavailable','provider_timeout'],
  },
  ga4_session: {
    name: "hearthroom_ga4_session_total",
    help: "First-party analytics session IDs issued, reused, or suppressed by GPC.",
    label: "operation",
    operations: ["session"],
    outcomes: ["issued", "reused", "opted_out"],
  },
  draft_transfer_gate: {
    name: "hearthroom_draft_transfer_gate_total",
    help: "Durable scoped transfer barrier transitions and rejected admission.",
    label: "operation",
    operations: ["transition", "admission"],
    outcomes: ["success", "denied", "error"],
  },
  comment_moderation: {
    name: "hearthroom_comment_moderation_total",
    help: "Comment moderation: flags, advertising holds, releases, removals, manual and automatic mutes, reports, keyword and settings changes.",
    label: "action",
    operations: ["release", "remove", "bulk_remove", "mute", "unmute", "report", "flag", "dismiss", "keyword", "settings", "hide_advertising", "auto_mute"],
    outcomes: ["success", "denied", "error"],
  },
  comment_checkin: {
    name: "hearthroom_comment_checkin_total",
    help: "Card comment check-in decisions and guarded write or eligibility errors.",
    label: "reason",
    operations: ["checkin_template", "checkin_selfreport"],
    outcomes: ["allowed", "rejected", "error"],
  },
  comment_bulk_removed: {
    name: "hearthroom_comment_bulk_removed_total",
    help: "Public comments removed in committed account-wide moderation batches.",
    label: "operation",
    operations: ["bulk_remove"],
    outcomes: ["success"],
  },
  comment_removal_review: {
    name: "hearthroom_comment_removal_review_total",
    help: "Published comments classified by whether recent manual removals sent them to review.",
    label: "reason",
    operations: ["recent_removals", "none"],
    outcomes: ["success"],
  },
  blog_publisher: {
    name: "hearthroom_blog_publisher_admissions_total",
    help: "Private blog publisher credential admission; no member identifiers or secrets.",
    label: "operation", operations: ["admission"], outcomes: ["allow", "denied", "error"],
  },
  blog: {
    name: "hearthroom_blog_operations_total",
    help: "Official blog: saves, publishing, pinning, comment switch, restores, column changes, image uploads and reader likes.",
    label: "operation",
    operations: ["save", "publish", "unpublish", "pin", "comments", "restore", "column", "image", "like", "unlike", "translation"],
    outcomes: ["success", "denied", "error"],
  },
  campaign: {
    name: "hearthroom_campaign_operations_total",
    help: "Share-reward campaign: settings, submissions, review decisions, payouts, reconciliation and evidence screenshots; Christmas pass mirror syncs (pass_sync); 2026 year report opens (year_report_open) and posters made (year_poster).",
    label: "operation",
    operations: ["settings", "submit", "resubmit", "decide", "payout", "reconcile", "evidence_upload", "evidence_view", "purge", "pass_sync", "year_report_open", "year_poster"],
    // insufficient：點數池餘額不足，發放排隊（只有發錢的指標有）；unavailable：Harbor 讀不到，照鏡像回（pass_sync）或年報還沒好；not_open：年報窗外
    outcomes: ["success", "denied", "error", "insufficient", "unavailable", "not_open"],
  },
  card_reward: {
    name: "hearthroom_card_reward_operations_total",
    help: "Card-publish reward campaign: payouts to authors of approved cards and reconciliation with the provider.",
    label: "operation",
    operations: ["payout", "reconcile", "topup_request", "topup"],
    // insufficient：點數池餘額不足，發放排隊
    outcomes: ["success", "denied", "error", "insufficient"],
  },
  card_reward_tier: {
    name: "hearthroom_card_reward_tier_total",
    help: "December card reward allocations by sealed feature combination and recovery of missing sealed evidence.",
    label: "operation",
    operations: ["allocate", "evidence"],
    outcomes: ["both", "worldbook_only", "display_rules_only", "neither", "recovered", "unavailable"],
  },
  card_reward_device_cap: {
    name: "hearthroom_card_reward_device_cap_total",
    help: "Campaign weekly card-registration device-cap checks, shared-computer exemptions and rule-change notices by bounded outcome.",
    label: "operation",
    operations: ["check", "exemption", "notice"],
    outcomes: ["allowed", "blocked_device", "blocked_account", "exempt", "fallback_account", "granted", "revoked", "replay", "delivered", "error"],
  },
  card_heat: {
    name: "hearthroom_card_heat_sync_total",
    help: "Provider batch reads for hourly card heat sync.",
    label: "operation",
    operations: ["batch"],
    outcomes: ["success", "error"],
  },
  card_state: {
    name: "hearthroom_card_state_total",
    help: "Card shared state (polls, co-op counters, leaderboards): player writes, author switches and resets. Reads are counted in Analytics Engine.",
    label: "operation",
    operations: ["vote", "add", "share_mint", "share_respond", "author_toggle", "reset", "draft_clear"],
    // limited：限速或上限；ineligible：沒玩過這張卡；disabled：平台或作者關掉；invalid：沒宣告或值不合規則
    outcomes: ["ok", "limited", "invalid", "denied", "disabled", "ineligible", "error"],
  },
  reward_events: {
    name: "hearthroom_reward_events_total",
    help: "App reward events sent to the provider: queued, sent, rejected, retried (error), expired, or dropped (bots, repeat visitors).",
    label: "type",
    operations: ["share_open", "share_link_created", "new_chart_view", "comment_posted", "comment_removed", "author_reply", "rating_set"],
    outcomes: ["queued", "sent", "rejected", "error", "expired", "dropped"],
  },
  newcomer_comment: {
    name: "hearthroom_newcomer_comment_total",
    help: "Queued card comments classified for the newcomer task.",
    label: "operation",
    operations: ["classify"],
    outcomes: ["eligible", "short", "template", "duplicate", "error"],
  },
  workshop_comment: {
    name: "hearthroom_workshop_comment_total",
    help: "Workshop extension comment writes, reports and moderation decisions.",
    label: "action",
    operations: ["create", "reply", "report", "moderate"],
    outcomes: ["success", "rejected", "error"],
  },
  workshop: {
    name: "hearthroom_workshop_operations_total",
    help: "Workshop direct publication, creator actions, takedown, outbox sync and author-policy backfill on card submission.",
    label: "operation",
    operations: ["publish", "unpublish", "discard", "owner_action", "revoke", "sync", "policy_backfill"],
    outcomes: ["success", "denied", "conflict", "error", "rejected", "deferred", "noop"],
  },
  device_host: {
    name: "hearthroom_device_host_requests_total",
    help: "Requests to the host that plays cards using device permissions, by how they were answered.",
    label: "operation", operations: ["request"], outcomes: ["page", "data", "asset", "handoff", "refused"],
  },
  card_quality_play_sync: {
    name: 'hearthroom_card_quality_play_sync_total',
    help: 'Scheduled card quality snapshot sync attempts.',
    label: 'operation', operations: ['run'], outcomes: ['ok','busy','error'],
  },
  card_quality_play_sync_ms: {
    name: 'hearthroom_card_quality_play_sync_duration_milliseconds_total',
    help: 'Elapsed milliseconds spent syncing card quality snapshots.',
    label: 'operation', operations: ['run'], outcomes: ['ok','error'],
  },
} as const;
export type OpsMetric = keyof typeof METRICS;
export type WorkPublicationStage = (typeof METRICS.work_publication_failure.operations)[number];
export type AggregateProofShadowFailure = (typeof METRICS)['aggregate_proof_shadow_failure']['outcomes'][number];

/** outcome 由各指標自己的 outcomes 推出：insufficient 只在發錢的指標合法。 */
export async function bumpOp<M extends OpsMetric>(db: D1Database, metric: M, operation: string, outcome: (typeof METRICS)[M]["outcomes"][number], by = 1): Promise<void> {
  await recordOpsMetric(db, metric, operation, outcome, by, "Ops metric unavailable");
}

export function failureRoute(route: string) {
  const routes: readonly string[] = METRICS.route_5xx.operations;
  return routes.includes(route) ? route : "other";
}

const DEFAULT_PROXY_METRIC_KEY = 'api_proxy';

const SAMPLE_LIFETIME = 300_000;

export async function refreshRewardBacklog(db:D1Database, now=Date.now()) {
  const {total,overdue}=await cardRewardBacklog(db,now);
  await db.prepare(`INSERT INTO reward_backlog_sample(singleton,sampled_at,total,overdue) VALUES(1,?,?,?)
    ON CONFLICT(singleton) DO UPDATE SET sampled_at=excluded.sampled_at,total=excluded.total,overdue=excluded.overdue
    WHERE excluded.sampled_at>reward_backlog_sample.sampled_at`).bind(now,total,overdue).run();
}

export async function rewardBacklogSample(db:D1Database,now=Date.now()) {
  const sample=await db.prepare('SELECT total,overdue FROM reward_backlog_sample WHERE singleton=1 AND sampled_at>? AND sampled_at<=?')
    .bind(now-SAMPLE_LIFETIME,now).first<{total:number;overdue:number}>();
  return sample ?? cardRewardBacklog(db,now);
}

export async function opsMetrics(db: D1Database, proxyMetricKey = DEFAULT_PROXY_METRIC_KEY, now = Date.now()): Promise<string> {
  await flushMetrics(db, { force: true, scrape: true });
  const rows = await db.prepare("SELECT metric, operation, outcome, value FROM ops_metrics ORDER BY metric, operation, outcome").all<{ metric: string; operation: string; outcome: string; value: number }>();
  const out: string[] = [];
  for (const [key, m] of Object.entries(METRICS)) {
    out.push(`# HELP ${m.name} ${m.help}`, `# TYPE ${m.name} counter`);
    for (const r of rows.results) {
      if (r.metric === key && (m.operations as readonly string[]).includes(r.operation) && (m.outcomes as readonly string[]).includes(r.outcome)) {
        out.push(`${m.name}{${m.label}="${r.operation}",outcome="${r.outcome}"} ${r.value}`);
      }
    }
  }
  const ungrouped=await db.prepare("SELECT COUNT(*) AS n FROM blog_posts WHERE translation_group_id IS NULL").first<{n:number}>();
  out.push("# HELP hearthroom_blog_ungrouped_posts Posts pending translation-group backfill.","# TYPE hearthroom_blog_ungrouped_posts gauge",`hearthroom_blog_ungrouped_posts ${ungrouped?.n??0}`);
  const pending=await db.prepare("SELECT count(*) AS n FROM (SELECT operation_id FROM visibility_operations WHERE state IN ('intent','pending') UNION SELECT coalesce(sync_operation_id,work_id) FROM managed_work_access WHERE sync_state='changing' OR moderation_revision>confirmed_moderation_revision)").first<{n:number}>();
  out.push('# HELP hearthroom_visibility_pending_operations Work projections awaiting confirmed Provider state.',
    '# TYPE hearthroom_visibility_pending_operations gauge',`hearthroom_visibility_pending_operations ${pending?.n??0}`);
  out.push('# HELP hearthroom_api_proxy_requests_total Estimated proxy responses: 1 percent successful responses weighted by 100, all other upstream responses and valid-path errors counted.', '# TYPE hearthroom_api_proxy_requests_total counter');
  for (const r of rows.results) {
    const [route, ws] = r.operation.split(':');
    if (r.metric === proxyMetricKey && (PROXY_ROUTES as readonly string[]).includes(route)
      && /^(true|false)$/.test(ws ?? '') && r.operation === `${route}:${ws}` && /^[1-5]xx$/.test(r.outcome)) {
      out.push(`hearthroom_api_proxy_requests_total{route="${route}",status_class="${r.outcome}",websocket="${ws}"} ${r.value}`);
    }
  }
  out.push('# HELP hearthroom_cosmetic_equip_total Appearance saves that put on a Christmas 2026 cosmetic (sponsor perks excluded); denied means not owned.', '# TYPE hearthroom_cosmetic_equip_total counter');
  for (const r of rows.results) {
    const [slot, motion] = r.operation.split(':');
    if (r.metric === 'cosmetic_equip' && /^(theme|frame|avatar|banner|name|tag):(static|animated)$/.test(r.operation) && /^(success|denied)$/.test(r.outcome)) {
      out.push(`hearthroom_cosmetic_equip_total{slot="${slot}",motion="${motion}",outcome="${r.outcome}"} ${r.value}`);
    }
  }
  const rewards = await rewardBacklogSample(db);
  out.push("# HELP hearthroom_card_reward_due_cards Unpaid eligible or in-flight card grants.", "# TYPE hearthroom_card_reward_due_cards gauge", `hearthroom_card_reward_due_cards ${rewards.total}`,
    "# HELP hearthroom_card_reward_due_overdue_cards Unpaid card grants outstanding for at least one hour.", "# TYPE hearthroom_card_reward_due_overdue_cards gauge", `hearthroom_card_reward_due_overdue_cards ${rewards.overdue}`);
  const roomAlerts = await readRoomAlertFiringState(db);
  out.push("# HELP hearthroom_room_alert_firing Multiplayer room anomaly alert state (1 = firing, 0 = ok), evaluated with low-traffic floors.", "# TYPE hearthroom_room_alert_firing gauge");
  for (const signal of ROOM_ALERT_SIGNALS) {
    out.push(`hearthroom_room_alert_firing{signal="${signal}"} ${roomAlerts.firing[signal]}`);
  }
  const badgeOverdue = await badgeRewardOverdueSummary(db, now);
  out.push("# HELP hearthroom_badge_reward_overdue_claims Pending badge reward claims unresolved for at least one hour, by bounded wait reason.", "# TYPE hearthroom_badge_reward_overdue_claims gauge");
  for (const reason of BADGE_REWARD_OVERDUE_REASONS) {
    out.push(`hearthroom_badge_reward_overdue_claims{reason="${reason}"} ${badgeOverdue[reason].claims}`);
  }
  out.push("# HELP hearthroom_badge_reward_overdue_credits Total credits of pending badge reward claims unresolved for at least one hour, by bounded wait reason.", "# TYPE hearthroom_badge_reward_overdue_credits gauge");
  for (const reason of BADGE_REWARD_OVERDUE_REASONS) {
    out.push(`hearthroom_badge_reward_overdue_credits{reason="${reason}"} ${badgeOverdue[reason].credits}`);
  }
  const badgeRejected = rows.results.reduce((sum, r) => r.metric === "badge_reward_rejected" && r.operation === "payout" && r.outcome === "rejected" ? sum + r.value : sum, 0);
  out.push("# HELP hearthroom_badge_reward_rejected_total Badge reward claims permanently rejected by the payout service.", "# TYPE hearthroom_badge_reward_rejected_total counter", `hearthroom_badge_reward_rejected_total ${badgeRejected}`);
  return out.join("\n") + "\n";
}

/** Persist after headers/upgrade arrive; never wait for a long-lived stream to close. */
export async function bumpApiProxy(db: D1Database, request: Request, status: number, proxyMetricKey = DEFAULT_PROXY_METRIC_KEY): Promise<void> {
  // Local path/host refusals are not upstream attempts. Successful streams and
  // reads use a weighted 1% sample to avoid a D1 write for every API request.
  const proxy = allowedApiProxyRequest(request);
  if (!proxy) return;
  const success = status >= 200 && status < 300;
  if (success && Math.random() >= 0.01) return;
  const weight = success ? 100 : 1;
  const route = proxyRoute(proxy.path);
  const websocket = request.headers.get('Upgrade')?.toLowerCase() === 'websocket';
  const statusClass = `${Math.floor(status / 100)}xx`;
  await recordOpsMetric(db, proxyMetricKey, `${route}:${websocket}`, statusClass, weight, 'API proxy metric unavailable');
}

/** One count per slot actually changed to a catalog cosmetic; labels are the six slots and two motions only. */
export async function bumpCosmeticEquip(db: D1Database, slot: string, motion: string, outcome: 'success' | 'denied'): Promise<void> {
  await recordOpsMetric(db, 'cosmetic_equip', `${slot}:${motion}`, outcome, 1, 'Cosmetic equip metric unavailable');
}
