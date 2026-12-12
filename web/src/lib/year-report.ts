/**
 * 2026 年報的用戶端：數字、稱號與稱號占比照 Worker 回的（Harbor 的年度彙總與批次數好的占比，加上本站的卡名、
 * 封面、徽章、作者數字），這裡只排故事頁、組海報資料與畫海報。只有本人讀得到；卡片的 ID 不會到前端。
 *
 * 海報（1080×1920，跟故事最後一頁的總結卡同一個樣子）：只放數字、公開卡的卡名與封面（私人卡寫「一張私人卡」、
 * 沒有封面）、邀請碼與網址；成人卡不上海報，也不放對話內容。背景、蝴蝶結與蘇綺用站上現成的聖誕美術。
 */
import { ApiError } from "./api";
import { communityRequest } from "./community";
import { festiveOn, yearPreviewOn } from "./appearance";
import { XMAS_2026 } from "../../../shared/xmas-2026";
import type { YearTitle } from "../../../shared/year-titles";

export const YEAR = XMAS_2026.yearReport.year;
export const YEAR_START = Date.parse(XMAS_2026.yearReport.start);
/** 數字算到的時刻（Harbor 的截止），頁面在 YEAR_START 才開 */
export const YEAR_CUTOFF = Date.parse(XMAS_2026.yearReport.cutoff);
export const YEAR_END = Date.parse(XMAS_2026.yearReport.end);

/** 最常聊的卡：name 為 null＝不寫卡名（private＝不在公開榜上；adult＝限制級，本人沒開成人內容）；cover 跟著卡名走，標了敏感的封面也是 null */
export interface YearCard { name: string | null; turns: number; private: boolean; adult: boolean; cover: string | null }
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
  /** 年度稱號（規則只在 Harbor）與全站拿到同一個稱號的比例（0–1）；批次還沒數好是 null */
  title: YearTitle;
  titleShare: number | null;
  /** 數字算到的時刻（RFC3339）：正式年報是 12/31 04:00；預覽名單看的是當天 04:00 */
  cutoff: string;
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

/** 首頁入口：開關開著（預覽時只有看得到預覽的帳號），而且在年報窗內；Harbor 預覽名單上的帳號在開放前也有 */
export const yearReportEntryOn = (now = Date.now()): boolean => (festiveOn(now, YEAR_END) && now >= YEAR_START) || (yearPreviewOn() && now < YEAR_START);

const SEEN_KEY = `hearthroom.year-report.${YEAR}`;
/** 讀到過年報，或關掉了「我的」頁那張卡：這台裝置上兩個提醒入口都收起（首頁輪播照常） */
export function yearReportSeen(): boolean {
  try { return !!localStorage.getItem(SEEN_KEY); } catch { return false; }
}
export function markYearReportSeen(): void {
  try { localStorage.setItem(SEEN_KEY, "1"); } catch { /* 存不了：下次再提醒一次 */ }
}
/** 「我的」頁那張卡與蘇綺的提醒：年報開著、還沒看過 */
export const yearReportNudge = (now = Date.now()): boolean => yearReportEntryOn(now) && !yearReportSeen();

/** 最晚那一次的鐘面時刻（HH:MM），照讀者的時區（頁面上 ja 東京、ko 首爾，其他台北）；稱號的夜貓子由 Harbor 照台北鐘面算 */
export function latestClock(iso: string | null, timeZone = "Asia/Taipei"): string | null {
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(ms) ? new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(ms) : null;
}

/** 故事頁：照原型的順序，沒有資料的那一頁不出（新朋友另走新朋友那一頁，不進故事） */
export type Slide = "cover" | "firstDay" | "replies" | "cards" | "top" | "latest" | "checkin" | "badges" | "author" | "title" | "summary";
export function storySlides(r: YearReport): Slide[] {
  const has: Record<Slide, boolean> = {
    cover: true, firstDay: !!r.firstChatDay, replies: r.turns > 0, cards: r.cards > 0, top: r.topCards.length > 0,
    latest: !!r.latestChatAt, checkin: r.checkinDays > 0, badges: r.badges > 0, author: !!r.author && r.author.turns > 0,
    title: true, summary: true,
  };
  return (Object.keys(has) as Slide[]).filter((k) => has[k]);
}

/** 第一次聊天到數字截止那天（不含）共幾天：9/17 到 12/31 是 105 天 */
export function daysTogether(firstChatDay: string | null): number {
  const from = firstChatDay ? Date.parse(`${firstChatDay}T00:00:00Z`) : NaN;
  const to = Date.parse(`${XMAS_2026.yearReport.cutoff.slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(from) ? Math.max(1, Math.round((to - from) / 86_400_000)) : 0;
}

/** 平均每天幾次（≥1，取整數），不到一天一次時改成每幾天一次；只回數字，句子在語系檔 */
export function replyPace(turns: number, days: number): { perDay: number } | { everyDays: number } | null {
  if (turns <= 0 || days <= 0) return null;
  return turns >= days ? { perDay: Math.round(turns / days) } : { everyDays: Math.round(days / turns) };
}

/** 稱號占比：不到 1% 寫 <1%，其他四捨五入到整數百分比；稀有（≤25%）用「只有」的說法 */
export function shareLabel(share: number | null, locale: string): { text: string; rare: boolean } | null {
  if (share === null || !Number.isFinite(share)) return null;
  const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
  return { text: share > 0 && share < 0.01 ? `<${pct.format(0.01)}` : pct.format(share), rare: share <= 0.25 };
}

/** 時鐘的指針角度：時針照時刻，分針多轉四圈再停到分鐘 */
export function clockHands(hhmm: string): { hour: number; minute: number } {
  const [h, m] = hhmm.split(":").map(Number);
  return { hour: ((h % 12) + m / 60) * 30, minute: 1440 + m * 6 };
}

export interface PosterData {
  title: YearTitle;
  turns: number;
  cards: number;
  latest: string | null;
  checkinDays: number;
  badges: number;
  /** 成人卡已拿掉；name 為 null＝寫「一張私人卡」，那時也不帶封面 */
  top: { name: string | null; turns: number; cover: string | null }[];
  invite: string | null;
}
/** 海報上的東西：只有數字、公開卡的卡名與封面、邀請碼 */
export function posterData(r: YearReport, invite: string | null, timeZone?: string): PosterData {
  return {
    title: r.title, turns: r.turns, cards: r.cards, latest: latestClock(r.latestChatAt, timeZone), checkinDays: r.checkinDays, badges: r.badges,
    top: r.topCards.filter((c) => !c.adult).map((c) => ({ name: c.private ? null : c.name, turns: c.turns, cover: c.private ? null : c.cover })),
    invite,
  };
}

/** 海報與總結卡上的蘇綺：換圖只改這一行 */
export const POSTER_MASCOT = "/skins/xmas/suki.webp";
/** 總結卡與海報的背景 */
export const POSTER_ART = { kv: "/skins/xmas/red/kv.webp", bow: "/skins/xmas/bow.webp" } as const;

/** 海報上的字，頁面照介面語言組好再交給畫布 */
export interface PosterCopy {
  brand: string;
  kicker: string;
  title: string;
  why: string;
  /** 最多六格，兩欄三列 */
  stats: { label: string; value: string }[];
  topLabel: string;
  top: { name: string; cover: string | null; others: string } | null;
  footer: string;
}
/** 畫布用的字體（CSS font-family 字串，含後備） */
export interface PosterFonts { serif: string; sans: string; numerals: string }

export const POSTER = { width: 1080, height: 1920 } as const;

function image(src: string, cors = false): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (cors) img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("poster_art_unavailable"));
    img.src = src;
  });
}

function rounded(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** 畫 1080×1920 的海報（總結卡的樣子）；畫布、字體或美術任何一樣不行就丟錯，頁面寫重試。封面讀不到就不放封面。 */
export async function drawPoster(copy: PosterCopy, fonts: PosterFonts): Promise<Blob> {
  const { width: W, height: H } = POSTER;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("poster_canvas_unavailable");
  // 自帶的字型要先載好，否則第一次畫會落在後備字型
  const sample = [copy.brand, copy.kicker, copy.title, copy.why, copy.topLabel, copy.top?.name ?? "", ...copy.stats.map((s) => s.label)].join("");
  await Promise.all([
    document.fonts?.load(`900 120px ${fonts.serif}`, sample),
    document.fonts?.load(`italic 800 88px ${fonts.numerals}`, "0123456789:,."),
  ].map((p) => Promise.resolve(p).catch(() => undefined)));
  await document.fonts?.ready;
  const [kv, bow, suki, cover] = await Promise.all([
    image(POSTER_ART.kv), image(POSTER_ART.bow), image(POSTER_MASCOT),
    copy.top?.cover ? image(copy.top.cover, true).catch(() => null) : Promise.resolve(null),
  ]);
  const font = (spec: string) => { ctx.font = spec; };
  /** 一行放不下就縮字，最小到 min */
  const fit = (text: string, make: (size: number) => string, size: number, max: number, min: number) => {
    for (font(make(size)); size > min && ctx.measureText(text).width > max; size -= 2) font(make(size - 2));
  };
  /** 還是放不下就截斷加刪節號 */
  const clip = (text: string, max: number) => {
    if (ctx.measureText(text).width <= max) return text;
    const chars = [...text];
    while (chars.length && ctx.measureText(chars.join("") + "…").width > max) chars.pop();
    return chars.join("") + "…";
  };
  const cream = "#fff4de", soft = "rgba(255,244,222,0.78)", gold = "#ffe3a0";

  // 背景：紅色主視覺鋪滿，壓暗
  const cover0 = Math.max(W / kv.width, H / kv.height);
  ctx.drawImage(kv, W * 0.5 - kv.width * cover0 * 0.72, (H - kv.height * cover0) / 2, kv.width * cover0, kv.height * cover0);
  ctx.fillStyle = "rgba(10,4,4,0.5)";
  ctx.fillRect(0, 0, W, H);

  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "rgba(255,244,222,0.9)";
  font(`700 34px ${fonts.sans}`);
  ctx.fillText(clip(copy.brand, W - 120), 60, 110);

  // 總結卡
  const x = 54, y = 160, w = W - 108, h = H - 300, r = 56, pad = 64, inner = w - pad * 2;
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.55)";
  ctx.shadowBlur = 80;
  ctx.shadowOffsetY = 30;
  rounded(ctx, x, y, w, h, r);
  const sheet = ctx.createLinearGradient(x, y, x + w * 0.35, y + h);
  sheet.addColorStop(0, "#8e1424");
  sheet.addColorStop(0.6, "#5a0b16");
  sheet.addColorStop(1, "#3a0710");
  ctx.fillStyle = sheet;
  ctx.fill();
  ctx.restore();
  ctx.save();
  rounded(ctx, x, y, w, h, r);
  ctx.lineWidth = 3;
  ctx.strokeStyle = "rgba(246,207,115,0.45)";
  ctx.stroke();
  ctx.clip();
  ctx.translate(x + w - 120, y + 110);
  ctx.rotate((18 * Math.PI) / 180);
  ctx.drawImage(bow, -230, -230, 460, 460);
  ctx.restore();

  ctx.fillStyle = "#ffb7c5";
  font(`500 40px ${fonts.sans}`);
  ctx.fillText(clip(copy.kicker, inner - 260), x + pad, y + 130);
  fit(copy.title, (s) => `900 ${s}px ${fonts.serif}`, 128, inner - 200, 64);
  const titleGold = ctx.createLinearGradient(0, y + 160, 0, y + 290);
  titleGold.addColorStop(0, "#fff1c1");
  titleGold.addColorStop(0.45, "#f6cf73");
  titleGold.addColorStop(1, "#c98a2b");
  ctx.fillStyle = titleGold;
  ctx.fillText(clip(copy.title, inner - 200), x + pad, y + 280);
  ctx.fillStyle = soft;
  fit(copy.why, (s) => `500 ${s}px ${fonts.sans}`, 36, inner, 26);
  ctx.fillText(clip(copy.why, inner), x + pad, y + 350);

  const colW = inner / 2;
  copy.stats.slice(0, 6).forEach((s, i) => {
    const cx = x + pad + (i % 2) * colW, cy = y + 450 + Math.floor(i / 2) * 170;
    ctx.fillStyle = gold;
    fit(s.value, (n) => `italic 800 ${n}px ${fonts.numerals}`, 92, colW - 30, 48);
    ctx.fillText(clip(s.value, colW - 30), cx, cy + 80);
    ctx.fillStyle = soft;
    font(`500 32px ${fonts.sans}`);
    ctx.fillText(clip(s.label, colW - 30), cx, cy + 128);
  });

  const sukiW = w * 0.44, sukiH = (sukiW * suki.height) / suki.width;
  const sukiX = x + w - sukiW + 14, sukiY = y + h - sukiH + 18;
  /** 落到蘇綺高度的那幾行，寬度只到她左邊 */
  const beside = (left: number, base: number, full: number) => (base - 30 > sukiY ? Math.min(full, sukiX + sukiW * 0.18 - left) : full);
  if (copy.top) {
    const ty = y + 1000;
    let tx = x + pad;
    if (cover) {
      const cw = 150, ch = 200;
      ctx.save();
      rounded(ctx, tx, ty, cw, ch, 20);
      ctx.clip();
      const s = Math.max(cw / cover.width, ch / cover.height);
      ctx.drawImage(cover, tx + (cw - cover.width * s) / 2, ty + (ch - cover.height * s) / 2, cover.width * s, cover.height * s);
      ctx.restore();
      rounded(ctx, tx, ty, cw, ch, 20);
      ctx.lineWidth = 5;
      ctx.strokeStyle = "#f6cf73";
      ctx.stroke();
      tx += cw + 36;
    }
    const tw = x + w - pad - tx;
    ctx.fillStyle = gold;
    font(`700 34px ${fonts.sans}`);
    ctx.fillText(clip(copy.topLabel, tw), tx, ty + 60);
    ctx.fillStyle = cream;
    fit(copy.top.name, (s) => `900 ${s}px ${fonts.serif}`, 56, tw, 36);
    ctx.fillText(clip(copy.top.name, tw), tx, ty + 130);
    if (copy.top.others) {
      ctx.fillStyle = soft;
      font(`500 30px ${fonts.sans}`);
      ctx.fillText(clip(copy.top.others, beside(tx, ty + 182, tw)), tx, ty + 182);
    }
  }

  ctx.fillStyle = soft;
  font(`500 32px ${fonts.sans}`);
  ctx.fillText(clip(copy.footer, w - pad - sukiW), x + pad, y + h - 70);
  ctx.save();
  rounded(ctx, x, y, w, h, r);
  ctx.clip();
  ctx.shadowColor = "rgba(0,0,0,0.4)";
  ctx.shadowBlur = 40;
  ctx.shadowOffsetY = 20;
  ctx.drawImage(suki, sukiX, sukiY, sukiW, sukiH);
  ctx.restore();

  return new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("poster_export_failed"))), "image/png"));
}

/** 海報做好或沒做好：只送成功或失敗，不帶內容；記不到也不影響使用者 */
export function recordPoster(token: string, ok: boolean): void {
  void communityRequest("/me/year-report/poster", token, "POST", { ok }).catch(() => {});
}
