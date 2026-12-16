// 目的：證明 indexedListed() 與原本的 listed() 對每一張卡給出同一個答案。
// 規則：
//  1. 舊基準是下面凍結的字面值（從 5adeaed3 的 listed() 逐字抄下，連「不是複本」「供應商」「分級」都寫死），
//     不匯入任何現行條件片段。現行片段兩邊共用時，共同的錯誤會被抵銷而看不出來。
//  2. 每一條限制至少有一張「只被這一條擋下」的卡；先確認放寬那一條時對帳會紅，才相信差異為零。
//  3. 資料直接寫成最終狀態，不用 UPDATE。隱藏與封鎖兩個旗標在卡片寫入時由 moderation_state 投影，
//     所以先寫 moderation_state 再寫卡片。
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_PROVIDER } from "../src/providers";
import { NOT_A_COPY, catalogTagCounts, indexedListed, listCardIds, listed, rankedFandoms, ratingCounts, topTags } from "../src/cards";
import { EXCLUDED_AUTHOR_CTES } from "../src/test-accounts";
import { recordD1, resetDb } from "./helpers";

const P = "arkolink";
type Why = string | null;
// id, provider, source_role_id, author_num_id, zone, rating, status, board_hidden, public_blocked, provider_public_blocked, heat, tags, fandom, 只被哪一條擋（null＝可公開；multi＝不只一條）
const CARDS: [number, string, string, number, string, string | null, string, number, number, number, number, string, string, Why][] = [
  [100101, "arkolink", "r1", 1001, "zh", null, "approved", 0, 0, 0, 50, "[]", "alpha", null],
  [100102, "arkolink", "r2", 1001, "zh", "G", "approved", 0, 0, 0, 50, "[]", "alpha", null],
  [100103, "arkolink", "r3", 1008, "all", "PG15", "approved", 0, 0, 0, 40, "[]", "", null],
  [100104, "arkolink", "r4", 1001, "en", null, "approved", 0, 0, 0, 30, "[]", "", null],
  [100105, "arkolink", "r5", 1009, "zh", null, "approved", 0, 0, 0, 20, "[]", "", null],
  [100106, "arkolink", "r6", 1010, "zh", null, "approved", 0, 0, 0, 20, "[]", "", null],
  [100107, "arkolink", "r7", 1001, "zh", null, "approved", 0, 0, 0, 10, "[\"a\",\"b\"]", "", null],
  [100108, "arkolink", "r8", 1001, "zh", null, "approved", 0, 0, 0, 10, "[\"a\"]", "", null],
  [100109, "arkolink", "r9", 1001, "zh", null, "approved", 0, 0, 0, 0, "[]", "", null],
  [100110, "arkolink", "r10", 1001, "zh", "R", "approved", 0, 0, 0, 60, "[\"a\"]", "beta", "adult"],
  [100111, "arkolink", "r11", 1008, "all", "R", "approved", 0, 0, 0, 0, "[]", "", "adult"],
  [100120, "arkolink", "r20", 1001, "zh", null, "pending", 0, 0, 0, 0, "[]", "", "status"],
  [100121, "arkolink", "r21", 1001, "zh", null, "approved", 1, 0, 0, 0, "[\"a\"]", "alpha", "board_hidden"],
  [100122, "arkolink", "r22", 1001, "zh", null, "approved", 0, 1, 0, 0, "[]", "", "public_blocked"],
  [100123, "arkolink", "r23", 1001, "zh", null, "approved", 0, 0, 1, 0, "[]", "", "provider_public_blocked"],
  [100130, "arkolink", "r30", 1001, "zh", null, "approved", 0, 0, 0, 0, "[]", "", "policy_access"],
  [100131, "arkolink", "r31", 1001, "zh", null, "approved", 0, 0, 0, 0, "[]", "", "policy_restriction"],
  [100132, "arkolink", "r32", 1001, "zh", null, "approved", 0, 0, 0, 0, "[]", "", "policy_sync"],
  [100133, "arkolink", "r33", 1001, "zh", null, "approved", 0, 0, 0, 0, "[]", "", "policy_revision"],
  [100140, "arkolink", "r40", 1002, "zh", null, "approved", 0, 0, 0, 0, "[]", "", "author_test_identity"],
  [100141, "arkolink", "r41", 1003, "zh", null, "approved", 0, 0, 0, 0, "[]", "", "author_test_connection"],
  [100142, "arkolink", "r42", 1004, "zh", null, "approved", 0, 0, 0, 0, "[]", "", "author_fence_identity"],
  [100143, "arkolink", "r43", 1005, "zh", null, "approved", 0, 0, 0, 0, "[]", "", "author_fence_connection"],
  [100144, "arkolink", "r44", 1006, "zh", null, "approved", 0, 0, 0, 0, "[]", "", "author_connection_wins"],
  [100145, "arkolink", "r45", 1007, "zh", null, "approved", 0, 0, 0, 0, "[]", "", "author_identity_wins"],
  [100150, "arkolink", "r50", 1001, "zh", null, "approved", 0, 0, 0, 0, "[]", "", "copy"],
  [100151, "retired", "r51", 1001, "zh", null, "approved", 0, 0, 0, 0, "[]", "", "provider"],
  [100160, "arkolink", "r60", 1002, "zh", "R", "pending", 0, 0, 0, 0, "[]", "", "multi"],
  [100161, "arkolink", "r61", 1003, "zh", null, "approved", 0, 0, 1, 0, "[]", "", "multi"],
  [100162, "arkolink", "r62", 1001, "zh", "R", "approved", 0, 0, 0, 0, "[]", "", "multi"],
  [100163, "arkolink", "r63", 1004, "zh", "R", "approved", 0, 0, 1, 0, "[]", "", "multi"],
  [100164, "arkolink", "r64", 1001, "zh", "R", "approved", 1, 1, 0, 0, "[]", "", "multi"],
];
const MEMBERS: [string, string][] = [
  ["m-norm", "normal"],
  ["m-norm2", "normal"],
  ["m-norm3", "normal"],
  ["m-test-i", "test"],
  ["m-test-c", "test"],
  ["m-test-ic", "test"],
  ["m-test-x", "test"],
  ["m-test-z", "test"],
  ["m-test-o", "test"],
  ["m-fence", "normal"],
];
const FENCE_MEMBER = "m-fence"; // 圍欄表只容許一列
const IDENTITIES: [string, string, string][] = [
  ["arkolink", "1001", "m-norm"],
  ["arkolink", "1002", "m-test-i"],
  ["arkolink", "1004", "m-fence"],
  ["arkolink", "1006", "m-norm2"],
  ["arkolink", "1007", "m-test-ic"],
  ["retired", "1009", "m-test-x"],
  ["arkolink", "01010", "m-test-z"],
];
const CONNECTIONS: [string, string, string][] = [
  ["arkolink", "1003", "m-test-c"],
  ["arkolink", "1005", "m-fence"],
  ["arkolink", "1006", "m-test-o"],
  ["arkolink", "1007", "m-norm3"],
];
const POLICIES: [string, string, string, string, number, number][] = [
  ["r9", "public", "none", "complete", 3, 3],
  ["r30", "unlisted", "none", "complete", 0, 0],
  ["r31", "public", "delisted", "complete", 0, 0],
  ["r32", "public", "none", "changing", 0, 0],
  ["r33", "public", "none", "complete", 2, 1],
];
const COPIES: string[] = ["r50", "r62"];

async function seed() {
  const db = env.DB, managed = [...new Set([...POLICIES.map((p) => p[0]), ...COPIES])];
  await db.batch([
    ...MEMBERS.map(([id, cls]) => db.prepare("INSERT INTO members(id,handle,created_at,account_class) VALUES(?,?,1,?)").bind(id, `h-${id}`, cls)),
    db.prepare("INSERT INTO legacy_account_fence(public_no,request_id,created_at,member_id) VALUES(279,'fixture',1,?)").bind(FENCE_MEMBER),
    ...IDENTITIES.map((r) => db.prepare("INSERT INTO member_identities(provider,external_id,member_id,linked_at) VALUES(?,?,?,1)").bind(...r)),
    ...CONNECTIONS.map((r) => db.prepare("INSERT INTO member_connections(provider,external_id,owner_member_id,linked_at) VALUES(?,?,?,1)").bind(...r)),
    ...CARDS.filter((c) => c[7] || c[8]).map((c) => db.prepare("INSERT INTO moderation_state(provider,source_role_id,board_hidden,public_blocked) VALUES(?,?,?,?)").bind(c[1], c[2], c[7], c[8])),
    ...CARDS.map((c) => db.prepare(`INSERT INTO cards(id,provider,source_role_id,author_num_id,zone,rating,status,board_hidden,public_blocked,provider_public_blocked,heat,tags,fandom,fandom_key,registered_at,last_synced_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)`).bind(...c.slice(0, 13), c[12], c[0])),
    ...managed.map((role) => db.prepare("INSERT INTO works(id,member_id,source_provider,source_role_id,created_at) VALUES(?,?,?,?,1)").bind(`w-${role}`, "m-norm", P, role)),
    ...POLICIES.map(([role, access, restriction, sync, rev, confirmed]) => db.prepare(`INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction,sync_state,moderation_revision,confirmed_moderation_revision)
      VALUES(?,?,?,?,1,?,?,?,?)`).bind(`w-${role}`, P, role, access, restriction, sync, rev, confirmed)),
    ...COPIES.map((role, i) => db.prepare("INSERT INTO work_copies(work_id,provider,external_id,role_id,updated_at) VALUES(?,?,?,?,1)").bind(`w-${role}`, P, 9000 + i, role)),
  ]);
  // 寫入後讀回旗標：若日後又有觸發器改寫這些欄位，這裡先紅，不會讓後面的對帳空轉。
  const flags = await db.prepare("SELECT id,status,board_hidden,public_blocked,provider_public_blocked FROM cards ORDER BY id").all<Record<string, unknown>>();
  expect(flags.results.map((r) => [r.id, r.status, r.board_hidden, r.public_blocked, r.provider_public_blocked]))
    .toEqual([...CARDS].sort((a, b) => a[0] - b[0]).map((c) => [c[0], c[6], c[7], c[8], c[9]]));
}

// ── 凍結的舊基準（字面值；不要改成匯入現行片段） ──
const FROZEN_CORE = `c.status='approved' AND c.board_hidden=0 AND c.public_blocked=0 AND c.provider_public_blocked=0
 AND NOT EXISTS(SELECT 1 FROM members qm WHERE (qm.account_class='test' OR EXISTS(SELECT 1 FROM legacy_account_fence qf WHERE qf.member_id=qm.id)) AND qm.id IN(
  (SELECT owner_member_id FROM member_connections WHERE provider=c.provider AND external_id=CAST(c.author_num_id AS TEXT)),
  (SELECT member_id FROM member_identities WHERE provider=c.provider AND external_id=CAST(c.author_num_id AS TEXT))))
 AND NOT EXISTS(SELECT 1 FROM managed_work_access policy WHERE policy.provider=c.provider AND policy.source_role_id=c.source_role_id
 AND (policy.access<>'public' OR policy.restriction<>'none' OR policy.sync_state<>'complete' OR policy.moderation_revision<>policy.confirmed_moderation_revision))`;
const FROZEN_TAIL = ` AND NOT EXISTS (SELECT 1 FROM work_copies w WHERE w.provider = c.provider AND w.role_id = c.source_role_id) AND c.provider = 'arkolink'`;
const NOT_ADULT_LITERAL = "\n AND c.rating IS NOT 'R'";
const frozen = (adult: boolean, core = FROZEN_CORE, tail = FROZEN_TAIL) => `SELECT c.id FROM cards c WHERE ${core}${adult ? "" : NOT_ADULT_LITERAL}${tail}`;
function swap(from: string, to: string, source = FROZEN_CORE) {
  if (source.split(from).length !== 2) throw new Error(`負控片段要恰好出現一次：${from}`);
  return source.replace(from, to);
}
const AUTHOR_BOTH = "(qm.account_class='test' OR EXISTS(SELECT 1 FROM legacy_account_fence qf WHERE qf.member_id=qm.id))";
// 一次拿掉一條限制；值是「放寬後應該恰好多出來的卡」的分類
const LOOSER: Record<string, { core: string; exposes: string[] }> = {
  status: { core: swap("c.status='approved' AND ", ""), exposes: ["status"] },
  board_hidden: { core: swap(" AND c.board_hidden=0", ""), exposes: ["board_hidden"] },
  public_blocked: { core: swap(" AND c.public_blocked=0", ""), exposes: ["public_blocked"] },
  provider_public_blocked: { core: swap(" AND c.provider_public_blocked=0", ""), exposes: ["provider_public_blocked"] },
  policy_access: { core: swap("policy.access<>'public' OR ", ""), exposes: ["policy_access"] },
  policy_restriction: { core: swap("policy.restriction<>'none' OR ", ""), exposes: ["policy_restriction"] },
  policy_sync: { core: swap("policy.sync_state<>'complete' OR ", ""), exposes: ["policy_sync"] },
  policy_revision: { core: swap(" OR policy.moderation_revision<>policy.confirmed_moderation_revision", ""), exposes: ["policy_revision"] },
  author_test: { core: swap(AUTHOR_BOTH, "EXISTS(SELECT 1 FROM legacy_account_fence qf WHERE qf.member_id=qm.id)"), exposes: ["author_test_identity", "author_test_connection", "author_connection_wins", "author_identity_wins"] },
  author_fence: { core: swap(AUTHOR_BOTH, "qm.account_class='test'"), exposes: ["author_fence_identity", "author_fence_connection"] },
  author_connection_path: { core: swap("\n  (SELECT owner_member_id FROM member_connections WHERE provider=c.provider AND external_id=CAST(c.author_num_id AS TEXT)),", ""), exposes: ["author_test_connection", "author_fence_connection", "author_connection_wins"] },
  author_identity_path: { core: swap(",\n  (SELECT member_id FROM member_identities WHERE provider=c.provider AND external_id=CAST(c.author_num_id AS TEXT))", ""), exposes: ["author_test_identity", "author_fence_identity", "author_identity_wins"] },
};

const ids = async (sql: string) => new Set((await env.DB.prepare(sql).all<{ id: number }>()).results.map((r) => r.id));
const why = (...kinds: Why[]) => new Set(CARDS.filter((c) => kinds.includes(c[13])).map((c) => c[0]));
const minus = (a: Set<number>, b: Set<number>) => [...a].filter((x) => !b.has(x)).sort((x, y) => x - y);
const sorted = (s: Set<number>) => [...s].sort((x, y) => x - y);
const tail = ` AND ${NOT_A_COPY("c")} AND c.provider = '${DEFAULT_PROVIDER}'`;
const current = (adult: boolean) => `SELECT c.id FROM cards c WHERE ${listed(adult)}${tail}`;
const indexed = (adult: boolean) => `WITH ${EXCLUDED_AUTHOR_CTES} SELECT c.id FROM cards c WHERE ${indexedListed(adult)}${tail}`;

describe("4.1 visibility reconciliation", () => {
  beforeEach(async () => { await resetDb(); await seed(); });

  for (const adult of [false, true]) {
    const label = adult ? "adult viewer" : "general viewer";

    it(`${label}: frozen baseline returns exactly the cards the fixture marks public`, async () => {
      const expected = adult ? why(null, "adult") : why(null);
      const base = await ids(frozen(adult));
      expect(base.size).toBeGreaterThan(0);
      expect(CARDS.length - base.size).toBeGreaterThan(0);
      expect(sorted(base)).toEqual(sorted(expected));
      // 抄寫檢查：凍結基準與現行 listed() 一致（listed() 這次原樣保留）
      expect(sorted(await ids(current(adult)))).toEqual(sorted(base));
    });

    it(`${label}: every restriction is proven to turn the reconciliation red when dropped`, async () => {
      const base = await ids(frozen(adult));
      for (const [name, { core, exposes }] of Object.entries(LOOSER)) {
        const loose = await ids(frozen(adult, core));
        expect(minus(loose, base), `放寬 ${name} 應該恰好多出這幾張`).toEqual(sorted(why(...exposes)));
        expect(minus(base, loose), `放寬 ${name} 不該少卡`).toEqual([]);
      }
      const noCopy = await ids(frozen(adult, FROZEN_CORE, FROZEN_TAIL.replace(" AND NOT EXISTS (SELECT 1 FROM work_copies w WHERE w.provider = c.provider AND w.role_id = c.source_role_id)", "")));
      expect(minus(noCopy, base)).toEqual(adult ? [100150, 100162] : [100150]);
      const anyProvider = await ids(frozen(adult, FROZEN_CORE, FROZEN_TAIL.replace(" AND c.provider = 'arkolink'", "")));
      expect(minus(anyProvider, base)).toEqual([100151]);
      // 反方向：比基準多擋的兩種常見寫錯，基準必須能指出少掉的卡
      const flags = "c.status='approved' AND c.board_hidden=0 AND c.public_blocked=0 AND c.provider_public_blocked=0";
      const policy = FROZEN_CORE.slice(FROZEN_CORE.indexOf(" AND NOT EXISTS(SELECT 1 FROM managed_work_access"));
      const strict = (author: string) => `WITH ${EXCLUDED_AUTHOR_CTES} SELECT c.id FROM cards c WHERE ${flags} AND ${author}${policy}${adult ? "" : NOT_ADULT_LITERAL}${FROZEN_TAIL}`;
      const ignoresProvider = await ids(strict("NOT EXISTS(SELECT 1 FROM excluded_authors x WHERE x.external_id=CAST(c.author_num_id AS TEXT))"));
      expect(minus(base, ignoresProvider)).toEqual([100105]);
      const numericCompare = await ids(strict("NOT EXISTS(SELECT 1 FROM excluded_authors x WHERE x.provider=c.provider AND CAST(x.external_id AS INTEGER)=c.author_num_id)"));
      expect(minus(base, numericCompare)).toEqual([100106]);
    });

    it(`${label}: indexedListed matches the frozen baseline in both directions`, async () => {
      const base = await ids(frozen(adult)), next = await ids(indexed(adult));
      expect(minus(next, base), "新條件多放出來的卡").toEqual([]);
      expect(minus(base, next), "新條件多擋掉的卡").toEqual([]);
    });
  }

  it("ignores a fence whose member is missing", async () => {
    const before = await ids(frozen(false));
    await env.DB.prepare("UPDATE legacy_account_fence SET member_id='missing-member'").run();
    const after = await ids(frozen(false));
    expect(minus(after, before)).toEqual(sorted(why("author_fence_identity", "author_fence_connection")));
    expect(sorted(await ids(indexed(false)))).toEqual(sorted(after));
  });

  it("uses the same eligibility predicates as the deployed partial indexes", async () => {
    const { db, queries } = recordD1(env.DB);
    await listCardIds(db, { sort: "hot", zone: "zh", limit: 2, offset: 0, skipCount: true, indexedCatalog: true });
    const sql = queries[0].replace(/(?:c|policy)\./g, "").replace(/\s+/g, " ");
    for (const name of ["idx_cards_listed_heat", "idx_managed_unlisted"]) {
      const definition = await env.DB.prepare("SELECT sql FROM sqlite_schema WHERE type='index' AND name=?")
        .bind(name).first<string>("sql");
      const predicate = definition?.split(/\bWHERE\b/i)[1]?.trim().replace(/\s+/g, " ");
      expect(predicate).toBeTruthy();
      for (const clause of predicate!.split(" AND ")) expect(sql).toContain(clause);
    }
  });

  it("the general view never contains an adult card and the two views differ only by rating", async () => {
    const general = await ids(indexed(false)), adult = await ids(indexed(true));
    expect(minus(general, adult)).toEqual([]);
    expect(minus(adult, general)).toEqual(sorted(why("adult")));
  });

  it("catalog entry points return the same ids, order and counts with indexedCatalog on and off", async () => {
    const db = env.DB;
    for (const allowNsfw of [false, true]) for (const zone of ["zh", "en", undefined] as const) {
      for (const sort of ["hot", "new"] as const) for (const [limit, offset] of [[3, 0], [3, 3], [3, 6], [50, 0]] as const) {
        for (const extra of [{}, { tags: ["a"] }, { maxRating: "PG15" as const }]) {
          const opts = { sort, limit, offset, allowNsfw, zone, ...extra };
          const before = await listCardIds(db, opts), after = await listCardIds(db, { ...opts, indexedCatalog: true });
          expect(after.rows.map((r) => r.id), JSON.stringify(opts)).toEqual(before.rows.map((r) => r.id));
          expect([after.total, after.hasNext]).toEqual([before.total, before.hasNext]);
        }
      }
      const scope = { allowNsfw, zone };
      expect(await ratingCounts(db, { ...scope, indexedCatalog: true })).toEqual(await ratingCounts(db, scope));
      expect(await catalogTagCounts(db, { ...scope, indexedCatalog: true })).toEqual(await catalogTagCounts(db, scope));
      if (!allowNsfw) {
        expect(await topTags(db, zone, 50, undefined, 0, undefined, true)).toEqual(await topTags(db, zone, 50));
        expect(await rankedFandoms(db, zone, undefined, undefined, true)).toEqual(await rankedFandoms(db, zone));
      }
    }
  });
});
