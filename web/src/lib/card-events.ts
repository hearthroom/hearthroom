/**
 * 卡片賽事的公開讀取（/v1/card-events，只對測試分組開）。
 * 帶登入的身分讀：伺服器要認得是不是成員，並照這個人的成人開關決定給哪些卡。
 */
import type { EntryMode, EventKind, EventPhase } from "../../../shared/card-events";
import { from, gamesAccess, json } from "./api";
import { rememberCards } from "./card-memory";
import { COMMUNITY_API } from "./config";
import { i18n } from "./i18n";
import type { CommunityCard } from "./types";

/** 一屆（形狀同 src/card-event-list.ts 的 EventSummary）；groups 由早到晚。 */
export interface EventSummary {
  id: string; kind: EventKind; entryMode: EntryMode; phase: EventPhase; title: string; intro: string; bannerUrl: string | null;
  startsAt: number | null; signupUntil: number | null; contentUntil: number | null; groups: { no: number; releaseAt: number }[];
  entered: number; publicCards: number; scoreDays: number; rehearsal: boolean;
}
export type EventSort = "heat" | "favorites" | "talks" | "rank";
export interface EventCard { card: CommunityCard; group: number | null; rank: number | null }
/** 全部屆次，由新到舊；current 是伺服器建議先看的那一屆（最新一屆有公開卡片的）。now 是伺服器算階段的時刻，nextAt 是下一次會變的時刻。 */
export interface EventList { items: EventSummary[]; current: string | null; now: number; nextAt: number | null }
/** tags 是類型目錄的鍵（shared/tag-catalog），由多到少。ranked：這一屆（或選的這一組）有最終名次，沒指定排序時就照名次排。 */
export interface EventCards { items: EventCard[]; total: number; tags: string[]; ranked: boolean }

async function read<T>(path: string, params: URLSearchParams): Promise<T> {
  params.set("lang", String(i18n.global.locale.value));
  const viewer = await gamesAccess();
  if (viewer.param) params.set("nsfw", "1");
  return json<T>(await fetch(`${COMMUNITY_API}/card-events${path}?${params}`, { headers: { ...from(), ...viewer.headers } }));
}

export const fetchEvents = () => read<EventList>("", new URLSearchParams());

export async function fetchEventCards(id: string, query: { sort?: EventSort; group?: number; tag?: string; offset?: number }): Promise<EventCards> {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined) params.set(k, String(v));
  const page = await read<EventCards>(`/${encodeURIComponent(id)}/cards`, params);
  rememberCards(page.items.map((i) => i.card));
  return page;
}
