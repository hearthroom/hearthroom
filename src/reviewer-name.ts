export const UNSET_REVIEWER = "審核員（未設定）";

function staffName(raw: string | null, handle: string): string | null {
  const name = raw?.trim();
  if (!name) return null;
  const key = name.normalize("NFKC");
  if (
    !/\p{Script=Han}/u.test(key) ||
    /[\p{C}\p{Zl}\p{Zp}]/u.test(key) ||
    key === handle ||
    /\(\s*\d+\s*\)$/.test(key) ||
    ["系統", "AI", UNSET_REVIEWER.normalize("NFKC")].includes(key)
  )
    return null;
  return name;
}

// Number the entire reviewer roster, including former reviewers, never a single
// page. Membership here is purely presentational and cannot authorize a read.
export async function reviewerNames(db: D1Database, ids?: readonly string[]): Promise<Map<string, string>> {
  const wanted = ids && new Set(ids);
  const result = new Map<string, string>();
  if (wanted?.size === 0) return result;
  const { results } = await db
    .prepare(
      `SELECT r.member_id, m.handle, m.display_name, a.member_id IS NOT NULL AS agent
    FROM reviewers r CROSS JOIN members m ON m.id=r.member_id
    LEFT JOIN review_agents a ON a.member_id=r.member_id ORDER BY r.granted_at,r.member_id`,
    )
    .all<{ member_id: string; handle: string; display_name: string | null; agent: number }>();
  const counts = new Map<string, number>();
  const staff = results.map((row) => {
    const name = row.agent ? null : staffName(row.display_name, row.handle);
    const key = name?.normalize("NFKC") ?? "";
    const ordinal = (counts.get(key) ?? 0) + 1;
    counts.set(key, ordinal);
    return { id: row.member_id, agent: row.agent, name, key, ordinal };
  });
  for (const { id, agent, name, key, ordinal } of staff) {
    if (wanted && !wanted.has(id)) continue;
    result.set(id, agent ? "AI" : !name ? UNSET_REVIEWER : counts.get(key)! > 1 ? `${name}（${ordinal}）` : name);
  }
  for (const id of wanted ?? []) if (!result.has(id)) result.set(id, UNSET_REVIEWER);
  return result;
}

export type ReviewerNames = ReadonlyMap<string, string>;

export function staffLabel(names: ReviewerNames | undefined, id: string | null | undefined, legacy: string | null) {
  if (!names) return legacy;
  return id ? (names.get(id) ?? UNSET_REVIEWER) : null;
}
