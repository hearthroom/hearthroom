<script setup lang="ts">
/**
 * 創作場景：把世界一步一步建起來（ui.md v8 §4.5）。釘住的捲動場景，數值由 landing-timeline 的 createFrame 算。
 * 終端機是全像科幻風：桌機左側窄條、手機貼底細條只留最後兩行，不擋住世界。
 * 開場（v10）：終端機先在正中打開、打字、按 Enter，再縮回側邊，同時線稿世界從畫面中心長出；底下常駐夜空，任何時刻都不是空白。
 * 只有最後一行是真指令（與 cli/docs 一致），其餘是 AI 助手的進度輸出。
 */
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink } from "vue-router";
import { artVars } from "@/lib/landing-art";
import { CREATE_DWELL, STILL, createFrame, dwell, dwellRun, type TermLine } from "@/lib/landing-timeline";
import { edgeMask, useSceneProgress } from "@/lib/use-scene-progress";

const props = defineProps<{ playTo: string }>();
const emit = defineEmits<{ seen: []; play: [] }>();
const { t } = useI18n();
const root = ref<HTMLElement | null>(null);
const { progress, active, still, near, edges } = useSceneProgress(root);
const pinMask = computed(() => edgeMask(still.value ? { top: true, bottom: true } : edges.value));

/** 示範卡的代號（真指令裡的卡名；不翻譯） */
const CMD = "$ hearthroom card push starlight-guild --validate";
const LINES: (TermLine & { key?: string; text?: string })[] = [
  { step: 0, kind: "u", key: "landing.make.idea" },
  { step: 0, kind: "ai", key: "landing.make.build1" },
  { step: 1, kind: "ai", key: "landing.make.build2" },
  { step: 2, kind: "ai", key: "landing.make.build3" },
  { step: 3, kind: "ai", key: "landing.make.build4" },
  { step: 4, kind: "cmd", text: CMD },
  { step: 4, kind: "ok", key: "landing.make.ok" },
];
/** 人物落點（畫格框百分比）。名冊目前 13 位（PM 12/11），一人一張不重複，格位依序取名冊的前 13 格 */
const SPOTS = [[8, 62], [20, 58], [32, 60], [44, 64], [56, 70], [68, 68], [80, 70], [92, 72], [18, 48], [40, 52], [64, 56], [88, 50], [46, 82]];
const PEOPLE = SPOTS.map(([x, y], i) => ({ x, y, c: i % 4, r: Math.floor(i / 4) }));
type Kind = "ally" | "foe" | "mentor";
const RELS: { d: string; kind: Kind }[] = [
  ["M107 468 L268 438", "ally"], ["M268 438 L430 453", "foe"], ["M188 529 L349 514", "mentor"], ["M430 453 L672 438", "ally"],
  ["M510 544 L752 529", "foe"], ["M672 438 L913 514", "mentor"], ["M833 574 L1075 529", "ally"], ["M913 514 L1155 468", "foe"],
  ["M1075 529 L1236 544", "mentor"], ["M752 529 L994 589", "ally"], ["M241 362 L537 393", "foe"], ["M537 393 L860 423", "mentor"],
  ["M860 423 L1182 378", "ally"], ["M376 378 L698 378", "foe"], ["M698 378 L1021 408", "mentor"], ["M994 589 L1155 468", "ally"],
  ["M349 514 L510 544", "foe"], ["M591 483 L833 574", "mentor"],
].map(([d, kind]) => ({ d, kind: kind as Kind }));
const FACTIONS = [
  { x: 4, y: 40, w: 30, h: 36, color: "rgba(120, 170, 255, .45)" },
  { x: 30, y: 30, w: 28, h: 32, color: "rgba(255, 140, 170, .42)" },
  { x: 60, y: 24, w: 30, h: 34, color: "rgba(255, 205, 110, .45)" },
  { x: 20, y: 62, w: 28, h: 30, color: "rgba(130, 230, 180, .42)" },
  { x: 58, y: 62, w: 26, h: 30, color: "rgba(190, 150, 255, .42)" },
];
const TOWNS = [[70, 22], [66, 52], [78, 60], [88, 54], [56, 76], [22, 60], [40, 60], [12, 72]];
const ROUTES = ["M215 499 C403 302 699 302 914 197", "M753 620 C806 469 860 348 941 227", "M1210 529 C1156 408 1075 302 995 212"];

const W = ref(typeof window === "undefined" ? 1280 : window.innerWidth);
const H = ref(typeof window === "undefined" ? 800 : window.innerHeight);
// 畫格照釘住區塊的實際高度算：有系統列安全區時它比視窗矮
const pinHeight = () => root.value?.querySelector<HTMLElement>(".pin")?.clientHeight || window.innerHeight;
const q = computed(() => (still.value ? STILL.create : dwell(progress.value, CREATE_DWELL)));
const f = computed(() => {
  // 每次算都量（不等相交回報）：快速跳進場景時第一格就要是這個螢幕的版面，終端機開場的位置與大小照它算
  void active.value;
  if (root.value) {
    W.value = root.value.clientWidth || window.innerWidth;
    H.value = pinHeight();
  }
  return createFrame(q.value, { W: W.value, H: H.value, lines: LINES, people: PEOPLE.length, factions: FACTIONS.length, towns: TOWNS.length, rels: RELS.length, routes: ROUTES.length }, PEOPLE, still.value);
});
// 看到終態才記一次；要求場景正在視窗裡，降低動態（不釘住、進度一開始就是 1）時才不會一載入就記
let seenOnce = false;
watch([progress, active], ([p, on]) => {
  if (!seenOnce && on && p >= 0.9) {
    seenOnce = true;
    emit("seen");
  }
});

const height = computed(() => (still.value ? undefined : `${(dwellRun(CREATE_DWELL) + 1) * 100}svh`));
/** 終端機每一行目前的字：打字的行逐字出現，輸出行整行出現、數字跟著跑 */
const lines = computed(() =>
  LINES.map((l, i) => {
    const state = f.value.lines[i];
    const full = l.text ?? (l.key === "landing.make.build2" ? t(l.key, { n: f.value.count.people }) : l.key === "landing.make.build3" ? t(l.key, { n: f.value.count.rels }) : t(l.key!));
    const shown = l.kind === "u" || l.kind === "cmd" ? full.slice(0, Math.floor(Math.min(1, state.progress * 1.15) * full.length)) : full;
    const enter = l.kind === "u" && f.value.open.enterKey ? " ⏎" : "";
    return { kind: l.kind, shown: state.shown, text: l.kind === "u" ? `› ${shown}${enter}` : shown, cursor: f.value.cursor === i };
  }),
);
const visible = computed(() => lines.value.filter((l) => l.shown));
/** 進度方塊：完成一步亮一格（與帳本同步） */
const done = computed(() => f.value.ledger);
const px = (n: number) => `${n.toFixed(1)}px`;
/** 開場時終端機的位置、大小、字級逐格插值；降低動態時交給 CSS（側邊） */
const termStyle = computed(() => {
  const o = f.value.open;
  const base = { opacity: f.value.ui, "--flash": o.flash.toFixed(3), "--settle": (1 - o.dock).toFixed(3) };
  if (still.value) return base;
  const b = o.term;
  return { ...base, left: px(b.x), top: px(b.y), width: px(b.w), height: px(b.h), right: "auto", bottom: "auto", maxHeight: "none", "--fs": b.font.toFixed(3) };
});
/** 線稿從畫面中心長出：中心換算成畫格框的百分比（手機的畫格框偏右） */
const growAt = computed(() => {
  const b = f.value.box;
  return { "--gx": `${(((W.value / 2 - b.x) / b.w) * 100).toFixed(1)}%`, "--gy": `${(((H.value / 2 - b.y) / b.h) * 100).toFixed(1)}%`, "--grow": f.value.open.grow.toFixed(3) };
});
const stage = computed(() => {
  const fold = f.value.fold;
  if (!fold.on) return {};
  return {
    clipPath: `inset(0 ${px(fold.inset)} 0 ${px(fold.inset)} round ${fold.radius.toFixed(0)}px)`,
    transform: `translateY(${fold.lift.toFixed(2)}%) scale(${fold.scale.toFixed(3)})`,
  };
});
</script>

<template>
  <section id="make-scene" ref="root" class="scn" :class="{ 'scn--still': still, 'scn--live': active }" :style="{ height }" data-landing-scene="make">
    <p class="sr-only">{{ t("landing.make.sr") }}</p>
    <div class="pin" :style="{ ...(near ? { '--roster': 'url(/landing/p-roster-768.webp)' } : {}), ...pinMask }">
      <div class="backdrop" aria-hidden="true" :style="{ ...artVars('world-6', near), opacity: f.fold.backdrop }" />
      <div class="stars" aria-hidden="true" :style="{ opacity: f.fold.backdrop }" />
      <div class="stage" aria-hidden="true" :style="stage">
        <div class="art" :style="{ '--aw': px(f.box.w), '--ah': px(f.box.h), '--ax': px(f.box.x), '--ay': px(f.box.y), ...growAt }">
          <div class="night" />
          <div v-for="(o, i) in f.layers" :key="i" class="layer" :class="{ 'layer--bloom': i === 1 && !still, 'layer--grow': i === 0 && !still }" :style="{ ...artVars(`world-${i + 1}` as 'world-1', near), ...(i === 1 && !still ? { opacity: o > 0 ? 1 : 0, '--bloom': o.toFixed(3) } : { opacity: o }) }" />
          <div v-for="(o, i) in f.factions" :key="`f${i}`" class="faction" :style="{ left: `${FACTIONS[i].x}%`, top: `${FACTIONS[i].y}%`, width: `${FACTIONS[i].w}%`, height: `${FACTIONS[i].h}%`, background: `radial-gradient(closest-side, ${FACTIONS[i].color}, transparent)`, opacity: o }" />
          <i v-for="(o, i) in f.towns" :key="`t${i}`" class="town" :style="{ left: `${TOWNS[i][0]}%`, top: `${TOWNS[i][1]}%`, opacity: o }" />
          <svg class="lines" viewBox="0 0 1344 756">
            <path v-for="(r, i) in RELS" :key="`r${i}`" :class="r.kind" :d="r.d" pathLength="1" :style="{ strokeDashoffset: f.rels[i].toFixed(3) }" />
          </svg>
          <svg class="lines routes" viewBox="0 0 1344 756">
            <path v-for="(d, i) in ROUTES" :key="`p${i}`" :d="d" pathLength="1" :style="{ strokeDashoffset: f.routes[i].toFixed(3) }" />
          </svg>
          <i v-for="(m, i) in f.people" :key="`m${i}`" class="person" :style="{ '--c': PEOPLE[i].c, '--r': PEOPLE[i].r, left: `${PEOPLE[i].x}%`, top: `${PEOPLE[i].y}%`, opacity: m.opacity, transform: `translate(${px(m.x)}, ${px(m.y)}) scale(${m.scale.toFixed(3)})` }" />
          <div class="spark" :style="{ opacity: f.spark }" />
          <div class="gold" :style="{ opacity: f.gold }" />
        </div>
      </div>
      <div class="frame" aria-hidden="true" :style="{ opacity: f.fold.frame, left: px(f.fold.inset), right: px(f.fold.inset), borderRadius: `${f.fold.radius.toFixed(0)}px`, transform: f.fold.on ? `translateY(${f.fold.lift.toFixed(2)}%) scale(${f.fold.scale.toFixed(3)})` : undefined }" />

      <div class="title" aria-hidden="true" :style="{ opacity: f.title }">
        <b>{{ t("landing.play.world") }}</b><span>{{ t("landing.make.worldSub1") }}</span><span>{{ t("landing.make.worldSub2") }}</span>
      </div>
      <div class="ledger" aria-hidden="true" :style="{ opacity: f.ui * f.open.dock }">
        <div class="ledger__row" :class="{ on: done[0] }"><i />{{ t("landing.make.ledgerLore") }}<b>{{ t("landing.make.ledgerSet") }}</b></div>
        <div class="ledger__row" :class="{ on: done[1] }"><i />{{ t("landing.make.ledgerPeople") }}<b>{{ f.count.people }} / 128</b></div>
        <div class="ledger__row" :class="{ on: done[2] }"><i />{{ t("landing.make.ledgerRels") }}<b>{{ t("landing.make.ledgerRelsCount", { n: f.count.rels }) }}</b></div>
        <div class="ledger__row" :class="{ on: done[3] }"><i />{{ t("landing.make.ledgerMap") }}<b>{{ t("landing.make.ledgerForts", { n: f.count.forts }) }}</b></div>
        <div class="ledger__row" :class="{ on: done[4] }"><i />{{ t("landing.make.ledgerDone") }}<b>PASS</b></div>
        <div class="ledger__legend" :style="{ opacity: f.legend }">
          <span class="ally">{{ t("landing.play.ally") }}</span><span class="foe">{{ t("landing.play.foe") }}</span><span class="mentor">{{ t("landing.play.mentor") }}</span>
        </div>
      </div>

      <div class="term" :class="{ 'term--docked': f.open.dock >= 0.5 }" :style="termStyle">
        <div class="term__bar"><span>HEARTHROOM · {{ t("landing.make.termTitle") }}</span><em v-for="(d, i) in done" :key="i" :class="{ on: d }" /></div>
        <div class="term__log">
          <span v-for="(l, i) in visible" :key="i" class="term__line" :class="[`term__line--${l.kind}`, { 'term__line--cur': l.cursor, 'term__line--old': i < visible.length - 2 }]">{{ l.text }}</span>
        </div>
      </div>

      <div class="final" :class="{ on: f.final > 0.5 }" :style="{ opacity: f.final }">
        <RouterLink :to="props.playTo" class="btn btn--primary btn--lg lp-primary" :tabindex="f.final > 0.5 ? undefined : -1" data-landing-make-play @click="emit('play')">{{ t("landing.make.play") }}</RouterLink>
      </div>
    </div>
  </section>
</template>

<style scoped>
.scn { position: relative; }
.pin { position: sticky; top: env(safe-area-inset-top, 0px); height: 100vh;
  /* App 全螢幕（edge-to-edge）時系統列疊在網頁上：釘在狀態列下、手勢列上，場景裡的字才不會被蓋住 */
  height: calc(100svh - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px)); overflow: hidden; isolation: isolate; background: var(--lp-bg); container-type: inline-size; }
.scn--still .pin { position: relative; }
.scn--live .stage, .scn--live .layer, .scn--live .person { will-change: transform, opacity; }

.backdrop { position: absolute; inset: -6%; z-index: 0; background: var(--art) 50% 60% / cover no-repeat; filter: blur(36px) saturate(1.2) brightness(1.05); opacity: 0; }
.stars {
  position: absolute; inset: 0; z-index: 0; opacity: 0; animation: lp-twinkle 3.2s ease-in-out infinite alternate;
  background: radial-gradient(2px 2px at 10% 20%, #fff, transparent), radial-gradient(2px 2px at 22% 70%, #fff, transparent), radial-gradient(2.4px 2.4px at 8% 46%, #ffe7a8, transparent),
    radial-gradient(2px 2px at 90% 26%, #fff, transparent), radial-gradient(2.4px 2.4px at 80% 62%, #ffd98a, transparent), radial-gradient(2px 2px at 92% 82%, #fff, transparent);
}
.stage { position: absolute; inset: 0; z-index: 1; }
.art { position: absolute; left: var(--ax, 0); top: var(--ay, 0); width: var(--aw, 100%); height: var(--ah, 100%); }
.layer { position: absolute; inset: 0; background: var(--art) center / 100% 100% no-repeat; opacity: 0; }
/* 第 1→2 格（深藍藍圖→淡色地形）差太多，整片淡入很突兀：改由主塔位置向外的圓形綻放，邊緣羽化 30%（ui.md v9 §4.5） */
.layer--bloom {
  -webkit-mask-image: radial-gradient(circle at 66% 56%, #000 calc(var(--bloom, 0) * 130% - 30%), transparent calc(var(--bloom, 0) * 130%));
  mask-image: radial-gradient(circle at 66% 56%, #000 calc(var(--bloom, 0) * 130% - 30%), transparent calc(var(--bloom, 0) * 130%));
}
/* 開場時世界還沒長出來：底下先是夜色星空（ui.md v10 §4.5，不是白、不是空的） */
.night {
  position: absolute; inset: 0;
  background: radial-gradient(2px 2px at 14% 22%, #fff, transparent), radial-gradient(2px 2px at 30% 68%, #dff6ff, transparent), radial-gradient(2.4px 2.4px at 46% 30%, #ffe7a8, transparent),
    radial-gradient(2px 2px at 62% 76%, #fff, transparent), radial-gradient(2.4px 2.4px at 78% 18%, #dff6ff, transparent), radial-gradient(2px 2px at 88% 58%, #fff, transparent),
    radial-gradient(1.6px 1.6px at 6% 84%, #fff, transparent), radial-gradient(1.6px 1.6px at 54% 8%, #fff, transparent),
    radial-gradient(120% 90% at 50% 40%, #1b2d66, #0a1230 70%);
}
/* 線稿 world-1 從畫面中心以圓形遮罩長出（半徑 0→150%，邊緣羽化 34%） */
.layer--grow {
  -webkit-mask-image: radial-gradient(circle at var(--gx, 50%) var(--gy, 50%), #000 calc(var(--grow, 1) * 150% - 34%), transparent calc(var(--grow, 1) * 150%));
  mask-image: radial-gradient(circle at var(--gx, 50%) var(--gy, 50%), #000 calc(var(--grow, 1) * 150% - 34%), transparent calc(var(--grow, 1) * 150%));
}
.faction { position: absolute; border-radius: 50%; filter: blur(8px); }
.town { position: absolute; width: 12px; height: 12px; margin: -6px 0 0 -6px; border-radius: 50%; background: #fff; box-shadow: 0 0 0 3px rgba(224, 71, 106, .45), 0 0 16px #fff; }
.lines { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
.lines path { fill: none; stroke-width: 3; stroke-linecap: round; stroke-dasharray: 1 1; }
.lines path.ally { stroke: var(--lp-rel-ally); } .lines path.foe { stroke: var(--lp-rel-foe); } .lines path.mentor { stroke: var(--lp-rel-mentor); }
.routes path:nth-child(1) { stroke: var(--lp-rel-mentor); } .routes path:nth-child(2) { stroke: var(--lp-rel-ally); } .routes path:nth-child(3) { stroke: var(--lp-rel-foe); }
.person {
  position: absolute; width: 4.6%; aspect-ratio: 3 / 4; margin: -3% 0 0 -2.3%; border-radius: 6px;
  background: var(--roster) calc(var(--c) * 33.3333%) calc(var(--r) * 33.3333%) / 400% 400% no-repeat, var(--lp-cream-2);
  box-shadow: 0 0 0 1.5px #fff, 0 6px 14px -4px rgba(60, 80, 140, .55);
}
.spark {
  position: absolute; inset: 0; animation: lp-twinkle 2.6s ease-in-out infinite alternate;
  background: radial-gradient(3px 3px at 62% 52%, #fff6dc, transparent), radial-gradient(2px 2px at 48% 60%, #ffd98a, transparent), radial-gradient(3px 3px at 70% 44%, #fff6dc, transparent),
    radial-gradient(2px 2px at 38% 48%, #ffd98a, transparent), radial-gradient(3px 3px at 76% 62%, #fff6dc, transparent), radial-gradient(2px 2px at 56% 38%, #ffd98a, transparent);
}
.gold { position: absolute; inset: 0; mix-blend-mode: screen; background: radial-gradient(70% 60% at 62% 55%, rgba(255, 220, 150, .45), rgba(255, 220, 150, 0) 70%); }
.frame { position: absolute; top: 0; bottom: 0; left: 0; right: 0; z-index: 2; pointer-events: none; opacity: 0; box-shadow: 0 0 0 2px #fff, 0 0 90px rgba(150, 190, 255, .5); }

.title { position: absolute; z-index: 2; left: 42%; top: 17%; display: flex; flex-direction: column; gap: 6px; pointer-events: none; }
.title b { font: 700 clamp(30px, 4cqw, 54px)/1.15 var(--lp-serif); color: #1f3a78; letter-spacing: .04em; text-shadow: 0 0 18px #fff, 0 0 4px #fff; }
.title span { font-size: clamp(13px, 1.4cqw, 17px); letter-spacing: .08em; color: var(--lp-ink); text-shadow: 0 0 10px #fff, 0 0 3px #fff; }

.ledger { position: absolute; z-index: 3; right: clamp(14px, 2.4cqw, 34px); top: 82px; width: 216px; display: flex; flex-direction: column; gap: 6px; }
.ledger__row {
  display: flex; align-items: center; gap: 8px; padding: 7px 12px; border-radius: 999px; font-size: 13px; color: var(--lp-ink-3);
  background: var(--lp-glass); box-shadow: var(--lp-glass-edge); transition: color var(--dur) var(--ease);
}
.ledger__row i { width: 9px; height: 9px; border-radius: 50%; border: 1.5px solid var(--lp-ink-3); flex: none; }
.ledger__row b { margin-left: auto; font-weight: 700; font-variant-numeric: tabular-nums; }
.ledger__row.on { color: var(--lp-ink); }
.ledger__row.on i { background: var(--lp-coral); border-color: var(--lp-coral); }
.ledger__legend { display: flex; gap: 10px; padding: 2px 6px; font-size: 12px; font-weight: 700; }
.ledger__legend span::before { content: ""; display: inline-block; width: 14px; height: 2px; margin-right: 5px; vertical-align: 3px; background: currentColor; }
.ledger__legend .ally { color: var(--lp-rel-ally-ink); } .ledger__legend .foe { color: var(--lp-rel-foe-ink); } .ledger__legend .mentor { color: var(--lp-rel-mentor-ink); }

/* 全像終端機：介紹頁唯一的深色元件 */
.term {
  /* 開場縮回側邊時逐格重排（ui.md §9 唯一例外）：把重排與重繪關在終端機裡 */
  contain: layout paint;
  position: absolute; z-index: 3; left: clamp(14px, 2.2cqw, 32px); top: 82px; bottom: 84px; width: clamp(250px, 21cqw, 292px);
  display: flex; flex-direction: column; overflow: hidden; border-radius: 14px;
  background: linear-gradient(rgba(18, 34, 78, .72), rgba(10, 16, 44, .84));
  -webkit-backdrop-filter: blur(8px) saturate(1.3); backdrop-filter: blur(8px) saturate(1.3);
  /* --flash：按下 Enter 時外框與光暈亮一下 */
  box-shadow: 0 0 0 1px rgba(127, 240, 255, calc(.4 + .6 * var(--flash, 0))), 0 0 calc(24px + 40px * var(--flash, 0)) rgba(127, 240, 255, calc(.25 + .5 * var(--flash, 0))), inset 0 0 calc(18px + 24px * var(--flash, 0)) rgba(127, 240, 255, calc(.12 + .3 * var(--flash, 0)));
}
.term::before { content: ""; position: absolute; inset: 0; pointer-events: none; background: repeating-linear-gradient(rgba(127, 240, 255, .075) 0 1px, transparent 1px 3px); }
.term::after {
  content: ""; position: absolute; left: 0; right: 0; height: 30%; top: -30%; pointer-events: none;
  background: linear-gradient(rgba(127, 240, 255, 0), rgba(127, 240, 255, .1), rgba(127, 240, 255, 0)); animation: lp-sweep 5s linear infinite;
}
.term__bar { display: flex; align-items: center; gap: 4px; padding: 10px 14px; border-bottom: 1px solid rgba(127, 240, 255, .25); font-size: 11px; letter-spacing: .2em; color: #7ff0ff; text-shadow: 0 0 7px rgba(127, 240, 255, .8); }
.term__bar span { margin-right: auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.term__bar em { width: 8px; height: 8px; flex: none; border: 1px solid rgba(127, 240, 255, .6); }
.term__bar em.on { background: #7ff0ff; box-shadow: 0 0 8px #7ff0ff; }
.term__log { flex: 1; min-height: 0; display: flex; flex-direction: column; justify-content: flex-end; gap: 6px; padding: 14px 16px 18px; overflow: hidden; font: 500 calc(13px * var(--fs, 1))/1.7 ui-monospace, SFMono-Regular, Menlo, monospace; color: #c8f8ff; text-shadow: 0 0 7px rgba(127, 240, 255, .6); overflow-wrap: anywhere; }
/* 正中打開時字從頂端往下長，縮回側邊時平順地沉到底（底對齊、舊行往上推出） */
.term__log::after { content: ""; flex: var(--settle, 0) 1 0; }
.term__line { display: block; }
.term__line--u { font: 500 calc(14.5px * var(--fs, 1))/1.6 var(--lp-serif); color: #ffe3a1; text-shadow: 0 0 7px rgba(255, 210, 120, .6); }
.term__line--ai { color: #9fe9f6; }
.term__line--ok { color: #8fffc4; text-shadow: 0 0 7px rgba(143, 255, 196, .6); }
.term__line--cur::after { content: "▍"; color: #7ff0ff; animation: lp-blink 1s steps(2) infinite; }

.final { position: absolute; z-index: 4; left: 0; right: 0; bottom: 7%; display: flex; justify-content: center; pointer-events: none; }
.final.on { pointer-events: auto; }

@container (max-width: 760px) {
  .layer, .backdrop { background-image: var(--art-m); }
  .ledger { display: none; }
  .title { left: 6%; right: 6%; top: 9%; }
  .person { width: 3.6%; margin: -2.4% 0 0 -1.8%; }
  .term { top: auto; left: 10px; right: 10px; bottom: 10px; width: auto; max-height: 14vh; max-height: 14svh; border-radius: 12px; }
  .term__bar { padding: 6px 10px; font-size: 10px; }
  .term__log { padding: 6px 10px 8px; gap: 2px; font-size: calc(12px * var(--fs, 1)); line-height: 1.5; justify-content: flex-start; }
  .term__line--u { font-size: calc(12px * var(--fs, 1)); }
  /* 正中打開時整句都看得到；縮到貼底細條後每行最多兩行、只留最後兩行 */
  .term--docked .term__line { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .term--docked .term__line--old { display: none; }
  .final { bottom: calc(14svh + 24px); }
}
@media (prefers-reduced-motion: reduce) {
  .stars, .spark, .term::after { animation: none; }
  .term::after { display: none; }
}
@keyframes lp-twinkle { from { filter: brightness(.7); } to { filter: brightness(1.3); } }
@keyframes lp-sweep { to { top: 100%; } }
@keyframes lp-blink { 50% { opacity: 0; } }
</style>
