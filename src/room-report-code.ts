/**
 * Deterministic, unambiguous, player-identity-free short code (`RR-XXXX-XXXX`) for room report groups.
 *
 * Derived solely from the random UUID `room_report_groups.id`:
 * - Uses the first 40 bits (10 hex digits: `xxxxxxxx-xx`) encoded into 8 Crockford-like Base32 chars
 *   using the same unambiguous alphabet as room codes (`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, no 0/O/1/I).
 * - Zero player handles, member IDs, or room codes are mixed into the code.
 * - Decoding `RR-XXXX-XXXX` recovers the exact 10-hex-digit UUID prefix (`xxxxxxxx-xx`), enabling
 *   indexed primary-key range lookup (`g.id >= uuidPrefix AND g.id < upperBound`) with zero schema
 *   migration and zero full-table scan.
 * - Uniqueness is additionally guarded at group creation time (`allocateUniqueGroupId`).
 */

const SHORT_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const SHORT_CODE_INDEX: Record<string, bigint> = Object.fromEntries(
  Array.from(SHORT_CODE_ALPHABET).map((ch, idx) => [ch, BigInt(idx)]),
);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHORT_CODE_INPUT_RE = /^#?RR[-\s]?([A-HJ-NP-Z2-9]{4})[-\s]?([A-HJ-NP-Z2-9]{4})$/;

function encode40Bits(value: bigint): string {
  let v = value & 0xffffffffffn;
  const chars = new Array<string>(8);
  for (let i = 7; i >= 0; i--) {
    chars[i] = SHORT_CODE_ALPHABET[Number(v & 31n)];
    v >>= 5n;
  }
  return `RR-${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

export function isUuid(raw: string): boolean {
  return UUID_RE.test(raw.trim());
}

/** Formats a canonical `RR-XXXX-XXXX` short code deterministically from `room_report_groups.id`. */
export function roomReportShortCode(groupId: string): string {
  const normalized = groupId.trim().toLowerCase();
  if (UUID_RE.test(normalized)) {
    const hex10 = normalized.slice(0, 8) + normalized.slice(9, 11);
    return encode40Bits(BigInt("0x" + hex10));
  }
  // Deterministic fallback for synthetic non-UUID IDs in tests.
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < normalized.length; i++) {
    h ^= BigInt(normalized.charCodeAt(i));
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return encode40Bits(h);
}

export interface ParsedRoomReportShortCode {
  canonical: string;
  uuidPrefix: string;
  upperBound: string;
}

/**
 * Parses a reviewer-entered room report short code (accepting `RR-XXXX-XXXX`, lowercase, dashless,
 * whitespace-separated, or `#RR-...` prefix) into its canonical form and primary-key range bounds.
 */
export function parseRoomReportShortCode(raw: string): ParsedRoomReportShortCode | null {
  const m = raw.trim().toUpperCase().match(SHORT_CODE_INPUT_RE);
  if (!m) return null;
  const body = m[1] + m[2];
  let value = 0n;
  for (let i = 0; i < 8; i++) {
    const digit = SHORT_CODE_INDEX[body[i]];
    if (digit === undefined) return null;
    value = (value << 5n) | digit;
  }
  const hex10 = value.toString(16).padStart(10, "0");
  const uuidPrefix = `${hex10.slice(0, 8)}-${hex10.slice(8, 10)}`;
  return {
    canonical: `RR-${m[1]}-${m[2]}`,
    uuidPrefix,
    upperBound: `${uuidPrefix}\uffff`,
  };
}
