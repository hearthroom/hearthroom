/**
 * Random, unambiguous, player-identity-free short code (`RR-XXXX-XXXX`) for room report groups.
 *
 * Stored in `room_report_groups.short_code` with a DB-level UNIQUE index (migration 0249):
 * - Generated independently using 40 bits of cryptographic randomness (8 chars from the same
 *   unambiguous 32-char alphabet as room codes: `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, no 0/O/1/I).
 * - Never derived from `room_report_groups.id`, player handles, member IDs, or room codes.
 * - Used for display and exact-match lookup/search (`WHERE short_code = ?`); mutations (`claim`,
 *   `close`) always require the canonical full UUID `room_report_groups.id`.
 */

const SHORT_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHORT_CODE_INPUT_RE = /^#?RR[-\s]?([A-HJ-NP-Z2-9]{4})[-\s]?([A-HJ-NP-Z2-9]{4})$/;

/** Generates a cryptographically random `RR-XXXX-XXXX` short code (zero modulo bias: 256 % 32 === 0). */
export function generateRoomReportShortCode(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < 8; i++) {
    out += SHORT_CODE_ALPHABET[bytes[i] & 31];
  }
  return `RR-${out.slice(0, 4)}-${out.slice(4)}`;
}

/**
 * Normalizes a reviewer-entered short code (accepting `RR-XXXX-XXXX`, lowercase, dashless,
 * whitespace-separated, or `#RR-...` prefix) to canonical `RR-XXXX-XXXX`, or `null` if invalid.
 */
export function normalizeRoomReportShortCode(raw: string): string | null {
  const m = raw.trim().toUpperCase().match(SHORT_CODE_INPUT_RE);
  if (!m) return null;
  return `RR-${m[1]}-${m[2]}`;
}

export function isUuid(raw: string): boolean {
  return UUID_RE.test(raw.trim());
}

/** Normalizes a canonical UUID to lowercase while leaving non-UUID strings unchanged. */
export function normalizeGroupUuid(raw: string): string {
  const trimmed = raw.trim();
  return UUID_RE.test(trimmed) ? trimmed.toLowerCase() : raw;
}
