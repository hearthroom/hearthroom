import {initializeCountryRegion,countryRegionDefaults} from './country-region';
import { ADULT_CONSENT_VERSION } from "../shared/adult-consent";
import { DEFAULT_PROVIDER, parseProvider, type ProviderId, requireConfigured } from "./providers";
import { LOCKABLE_TAGS, tagNamesFor } from "../shared/tag-catalog";
import { readTipLinks } from "../shared/tip-links";
import { type Env, HttpError } from "./types";
import type { FollowersVisibility, FollowingVisibility } from "./follow-visibility";
import { upstream, type ProviderIdentity } from "./upstream";
import { excludeQABrowser, isQABrowser } from "./qa-browser-context";
import { siteSessionIdentity, siteSessionReader } from "./account-auth";

/**
 * 成員與身分。
 *
 * 本站沒有原生登入：成員是第一次以某家供應商登入時自動建立的，之後每個需要身分的請求
 * 仍然把 token 轉發給供應商驗（跟登記一樣，用完即棄），拿回公開 ID 再查身分表換成成員。
 * 成員 id 是本站產生的不透明字串——審核人、領取、蓋章都掛在它上面，供應商換了或多綁
 * 一家，這些紀錄不用動。
 *
 * 這裡存的關於一個人的東西只有：供應商代號、供應商上的公開 ID、可選的顯示名稱。
 * 沒有 token、沒有信箱、沒有內部識別碼。
 */
export interface Member {
 accountClass?:'normal'|'test';
 testGeneration?:number;
  id: string;
  provider: ProviderId;
  /** 供應商上的公開帳號編號（accountNumId） */
  externalId: number;
}

/** 公開 ID 的字元集與長度：8 個小寫字母（見 migrations/0005）。 */
const HANDLE_ALPHABET = "abcdefghijklmnopqrstuvwxyz";
export const HANDLE_RE = /^[a-z]{8}$/;

export function newHandle(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let out = "";
  for (const b of bytes) out += HANDLE_ALPHABET[b % 26];
  return out;
}

/**
 * 某家供應商上的公開 ID → 本站成員 id；第一次見到就建成員（連同公開 handle）。
 * 兩個請求同時第一次登入：身分表的主鍵擋住第二個，重讀就拿到第一個建的。
 * handle 撞到唯一索引（機率極低）也會落到同一個 catch，所以重讀不到才換一個 handle 再試。
 */
type ResolvedMember = { country_region?:string|null; id: string; handle: string; display_name: string | null;account_class:string;test_generation:number;test_state?:string };

async function resolveMemberRecord(db: D1Database, provider: ProviderId, externalId: number, now: number, classification?:ProviderIdentity): Promise<ResolvedMember> {
  if(provider===DEFAULT_PROVIDER&&externalId===279&&await db.prepare('SELECT 1 FROM legacy_account_fence WHERE public_no=279').first())throw new HttpError(403,'account_retired');
  const accountClass=classification?.accountClass??'normal',generation=accountClass==='test'?classification!.testGeneration!:0;
  const checked=(row:ResolvedMember)=>{
    if(row.account_class!==accountClass||row.test_generation!==generation||(accountClass==='test'&&row.test_state!==undefined&&row.test_state!=='active'))throw new HttpError(403,'identity_classification_conflict');
    return row;
  };
  const ext = String(externalId);
  // Connections override the original identity, including during a concurrent first login.
  const lookup = () => db.prepare(`
    SELECT id, handle, display_name,account_class,test_generation,test_state,country_region FROM members WHERE id = COALESCE(
      (SELECT owner_member_id FROM member_connections WHERE provider=? AND external_id=?),
      (SELECT member_id FROM member_identities WHERE provider=? AND external_id=?)
    )`).bind(provider, ext, provider, ext).first<ResolvedMember>();
  const found = await lookup();
  if (found) return checked(found);
  for (let attempt = 0; attempt < 3; attempt++) {
    const id = crypto.randomUUID();
    const handle = newHandle();
    try {
      await db.batch([
        db.prepare("INSERT INTO members (id, handle, created_at,account_class,test_generation) VALUES (?, ?, ?,?,?)").bind(id, handle, now,accountClass,generation),
        db.prepare("INSERT INTO member_identities (provider, external_id, member_id, linked_at) VALUES (?, ?, ?, ?)").bind(provider, ext, id, now),
      ]);
      return { id, handle, display_name: null,account_class:accountClass,test_generation:generation };
    } catch {
      const again = await lookup();
      if (again) return checked(again);
    }
  }
  throw new HttpError(502, "could not create member");
}

export async function resolveMember(db: D1Database, provider: ProviderId, externalId: number, now: number, classification?:ProviderIdentity): Promise<string> {
  return (await resolveMemberRecord(db, provider, externalId, now,classification)).id;
}

/**
 * 這些供應商身分裡還沒有成員列的，回一組「建成員＋綁身分」的寫入語句，讓呼叫端併進自己的批次。
 * 一次查詢、零個或多個寫入；同步用（迴圈裡逐張 resolveMember 會把 D1 呼叫算進子請求額度）。
 * INSERT OR IGNORE：同一輪裡有人剛好登入建了同一個身分，主鍵擋住，不會壞批次。
 */
export async function missingMemberStatements(
  db: D1Database,
  identities: { provider: ProviderId; externalId: number }[],
  now: number,
): Promise<D1PreparedStatement[]> {
  if (!identities.length) return [];
  const keys = identities.map((i) => `${i.provider}:${i.externalId}`);
  const holes = keys.map(() => "?").join(",");
  const have = await db
    .prepare(`SELECT provider || ':' || external_id AS k FROM member_identities WHERE provider || ':' || external_id IN (${holes})`)
    .bind(...keys)
    .all<{ k: string }>();
  const existing = new Set(have.results.map((r) => r.k));
  const out: D1PreparedStatement[] = [];
  for (const i of identities) {
    if (existing.has(`${i.provider}:${i.externalId}`)) continue;
    if(i.provider===DEFAULT_PROVIDER&&i.externalId===279&&await db.prepare('SELECT 1 FROM legacy_account_fence WHERE public_no=279').first())continue;
    const id = crypto.randomUUID();
    out.push(
      db.prepare("INSERT OR IGNORE INTO members (id, handle, created_at) VALUES (?, ?, ?)").bind(id, newHandle(), now),
      db.prepare("INSERT OR IGNORE INTO member_identities (provider, external_id, member_id, linked_at) VALUES (?, ?, ?, ?)").bind(i.provider, String(i.externalId), id, now),
    );
  }
  return out;
}

/** 公開 ID → 成員 id；格式不對或沒這個人都是 null。 */
export async function memberByHandle(db: D1Database, handle: string): Promise<string | null> {
  if (!HANDLE_RE.test(handle)) return null;
  const row = await db.prepare("SELECT id FROM members WHERE handle = ? AND account_class='normal'").bind(handle).first<{ id: string }>();
  return row?.id ?? null;
}

export interface MemberProfile {
  countryRegion: string;
  displayName: string;
  avatarUrl: string;
  bio: string;
  handle: string;
  memberSince: number;
  identities: { provider: string; externalId: number; linkedAt: number; founding: boolean }[];
  /** 成人內容開關（要先驗過年齡才開得了） */
  showNsfw: boolean;
  /** 驗過年齡了（只記有沒有，不記生日） */
  ageVerified: boolean;
  /** 同意過目前這一版成人內容聲明（舊版或沒同意過＝false，成人內容視同沒開） */
  adultConsent: boolean;
  /** 不想看的類型（目錄鍵，排序去重）：榜單與搜尋不列這些類型的卡 */
  hiddenTags: string[];
  unlockedTags: string[];
  /** 打賞連結（標準網址，作者排的順序）；編輯表單用 */
  tipLinks: string[];
  /** 主頁封面（shared/profile-covers.ts 的 id）；空字串＝沒選過 */
  cover: string;
  /** 他人看我的關注：list 可開名單／count 只有數字／hidden 不公開（src/follow-visibility.ts） */
  followingVisibility: FollowingVisibility;
  /** 他人看我的粉絲：list／count（粉絲數一律公開） */
  followersVisibility: FollowersVisibility;
  /** 關注我的人數、我關注的作者數（本人看的是真實數字，不受上面兩個設定影響） */
  followers: number;
  following: number;
}

/** 成員存的隱藏名單讀出來：壞掉的 JSON 當空；目錄裡已經拿掉的鍵不算（別顯示「已隱藏 N 類」卻找不到那一類）。 */
export function parseHiddenTags(raw: string | null | undefined): string[] {
  try {
    const list = JSON.parse(raw || "[]");
    return Array.isArray(list) ? list.filter((k): k is string => typeof k === "string" && tagNamesFor(k) !== null) : [];
  } catch {
    return [];
  }
}

/**
 * 整理客戶端送來的隱藏名單：必須是字串陣列，每個鍵都要在目錄裡（不然 400 unknown_tag），去重排序。
 * 只認鍵不認名字：名字跟語言走，鍵才是跨語言同一個籤。
 */
export function normalizeHiddenTags(input: unknown): string[] {
  if (!Array.isArray(input) || input.some((k) => typeof k !== "string")) throw new HttpError(400, "hiddenTags_invalid");
  const keys = [...new Set(input as string[])].sort();
  if (keys.some((k) => tagNamesFor(k) === null)) throw new HttpError(400, "unknown_tag");
  return keys;
}

export function readUnlockedTags(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const saved = JSON.parse(raw);
    return LOCKABLE_TAGS.filter(tag => saved?.[tag.key] === true).map(tag => tag.key);
  } catch {
    return [];
  }
}

/** 「我的」頁要的：公開 ID、加入時間、連結了哪些供應商帳號。沒有 token、沒有信箱。 */
export async function memberProfile(db: D1Database, memberId: string, defaults?:{country:string;locale:string}): Promise<MemberProfile | null> {
  type ProfileRow = { country_region:string|null; handle: string; display_name: string | null; avatar_url: string; bio: string; created_at: number; show_nsfw: number; age_verified_at: number | null; adult_consent_version: number | null; hidden_tags: string; unlocked_tags: string; tip_links: string; cover: string; following_visibility: FollowingVisibility; followers_visibility: FollowersVisibility; followers: number; following: number };
  type IdentityRow = { provider: string; external_id: string; linked_at: number };
  const [members, founding, ids] = await db.batch<ProfileRow | { provider: string } | IdentityRow>([
    db.prepare("SELECT country_region, handle, display_name, avatar_url, bio, created_at, show_nsfw, age_verified_at, adult_consent_version, hidden_tags, unlocked_tags, tip_links, cover, following_visibility, followers_visibility, (SELECT COUNT(*) FROM member_follows WHERE author_id = members.id) AS followers, (SELECT COUNT(*) FROM member_follows WHERE member_id = members.id) AS following FROM members WHERE id = ?").bind(memberId),
    db.prepare("SELECT provider FROM member_identities WHERE member_id=?").bind(memberId),
    db.prepare("SELECT provider, external_id, linked_at FROM member_connections WHERE owner_member_id = ? UNION SELECT provider, external_id, linked_at FROM member_identities WHERE member_id = ? AND NOT EXISTS (SELECT 1 FROM member_connections c WHERE c.provider=member_identities.provider AND c.external_id=member_identities.external_id) ORDER BY linked_at").bind(memberId, memberId),
  ]);
  const m = members.results[0] as ProfileRow | undefined;
  if (!m) return null;
  // Only an authenticated caller with UI context may initialize this default.
  // Read it back after the CAS: a concurrent explicit choice must win.
  if(m.country_region==null&&defaults){
    await initializeCountryRegion(db,memberId,defaults.country,defaults.locale);
    return memberProfile(db,memberId);
  }
  return {
    countryRegion: m.country_region ?? 'OTHER',
    handle: m.handle,
    displayName: m.display_name ?? m.handle,
    avatarUrl: m.avatar_url,
    bio: m.bio,
    memberSince: m.created_at,
    identities: (ids.results as IdentityRow[]).filter(r=>r.provider===DEFAULT_PROVIDER).map((r) => ({ provider: r.provider, externalId: Number(r.external_id), linkedAt: r.linked_at, founding: (founding.results as { provider: string }[]).some(i=>i.provider===r.provider) })),
    showNsfw: m.country_region !== 'CN' && m.show_nsfw === 1 && m.adult_consent_version === ADULT_CONSENT_VERSION,
    ageVerified: m.age_verified_at !== null,
    adultConsent: m.adult_consent_version === ADULT_CONSENT_VERSION,
    hiddenTags: parseHiddenTags(m.hidden_tags),
    unlockedTags: readUnlockedTags(m.unlocked_tags),
    tipLinks: readTipLinks(m.tip_links).map((l) => l.url),
    cover: m.cover,
    followingVisibility: m.following_visibility,
    followersVisibility: m.followers_visibility,
    followers: m.followers,
    following: m.following,
  };
}

/** 成員目前的隱藏名單。 */
export async function memberHiddenTags(db: D1Database, memberId: string): Promise<string[]> {
  const m = await db.prepare("SELECT hidden_tags FROM members WHERE id = ?").bind(memberId).first<{ hidden_tags: string }>();
  return parseHiddenTags(m?.hidden_tags);
}

/** 整份換掉隱藏名單（客戶端送的是勾完的完整清單，不是增減）。 */
export async function updateMemberHiddenTags(db: D1Database, memberId: string, input: unknown): Promise<string[]> {
  const keys = normalizeHiddenTags(input);
  await db.prepare("UPDATE members SET hidden_tags = ? WHERE id = ?").bind(JSON.stringify(keys), memberId).run();
  return keys;
}

/**
 * 成人內容相關的設定：開關、年齡驗證時間、有沒有同意目前這一版聲明。
 * showNsfw 已經把聲明算進去：開關開著但同意的是舊版（或沒同意過），一律當沒開。
 */
export async function memberNsfw(db: D1Database, memberId: string) {
  const m = await db
    .prepare("SELECT country_region, show_nsfw, age_verified_at, adult_consent_version, unlocked_tags FROM members WHERE id = ?")
    .bind(memberId)
    .first<MemberReadPreferences>();
  const adultConsent = m?.adult_consent_version === ADULT_CONSENT_VERSION;
  return { countryRegion:m?.country_region ?? null, showNsfw: m?.country_region !== 'CN' && m?.show_nsfw === 1 && adultConsent, ageVerifiedAt: m?.age_verified_at ?? null, adultConsent, unlockedTags: readUnlockedTags(m?.unlocked_tags) };
}

/**
 * 「對話與收藏」裡的成人卡：開過一次（驗過年齡、同意目前這一版聲明）就一直看得到。
 * 開關只管以後發現新卡（榜單、搜尋、關注動態）；關掉不該把已經聊過、收藏過的東西變成「未命名」
 * （owner 2026-09-30）。聲明改版後沒重新同意的人，跟從沒開過一樣看不到。
 */
export function libraryAllowsNsfw(access: { countryRegion?:string|null; ageVerifiedAt: number | null; adultConsent: boolean }): boolean {
  return access.countryRegion !== 'CN' && access.ageVerifiedAt !== null && access.adultConsent;
}

const BIRTHDATE_RE =/^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * 生日 → 今天（UTC）滿 18 歲了沒。格式不對或日期不存在都算沒填；未來的日期也是。
 * 生日只在這裡看一眼，不落庫。
 */
export function isAdultBirthdate(birthdate: string, now: number): boolean | null {
  const m = BIRTHDATE_RE.exec(birthdate.trim());
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  if (date.getTime() > now) return null;
  const today = new Date(now);
  let age = today.getUTCFullYear() - y;
  const beforeBirthday = today.getUTCMonth() < mo - 1 || (today.getUTCMonth() === mo - 1 && today.getUTCDate() < d);
  if (beforeBirthday) age--;
  return age >= 18;
}

/**
 * 打開成人內容前的關卡，成員與遊客共用：沒驗過年齡要帶生日且滿 18；沒同意目前這一版聲明要帶 consentVersion。
 * 不符就丟對應的錯（birthdate_required／invalid_birthdate／underage／consent_required），什麼都不該存。
 * 回年齡驗證的時間：驗過的沿用，這次才驗的是 now。
 */
export function confirmAdult(
  current: { ageVerifiedAt: number | null; adultConsent: boolean },
  input: { birthdate?: string; consentVersion?: number },
  now: number,
): number {
  let verifiedAt = current.ageVerifiedAt;
  if (verifiedAt === null) {
    if (!input.birthdate) throw new HttpError(400, "birthdate_required");
    const adult = isAdultBirthdate(input.birthdate, now);
    if (adult === null) throw new HttpError(400, "invalid_birthdate");
    if (!adult) throw new HttpError(403, "underage");
    verifiedAt = now;
  }
  if (!current.adultConsent && input.consentVersion !== ADULT_CONSENT_VERSION) throw new HttpError(400, "consent_required");
  return verifiedAt;
}

/**
 * 改成人內容開關。開：要驗過年齡——已經驗過就直接開，沒驗過要帶生日且滿 18；未滿不存任何東西。
 * 還要同意目前這一版聲明：同意過就不必再帶，沒同意過或同意的是舊版要帶 consentVersion，
 * 不符回 400 consent_required，年齡也不記。
 * 關：只關開關，驗證與同意都留著（下次開不必再填）。
 */
export async function updateMemberNsfw(
  db: D1Database,
  memberId: string,
  input: { showNsfw: boolean; birthdate?: string; consentVersion?: number },
  now: number,
): Promise<{ showNsfw: boolean; ageVerified: boolean; adultConsent: boolean }> {
  const current = await memberNsfw(db, memberId);
  if (!input.showNsfw) {
    await db.prepare("UPDATE members SET show_nsfw = 0 WHERE id = ?").bind(memberId).run();
    return { showNsfw: false, ageVerified: current.ageVerifiedAt !== null, adultConsent: current.adultConsent };
  }
  if(current.countryRegion==='CN')throw new HttpError(403,'region_unavailable');
  const verifiedAt = confirmAdult({ ageVerifiedAt: current.ageVerifiedAt, adultConsent: current.adultConsent }, input, now);
  if (!current.adultConsent) {
    await db.prepare("UPDATE members SET show_nsfw = 1, age_verified_at = ?, adult_consent_version = ?, adult_consented_at = ? WHERE id = ?")
      .bind(verifiedAt, ADULT_CONSENT_VERSION, now, memberId).run();
  } else {
    await db.prepare("UPDATE members SET show_nsfw = 1, age_verified_at = ? WHERE id = ?").bind(verifiedAt, memberId).run();
  }
  return { showNsfw: true, ageVerified: true, adultConsent: true };
}

/**
 * 看的人開了成人內容嗎。token 驗不過或沒開，一律當沒開——不報錯、不洩漏。
 * 呼叫端必須先驗權限，才能讀取對應內容分級的內部榜單快取。
 *
 * 身分兩條路：前端帶 Bearer token，或同源讀取自動帶上的本站登入 cookie（siteSessionReader，一次查完）。
 * cookie 那條讓卡片頁第一次讀卡就拿得到權限，不必先等登入狀態與 token
 * （實測重新整理成人卡要 2 秒才出卡，中間還閃一下成人門，玩家回報 2026-09-26）。
 *
 * 帶 token 的榜單類讀取要帶 ?nsfw=1 才算「想看」；只靠 cookie 的讀取照帳號設定（開關就存在帳號上）。
 * 單卡（opts.card）不必帶：卡片本身已經是成人內容，問的只是這個人能不能看。
 * 沒有 cookie 的匿名讀取在查資料庫之前就回 false，公開快取照走。
 */
export async function viewerDiscoveryAccess(
  c: Ctx & { req: { query: (k: string) => string | undefined; url: string; method: string } },
  opts: { card?: boolean } = {},
): Promise<{ allowNsfw: boolean; unlockedTags: string[] }> {
  const general = { allowNsfw: false, unlockedTags: [] };
  const bearer = c.req.header("Authorization")?.match(/^Bearer\s+(\S+)$/)?.[1];
  // 帶 token 的呼叫端（自架前端、舊版）自己說想不想看：沒帶 ?nsfw=1 就是一般版本。
  // 只靠 cookie 的讀取由這個人的帳號設定決定——開頁第一次讀榜時前端還不知道開關，問了也白問。
  if (bearer && !opts.card && c.req.query("nsfw") !== "1") return general;
  try {
    const provider = providerOf(c);
    if (!bearer) {
      // 本站 session：讀者與他的設定一次查完。登入的人照帳號設定。
      const reader = await siteSessionReader(c, provider);
      if (reader && reader.countryRegion !== 'CN' && reader.showNsfw === 1 && reader.ageVerifiedAt !== null && reader.adultConsentVersion === ADULT_CONSENT_VERSION)
        return { allowNsfw: true, unlockedTags: readUnlockedTags(reader.unlockedTags) };
      return general;
    }
    const me = await requestIdentity(c, bearer, provider);
    const member = await memberReadPreferences(c, provider, me.accountNumId);
    if (member && member.country_region !== 'CN' && member.show_nsfw === 1 && member.age_verified_at !== null && member.adult_consent_version === ADULT_CONSENT_VERSION)
      return { allowNsfw: true, unlockedTags: readUnlockedTags(member.unlocked_tags) };
    return general;
  } catch {
    return general;
  }
}

export async function viewerAllowsNsfw(c: Parameters<typeof viewerDiscoveryAccess>[0], opts: { card?: boolean } = {}): Promise<boolean> {
  return (await viewerDiscoveryAccess(c, opts)).allowNsfw;
}

/** 卡片目前對應的作者身分，供審核權限使用。 */
export const cardAuthorMemberSql = (card: string) => `COALESCE(
  (SELECT w.member_id FROM works w WHERE w.source_provider=${card}.provider AND w.source_role_id=${card}.source_role_id),
  (SELECT mc.owner_member_id FROM member_connections mc WHERE mc.provider=${card}.provider AND mc.external_id=CAST(${card}.author_num_id AS TEXT)),
  (SELECT mi.member_id FROM member_identities mi WHERE mi.provider=${card}.provider AND mi.external_id=CAST(${card}.author_num_id AS TEXT)),
  ''
)`;

export async function isReviewer(db: D1Database, memberId: string): Promise<boolean> {
  return (await reviewerRole(db, memberId)) !== null;
}

/** 審核人的角色；不是（或已撤銷）就是 null。登入狀態帶著它，前端不必等審核摘要就能排出管理分頁。 */
export async function reviewerRole(db: D1Database, memberId: string): Promise<"reviewer" | "manager" | "owner" | null> {
  const row = await db
    .prepare("SELECT role FROM reviewers WHERE member_id = ? AND revoked_at IS NULL")
    .bind(memberId)
    .first<{ role: "reviewer" | "manager" | "owner" }>();
  return row?.role ?? null;
}

/** 這個成員在某家供應商上的公開 ID；沒綁就是 null。 */
export async function externalIdOf(db: D1Database, memberId: string, provider: ProviderId): Promise<number | null> {
  const profile=await memberProfile(db,memberId);
  return profile?.identities.find(i=>i.provider===provider)?.externalId ?? null;
}

type Ctx = { env: Env; req: { header: (k: string) => string | undefined; url?: string; method?: string; raw?:Request } };
type Identity = Awaited<ReturnType<typeof upstream.fetchMe>>;

// The context is unique to a request. Even rejected authentication is shared only here.
const identities = new WeakMap<Ctx, Promise<Identity>>();
/** 由本站 session 認出來的身分：沒有供應商那邊的暱稱與頭像。 */
const sessionIdentities = new WeakMap<Identity, NonNullable<Awaited<ReturnType<typeof siteSessionIdentity>>>>();
export function requestIdentity(c:Ctx,bearer:string,provider:ProviderId) {
 let pending=identities.get(c);
 if(!pending){
  pending=(async()=>{
   // 讀取請求先問本站 session（就近的 D1 複本），認得出來就不必跨洋問供應商；見 siteSessionIdentity。
   if(c.req.url&&c.req.method){
    const site=await siteSessionIdentity(c as Ctx&{req:{url:string;method:string}},provider);
    if(site){const me={accountNumId:site.accountNumId,nickName:'',avatar:'',...(site.accountClass==='test'?{accountClass:'test',testState:'active',testGeneration:site.testGeneration}:{})} as Identity;sessionIdentities.set(me,site);return me;}
   }
   return upstream.fetchMe(c.env,bearer,provider);
  })();
  identities.set(c,pending);
 }
 return pending;
}

/** Applies exclusion only after a trusted provider identity has been resolved. */
export function applyQAIdentity(c:Ctx,me:ProviderIdentity):void{
 if(isQABrowser(c.env)&&me.accountClass!=='test')throw new HttpError(403,'auth_connection_denied');
 if(me.accountClass==='test')c.env=excludeQABrowser(c.env);
}

/** 轉發 token 問供應商「你是誰」，再換成本站成員。token 不落庫、不進日誌。 */
export async function requireMember(c: Ctx, timing?: (phase: "identity" | "member", duration: number) => void): Promise<Member> {
  const bearer = c.req.header("Authorization")?.match(/^Bearer\s+(\S+)$/)?.[1];
  if (!bearer) throw new HttpError(401, "missing bearer token");
  // token 屬於哪一家由呼叫端明說，不從 token 反推：兩家的格式沒有互斥保證。
  const provider = providerOf(c);
  const started = performance.now();
  const me = await requestIdentity(c, bearer, provider);
  timing?.("identity", performance.now() - started);
  const memberStarted = performance.now();
  applyQAIdentity(c,me);
  if(me.accountClass==='test'){
   c.env=excludeQABrowser(c.env);
   const path=c.req.url?new URL(c.req.url).pathname:'';
   if(c.req.method&&!['GET','HEAD','OPTIONS'].includes(c.req.method)&&/^\/v1\/(?:cards\/[^/]+\/(?:comments|ratings|rating|score|reports|workshop\/interest)|workshops\/[^/]+\/comments|comments(?:\/|$)|blog\/posts\/[^/]+\/comments|me\/(?:favorites|following|blocks|community|push|campaign|workshops)(?:\/|$)|campaigns?(?:\/|$))/.test(path))throw new HttpError(403,'test_account_operation_not_allowed');
  }
  const site = sessionIdentities.get(me);
  if(site?.resolvedMemberId){
    timing?.("member", performance.now() - memberStarted);
    return {id:site.resolvedMemberId,provider,externalId:me.accountNumId,accountClass:'normal'};
  }
  const member = await resolveMemberRecord(c.env.DB, provider, me.accountNumId, Date.now(),me);
  if(member.country_region == null){const defaults=countryRegionDefaults(c.req);await initializeCountryRegion(c.env.DB,member.id,defaults.country,defaults.locale);}
  // 由本站 session 認出來的沒有供應商暱稱；顯示名稱留給下一個走供應商驗證的請求補上。
  if (member.display_name === null && !site) {
    // Keep the SQL guard: another request or the member may initialize it after our read.
    await c.env.DB.prepare("UPDATE members SET display_name=?, avatar_url=? WHERE id=? AND display_name IS NULL")
      .bind(me.nickName?.trim().slice(0, 60) || member.handle, safeAvatar(me.avatar), member.id).run();
  }
  timing?.("member", performance.now() - memberStarted);
  return { id: member.id, provider, externalId: me.accountNumId,accountClass:me.accountClass??'normal',testGeneration:me.testGeneration };
}

/** 這個請求屬於哪一家供應商。沒帶標頭就是預設那家；不認得或這個部署沒設定的一律 400。 */
export function providerOf(c: Ctx): ProviderId {
  return requireConfigured(c.env, parseProvider(c.req.header("X-Provider")));
}

/** 審核人。AI 審核帳號預設擋下（只做留言審核，那邊明確傳 allowAgent）。 */
export async function requireReviewer(c: Ctx, opts: { allowAgent?: boolean } = {}): Promise<Member> {
  const member = await requireMember(c);
  if (!(await isReviewer(c.env.DB, member.id))) throw new HttpError(403, "not a reviewer");
  if (!opts.allowAgent && (await isReviewAgent(c.env.DB, member.id))) throw new HttpError(403, "agent_not_allowed");
  return member;
}

/** 有站方版務權限的人：審核人，但不是 AI 審核帳號。 */
export async function isHumanReviewer(db: D1Database, memberId: string): Promise<boolean> {
  return !!await db.prepare(`SELECT 1 FROM reviewers r WHERE r.member_id=? AND r.revoked_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM review_agents a WHERE a.member_id=r.member_id AND a.revoked_at IS NULL)`)
    .bind(memberId).first();
}

export async function saveMemberId(db:D1Database,member:Member):Promise<string> {
 const original=await db.prepare('SELECT member_id FROM member_identities WHERE provider=? AND external_id=?').bind(member.provider,String(member.externalId)).first<{member_id:string}>();
 return original?.member_id ?? member.id;
}

function safeAvatar(value: unknown): string {
  if (typeof value !== "string" || !value) return "";
  try { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password && value.length <= 2048 ? url.href : ""; } catch { return ""; }
}

/** AI 審核帳號：本身是審核人，再多一列代理標記。actor_kind 一律由這裡推出。 */
export async function isReviewAgent(db: D1Database, memberId: string): Promise<boolean> {
  const row = await db.prepare("SELECT 1 AS ok FROM review_agents a JOIN reviewers r ON r.member_id = a.member_id WHERE a.member_id = ? AND a.revoked_at IS NULL AND r.revoked_at IS NULL").bind(memberId).first<{ ok: number }>();
  return !!row;
}

/** Fresh persisted policy; never infer the chosen region from the request IP. */
type MemberReadPreferences = {
 country_region:string|null; show_nsfw:number; age_verified_at:number|null; adult_consent_version:number|null; unlocked_tags:string;
};
const readPreferences = new WeakMap<Ctx, Promise<MemberReadPreferences|null>>();
function memberReadPreferences(c:Ctx,provider:ProviderId,externalId:number):Promise<MemberReadPreferences|null>{
 const pending=readPreferences.get(c);
 if(pending)return pending;
 // The region gate and the adult preference gate examine the same owner in this request.
 const read=c.env.DB.prepare(`SELECT country_region, show_nsfw, age_verified_at, adult_consent_version, unlocked_tags
  FROM members WHERE id=COALESCE(
   (SELECT owner_member_id FROM member_connections WHERE provider=? AND external_id=?),
   (SELECT member_id FROM member_identities WHERE provider=? AND external_id=?))`)
  .bind(provider,String(externalId),provider,String(externalId)).first<MemberReadPreferences>();
 readPreferences.set(c,read);
 return read;
}
export async function viewerCountryRegion(c:Ctx):Promise<string|null>{
 const provider=providerOf(c);
 const bearer=c.req.header('Authorization')?.match(/^Bearer\s+(\S+)$/)?.[1];
 if(!bearer){
  if(!c.req.url||!c.req.method)return null;
  return (await siteSessionReader(c as Ctx&{req:{url:string;method:string}},provider))?.countryRegion??null;
 }
 const me=await requestIdentity(c,bearer,provider).catch(error=>{
  if(error instanceof HttpError&&error.status===401)return null;
  throw error;
 });
 if(!me)return null;
 return (await memberReadPreferences(c,provider,me.accountNumId))?.country_region??null;
}
export async function assertRegionCard(c:Ctx,row:{rating?:string|null}):Promise<void>{
 if(row.rating==='R'&&await viewerCountryRegion(c)==='CN')throw new HttpError(403,'region_unavailable');
}

/** Conservative adult/source gates classify the region only after resource authorization. */
export async function viewerAllowsAdultContent(c:Parameters<typeof viewerAllowsNsfw>[0]):Promise<boolean>{
 await assertRegionCard(c,{rating:'R'});
 return viewerAllowsNsfw(c,{card:true});
}

export function assertHostingServiceKey(c: Pick<Ctx, "env" | "req">): void {
  assertServiceKey(c.env.HOSTING_SERVICE_KEY, c.req.header("X-Hosting-Key"));
}

export function assertServiceKey(configured: string | undefined, presented: string | undefined): void {
  const expected = new TextEncoder().encode(configured ?? "");
  const actual = new TextEncoder().encode(presented ?? "");
  if (!expected.length || actual.length !== expected.length || !crypto.subtle.timingSafeEqual(expected, actual)) {
    throw new HttpError(401, "unauthorized");
  }
}
