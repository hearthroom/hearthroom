import { DEFAULT_PROVIDER, type ProviderId } from "./provider";
import { contentLang } from "./i18n";
import { isPlayOnlyHost } from "./site";
import { signedInHint } from "./signin-hint";
import type { CardPlatform } from "./api";
import type { CommunityCard } from "./types";

/**
 * 開對話頁時，讀卡跟登入確認同時出門（登入後開卡原本是登入回來才讀卡，兩趟往返串在一起）。
 *
 * 讀卡帶的是本站登入 cookie：伺服器認得出人就照他的帳號設定與地區把關，認不出就當陌生人（成人卡 403、
 * 私人卡 404）。所以 200 就是這個人看得到的卡；其他任何結果都當沒讀過，由原本帶 token 的讀法重來，
 * 錯誤畫面也由那一次決定。
 *
 * 結果只放在這裡，不進任何畫面狀態：對話頁確認完登入、來領的時候才用得到。
 */
export interface EarlyPlayCard { card: Promise<CommunityCard | null>; platforms: Promise<CardPlatform[] | null> }

/** 領得太晚就重讀：卡可能已經下架或換版 */
const MAX_AGE_MS = 15_000;
const TIMEOUT_MS = 10_000;
let pending: (EarlyPlayCard & { number: string; lang: string; hinted: boolean; started: number }) | null = null;

const SITE_PLAY = /^(?:\/(?:zh-Hant|zh-Hans|en|ja|ko))?\/play\/([1-9]\d{0,11})\/?$/;
const APP_PLAY = /^\/([1-9]\d{0,11})\/?$/;

/** 網址是一般遊玩（數字卡號、本站這一家）才回卡號；續玩、審核、作者試玩有自己的授權順序，不提早讀。 */
export function earlyPlayNumber(url: Pick<Location, "pathname" | "search" | "hostname">): string | null {
  const number = url.pathname.match(isPlayOnlyHost(url.hostname) ? APP_PLAY : SITE_PLAY)?.[1];
  if (!number) return null;
  const query = new URLSearchParams(url.search);
  return ["review", "resume", "mode", "provider"].some((key) => query.has(key)) ? null : number;
}

export function startEarlyPlayCard(locale: string, url: Pick<Location, "pathname" | "search" | "hostname"> = location): void {
  const number = earlyPlayNumber(url);
  if (!number) return;
  const lang = contentLang(locale);
  const read = async <T>(path: string): Promise<T | null> => {
    try {
      const res = await fetch(`/v1/cards/${number}${path}`, {
        headers: { "X-From": "play", "X-Provider": DEFAULT_PROVIDER }, signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return res.ok ? await res.json() as T : null;
    } catch { return null; }
  };
  pending = {
    number, lang, hinted: signedInHint() !== null, started: Date.now(),
    card: read<CommunityCard>(`?${new URLSearchParams({ lang, view: "0" })}`),
    platforms: read<{ platforms: CardPlatform[] }>("/platforms").then((body) => body?.platforms ?? null),
  };
}

/**
 * 對話頁確認完登入後來領，只能領一次。卡號、語言、供應商要對得上；這個瀏覽器記得登入過、
 * 結果卻沒有登入的人，那次讀卡可能是用已經失效的身分讀的，不給。
 */
export function takeEarlyPlayCard(want: { id: string; provider: ProviderId; lang: string; signedIn: boolean }): EarlyPlayCard | undefined {
  const early = pending;
  pending = null;
  if (!early || early.number !== want.id || early.lang !== want.lang || want.provider !== DEFAULT_PROVIDER) return undefined;
  if (Date.now() - early.started > MAX_AGE_MS || (early.hinted && !want.signedIn)) return undefined;
  return { card: early.card, platforms: early.platforms };
}
