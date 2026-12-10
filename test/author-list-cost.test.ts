import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { type AuthorRow, listAuthors } from "../src/cards";
import { hanziGlob } from "../src/search-text";
import { makeMember, resetDb } from "./helpers";

type Options = Parameters<typeof listAuthors>[1];

// Previous query kept as the equivalence oracle, including per-card names for authors
// without a profile and both possible owners for the account exclusions.
function previousAuthors(db: D1Database, opts: Options) {
  const binds: unknown[] = [];
  const zone = opts.zone ? "AND c.zone IN (?, 'all')" : "";
  if (opts.zone) binds.push(opts.zone);
  const search = opts.q ? "AND COALESCE(am.display_name,c.author_name) GLOB ?" : "";
  if (opts.q) binds.push(hanziGlob(opts.q));
  const order = {
    cards: "card_count DESC, talk_total DESC",
    hot: "trending DESC, talk_total DESC",
    talk: "talk_total DESC, card_count DESC",
  }[opts.sort];
  return db.prepare(`SELECT am.handle AS handle, MAX(am.is_official) AS is_official, c.author_num_id,
    MAX(COALESCE(am.display_name,c.author_name)) AS author_name,
    MAX(CASE WHEN am.display_name IS NOT NULL THEN am.avatar_url ELSE c.author_avatar END) AS author_avatar,
    COUNT(*) AS card_count, SUM(c.talk_num) AS talk_total, SUM(MAX(c.hot_score, 0)) AS trending, MIN(c.registered_at) AS joined_at
    FROM cards c
    LEFT JOIN member_identities ai ON ai.provider=c.provider AND ai.external_id=CAST(c.author_num_id AS TEXT)
    LEFT JOIN member_connections ac ON ac.provider=c.provider AND ac.external_id=CAST(c.author_num_id AS TEXT)
    LEFT JOIN members am ON am.id=COALESCE(ac.owner_member_id,ai.member_id)
    LEFT JOIN card_numbers cn ON cn.provider=c.provider AND cn.source_role_id=c.source_role_id
    LEFT JOIN fandom_entities fe ON fe.qid=c.fandom_qid
    WHERE c.status='approved' AND c.board_hidden=0 AND c.public_blocked=0
    AND NOT EXISTS(SELECT 1 FROM members qm WHERE (qm.account_class='test' OR EXISTS(SELECT 1 FROM legacy_account_fence qf WHERE qf.member_id=qm.id)) AND qm.id IN(
      (SELECT owner_member_id FROM member_connections WHERE provider=c.provider AND external_id=CAST(c.author_num_id AS TEXT)),
      (SELECT member_id FROM member_identities WHERE provider=c.provider AND external_id=CAST(c.author_num_id AS TEXT))))
    AND NOT EXISTS(SELECT 1 FROM managed_work_access policy WHERE policy.provider=c.provider AND policy.source_role_id=c.source_role_id
      AND (policy.access<>'public' OR policy.restriction<>'none' OR policy.sync_state<>'complete' OR policy.moderation_revision<>policy.confirmed_moderation_revision))
    ${opts.allowNsfw ? "" : "AND c.rating IS NOT 'R'"}
    AND NOT EXISTS(SELECT 1 FROM work_copies w WHERE w.provider=c.provider AND w.role_id=c.source_role_id)
    AND c.provider='arkolink' ${zone} ${search}
    GROUP BY COALESCE(am.id,c.provider || ':' || c.author_num_id) ORDER BY ${order} LIMIT ? OFFSET ?`)
    .bind(...binds, opts.limit + 1, opts.offset).all<AuthorRow>();
}

it("preserves author ranking rows and bounds D1 reads on cold list and name search", async () => {
  await resetDb();
  const normal = await makeMember(1);
  const test = await makeMember(2);
  const retired = await makeMember(3);
  await env.DB.batch([
    env.DB.prepare("UPDATE members SET display_name='輕舟 Fixture', avatar_url='profile.png', is_official=1 WHERE id=?").bind(normal),
    env.DB.prepare("UPDATE members SET account_class='test' WHERE id=?").bind(test),
    env.DB.prepare("INSERT INTO legacy_account_fence(public_no,member_id,handle,request_id,created_at) VALUES(279,?,'retired','fixture',1)").bind(retired),
    env.DB.prepare("INSERT INTO member_connections(provider,external_id,owner_member_id,linked_at) VALUES('arkolink','2',?,1),('arkolink','4',?,1),('arkolink','5',?,1)").bind(normal,test,retired),
    env.DB.prepare(`WITH RECURSIVE seq(n) AS(VALUES(7) UNION ALL SELECT n+1 FROM seq WHERE n<101)
      INSERT INTO members(id,handle,created_at) SELECT 'fixture-author-'||n,'fixture-author-'||n,1 FROM seq`),
    env.DB.prepare(`INSERT INTO member_identities(provider,external_id,member_id,linked_at)
      SELECT 'arkolink',substr(id,length('fixture-author-')+1),id,1 FROM members WHERE id LIKE 'fixture-author-%'`),
    env.DB.prepare(`INSERT INTO member_connections(provider,external_id,owner_member_id,linked_at)
      SELECT provider,external_id,member_id,1 FROM member_identities WHERE CAST(external_id AS INTEGER)>=7 AND CAST(external_id AS INTEGER)%2=0`),
    env.DB.prepare(`WITH RECURSIVE seq(n) AS(VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<4000)
      INSERT INTO cards(id,provider,source_role_id,author_num_id,author_name,author_avatar,registered_at,last_synced_at,status,zone,rating,talk_num,talk_num_prev)
      SELECT 100000+n, CASE WHEN n%17=0 THEN 'retired' ELSE 'arkolink' END, 'author-cost-'||n, 1+(n%101),
      CASE WHEN n%101=5 AND n%2=0 THEN '轻舟 fallback' ELSE 'Upstream '||(1+(n%101)) END,
      'avatar-'||(n%3), n,1,CASE WHEN n%11=0 THEN 'pending' ELSE 'approved' END,
      CASE WHEN n%7=0 THEN 'en' WHEN n%5=0 THEN 'all' ELSE 'zh' END,
      CASE WHEN n%9=0 THEN 'R' WHEN n%13=0 THEN NULL ELSE 'G' END,n,2000 FROM seq`),
    env.DB.prepare("UPDATE cards SET public_blocked=1 WHERE id=100202"),
    env.DB.prepare("UPDATE cards SET board_hidden=1 WHERE id=100303"),
    env.DB.prepare("INSERT INTO works(id,member_id,source_provider,source_role_id,created_at) VALUES('author-cost-work',?,'arkolink','author-cost-404',1)").bind(normal),
    env.DB.prepare("INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction) VALUES('author-cost-work','arkolink','author-cost-404','private',1,'none')"),
    env.DB.prepare("INSERT INTO work_copies(work_id,provider,external_id,role_id,updated_at) VALUES('author-cost-work','arkolink',1,'author-cost-505',1)"),
  ]);

  const cases: Options[] = [
    { zone: "zh", q: "輕舟", sort: "talk", limit: 1, offset: 0, allowNsfw: true },
    { zone: "zh", q: "輕舟", sort: "talk", limit: 1, offset: 1 },
    { zone: "zh", q: "zzzzz", sort: "talk", limit: 24, offset: 0 },
    { zone: "en", sort: "cards", limit: 24, offset: 1 },
    { sort: "hot", limit: 100, offset: 0, allowNsfw: true },
  ];
  const observed: { previous: number; candidate: number }[] = [];
  let searchPlan: string[] = [];
  for (const [i, opts] of cases.entries()) {
    let sql = "";
    let binds: unknown[] = [];
    let reads = 0;
    const db = {
      prepare(query: string) {
        sql = query;
        return { bind(...values: unknown[]) {
          binds = values;
          return { async all() {
            const result = await env.DB.prepare(query).bind(...values).all();
            reads = result.meta.rows_read;
            return result;
          } };
        } };
      },
    } as unknown as D1Database;
    const actual = await listAuthors(db, opts);
    if (i === 0) {
      const plan = await env.DB.prepare("EXPLAIN QUERY PLAN " + sql).bind(...binds).all<{ detail: string }>();
      searchPlan = plan.results.map(row => row.detail);
    }
    const previous = await previousAuthors(env.DB, opts);
    expect(actual).toEqual({
      rows: previous.results.slice(0, opts.limit),
      hasNext: previous.results.length > opts.limit,
    });
    observed.push({ previous: previous.meta.rows_read, candidate: reads });
  }
  console.log("D1 author-list rows_read", JSON.stringify(observed), "\n" + searchPlan.join("\n"));
  expect(searchPlan).toContain("SCAN members USING COVERING INDEX idx_members_test_ids");
  expect(searchPlan.filter(step => step.includes("CORRELATED SCALAR SUBQUERY"))).toHaveLength(4);
  expect(observed[0].candidate).toBeLessThan(13_173);
  expect(observed[0].candidate).toBeLessThan(observed[0].previous * 0.85);
  expect(observed[2].candidate).toBeLessThan(observed[2].previous * 0.85);
  for (const { previous, candidate } of observed) expect(candidate).toBeLessThanOrEqual(previous);
});
