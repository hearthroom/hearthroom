/**
 * 介紹頁兩段釘住捲動場景的時間軸（ui.md §4.4、§4.5；任務 2026-12-11-landing-page）。
 *
 * 全部是純函數：捲動進度 p（0–1）→ 每個畫面元素的數值（不透明度、位移、縮放…）。
 * 元件只負責量尺寸與把數值寫上去，所以捲回去會倒退，降低動態時直接給終態。
 *
 * 兩層：
 * 1. 停留段（dwell）：捲動進度先經一張分段線性表換成場景進度 q。每一步有「移動量」（q 往前走）與
 *    「停留量」（q 不動，完整畫面定格），單位是視窗高（owner 12/11 第十次意見：剛長出來就被頂掉）。
 *    表是 ui.md v8 §4.4／§4.5 的兩個常數；調快慢只改表，不改下面的轉場。
 * 2. 轉場表（PLAY、CREATE）：場景進度上每個效果的起訖。每個淡入都在下一個停留點之前完成、
 *    淡出在停留點之後才開始，所以任一停留點的畫面都沒有半透明殘影（測試逐點檢查）。
 */

export type Range = readonly [number, number];

export const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
/** p 在 [a, b] 之間的進度（0–1） */
export const seg = (p: number, [a, b]: Range) => clamp01((p - a) / (b - a));
export const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
/** 淡入 in、淡出 out 的乘積：in 結束前漸亮，out 開始後漸暗 */
export const window01 = (p: number, inR: Range, outR: Range) => seg(p, inR) * (1 - seg(p, outR));
const shift = ([a, b]: Range, d: number): Range => [a + d, b + d];

/** 停留段表：stops 是每個停留點的 q（遞增、最後是 1）；move／hold 是到達該點的捲動量與停住的捲動量（視窗高） */
export interface Dwell {
  stops: readonly number[];
  move: readonly number[];
  hold: readonly number[];
}

/** 遊玩（ui.md v8 §4.4）：規模與年表／關係圖／開局地圖／莉亞／悠真與檢定／三個選項／新場景與結局 */
export const PLAY_DWELL: Dwell = {
  stops: [0.235, 0.42, 0.525, 0.6, 0.665, 0.785, 1],
  move: [0.55, 0.4, 0.22, 0.16, 0.14, 0.26, 0.45],
  hold: [0.45, 0.45, 0.35, 0.45, 0.45, 0.5, 0.55],
};

/** 創作（ui.md v10 §4.5）：五步各停在該步完成，最後收成卡片後定格。步 ① 含終端機在正中打開、縮回側邊，移動拉長到 0.85 */
export const CREATE_DWELL: Dwell = {
  stops: [0.172, 0.344, 0.516, 0.688, 0.86, 1],
  move: [0.85, 0.5, 0.5, 0.5, 0.5, 0.5],
  hold: [0.4, 0.38, 0.38, 0.38, 0.42, 0.4],
};

/** 場景要捲的距離（視窗高）；場景本身的高度 = 這個數 + 1 個視窗高 */
export const dwellRun = (d: Dwell) => d.move.reduce((a, b) => a + b, 0) + d.hold.reduce((a, b) => a + b, 0);

/** 捲動進度 p（0–1）→ 場景進度 q */
export function dwell(p: number, d: Dwell): number {
  let left = clamp01(p) * dwellRun(d);
  let from = 0;
  for (let i = 0; i < d.stops.length; i++) {
    const to = d.stops[i];
    if (left <= d.move[i]) return from + (to - from) * (left / d.move[i]);
    left -= d.move[i];
    if (left <= d.hold[i]) return to;
    left -= d.hold[i];
    from = to;
  }
  return 1;
}

/* ───────────────────────── 遊玩：走進一個活的世界（§4.4） ───────────────────────── */

export const PLAY = {
  hint: [0, 0.03],
  zoom: [0, 0.12],
  ringOut: [0, 0.08],
  ringFade: [0, 0.06],
  coverBlur: [0.07, 0.14],
  coverFade: [0.08, 0.15],
  scene1In: [0.08, 0.16],
  scene1Settle: [0.08, 0.23],
  statIn: [0.12, 0.17],
  statOut: [0.42, 0.48],
  count128: [0.13, 0.22],
  count312: [0.14, 0.23],
  fan: [0.11, 0.19],
  fanStagger: 0.005,
  fanOut: [0.24, 0.3],
  histIn: [0.16, 0.19],
  histOut: [0.3, 0.34],
  histLine: [0.16, 0.22],
  histNode: [0.17, 0.205],
  histStagger: 0.006,
  relIn: [0.26, 0.29],
  relOut: [0.43, 0.47],
  relNode: [0.26, 0.31],
  relNodeStagger: 0.008,
  relPath: [0.3, 0.35],
  relLabel: [0.32, 0.35],
  relLineStagger: 0.01,
  relCaption: [0.31, 0.42],
  mapIn: [0.46, 0.5],
  mapOut: [0.54, 0.58],
  mapPick: 0.52,
  bar: [0.45, 0.51],
  scroll: [0.45, 0.51],
  standIn: [0.54, 0.58],
  standOut: [0.8, 0.84],
  speakerSwap: [0.62, 0.65],
  checkIn: [0.64, 0.66],
  checkOut: [0.74, 0.78],
  opt: [0.7, 0.75],
  optStagger: 0.015,
  optPick: 0.78,
  optDim: [0.84, 0.9],
  sweep: [0.8, 0.9],
  end: [0.92, 0.96],
  /** 狀態列與故事換第幾組字的門檻 */
  states: [0.565, 0.62, 0.84],
} as const;

export interface PlaySize {
  /** 釘住區的寬高 */
  W: number;
  H: number;
  /** 金框卡目前的高度（卡寬 = 高 × .75） */
  cardH: number;
  fan: number;
  hist: number;
  relNodes: number;
  relLines: number;
  options: number;
}

/** 外圈小卡飄出的方向 */
const RING_DX = [-1, -1, 1, 1, -0.5, 0.5];
const RING_DY = [-0.6, 0.5, -0.6, 0.5, -1, 1];

export function playFrame(p: number, s: PlaySize) {
  const P = PLAY;
  const cardW = s.cardH * 0.75;
  const zoomTo = Math.max((s.H * 1.4) / s.cardH, (s.W * 1.25) / cardW);
  const sweep = ease(seg(p, P.sweep));
  const ox = s.W * 0.14;
  const oy = s.H * 0.88;
  const sweepR = Math.hypot(Math.max(ox, s.W - ox), Math.max(oy, s.H - oy)) * 1.08 * sweep;
  const glow = seg(p, P.sweep);
  const swap = ease(seg(p, P.speakerSwap));
  return {
    hint: 1 - seg(p, P.hint),
    cover: {
      scale: 1 + ease(seg(p, P.zoom)) * (zoomTo - 1),
      opacity: 1 - seg(p, P.coverFade),
      blur: seg(p, P.coverBlur) * 12,
    },
    ring: RING_DX.map((dx, i) => {
      const t = seg(p, P.ringOut);
      return { opacity: 0.85 * (1 - seg(p, P.ringFade)), x: dx * t * 160, y: RING_DY[i] * t * 120 };
    }),
    scene1: { opacity: seg(p, P.scene1In), scale: 1.2 - 0.2 * seg(p, P.scene1Settle) },
    stat: { opacity: window01(p, P.statIn, P.statOut), roles: Math.round(128 * ease(seg(p, P.count128))), lore: Math.round(312 * ease(seg(p, P.count312))) },
    fan: {
      opacity: 1 - seg(p, P.fanOut),
      cards: Array.from({ length: s.fan }, (_, i) => {
        const e = ease(seg(p, shift(P.fan, i * P.fanStagger)));
        return { opacity: e, rotate: (i - (s.fan - 1) / 2) * 11 * e, y: (1 - e) * 140 };
      }),
    },
    hist: {
      opacity: window01(p, P.histIn, P.histOut),
      line: seg(p, P.histLine),
      nodes: Array.from({ length: s.hist }, (_, i) => seg(p, shift(P.histNode, i * P.histStagger))),
    },
    rel: {
      opacity: window01(p, P.relIn, P.relOut),
      nodes: Array.from({ length: s.relNodes }, (_, i) => {
        const e = ease(seg(p, shift(P.relNode, i * P.relNodeStagger)));
        return { opacity: e, scale: 0.4 + 0.6 * e };
      }),
      lines: Array.from({ length: s.relLines }, (_, i) => ({
        dash: 1 - seg(p, shift(P.relPath, i * P.relLineStagger)),
        label: seg(p, shift(P.relLabel, i * P.relLineStagger)),
      })),
      caption: Math.min(2, Math.floor(seg(p, P.relCaption) * 3)),
    },
    map: { opacity: window01(p, P.mapIn, P.mapOut), x: (1 - seg(p, P.mapIn)) * 40, picked: p >= P.mapPick },
    bar: seg(p, P.bar),
    scroll: ease(seg(p, P.scroll)),
    stand: {
      opacity: window01(p, P.standIn, P.standOut),
      x: (1 - seg(p, P.standIn)) * 70,
      first: { opacity: 1 - swap, x: -swap * 40 },
      second: { opacity: swap, x: (1 - swap) * 60 },
    },
    check: window01(p, P.checkIn, P.checkOut),
    options: Array.from({ length: s.options }, (_, i) => {
      const picked = i === s.options - 1;
      const o = seg(p, shift(P.opt, i * P.optStagger));
      return { opacity: picked ? o : o * (1 - 0.55 * seg(p, P.optDim)), on: picked && p >= P.optPick };
    }),
    scene2: { visible: sweep > 0, radius: sweepR },
    dawn: { opacity: glow <= 0 ? 0 : glow < 0.9 ? 1 : (1 - glow) * 10, radius: sweepR },
    end: seg(p, P.end),
    /** 狀態列、故事、說話者用第幾組（0–3） */
    state: P.states.filter((t) => p >= t).length,
  };
}

export type PlayFrame = ReturnType<typeof playFrame>;

/* ───────────────────────── 創作：把世界一步一步建起來（§4.5） ───────────────────────── */

/** 五步的打字與長世界佔場景進度 0–BUILD_END，之後收成一張卡 */
export const BUILD_END = 0.86;

export const CREATE = {
  title: { in: [0.78, 0.98], out: [0.1, 0.4] },
  fold: [0.88, 1],
  uiOut: [0.86, 0.94],
  final: [0.95, 1],
} as const;

/**
 * 開場（ui.md v10 §4.5，以步 ① 的進度 s 計）：終端機在畫面正中打開、使用者那句逐字打出，按 Enter（⏎ 與外框亮一下），
 * 接著終端機縮回側邊、同時線稿世界從畫面中心圓形長出，所以任何時刻畫面上都有東西；最後 AI 助手回一行、地形綻放、世界名浮出。
 */
export const OPEN = {
  type: [0.03, 0.42],
  enter: [0.4, 0.56],
  dock: [0.5, 0.72],
  grow: [0.5, 0.8],
  reply: [0.68, 0.74],
  bloom: [0.8, 1],
} as const;

/** 終端機的位置與大小（px，相對釘住區塊）與字級倍數；dock 0＝正中打開，1＝側邊（桌機左側窄條、手機貼底 HUD 條） */
export function termBox(dock: number, W: number, H: number) {
  const phone = W < 760;
  const center = phone
    ? { w: W - 32, h: Math.min(H * 0.42, 300) }
    : { w: Math.min(720, W - 32), h: Math.min(H * 0.44, 320) };
  const c = { x: (W - center.w) / 2, y: (H - center.h) / 2 - (phone ? H * 0.04 : 0), ...center };
  const sideH = Math.min(H * 0.14, 112);
  const side = phone
    ? { x: 10, y: H - 10 - sideH, w: W - 20, h: sideH }
    : { x: Math.min(32, Math.max(14, W * 0.022)), y: 82, w: Math.min(292, Math.max(250, W * 0.21)), h: H - 166 };
  const lerp = (a: number, b: number) => a + (b - a) * dock;
  return { x: lerp(c.x, side.x), y: lerp(c.y, side.y), w: lerp(c.w, side.w), h: lerp(c.h, side.h), font: lerp(1.3, 1) };
}

/** 終端機一行：u＝使用者的話（逐字打出），cmd＝真指令（逐字打出），ai／ok＝輸出（整行出現，數字跟著跑） */
export interface TermLine {
  step: number;
  kind: "u" | "cmd" | "ai" | "ok";
}

export interface CreateSize {
  W: number;
  H: number;
  lines: readonly TermLine[];
  /** 人物牌、勢力光、據點、關係線、路線的數量 */
  people: number;
  factions: number;
  towns: number;
  rels: number;
  routes: number;
}

/** 世界畫格是 1344×756 的 cover 框：所有疊層都放在這個框裡用百分比定位 */
/** 手機（< 760）把圖面這個位置（公會主塔）對齊畫面中心（ui.md v9 §4.5） */
const PHONE_FOCUS = 0.72;

export function artBox(W: number, H: number) {
  const s = Math.max(W / 1344, H / 756);
  const w = 1344 * s;
  const h = 756 * s;
  const x = W < 760 ? Math.min(0, Math.max(W - w, W / 2 - w * PHONE_FOCUS)) : (W - w) * 0.5;
  return { w, h, x, y: (H - h) * 0.6 };
}

/** 人物牌從這裡飛進世界（畫格框的百分比） */
const PEOPLE_FROM = [-4, 52] as const;

export function createFrame(p: number, s: CreateSize, people: readonly { x: number; y: number }[] = [], still = false) {
  const mp = Math.min(1, p / BUILD_END);
  const ti = [0, 1, 2, 3, 4].map((i) => clamp01(mp * 5 - i));
  const perStep = new Map<number, number>();
  const lines = s.lines.map((l) => {
    const n = s.lines.filter((x) => x.step === l.step).length;
    const i = perStep.get(l.step) ?? 0;
    perStep.set(l.step, i + 1);
    // 步 ① 的兩行照開場時間軸：使用者那句在正中打完，AI 助手的回覆等終端機縮回側邊後才出現
    const q = l.step === 0 ? seg(ti[0], l.kind === "u" ? OPEN.type : OPEN.reply) : clamp01(ti[l.step] * n - i);
    return { shown: q > 0, progress: q, typing: (l.kind === "u" || l.kind === "cmd") && q > 0 && q < 1 };
  });
  const box = artBox(s.W, s.H);
  const fold = still ? 0 : seg(p, CREATE.fold);
  const inset = Math.max(0, (s.W - s.H * 0.72) / 2) * ease(seg(fold, [0, 0.5]));
  const shrink = 1 - 0.5 * ease(seg(fold, [0.4, 1]));
  const lift = -ease(seg(fold, [0.4, 1])) * 4;
  const radius = ease(fold) * 26;
  const ui = still ? 1 : 1 - seg(p, CREATE.uiOut);
  const dock = still ? 1 : ease(seg(ti[0], OPEN.dock));
  const enter = seg(ti[0], OPEN.enter);
  return {
    box,
    lines,
    /** 第幾行正在打字（游標） */
    cursor: lines.findIndex((l) => l.typing),
    /** 開場：終端機位置、Enter 的亮光（0→1→0）、⏎ 是否顯示、線稿圓形長出的半徑進度 */
    open: {
      dock,
      term: termBox(dock, s.W, s.H),
      flash: enter > 0 && enter < 1 ? Math.sin(Math.PI * enter) : 0,
      enterKey: ti[0] >= OPEN.type[1] && ti[0] < OPEN.dock[1],
      grow: still ? 1 : ease(seg(ti[0], OPEN.grow)),
    },
    layers: [ti[0] > OPEN.grow[0] || still ? 1 : 0, seg(ti[0], OPEN.bloom), seg(ti[1], [0, 0.5]), seg(ti[2], [0, 0.5]), seg(ti[3], [0, 0.4]), seg(ti[4], [0, 0.5])],
    title: seg(ti[0], CREATE.title.in) * (1 - seg(ti[1], CREATE.title.out)),
    people: Array.from({ length: s.people }, (_, j) => {
      const e = ease(clamp01((ti[1] - (j / s.people) * 0.88) / 0.14));
      const at = people[j] ?? { x: 0, y: 0 };
      return {
        opacity: e,
        x: ((PEOPLE_FROM[0] - at.x) * box.w * (1 - e)) / 100,
        y: ((PEOPLE_FROM[1] - at.y) * box.h * (1 - e)) / 100,
        scale: 0.45 + 0.55 * e,
      };
    }),
    count: { people: Math.round(128 * ease(seg(ti[1], [0, 0.95]))), rels: Math.round(260 * seg(ti[2], [0, 0.95])), forts: Math.round(18 * seg(ti[3], [0, 0.6])) },
    rels: Array.from({ length: s.rels }, (_, i) => 1 - seg(ti[2], [i * 0.03, 0.4 + i * 0.03])),
    legend: seg(ti[2], [0, 0.2]),
    factions: Array.from({ length: s.factions }, (_, i) => seg(ti[3], [i * 0.07, 0.3 + i * 0.07]) * 0.9),
    towns: Array.from({ length: s.towns }, (_, i) => seg(ti[3], [0.05 + i * 0.05, 0.25 + i * 0.05])),
    routes: Array.from({ length: s.routes }, (_, i) => 1 - seg(ti[3], [0.45 + i * 0.1, 0.8 + i * 0.1])),
    spark: 0.7 * ti[3],
    gold: ti[4],
    ledger: [ti[0] > 0.9, ti[1] > 0.9, ti[2] > 0.9, ti[3] > 0.9, ti[4] > 0.5],
    fold: { on: fold > 0, inset, scale: shrink, lift, radius, backdrop: ease(seg(fold, [0, 0.6])), frame: fold > 0 ? seg(fold, [0.25, 0.75]) : 0 },
    ui,
    final: still ? 1 : seg(p, CREATE.final),
  };
}

export type CreateFrame = ReturnType<typeof createFrame>;

/** 降低動態或不釘住時用的終態進度：遊玩到底、創作停在收成卡之前（世界完整、終端機全部打完） */
export const STILL = { play: 1, create: BUILD_END + 0.01 } as const;
