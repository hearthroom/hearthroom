/**
 * 作者主頁的置頂卡片：讀寫本人的置頂順序（/v1/me/card-pins）。
 * 清單從第一張開始，含作者目前看不到的卡（沒開成人內容時的限制級卡），那些照樣佔名額，
 * 寫入時的 expectedIds 一定要用這份完整清單，不能從畫面上的卡推。
 */
import { authHeaders, from, json, viewerAccess } from "./api";
import { COMMUNITY_API } from "./config";

export interface PinnedCard { id: string; name: string; avatarUrl: string | null }
export interface Pins { pins: PinnedCard[]; limit: number }

/** 要新增時伺服端說已經滿了；帶它手上最新的清單 */
export class PinsFull extends Error {
  constructor(readonly state: Pins) { super("pins_full"); }
}

async function request(token: string, lang: string, order?: { expectedIds: string[]; cardIds: string[] }): Promise<Pins> {
  const viewer = await viewerAccess();
  const params = new URLSearchParams({ lang });
  if (viewer.param) params.set("nsfw", "1");
  const res = await fetch(`${COMMUNITY_API}/me/card-pins?${params}`, {
    method: order ? "PUT" : "GET",
    headers: { ...from(), ...viewer.headers, ...authHeaders(token), ...(order ? { "Content-Type": "application/json" } : {}) },
    ...(order ? { body: JSON.stringify(order) } : {}),
  });
  if (res.status === 409) {
    const data = await res.clone().json().catch(() => null) as (Pins & { error?: string }) | null;
    if (data?.error === "pins_full" && Array.isArray(data.pins)) throw new PinsFull({ pins: data.pins, limit: data.limit });
  }
  return json<Pins>(res);
}

export const fetchPins = (token: string, lang: string): Promise<Pins> => request(token, lang);
export const savePins = (token: string, lang: string, expectedIds: string[], cardIds: string[]): Promise<Pins> =>
  request(token, lang, { expectedIds, cardIds });
