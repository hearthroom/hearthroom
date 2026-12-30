import { listed, NOT_A_COPY } from "./cards";
import { effectiveCover, type CoverFlags } from "./cover-sensitive";
import { cardAuthorMemberSql } from "./members";
import { DEFAULT_PROVIDER } from "./providers";
import { type Env, HttpError, pickLocale } from "./types";
import { filterPublicRows, type PublicVisibilityRow } from "./work-read";

const LIMIT = 3;
type PinRow = PublicVisibilityRow & CoverFlags & { names:string; background_url:string|null };
export type PinSaveStep = "candidates" | "visibility" | "write" | "readback";
type Order = { expectedIds:string[]; cardIds:string[] };

const messages = {
  invalid_pins: ["請選擇最多 3 張不同的卡。","请选择最多 3 张不同的卡。","Choose up to 3 different cards.","異なるカードを3枚まで選んでください。","서로 다른 카드를 최대 3장까지 선택해 주세요."],
  pin_unavailable: ["只能置頂自己已公開的卡。","只能置顶自己已公开的卡。","You can only pin your own public cards.","固定できるのは自分の公開カードだけです。","내가 공개한 카드만 고정할 수 있어요."],
  pins_full: ["置頂已滿，要換掉哪一張？","置顶已满，要换掉哪一张？","Pins are full. Replace which one?","固定がいっぱいです。どれと入れ替えますか？","고정이 가득 찼어요. 어느 카드를 바꿀까요?"],
  pins_changed: ["置頂順序已變更，請再選一次。","置顶顺序已变更，请再选一次。","Your pins changed. Choose again.","固定の順番が変わりました。もう一度選んでください。","고정 순서가 바뀌었어요. 다시 선택해 주세요."],
};
function failure(code:keyof typeof messages, lang:string, extra?:Record<string,unknown>) {
  const locale = lang.toLowerCase();
  const index = locale.startsWith("zh") ? (/hans|cn|sg/.test(locale) ? 1 : 0) :
    locale.startsWith("ja") ? 3 : locale.startsWith("ko") ? 4 : 2;
  return new HttpError(code==="invalid_pins" ? 400 : code==="pin_unavailable" ? 403 : 409,
    code, undefined, {message:messages[code][index], ...extra});
}

export const invalidPinOrder = (lang:string) => failure("invalid_pins",lang);

export function parsePinOrder(value:unknown, lang:string):Order {
  const valid = (ids:unknown):ids is string[] => Array.isArray(ids) && ids.length<=LIMIT &&
    ids.every(id=>typeof id==="string" && /^[1-9]\d{5,15}$/.test(id) && Number.isSafeInteger(Number(id))) &&
    new Set(ids).size===ids.length;
  const order = value as Partial<Order> | null;
  if (!valid(order?.expectedIds) || !valid(order?.cardIds)) throw invalidPinOrder(lang);
  return {expectedIds:order.expectedIds, cardIds:order.cardIds};
}

export function pinAction({cardIds,expectedIds}:Order) {
  if (cardIds.length!==expectedIds.length) return cardIds.length>expectedIds.length ? "pin" : "unpin";
  return cardIds.some(id=>!expectedIds.includes(id)) ? "replace" : "reorder";
}

// Profile ranking uses IDs only. The existing public list still owns every
// audience, rating, policy and presentation check, including on cache hits.
const slots = (db:D1Database, memberId:string) =>
  db.prepare("SELECT card_id FROM author_card_pins WHERE member_id=? ORDER BY position").bind(memberId);

export async function profilePins(db:D1Database, memberId:string) {
  const {results}=await slots(db,memberId).all<{card_id:number}>();
  return results.map(r=>String(r.card_id));
}

// Require both the display attribution and the work owner (if enrolled).
const eligible = `c.provider='${DEFAULT_PROVIDER}' AND ${listed(true)} AND ${NOT_A_COPY("c")}
  AND ${cardAuthorMemberSql("c")}=?1
  AND COALESCE(
    (SELECT owner_member_id FROM member_connections WHERE provider=c.provider AND external_id=CAST(c.author_num_id AS TEXT)),
    (SELECT member_id FROM member_identities WHERE provider=c.provider AND external_id=CAST(c.author_num_id AS TEXT))
  )=?1`;
const fields = `CAST(c.id AS TEXT) id,c.provider,c.source_role_id,c.author_num_id,c.status,c.board_hidden,
  c.public_blocked,c.provider_public_blocked,c.approved_hosted_role_id,c.rating,c.names,c.background_url,
  cn.cover_author_sensitive,cn.cover_review_sensitive`;
const covers = "LEFT JOIN card_numbers cn ON cn.provider=c.provider AND cn.source_role_id=c.source_role_id";

// Read the old slots and all proposed cards in one D1 snapshot, then
// prove the union (at most six rows) in one visibility batch. Explicit
// denials leave the effective order; an inconclusive proof cannot drop a pin.
async function pinState(env:Env,memberId:string,desired:string[] = [],step?:(phase:PinSaveStep)=>void) {
  step?.("candidates");
  const candidates=env.DB.prepare(`WITH wanted(id) AS (
    SELECT card_id FROM author_card_pins WHERE member_id=?1
    UNION SELECT CAST(value AS INTEGER) FROM json_each(?2)
  ) SELECT ${fields} FROM wanted CROSS JOIN cards c ON c.id=wanted.id
    ${covers} WHERE ${eligible}`).bind(memberId,JSON.stringify(desired));
  const [stored,possible]=await env.DB.batch<{card_id:number} | PinRow>([slots(env.DB,memberId),candidates]);
  const raw=(stored.results as {card_id:number}[]).map(r=>String(r.card_id));
  step?.("visibility");
  const proof=possible.results.length ? await filterPublicRows(env,possible.results as PinRow[]) : {rows:[],denied:[]};
  const visible=new Map(proof.rows.map(r=>[String(r.id),r]));
  const current:PinRow[]=[];
  for (const id of raw) {
    const row=visible.get(id);
    if (row) current.push(row);
    else if (!proof.denied.some(r=>String(r.id)===id)) throw new HttpError(503,"visibility_sync_pending");
  }
  return {raw,visible,current};
}

function present(rows:PinRow[],lang:string,adult:boolean) {
  return {limit:LIMIT,pins:rows.map(row=>({
    id:String(row.id),name:pickLocale(JSON.parse(row.names),lang),
    avatarUrl:(!adult && row.rating==="R") || effectiveCover(row,row.background_url) ? null : row.background_url,
  }))};
}

export async function readPins(env:Env,memberId:string,lang:string,adult:boolean) {
  return present((await pinState(env,memberId)).current,lang,adult);
}

export async function savePins(env:Env,memberId:string,lang:string,adult:boolean,order:Order,step?:(phase:PinSaveStep)=>void) {
  const {cardIds,expectedIds}=order;
  const desired=JSON.stringify(cardIds);
  const {raw,visible,current}=await pinState(env,memberId,cardIds,step);
  const effective=JSON.stringify(current.map(r=>String(r.id)));
  const conflict=(state:ReturnType<typeof present>) =>
    failure(state.pins.length===LIMIT && pinAction(order)==="pin" ? "pins_full" : "pins_changed",lang,state);
  if (effective===desired && raw.length===current.length) return present(current,lang,adult);
  if (effective!==JSON.stringify(expectedIds)) throw conflict(present(current,lang,adult));

  // The author can retain/remove a hidden adult pin, but adding one
  // requires adult discovery access. Compare the *stored* order atomically.
  const selected=cardIds.map(id=>{
    const row=visible.get(id);
    if (!row || (!adult && row.rating==="R" && !raw.includes(id))) throw failure("pin_unavailable",lang);
    return row;
  });
  step?.("write");
  // D1 batch is one transaction. Check the entire new set before deleting
  // any slot. A stale writer must not refill an order just cleared elsewhere.
  const admissible=`(SELECT count(*) FROM json_each(?2) j CROSS JOIN cards c ON c.id=j.value WHERE ${eligible}
    AND (?4=1 OR c.rating IS NOT 'R' OR c.id IN (SELECT value FROM json_each(?3))))=json_array_length(?2)`;
  const args=[memberId,desired,JSON.stringify(raw),Number(adult)];
  const insert=`INSERT INTO author_card_pins(member_id,position,card_id)
    SELECT ?1,j.key,j.value FROM json_each(?2) j WHERE`;
  const writes:D1PreparedStatement[]=[];
  if (raw.length===0) {
    writes.push(env.DB.prepare(`${insert} NOT EXISTS (SELECT 1 FROM author_card_pins WHERE member_id=?1)
      AND ${admissible}`).bind(...args));
  } else {
    writes.push(env.DB.prepare(`DELETE FROM author_card_pins WHERE member_id=?1
      AND (SELECT json_group_array(id) FROM (
        SELECT CAST(card_id AS TEXT) id FROM author_card_pins WHERE member_id=?1 ORDER BY position
      ))=?3 AND ${admissible}`).bind(...args));
    // changes() is the immediately preceding DELETE on this batch's connection.
    // Do not insert after a failed comparison, even if no pins remain.
    if (cardIds.length) writes.push(env.DB.prepare(`${insert} changes()=?3`).bind(memberId,desired,raw.length));
  }
  step?.("readback");
  const snapshotQuery=slots(env.DB,memberId);
  // D1 rejects the atomic batch as a whole. Do not split it for diagnostics.
  step?.("write");
  const results=await env.DB.batch<{card_id:number}>([...writes,snapshotQuery]);
  step?.("readback");
  const snapshot=results[results.length-1];
  const saved=JSON.stringify(snapshot.results.map(row=>String(row.card_id)));
  if (saved===desired) return present(selected,lang,adult);
  if (saved===JSON.stringify(raw)) throw failure("pin_unavailable",lang);
  throw conflict(await readPins(env,memberId,lang,adult));
}
