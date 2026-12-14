<script setup lang="ts">
/**
 * 遊玩場景：走進一個活的世界（ui.md v8 §4.4）。釘住的捲動場景，數值全由 landing-timeline 的 playFrame 算；
 * 這裡只量尺寸、把數值寫到元素上。畫面是美工的藝術表達，不是真實的遊玩介面。
 */
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { artVars, portraitUrl } from "@/lib/landing-art";
import { PLAY_DWELL, STILL, dwell, dwellRun, playFrame } from "@/lib/landing-timeline";
import { edgeMask, useSceneProgress } from "@/lib/use-scene-progress";

const emit = defineEmits<{ seen: [] }>();
const { t } = useI18n();
const root = ref<HTMLElement | null>(null);
const { progress, active, still, near, edges } = useSceneProgress(root);
const pinMask = computed(() => edgeMask(still.value ? { top: true, bottom: true } : edges.value));

/** 扇形 9 張、關係圖 6 人（名冊格位 [欄, 列]；名冊 13 位只用前 13 格，其餘是填位） */
const FAN = [[1, 0], [0, 1], [3, 1], [2, 2], [0, 3], [0, 0], [3, 0], [2, 1], [1, 2]] as const;
const REL_NODES = [
  { c: 1, r: 0, x: 20, y: 31 }, { c: 0, r: 0, x: 52, y: 20 }, { c: 2, r: 0, x: 82, y: 37 },
  { c: 3, r: 0, x: 14, y: 80 }, { c: 1, r: 1, x: 50, y: 82 }, { c: 2, r: 1, x: 84, y: 85 },
] as const;
type Kind = "ally" | "foe" | "mentor";
const REL_LINES: { d: string; kind: Kind; x: number; y: number }[] = [
  { d: "M20 22 L52 14", kind: "ally", x: 36, y: 25 }, { d: "M52 14 L82 26", kind: "foe", x: 67, y: 28 },
  { d: "M20 22 L14 56", kind: "mentor", x: 17, y: 55 }, { d: "M82 26 L84 60", kind: "ally", x: 83, y: 61 },
  { d: "M14 56 L50 58", kind: "ally", x: 32, y: 81 }, { d: "M50 58 L84 60", kind: "foe", x: 67, y: 84 },
  { d: "M52 14 L50 58", kind: "mentor", x: 51, y: 51 },
];
const HIST = 5;
const OPTIONS = 3;
/** 兩位說話者的大立繪（名冊單張） */
const SPEAKERS = [1, 2] as const;

// 從視窗大小起算，不用預設的桌機尺寸：快速跳進場景時第一格就是這個螢幕的版面
const W = ref(typeof window === "undefined" ? 1280 : window.innerWidth);
const H = ref(typeof window === "undefined" ? 800 : window.innerHeight);
// 畫格照釘住區塊的實際高度算：有系統列安全區時它比視窗矮
const pinHeight = () => root.value?.querySelector<HTMLElement>(".pin")?.clientHeight || window.innerHeight;
const narrow = computed(() => W.value <= 760);
watch(active, (on) => {
  if (on && root.value) {
    W.value = root.value.clientWidth;
    H.value = pinHeight();
  }
});
const q = computed(() => (still.value ? STILL.play : dwell(progress.value, PLAY_DWELL)));
const f = computed(() => {
  // 進度每變一次順便更新尺寸：視窗縮放或手機網址列收合時，下一個畫格就對齊（不等相交回報）
  void active.value;
  if (root.value) {
    W.value = root.value.clientWidth || window.innerWidth;
    H.value = pinHeight();
  }
  return playFrame(q.value, {
    W: W.value, H: H.value, cardH: H.value * (narrow.value ? 0.4 : 0.46),
    fan: FAN.length, hist: HIST, relNodes: REL_NODES.length, relLines: REL_LINES.length, options: OPTIONS,
  });
});
// 看到終態才記一次；要求場景正在視窗裡，降低動態（不釘住、進度一開始就是 1）時才不會一載入就記
let seenOnce = false;
watch([progress, active], ([p, on]) => {
  if (!seenOnce && on && p >= 0.9) {
    seenOnce = true;
    emit("seen");
  }
});

const height = computed(() => (still.value ? undefined : `${(dwellRun(PLAY_DWELL) + 1) * 100}svh`));
const spec = computed(() => [
  { key: "landing.play.specRoles", n: f.value.stat.roles },
  { key: "landing.play.specLore", n: f.value.stat.lore },
  { key: "landing.play.specOpenings", n: 3 },
  { key: "landing.play.specEndings", n: 8 },
]);
const bar = computed(() => t(`landing.play.bar${f.value.state}`).split(" | "));
const px = (n: number) => `${n.toFixed(1)}px`;
const cell = (c: number, r: number) => ({ "--c": c, "--r": r });
</script>

<template>
  <section id="play" ref="root" class="scn" :class="{ 'scn--still': still, 'scn--live': active }" :style="{ height }" data-landing-scene="play">
    <p class="sr-only">{{ t("landing.play.sr") }}</p>
    <div class="pin" aria-hidden="true" :style="{ ...(near ? { '--roster': 'url(/landing/p-roster-768.webp)' } : {}), ...pinMask }">
      <div class="ring">
        <i v-for="(r, i) in f.ring" :key="i" class="ring__card" :class="`ring__card--${i + 1}`" :style="{ ...artVars('p-cover', near), opacity: r.opacity, translate: `${px(r.x)} ${px(r.y)}` }" />
      </div>
      <div class="scene scene--1" :style="{ ...artVars('p-scene-1', near), opacity: f.scene1.opacity, transform: `scale(${f.scene1.scale.toFixed(3)})` }" />
      <div class="scene scene--2" :style="{ ...artVars('p-scene-2', near), opacity: f.scene2.visible ? 1 : 0, clipPath: `circle(${px(f.scene2.radius)} at 14% 88%)` }" />
      <div class="shade" />
      <i class="cover" :style="{ ...artVars('p-cover', near), '--cw': px(H * (narrow ? 0.4 : 0.46) * 0.75), opacity: f.cover.opacity, transform: `scale(${f.cover.scale.toFixed(3)})`, filter: f.cover.blur ? `blur(${f.cover.blur.toFixed(1)}px)` : undefined }" />
      <div class="hint" :style="{ opacity: f.hint }">{{ t("landing.play.hint") }}</div>

      <div class="stat glass-row" :style="{ opacity: f.stat.opacity }">
        <i18n-t v-for="m in spec" :key="m.key" :keypath="m.key" tag="span" scope="global"><template #n><b>{{ m.n }}</b></template></i18n-t>
      </div>
      <div class="fan" :style="{ opacity: f.fan.opacity }">
        <i v-for="(c, i) in f.fan.cards" :key="i" class="fan__card" :style="{ ...cell(FAN[i][0], FAN[i][1]), opacity: c.opacity, transform: `rotate(${c.rotate.toFixed(1)}deg) translateY(${c.y.toFixed(0)}%)` }" />
      </div>
      <div class="hist" :style="{ opacity: f.hist.opacity, '--hl': f.hist.line.toFixed(3) }">
        <i class="hist__line" />
        <div v-for="(o, i) in f.hist.nodes" :key="i" class="hist__node" :style="{ opacity: o }">
          <u /><b>{{ t(`landing.play.hist${i + 1}Year`) }}</b><span>{{ t(`landing.play.hist${i + 1}Event`) }}</span>
        </div>
      </div>

      <div class="rel" :style="{ opacity: f.rel.opacity }">
        <svg viewBox="0 0 100 70" preserveAspectRatio="none">
          <path v-for="(l, i) in REL_LINES" :key="i" :class="l.kind" :d="l.d" pathLength="1" :style="{ strokeDashoffset: f.rel.lines[i].dash.toFixed(3) }" />
        </svg>
        <span v-for="(l, i) in REL_LINES" :key="`l${i}`" class="rel__label" :class="l.kind" :style="{ left: `${l.x}%`, top: `${l.y}%`, opacity: f.rel.lines[i].label }">{{ t(`landing.play.${l.kind}`) }}</span>
        <i v-for="(n, i) in REL_NODES" :key="`n${i}`" class="rel__node" :style="{ ...cell(n.c, n.r), left: `${n.x}%`, top: `${n.y}%`, opacity: f.rel.nodes[i].opacity, transform: `scale(${f.rel.nodes[i].scale.toFixed(3)})` }" />
        <span class="rel__cap">{{ t(`landing.play.rel${f.rel.caption + 1}`) }}</span>
      </div>

      <div class="map" :style="{ ...artVars('p-map', near), opacity: f.map.opacity, transform: `translateX(${f.map.x.toFixed(0)}px)` }">
        <em v-for="(k, i) in ['a', 'b', 'c']" :key="k" class="map__pin" :class="[`map__pin--${k}`, { 'map__pin--on': i === 0 && f.map.picked }]" />
        <span class="map__cap">{{ t("landing.play.mapCaption") }}</span>
      </div>

      <div class="stand" :style="{ opacity: f.stand.opacity, transform: `translateX(${f.stand.x.toFixed(0)}px)` }">
        <img v-if="near" class="stand__art" :src="portraitUrl(SPEAKERS[0])" alt="" :style="{ opacity: f.stand.first.opacity, transform: `translateX(${f.stand.first.x.toFixed(0)}px)` }" />
        <img v-if="near" class="stand__art" :src="portraitUrl(SPEAKERS[1])" alt="" :style="{ opacity: f.stand.second.opacity, transform: `translateX(${f.stand.second.x.toFixed(0)}px)` }" />
        <span class="stand__name">{{ t(`landing.play.speaker${f.state}`) }}</span>
      </div>
      <div class="check" :style="{ opacity: f.check }">{{ t("landing.play.check") }}<em>{{ t("landing.play.checkOk") }}</em></div>
      <div class="end" :style="{ opacity: f.end }">
        <span>{{ t("landing.play.end") }}</span>
        <div class="end__dots"><i v-for="i in 8" :key="i" :class="{ on: i <= 3 }" /></div>
      </div>
      <div class="dawn" :style="{ opacity: f.dawn.opacity, '--r': px(f.dawn.radius) }" />

      <div class="hud">
        <div class="hud__bar" :style="{ opacity: f.bar }"><span v-for="item in bar" :key="item">{{ item }}</span></div>
        <div class="scroll" :style="{ '--t': f.scroll.toFixed(3) }">
          <i class="scroll__rod scroll__rod--l" /><p class="scroll__text">{{ t(`landing.play.story${f.state}`) }}</p><i class="scroll__rod scroll__rod--r" />
        </div>
        <div class="opts">
          <span v-for="(o, i) in f.options" :key="i" class="opt" :class="{ 'opt--on': o.on }" :style="{ opacity: o.opacity }">{{ t(`landing.play.opt${i + 1}`) }}</span>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.scn { position: relative; }
.pin {
  position: sticky; top: env(safe-area-inset-top, 0px); height: 100vh;
  /* App 全螢幕（edge-to-edge）時系統列疊在網頁上：釘在狀態列下、手勢列上，場景裡的字才不會被蓋住 */
  height: calc(100svh - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px)); overflow: hidden; isolation: isolate;
  background: var(--lp-bg); container-type: inline-size;
}
.scn--still .pin { position: relative; }
.scn--live .scene, .scn--live .cover, .scn--live .fan__card, .scn--live .stand__art { will-change: transform, opacity; }

.ring { position: absolute; inset: 0; z-index: 1; pointer-events: none; }
.ring__card {
  position: absolute; width: 15%; aspect-ratio: 3 / 4; border-radius: 12px;
  background: var(--art) center / cover no-repeat, var(--lp-cream-2);
  box-shadow: 0 0 0 2px #fff, var(--lp-soft);
}
.ring__card--1 { left: 6%; top: 8%; } .ring__card--2 { left: 10%; top: 60%; } .ring__card--3 { right: 6%; top: 8%; }
.ring__card--4 { right: 10%; top: 60%; } .ring__card--5 { left: 30%; top: 72%; } .ring__card--6 { right: 30%; top: 72%; }

.scene { position: absolute; inset: -2%; background: var(--art) 50% 55% / cover no-repeat; opacity: 0; }
.scene--2 { transform: none; }
.shade { position: absolute; inset: 0; z-index: 1; background: radial-gradient(110% 80% at 25% 100%, rgba(249, 244, 234, .55), rgba(249, 244, 234, 0) 55%); }
.cover {
  position: absolute; left: 50%; top: 50%; z-index: 2; display: block; height: 46%; aspect-ratio: 3 / 4;
  margin: -23% 0 0 calc(var(--cw, 160px) * -.5); transform-origin: 50% 30%;
  background: var(--art) center / cover no-repeat, var(--lp-cream-2); border-radius: 14px;
  box-shadow: 0 0 0 3px #fff, 0 0 0 5px var(--lp-honey), 0 30px 70px -20px rgba(60, 80, 140, .55);
}
.hint {
  position: absolute; z-index: 3; left: 50%; bottom: 7%; transform: translateX(-50%);
  padding: 10px 16px; border-radius: 999px; font-size: 13px; font-weight: 600; letter-spacing: .14em;
  color: var(--lp-ink); background: var(--lp-glass); box-shadow: var(--lp-glass-edge);
}

.glass-row { display: flex; flex-wrap: wrap; gap: 8px; }
.glass-row > span { white-space: nowrap; padding: 6px 12px; border-radius: 999px; background: var(--lp-glass); box-shadow: var(--lp-glass-edge); color: var(--lp-ink); font-size: 13px; font-weight: 600; }
.stat { position: absolute; z-index: 3; left: clamp(20px, 5cqw, 72px); top: 84px; opacity: 0; }
.stat b { font-family: var(--lp-serif); font-size: 20px; margin-right: 6px; color: var(--lp-coral-ink); }
.fan { position: absolute; z-index: 2; left: 0; right: 0; bottom: 0; height: 60%; pointer-events: none; }
.fan__card, .rel__node {
  background-image: var(--roster); background-size: 400% 400%; background-repeat: no-repeat;
  background-position: calc(var(--c) * 33.3333%) calc(var(--r) * 33.3333%); background-color: var(--lp-cream-2);
}
.fan__card {
  position: absolute; left: calc(50% - 6.5cqw); bottom: -8%; width: 13cqw; aspect-ratio: 3 / 4; border-radius: 12px;
  transform-origin: 50% 190%; box-shadow: 0 0 0 2px #fff, var(--lp-soft);
}
.hist { position: absolute; z-index: 3; left: 50%; top: 150px; transform: translateX(-50%); width: min(760px, 86%); display: flex; justify-content: space-between; pointer-events: none; }
.hist__line { position: absolute; left: 0; right: 0; top: 6px; height: 2px; background: linear-gradient(90deg, transparent, var(--lp-coral), transparent); transform-origin: left; transform: scaleX(var(--hl, 0)); }
.hist__node { position: relative; display: flex; flex-direction: column; align-items: center; gap: 4px; width: 20%; }
.hist__node u { width: 13px; height: 13px; border-radius: 50%; background: #fff; box-shadow: 0 0 0 3px var(--lp-coral); }
.hist__node b, .hist__node span { padding: 2px 8px; border-radius: 999px; background: var(--lp-glass); box-shadow: var(--lp-glass-edge); color: var(--lp-ink); text-align: center; }
.hist__node b { font: 700 15px/1.3 var(--lp-serif); }
.hist__node span { font-size: 13px; }

.rel { position: absolute; z-index: 3; right: 4cqw; top: 15%; width: min(50cqw, 640px); aspect-ratio: 100 / 70; pointer-events: none; }
.rel svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
.rel path { fill: none; stroke-width: 1.3; stroke-linecap: round; stroke-dasharray: 1 1; }
.rel path.ally { stroke: var(--lp-rel-ally); } .rel path.foe { stroke: var(--lp-rel-foe); } .rel path.mentor { stroke: var(--lp-rel-mentor); }
.rel__label { position: absolute; transform: translate(-50%, -50%); padding: 2px 8px; border-radius: 999px; font-size: 12px; font-weight: 700; background: var(--lp-glass); box-shadow: var(--lp-glass-edge); }
.rel__label.ally { color: #8a5a06; } .rel__label.foe { color: var(--lp-rel-foe-ink); } .rel__label.mentor { color: var(--lp-rel-mentor-ink); }
.rel__node { position: absolute; width: 17%; aspect-ratio: 3 / 4; margin: -11% 0 0 -8.5%; border-radius: 8px; box-shadow: 0 0 0 2px #fff, var(--lp-soft); }
.rel__cap { position: absolute; left: 4%; right: 4%; bottom: -52px; padding: 8px 12px; border-radius: 12px; text-align: center; font-size: 14px; line-height: 1.5; color: var(--lp-ink); background: var(--lp-glass); box-shadow: var(--lp-glass-edge); }

.map {
  position: absolute; z-index: 3; right: 5cqw; top: 16%; width: min(44cqw, 560px); aspect-ratio: 16 / 9; border-radius: 12px; overflow: hidden;
  background: var(--art) center / cover no-repeat, var(--lp-cream-2); box-shadow: 0 0 0 3px #fff, var(--lp-soft);
}
.map__pin { position: absolute; width: 16px; height: 16px; margin: -8px 0 0 -8px; border-radius: 50%; background: var(--lp-coral); box-shadow: 0 0 0 3px #fff, 0 0 14px var(--lp-coral); }
/* 白風空港／星光市集／翡翠浮空島（座標取自地圖；開場在白風空港，亮的是它） */
.map__pin--a { left: 18%; top: 54%; } .map__pin--b { left: 60%; top: 31%; } .map__pin--c { left: 79%; top: 64%; }
.map__pin--on { width: 22px; height: 22px; margin: -11px 0 0 -11px; background: var(--lp-honey); box-shadow: 0 0 0 4px #fff, 0 0 24px var(--lp-honey); }
.map__cap { position: absolute; left: 50%; bottom: 10px; transform: translateX(-50%); white-space: nowrap; padding: 4px 12px; border-radius: 999px; font-size: 13px; font-weight: 600; color: var(--lp-ink); background: var(--lp-glass); box-shadow: var(--lp-glass-edge); }

.stand { position: absolute; z-index: 2; right: 3cqw; bottom: 0; height: 80%; aspect-ratio: 3 / 4; pointer-events: none; }
.stand__art { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; object-position: bottom; -webkit-mask-image: linear-gradient(#000 78%, transparent); mask-image: linear-gradient(#000 78%, transparent); }
.stand__name { position: absolute; left: 0; bottom: 8%; padding: 6px 16px; border-radius: 2px 14px 14px 2px; font: 700 18px/1 var(--lp-serif); color: var(--lp-ink); background: var(--lp-glass); box-shadow: var(--lp-glass-edge); }
.check { position: absolute; z-index: 4; left: 46%; top: 34%; white-space: nowrap; padding: 8px 16px; border-radius: 999px; font-size: 14px; font-weight: 600; color: var(--lp-ink); background: var(--lp-glass); box-shadow: var(--lp-glass-edge); }
.check em { font-style: normal; color: #1d8451; margin-left: 6px; }
.end { position: absolute; z-index: 4; left: 50%; top: 84px; transform: translateX(-50%); display: flex; flex-direction: column; align-items: center; gap: 8px; }
.end span { padding: 8px 18px; border-radius: 999px; font-size: 15px; font-weight: 700; color: #2a1c06; background: linear-gradient(90deg, var(--lp-honey), var(--lp-honey-2)); box-shadow: var(--lp-soft); text-align: center; }
.end__dots { display: flex; gap: 7px; }
.end__dots i { width: 9px; height: 9px; border-radius: 50%; background: rgba(42, 37, 64, .25); }
.end__dots i.on { background: var(--lp-coral); }
.dawn {
  position: absolute; inset: 0; z-index: 2; pointer-events: none;
  background: radial-gradient(circle at 14% 88%, rgba(255, 236, 190, 0) calc(var(--r, 0px) - 120px), rgba(255, 246, 220, .95) calc(var(--r, 0px) - 4px), rgba(255, 210, 150, .35) calc(var(--r, 0px) + 30px), rgba(255, 210, 150, 0) calc(var(--r, 0px) + 110px));
}

.hud { position: absolute; z-index: 3; left: clamp(20px, 5cqw, 72px); bottom: clamp(24px, 7%, 64px); width: min(540px, calc(100% - 40px)); display: flex; flex-direction: column; gap: 12px; }
.hud__bar { display: flex; flex-wrap: wrap; gap: 6px; }
.hud__bar span { padding: 5px 12px; border-radius: 999px; font-size: 13px; font-weight: 600; color: var(--lp-ink); background: var(--lp-glass); box-shadow: var(--lp-glass-edge); }
.scroll { position: relative; --t: 0; filter: drop-shadow(0 14px 22px rgba(60, 80, 140, .3)); }
.scroll__text {
  margin: 0; padding: 16px 24px; border-radius: 4px; font: 400 clamp(16px, 1.75cqw, 20px)/1.7 var(--lp-serif); color: #3a2a14;
  background: radial-gradient(120% 140% at 20% 0%, #fffaf0, #f3e4c2 70%, #e7d1a2); clip-path: inset(0 calc((1 - var(--t)) * 100%) 0 0);
}
.scroll__rod { position: absolute; top: -5px; bottom: -5px; width: 14px; border-radius: 7px; background: linear-gradient(90deg, #c8963e, #f6e2a8 45%, #b8822f); opacity: min(1, calc(var(--t) * 3)); }
.scroll__rod--l { left: -7px; } .scroll__rod--r { left: calc(100% * var(--t) - 7px); }
.opts { display: flex; flex-direction: column; gap: 6px; }
.opt {
  position: relative; padding: 10px 12px 10px 34px; border-radius: 10px; font-size: 15px; font-weight: 600; color: var(--lp-ink);
  background: var(--lp-glass) padding-box, linear-gradient(90deg, #f08a4b, rgba(240, 138, 75, 0)) 0 100% / 100% 1.5px no-repeat; box-shadow: var(--lp-glass-edge);
}
.opt::before { content: "◇"; position: absolute; left: 12px; top: 50%; transform: translateY(-52%); color: #f08a4b; }
.opt--on { background: linear-gradient(90deg, var(--lp-honey), var(--lp-honey-2)); color: #2a1c06; }
.opt--on::before { content: "◆"; color: #b5501a; }

@container (max-width: 760px) {
  .scene, .cover, .ring__card, .map { background-image: var(--art-m); }
  .ring__card { width: 26%; } .ring__card--5, .ring__card--6 { display: none; }
  .ring__card--1 { left: 4%; top: 10%; } .ring__card--3 { right: 4%; top: 10%; }
  .cover { height: 40%; margin-top: -20%; }
  .hud { left: 16px; right: 16px; width: auto; bottom: 20px; }
  .stat { top: 66px; left: 12px; right: 12px; gap: 6px; } .glass-row > span { padding: 4px 10px; font-size: 12px; } .stat b { font-size: 15px; margin-right: 4px; }
  /* 窄螢幕的年表改直向（UI/UX 12/11）：01→100 由上到下，左側一條細線加圓點，年代與一句說明各佔一行、說明最多兩行 */
  .hist { top: 150px; left: 12px; right: 12px; width: auto; transform: none; flex-direction: column; gap: 12px; padding-left: 22px; }
  .hist__line { left: 5px; right: auto; top: 8px; bottom: 8px; width: 2px; height: auto; background: linear-gradient(var(--lp-coral), rgba(224, 71, 106, .2)); transform-origin: top; transform: scaleY(var(--hl, 0)); }
  .hist__node { align-items: flex-start; gap: 6px; width: auto; }
  .hist__node u { position: absolute; left: -22px; top: 5px; width: 10px; height: 10px; }
  .hist__node b { font-size: 12px; }
  .hist__node span { font-size: 12px; text-align: left; border-radius: 10px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .rel { left: 4cqw; right: 4cqw; width: auto; top: 14%; }
  .rel__node { width: 20%; }
  .fan__card { width: 26cqw; left: calc(50% - 13cqw); }
  .map { left: 5cqw; right: 5cqw; width: auto; top: 14%; }
  .stand { height: 52%; right: -4cqw; } .stand__name { font-size: 14px; }
  .check { left: 8%; top: 28%; font-size: 12px; }
  .end { top: 70px; width: 90%; } .end span { font-size: 13px; }
  .opt { font-size: 14px; } .scroll__text { padding: 12px 16px; font-size: 16px; }
}
:lang(ko) .scroll__text, :lang(ko) .opt, :lang(ko) .rel__cap { word-break: keep-all; }
:lang(ja) .scroll__text, :lang(ja) .opt, :lang(ja) .rel__cap { word-break: auto-phrase; }
</style>
