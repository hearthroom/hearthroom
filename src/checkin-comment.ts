import { DEFAULT_PROVIDER } from "./providers";

// Second-round cleanup normalization. SQLite lower() only folds ASCII.
// The migration uses the same characters for the index over existing comments.
const IGNORED = new Set(
  ' \n\r\t，。,.！!？?…~～、　：:；;“”"\'（）()【】「」『』《》-—_*#/\\|·+=^<>[]{}％%&@\uFE0F\u200D\u200B',
);
const RESIDUE_TERMS = [
  "打一下卡", "打个卡", "打個卡", "打卡", "签到", "簽到", "报到", "報到", "每日", "每天", "评论", "評論", "留言",
  "奖励", "獎勵", "积分", "積分", "点数", "點數", "字数", "字數", "个字", "個字", "为了", "為了", "还是", "還是",
  "反正", "凑", "湊", "够", "夠", "领", "領", "拿", "的", "了", "十五", "二十", "十", "五", "二", "一",
  "个", "個", "就", "是", "也", "吧", "啊", "呀", "嘛", "哈", "下", "来", "來", "我", "先", "嗯", "哦", "喔", "啦",
];

export function normalizeCheckinComment(content: string): string {
  return [...content].filter(char => !IGNORED.has(char)).join("").replace(/[A-Z]/g, char => char.toLowerCase());
}

// SQLite length(TEXT) counts code points up to the first NUL.
function sqliteTextLength(text: string): number {
  return [...text.split("\0", 1)[0]].length;
}

export function checkinCommentCandidate(content: string) {
  const normalized = normalizeCheckinComment(content);
  const length = sqliteTextLength(normalized);
  if (length < 1 || length > 80) return null;

  const checkin = /打卡|打个卡|打個卡|打一下卡|签到|簽到/.test(normalized);
  const reward = /奖励|獎勵|积分|積分/.test(normalized);
  const padding = /[凑湊够夠]/.test(normalized) && /字数|字數|个字|個字/.test(normalized);
  if (!checkin && !reward && !padding) return null;

  if ((checkin && reward) || (padding && (checkin || reward))) {
    const residue = RESIDUE_TERMS.reduce((text, term) => text.replaceAll(term, ""), normalized);
    if (sqliteTextLength(residue) <= 6) return { reason: "checkin_selfreport" as const, normalized };
  }
  return { reason: "checkin_template" as const, normalized };
}

// A linked account takes precedence. A primary identity linked to a different
// member does not count for its previous member.
const CURRENT_IDENTITY_NUMBER = `
  (COALESCE(
    (SELECT external_id FROM member_connections WHERE owner_member_id = m.id AND provider = '${DEFAULT_PROVIDER}'),
    (SELECT i.external_id FROM member_identities AS i
     WHERE i.member_id = m.id AND i.provider = '${DEFAULT_PROVIDER}'
       AND NOT EXISTS (
         SELECT 1 FROM member_connections AS x WHERE x.provider = i.provider AND x.external_id = i.external_id
       ))
  ) + 0)
`;

export async function checkinCommentInScope(db: D1Database, memberId: string, authorNumId: number): Promise<boolean> {
  const row = await db.prepare(`
    SELECT ${CURRENT_IDENTITY_NUMBER} AS player_number FROM members AS m
    WHERE m.id = ?1 AND m.account_class = 'normal'
  `).bind(memberId).first<{ player_number: number | null }>();
  return row?.player_number != null && row.player_number > 0 && row.player_number !== authorNumId;
}

// Seek past each account, and past duplicate comments on the same card while
// checking for a non-self comment. The guarded INSERT counts and writes together.
export const CHECKIN_TEMPLATE_MATCH = `
  WITH RECURSIVE matching AS NOT MATERIALIZED (
    SELECT c.rowid, c.member_id, c.card_id FROM comments AS c INDEXED BY idx_comments_checkin_template
    WHERE c.card_id > 0 AND c.post_id IS NULL AND c.workshop_id IS NULL
      AND c.root_id IS NULL AND c.parent_id IS NULL
      AND c.status = 'visible' AND c.deleted_at IS NULL AND length(c.checkin_normalized) BETWEEN 1 AND 80
      AND c.checkin_normalized = ?13
  ), accounts(member_id, qualified) AS (
    VALUES ('', 0)
    UNION ALL
    SELECT next.member_id, accounts.qualified + CASE
      WHEN next.member_id <> ?5 AND m.account_class = 'normal' AND ${CURRENT_IDENTITY_NUMBER} > 0
        AND EXISTS (
          WITH RECURSIVE sample_cards(card_id) AS (
            VALUES (0)
            UNION ALL
            SELECT (
              SELECT card_id FROM matching
              WHERE member_id = next.member_id AND card_id > sample_cards.card_id
              ORDER BY card_id LIMIT 1
            )
            FROM sample_cards WHERE card_id IS NOT NULL
          )
          SELECT 1 FROM sample_cards
          CROSS JOIN cards AS card
          WHERE card.id = sample_cards.card_id
            AND card.provider = '${DEFAULT_PROVIDER}' AND card.author_num_id <> ${CURRENT_IDENTITY_NUMBER}
        )
      THEN 1 ELSE 0 END
    FROM accounts
    CROSS JOIN comments AS next
    LEFT JOIN members AS m ON m.id = next.member_id
    WHERE accounts.qualified < 4 AND next.rowid = (
      SELECT rowid FROM matching WHERE member_id > accounts.member_id ORDER BY member_id LIMIT 1
    )
  )
  SELECT 1 FROM accounts WHERE qualified = 4 LIMIT 1
`;
