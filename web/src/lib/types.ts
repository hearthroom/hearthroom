import type { Rating, Topic } from "../../../shared/content-rating";
import type { TipLink } from "../../../shared/tip-links";
import type { Honor } from "./honors";
import type { CardQualitySignal } from "../../../shared/card-quality";
export interface Localized { zh: string; en: string; ja: string; ko: string }

/** 語區。榜單按這個分開列；all 是不分語言的卡，每區都出現。 */
export type Zone = "zh" | "en" | "ja" | "ko";

export interface CommunityCard {
  canInteract?: boolean;
  listed?: boolean;
  id: string;
  roleId: string;
  sourceRoleId?: string;
  zone: Zone | "all";
  /** 支援哪家供應商（供應商代號）：拿那家的帳號在本站玩。 */
  provider?: string;
  /** 台灣遊戲分級五級之一；R＝成人內容；null＝評級缺失（問卷上線前上架的一般卡，不是成人卡） */
  rating?: Rating | null;
  /** 法規要標示的情節名稱，照級別由高到低 */
  ratingDescriptors?: Topic[];
  /** 成人卡「加到主畫面」的鑰匙：只有過了成人門的人拿得到，帶在 manifest 與圖示網址上（lib/card-manifest.ts）。 */
  shortcutKey?: string;
  /** HearthRoom 精選卡：社群代表標的；供應商那邊據此給作者較高的返點 */
  featured?: boolean;
  /** 榜單榮譽：每個期別最高名次一枚，日→週→月，最多三枚；沒得過是空陣列或不帶（封面左上那一列） */
  honors?: Honor[];
  name: string;
  summary: string;
  names: Localized;
  summaries: Localized;
  avatarUrl: string | null;
  coverSensitive?: boolean;
  coverAlternateUrl?: string;
  coverAlternatePending?: boolean;
  backgroundUrl: string | null;
  /** 作者畫的分享圖（1.91:1，連結預覽用）；null 或不帶＝沒有 */
  shareImageUrl?: string | null;
  /** 作者的橫式背景圖（16:9）；卡片頁拿它當頂部橫幅。null＝沒有 */
  landscapeUrl?: string | null;
  slug: string | null;
  tags: string[];
  /** 原作：改編或致敬的作品名（伺服器照 lang 挑過）；沒有就是空字串或不帶 */
  fandom?: string;
  /** 原作的篩選鍵（對到 Wikidata 的是 wd:Q…）；fandomLabels 是它各語言的名字，照介面語言挑（lib/fandom.ts） */
  fandomKey?: string;
  fandomLabels?: Record<string, string>;
  /** handle 是作者的本站公開 ID；作者還沒成為成員時是 null，畫成純文字。accountNumId 是上游的數字 ID，只給編輯器與快取鍵用。 */
  author: {
    handle: string | null; accountNumId: number; name: string; avatar: string;
    official?: boolean;
    /** 作者的打賞連結，已照熟悉度排好；只有單卡頁帶（shared/tip-links.ts） */
    tips?: TipLink[];
  };
  talkNum: number;
  followNum: number;
  favoriteCount?: number;
  trending: number;
  /** 熱度：2026-12-01 起是 v2（任務 2026-11-19-card-heat-v2）：作者以外玩家的實扣，加回合與人數加成；被處置的帳號會拿掉，所以可能下降。部署過渡期的舊伺服器沒有。 */
  heat?: number;
  /** 磚上那一行：未滿合格人數門檻時只有篇幅（deepPlay 為 null）；私卡、連結版或伺服器還沒算好時不帶或為 null（任務 2026-11-28-card-quality-signals） */
  qualitySignal?: CardQualitySignal | null;
  registeredAt: number;
  /** 目前上線那一版過審的時刻（卡片上的「幾天前更新」）；舊伺服器沒有 */
  updateKind?: 'minor'|'major';
  updateNote?: string;
  updatedAt?: number;
  /** 只有關注動態回這欄：這張卡最近一次事件（新卡＝上榜；更新＝作者選擇通知的那次更新公開，note 是那次的更新日誌） */
  feedEvent?: { kind: "new" | "update"; at: number; note?: string };
  syncedAt: number;
  /** 本站永久數字卡號，私有卡與公開卡共用同一套編號。 */
  num?: number;
  /**
   * 私密玩家入口與連結可讀、尚未上榜的卡也會帶回本站狀態。
   * private 不開放社群互動；unlisted＝還沒提交過。
   * 在榜的卡沒有這個欄位。
   */
  status?: "private" | "unlisted" | "pending" | "rejected" | "needs_review" | "unshared" | "approved";
  /** 單卡讀取才有：現在誰打得開這張卡（只有作者／有連結的人／所有人），卡內分享鈕用（lib/play-share）。 */
  audience?: "author" | "link" | "public";
  /** 單卡讀取才有：平台的分享情境開關開著（Worker 的 SHARE_CONTEXT_ENABLED）。 */
  shareContext?: boolean;
  /** 審核員確認過的遊戲卡（spec 2026-12-14-game-mode-design §4）；只有 confirmed 才是 true */
  isGame?: boolean;
  /** 遊戲榜（game=1）的磚才帶：這張卡目前顯示的遊戲類型標籤編號，已排序、最多 5 個、已依成人設定過濾 */
  gameTags?: number[];
  /** 單卡讀取才有（遊戲卡）：宣傳圖。isGame 為 false 卻有值＝作者本人預覽，公開要等遊戲標記確認 */
  promoImages?: string[];
  /** 單卡讀取才有（遊戲卡）：遊戲類型標籤的候選與票數（已排序；顯示前 5，其餘展開） */
  gameTagVotes?: GameTagVote[];
  /** 單卡讀取才有（遊戲卡）：這位訪客能不能投票、不能的原因 */
  gameVote?: GameVoteState;
  /** 單卡讀取才有（遊戲卡）：對得上官方源或社群源上架版本的組件 */
  usedComponents?: UsedComponent[];
  /** 作者置頂的卡；只有帶 profile=1 的作者清單會回 */
  pinned?: boolean;
}

export interface GameTagVote { id: number; votes: number; author: boolean; mine: boolean }
export interface GameVoteState { canVote: boolean; reason?: "login" | "played"; limit: number }
export interface UsedComponent { id: string; version: string; title: string; cover?: string }

export interface CardPage {
  nextCursor?:string;
  previousCursor?:string;
  items: CommunityCard[];
  /** 有篩選且還有下一頁時為 null——精確總數在那種查詢下太貴，見服務端 listCards 的說明。 */
  total: number | null;
  hasNext: boolean;
  limit: number;
  offset: number;
  sort: Sort;
  /** 伺服器回的這一份含不含成人內容（X-Adult-Content）。舊伺服器沒有這個標頭時是 undefined。 */
  adult?: boolean;
  /** 只隨這一頁保留在記憶體，供登入者確認剛剛讀過最新榜。 */
  newChartProof?: string;
  /** 幾個詞全部符合的沒有、改列任一符合的：畫面要說清楚 */
  partial?: boolean;
}
/** 榜的種類（照魅魔島）：日／週／月榜開窗、最熱、最新、推薦（隨機）；relevance 只給搜尋。 */
export type Sort = "day" | "week" | "month" | "hot" | "score" | "favorites" | "new" | "updated" | "random" | "relevance";

export interface Author {
  official?: boolean;
  bio?: string;
  /** 本站公開 ID（作者頁的網址）；null 表示還沒成為成員。 */
  handle: string | null;
  accountNumId: number;
  name: string;
  avatar: string;
  cardCount: number;
  talkTotal: number;
  /** 這個同步窗口的對話增量加總。只有榜單／搜尋列表帶，單人主頁沒有。 */
  trending?: number;
  joinedAt: number;
  /** 這位作者的卡發布在哪些供應商上；只有單人主頁帶。 */
  providers?: string[];
  /** 作者的打賞連結；只有單人主頁帶 */
  tips?: TipLink[];
  /** 主頁封面（shared/profile-covers.ts 的 id）；只有單人主頁帶，空字串＝預設 */
  cover?: string;
  /** 粉絲數（一律公開） */
  followers?: number;
  /** 關注數；null＝作者設成不公開 */
  following?: number | null;
  /** 他人能不能打開名單；只有單人主頁帶 */
  followersVisibility?: FollowersVisibility;
  followingVisibility?: FollowingVisibility;
}
/** 他人看關注：list 數字＋名單／count 只有數字／hidden 不公開 */
export type FollowingVisibility = "list" | "count" | "hidden";
/** 他人看粉絲：list 數字＋名單／count 只有數字（粉絲數一律公開） */
export type FollowersVisibility = "list" | "count";
/** 關注／粉絲名單一頁。total 是完整人數，包含不具公開名單資格的成員。 */
export interface FollowListPage {
  total: number;
  items: { handle: string; name: string; avatar: string }[];
  hasNext: boolean;
  offset: number;
  limit: number;
}
export type AuthorSort = "talk" | "cards" | "hot";

/** 上游的角色卡（作者自己的視角）。 */
export interface MyRole {
  roleId: string;
  zone: Zone | "all";
  name: string;
  summary: string;
  avatarUrl: string | null;
  visibility: string;
  talkNum: number;
}
