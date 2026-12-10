/**
 * 2026 年報的用戶端：數字照 Worker 回的（Harbor 的年度彙總加上本站的卡名、徽章、作者數字），這裡只做
 * 稱號、海報資料與畫海報。只有本人讀得到；卡片的 ID 不會到前端。
 *
 * 海報（1080×1920）：只放數字、公開卡的卡名（私人卡寫「一張私人卡」）、邀請碼與網址；成人卡不上海報，
 * 也不放對話內容。背景、主視覺與蘇綺用站上現成的聖誕美術，不在畫布上自己畫裝飾。
 */
import { ApiError } from "./api";
import { communityRequest } from "./community";
import { festiveOn } from "./appearance";
import { XMAS_2026 } from "../../../shared/xmas-2026";
import { yearTitle, type YearTitle } from "../../../shared/year-titles";

export const YEAR = XMAS_2026.yearReport.year;
export const YEAR_START = Date.parse(XMAS_2026.yearReport.start);
/** 數字算到的時刻（Harbor 的截止），頁面在 YEAR_START 才開 */
export const YEAR_CUTOFF = Date.parse(XMAS_2026.yearReport.cutoff);
export const YEAR_END = Date.parse(XMAS_2026.yearReport.end);

/** 最常聊的卡：name 為 null＝不寫卡名（private＝不在公開榜上；adult＝限制級，本人沒開成人內容） */
export interface YearCard { name: string | null; turns: number; private: boolean; adult: boolean }
export interface YearReport {
  firstChatDay: string | null;
  /** AI 回覆的次數，重新生成也算一次（跟成就頁的輪數算法不同，畫面上不放在一起比） */
  turns: number;
  cards: number;
  topCards: YearCard[];
  /** 台北時間 04:00 換日的鐘面上最晚的一次（+08:00） */
  latestChatAt: string | null;
  checkinDays: number;
  longestCheckinStreak: number;
  badges: number;
  /** 作者：發布的卡數與那些卡被聊的輪數；沒發布過卡是 null */
  author: { published: number; turns: number } | null;
}
export type YearView =
  | { state: "ok"; report: YearReport }
  | { state: "not_open" }
  | { state: "not_ready" }
  | { state: "denied" }
  | { state: "gone" };

/** 404 not_open＝年報窗外；其他 404＝活動沒開或沒有預覽資格；pass_denied＝Harbor 不認這個登入；Harbor 還沒好＝not_ready */
export async function loadYearReport(token: string, lang: string): Promise<YearView> {
  try {
    const r = await communityRequest<{ report: YearReport | null }>(`/me/year-report?lang=${encodeURIComponent(lang)}`, token);
    return r.report ? { state: "ok", report: r.report } : { state: "not_ready" };
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return e.code === "not_open" ? { state: "not_open" } : { state: "gone" };
    if (e instanceof ApiError && e.code === "pass_denied") return { state: "denied" };
    throw e;
  }
}

/** 首頁入口：開關開著（預覽時只有看得到預覽的帳號），而且在年報窗內 */
export const yearReportEntryOn = (now = Date.now()): boolean => festiveOn(now, YEAR_END) && now >= YEAR_START;

/** 最晚那一次的鐘面時刻（HH:MM），照讀者的時區（頁面上 ja 東京、ko 首爾，其他台北）；稱號的夜貓子由 Harbor 照台北鐘面算 */
export function latestClock(iso: string | null, timeZone = "Asia/Taipei"): string | null {
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(ms) ? new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(ms) : null;
}

export interface PosterData {
  title: YearTitle;
  turns: number;
  cards: number;
  latest: string | null;
  checkinDays: number;
  badges: number;
  /** 成人卡已拿掉；name 為 null＝寫「一張私人卡」 */
  top: { name: string | null; turns: number }[];
  invite: string | null;
}
/** 海報上的東西：只有數字、公開卡的卡名與邀請碼 */
export function posterData(r: YearReport, invite: string | null, timeZone?: string): PosterData {
  return {
    title: yearTitle(r), turns: r.turns, cards: r.cards, latest: latestClock(r.latestChatAt, timeZone), checkinDays: r.checkinDays, badges: r.badges,
    top: r.topCards.filter((c) => !c.adult).map((c) => ({ name: c.private ? null : c.name, turns: c.turns })),
    invite,
  };
}

/** 海報上的字，頁面照介面語言組好再交給畫布 */
export interface PosterCopy {
  site: string;
  heading: string;
  titleLabel: string;
  title: string;
  why: string;
  stats: { label: string; value: string }[];
  topHeading: string;
  top: { name: string; value: string }[];
  invite: string | null;
  host: string;
}

export const POSTER = { width: 1080, height: 1920 } as const;

function image(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("poster_art_unavailable"));
    img.src = src;
  });
}

/** 畫 1080×1920 的海報；畫布、字體或美術任何一樣不行就丟錯，頁面寫重試 */
export async function drawPoster(copy: PosterCopy, skin: string): Promise<Blob> {
  const { width: W, height: H } = POSTER, pad = 80;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("poster_canvas_unavailable");
  // 系統字型也要等字型表就緒，否則第一次畫可能落在後備字型
  await document.fonts?.ready;
  const [bg, kv, suki] = await Promise.all([image(`/skins/xmas/${skin}/bg.webp`), image(`/skins/xmas/${skin}/kv.webp`), image("/skins/xmas/suki.webp")]);
  const family = getComputedStyle(document.documentElement).getPropertyValue("--font").trim() || "sans-serif";
  const font = (weight: number, size: number) => { ctx.font = `${weight} ${size}px ${family}`; };
  /** 一行放不下就縮字，最小到 min */
  const fit = (text: string, weight: number, size: number, max: number, min = 28) => {
    for (font(weight, size); size > min && ctx.measureText(text).width > max; size -= 2) font(weight, size - 2);
  };
  /** 還是放不下就截斷加刪節號 */
  const clip = (text: string, max: number) => {
    if (ctx.measureText(text).width <= max) return text;
    const chars = [...text];
    while (chars.length && ctx.measureText(chars.join("") + "…").width > max) chars.pop();
    return chars.join("") + "…";
  };

  const cover = Math.max(W / bg.width, H / bg.height);
  ctx.drawImage(bg, (W - bg.width * cover) / 2, (H - bg.height * cover) / 2, bg.width * cover, bg.height * cover);
  // 主視覺下緣淡出到背景，不留一條硬邊
  const kvH = (W * kv.height) / kv.width;
  const art = document.createElement("canvas");
  art.width = W;
  art.height = kvH;
  const a = art.getContext("2d");
  if (!a) throw new Error("poster_canvas_unavailable");
  a.drawImage(kv, 0, 0, W, kvH);
  a.globalCompositeOperation = "destination-in";
  const fade = a.createLinearGradient(0, kvH * 0.55, 0, kvH);
  fade.addColorStop(0, "#000");
  fade.addColorStop(1, "rgba(0,0,0,0)");
  a.fillStyle = fade;
  a.fillRect(0, 0, W, kvH);
  ctx.drawImage(art, 0, 0);
  // 壓暗讓白字讀得清楚
  const shade = ctx.createLinearGradient(0, 0, 0, H);
  shade.addColorStop(0, "rgba(0,0,0,0.12)");
  shade.addColorStop(0.32, "rgba(0,0,0,0.42)");
  shade.addColorStop(1, "rgba(0,0,0,0.66)");
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, W, H);
  const sukiH = 420, sukiW = (sukiH * suki.width) / suki.height;
  ctx.drawImage(suki, W - sukiW - 24, H - sukiH, sukiW, sukiH);

  const inner = W - pad * 2;
  ctx.fillStyle = "#fff";
  ctx.textBaseline = "alphabetic";
  font(600, 36);
  ctx.globalAlpha = 0.86;
  ctx.fillText(clip(copy.site, inner), pad, 140);
  ctx.globalAlpha = 1;
  fit(copy.heading, 800, 84, inner, 48);
  ctx.fillText(clip(copy.heading, inner), pad, 236);

  font(600, 34);
  ctx.globalAlpha = 0.86;
  ctx.fillText(clip(copy.titleLabel, inner), pad, 470);
  ctx.globalAlpha = 1;
  fit(copy.title, 800, 124, inner, 56);
  ctx.fillText(clip(copy.title, inner), pad, 600);
  font(500, 38);
  ctx.fillText(clip(copy.why, inner), pad, 666);

  const colW = inner / 2;
  copy.stats.slice(0, 6).forEach((s, i) => {
    const x = pad + (i % 2) * colW, y = 760 + Math.floor(i / 2) * 150;
    fit(s.value, 800, 72, colW - 24, 40);
    ctx.fillText(clip(s.value, colW - 24), x, y + 70);
    font(500, 32);
    ctx.globalAlpha = 0.86;
    ctx.fillText(clip(s.label, colW - 24), x, y + 120);
    ctx.globalAlpha = 1;
  });

  if (copy.top.length) {
    font(700, 36);
    ctx.fillText(clip(copy.topHeading, inner), pad, 1270);
    copy.top.slice(0, 3).forEach((c, i) => {
      const y = 1340 + i * 64;
      font(500, 36);
      const value = c.value, valueW = ctx.measureText(value).width;
      ctx.textAlign = "right";
      ctx.fillText(value, W - pad, y);
      ctx.textAlign = "left";
      font(700, 40);
      ctx.fillText(clip(`${i + 1}  ${c.name}`, inner - valueW - 32), pad, y);
    });
  }

  const footW = W - sukiW - pad - 40;
  if (copy.invite) {
    fit(copy.invite, 800, 48, footW, 30);
    ctx.fillText(clip(copy.invite, footW), pad, H - 180);
  }
  font(600, 36);
  ctx.globalAlpha = 0.86;
  ctx.fillText(clip(copy.host, footW), pad, H - 120);
  ctx.globalAlpha = 1;

  return new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("poster_export_failed"))), "image/png"));
}

/** 海報做好或沒做好：只送成功或失敗，不帶內容；記不到也不影響使用者 */
export function recordPoster(token: string, ok: boolean): void {
  void communityRequest("/me/year-report/poster", token, "POST", { ok }).catch(() => {});
}
