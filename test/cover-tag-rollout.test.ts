import { env } from 'cloudflare:test';
import { beforeEach, expect, it } from 'vitest';
import { ensureCardNumber, upsertCard } from '../src/cards';
import { resolveMember } from '../src/members';
import { resetDb, role } from './helpers';

beforeEach(resetDb);

it('clears the counted catalog flags and delivers one notice per author atomically and once', async () => {
  const db = env.DB;
  const now = Date.now();
  const owner = await resolveMember(db,'arkolink',10001,now);
  const other = await resolveMember(db,'arkolink',20001,now);
  const create = async (roleId: string, authorNumId: number, tags: string[]) =>
    Number((await upsertCard(db,role({roleId,authorNumId,tags}),now)).id);
  const single = await create('one',10001,['R16']);
  const first = await create('many-1',20001,['Roleplay']);
  const second = await create('many-2',20001,[]);
  const valid = await create('valid',10001,['하드코어']);
  const noProjection = await ensureCardNumber(db,'arkolink','missing');
  await db.prepare('UPDATE card_numbers SET cover_author_sensitive=1').run();
  await db.prepare('UPDATE card_numbers SET cover_review_sensitive=1 WHERE num=?').bind(first).run();

  const run = (cards: number, authors: number) => db.prepare('INSERT OR IGNORE INTO cover_tag_rule_rollout(id,expected_cards,expected_authors,applied_at) VALUES (1,?,?,?)')
    .bind(cards,authors,now).run();
  const notices = () => db.prepare("SELECT member_id,path,extra,card_id FROM community_notifications WHERE kind='cover_tag_rule'").all<{member_id:string;path:string;extra:string;card_id:number|null}>();
  await expect(run(4,2)).rejects.toThrow('cover_tag_rule_count_changed');
  expect((await notices()).results).toEqual([]);
  await run(3,2);
  await run(3,2);

  const rows = await db.prepare('SELECT num,cover_author_sensitive,cover_review_sensitive FROM card_numbers ORDER BY num').all();
  expect(rows.results).toEqual([
    {num:single,cover_author_sensitive:0,cover_review_sensitive:0},
    {num:first,cover_author_sensitive:0,cover_review_sensitive:1},
    {num:second,cover_author_sensitive:0,cover_review_sensitive:0},
    {num:valid,cover_author_sensitive:1,cover_review_sensitive:0},
    {num:noProjection,cover_author_sensitive:1,cover_review_sensitive:0},
  ]);
  const byMember = new Map((await notices()).results.map(n => [n.member_id,n]));
  expect(byMember.size).toBe(2);
  expect(byMember.get(owner)?.path).toBe(`/cards/${single}/edit`);
  expect(byMember.get(owner)?.card_id).toBe(single);
  expect(JSON.parse(byMember.get(owner)!.extra)).toEqual({count:1});
  expect(byMember.get(other)?.path).toBe('/mine');
  expect(JSON.parse(byMember.get(other)!.extra)).toEqual({count:2});
});
