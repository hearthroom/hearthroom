/** Stage reports one fixed reason whenever it shows the generic saved-draft warning. */
const CHAT_DRAFT_RESTORE_REASONS = new Set([
  "payload_invalid", "stored_draft", "durable_ack_missing", "turn_already_consumed", "workshop_ack_invalid",
  "ticket_unauthorized", "ticket_scope_denied", "ticket_failed", "ticket_timeout",
  "socket_closed_before_open", "socket_closed_before_ready", "socket_ended_before_dispatch",
  "socket_auth_failed", "socket_auth_unauthorized",
  "socket_open_timeout", "socket_ready_timeout", "socket_send_unavailable", "socket_send_failed", "transport_after_dispatch",
]);

export function chatDraftRestoreReason(value: unknown): string {
  return typeof value === "string" && CHAT_DRAFT_RESTORE_REASONS.has(value) ? value : "";
}
