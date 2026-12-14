import { describe, expect, it } from "vitest";
import { BUILD_END, CREATE_DWELL, OPEN, PLAY_DWELL, STILL, artBox, createFrame, dwell, dwellRun, playFrame, termBox, type Dwell, type TermLine } from "../src/lib/landing-timeline";

const PLAY_SIZE = { W: 1280, H: 800, cardH: 368, fan: 9, hist: 5, relNodes: 6, relLines: 7, options: 3 };
const LINES: TermLine[] = [
  { step: 0, kind: "u" }, { step: 0, kind: "ai" }, { step: 1, kind: "ai" }, { step: 2, kind: "ai" }, { step: 3, kind: "ai" }, { step: 4, kind: "cmd" }, { step: 4, kind: "ok" },
];
const CREATE_SIZE = { W: 1280, H: 800, lines: LINES, people: 24, factions: 5, towns: 8, rels: 18, routes: 3 };
const grid = (n: number) => Array.from({ length: n + 1 }, (_, i) => i / n);

describe("dwell", () => {
  it("matches the scroll lengths in ui.md: play 5.38 (v8) and create 5.71 (v10, step one moves 0.85 and holds 0.4)", () => {
    expect(dwellRun(PLAY_DWELL)).toBeCloseTo(5.38, 5);
    expect(dwellRun(CREATE_DWELL)).toBeCloseTo(5.71, 5);
  });

  it("runs from 0 to 1 and never goes backwards", () => {
    for (const d of [PLAY_DWELL, CREATE_DWELL]) {
      expect(dwell(0, d)).toBe(0);
      expect(dwell(1, d)).toBe(1);
      const xs = grid(600).map((p) => dwell(p, d));
      xs.slice(1).forEach((x, i) => expect(x).toBeGreaterThanOrEqual(xs[i]));
    }
  });

  it("stands still at every stop for exactly its hold, then moves on", () => {
    for (const d of [PLAY_DWELL, CREATE_DWELL]) {
      const run = dwellRun(d);
      let at = 0;
      d.stops.forEach((stop, i) => {
        at += d.move[i];
        expect(dwell(at / run, d)).toBeCloseTo(stop, 9);
        expect(dwell((at + d.hold[i] * 0.5) / run, d)).toBeCloseTo(stop, 9);
        expect(dwell((at + d.hold[i]) / run, d)).toBeCloseTo(stop, 9);
        if (i < d.stops.length - 1) expect(dwell((at + d.hold[i] + 0.01) / run, d)).toBeGreaterThan(stop);
        at += d.hold[i];
      });
    }
  });
});

/** 停留點的畫面：所有不透明度、畫線、展開都是 0 或 1（或刻意的常數，例如變暗的選項 .45），沒有半透明殘影 */
const settled = (value: number, allowed: number[] = []) => [0, 1, ...allowed].some((v) => Math.abs(value - v) < 1e-9);

describe("no half-faded leftovers at any stop", () => {
  it("play", () => {
    for (const q of PLAY_DWELL.stops) {
      const f = playFrame(q, PLAY_SIZE);
      const values: [string, number, number[]?][] = [
        ["hint", f.hint], ["cover", f.cover.opacity], ["scene1", f.scene1.opacity], ["stat", f.stat.opacity],
        ["fan", f.fan.opacity], ...f.fan.cards.map((c, i) => [`fan${i}`, c.opacity] as [string, number]),
        ["hist", f.hist.opacity], ["histLine", f.hist.line], ...f.hist.nodes.map((n, i) => [`hist${i}`, n] as [string, number]),
        ["rel", f.rel.opacity], ...f.rel.nodes.map((n, i) => [`relNode${i}`, n.opacity] as [string, number]),
        ...f.rel.lines.flatMap((l, i) => [[`relLine${i}`, l.dash], [`relLabel${i}`, l.label]] as [string, number][]),
        ["map", f.map.opacity], ["bar", f.bar], ["scroll", f.scroll], ["stand", f.stand.opacity],
        ["speaker1", f.stand.first.opacity], ["speaker2", f.stand.second.opacity], ["check", f.check],
        ...f.options.map((o, i) => [`option${i}`, o.opacity, [0.45]] as [string, number, number[]]),
        ["dawn", f.dawn.opacity], ["end", f.end], ...f.ring.map((r, i) => [`ring${i}`, r.opacity, [0.85]] as [string, number, number[]]),
      ];
      for (const [name, value, allowed] of values) expect(settled(value, allowed), `q=${q} ${name}=${value}`).toBe(true);
      if (q >= 0.235) expect(f.stat.roles === 128 || f.stat.opacity === 0, `q=${q} count`).toBe(true);
    }
  });

  it("create", () => {
    const people = Array.from({ length: 24 }, (_, i) => ({ x: 8 + i * 3.5, y: 60 }));
    for (const q of CREATE_DWELL.stops) {
      const f = createFrame(q, CREATE_SIZE, people);
      expect(f.cursor, `q=${q} still typing`).toBe(-1);
      const values: [string, number][] = [
        ...f.lines.map((l, i) => [`line${i}`, l.progress] as [string, number]),
        ...f.layers.map((v, i) => [`layer${i}`, v] as [string, number]),
        ["title", f.title], ["legend", f.legend], ["gold", f.gold], ["ui", f.ui], ["final", f.final], ["frame", f.fold.frame],
        ...f.people.map((m, i) => [`person${i}`, m.opacity] as [string, number]),
        ...f.rels.map((v, i) => [`rel${i}`, v] as [string, number]),
        ...f.towns.map((v, i) => [`town${i}`, v] as [string, number]),
        ...f.routes.map((v, i) => [`route${i}`, v] as [string, number]),
      ];
      for (const [name, value] of values) expect(settled(value), `q=${q} ${name}=${value}`).toBe(true);
      f.factions.forEach((v, i) => expect(settled(v, [0.9]), `q=${q} faction${i}=${v}`).toBe(true));
    }
  });
});

describe("play scene", () => {
  it("starts on the framed card with its hint and ends on dawn with the ending shown", () => {
    const start = playFrame(0, PLAY_SIZE);
    expect(start.cover).toMatchObject({ scale: 1, opacity: 1, blur: 0 });
    expect(start.hint).toBe(1);
    expect(start.scene2.visible).toBe(false);
    expect(start.state).toBe(0);
    const end = playFrame(STILL.play, PLAY_SIZE);
    expect(end.cover.opacity).toBe(0);
    expect(end.scene2.visible).toBe(true);
    expect(end.end).toBe(1);
    expect(end.state).toBe(3);
    expect(end.options.map((o) => o.on)).toEqual([false, false, true]);
    expect(end.options[0].opacity).toBeCloseTo(0.45, 5);
  });

  it("zooms the card until it covers the screen", () => {
    const f = playFrame(0.12, PLAY_SIZE);
    expect(f.cover.scale * PLAY_SIZE.cardH).toBeGreaterThanOrEqual(PLAY_SIZE.H * 1.4 - 1e-6);
    expect(f.cover.scale * PLAY_SIZE.cardH * 0.75).toBeGreaterThanOrEqual(PLAY_SIZE.W * 1.25 - 1e-6);
  });

  it("shows each beat in its own stretch: scale, relations, map, dialogue, choice", () => {
    const at = (p: number) => playFrame(p, PLAY_SIZE);
    expect(at(0.2).stat.opacity).toBe(1);
    expect(at(0.2).rel.opacity).toBe(0);
    expect(at(0.38).rel.opacity).toBe(1);
    expect(at(0.38).map.opacity).toBe(0);
    expect(at(0.52).map.opacity).toBe(1);
    expect(at(0.7).stand.opacity).toBe(1);
    expect(at(0.7).stand.second.opacity).toBe(1);
    expect(at(0.7).check).toBe(1);
    expect(at(0.5).check).toBe(0);
  });

  it("is a pure function of progress, so scrolling back rewinds", () => {
    expect(playFrame(0.63, PLAY_SIZE)).toEqual(playFrame(0.63, PLAY_SIZE));
    expect(playFrame(0.3, PLAY_SIZE)).toEqual(playFrame(0.3, PLAY_SIZE));
  });
});

describe("create scene", () => {
  it("types one step at a time: nothing at 0, the idea first, the command last", () => {
    const zero = createFrame(0, CREATE_SIZE);
    expect(zero.lines.every((l) => !l.shown)).toBe(true);
    const first = createFrame(BUILD_END / 5 / 4, CREATE_SIZE);
    expect(first.lines.map((l) => l.shown)).toEqual([true, false, false, false, false, false, false]);
    expect(first.cursor).toBe(0);
    const done = createFrame(BUILD_END, CREATE_SIZE);
    expect(done.lines.every((l) => l.shown && l.progress === 1)).toBe(true);
    expect(done.cursor).toBe(-1);
    expect(done.ledger).toEqual([true, true, true, true, true]);
    expect(done.count).toEqual({ people: 128, rels: 260, forts: 18 });
  });

  it("grows the world one layer per step and folds it into a card at the end", () => {
    const mid = createFrame(BUILD_END * 0.5, CREATE_SIZE);
    expect(mid.layers[0]).toBe(1);
    expect(mid.layers[5]).toBe(0);
    const built = createFrame(STILL.create, CREATE_SIZE, [], true);
    expect(built.layers.every((l) => l === 1)).toBe(true);
    expect(built.fold.on).toBe(false);
    expect(built.final).toBe(1);
    expect(built.ui).toBe(1);
    const folded = createFrame(1, CREATE_SIZE);
    expect(folded.fold).toMatchObject({ on: true, scale: 0.5, radius: 26 });
    expect(folded.fold.inset).toBeCloseTo((1280 - 800 * 0.72) / 2, 5);
    expect(folded.ui).toBe(0);
    expect(folded.final).toBe(1);
  });

  it("flies each person in from the left edge to their place", () => {
    const people = Array.from({ length: 24 }, (_, i) => ({ x: 8 + i * 3.5, y: 60 }));
    const before = createFrame(BUILD_END / 5, CREATE_SIZE, people);
    expect(before.people[0]).toMatchObject({ opacity: 0, scale: 0.45 });
    expect(before.people[0].x).toBeLessThan(0);
    const after = createFrame(BUILD_END * 0.4, CREATE_SIZE, people);
    expect(after.people.every((m) => m.opacity === 1 && Math.abs(m.x) < 1e-9 && Math.abs(m.y) < 1e-9)).toBe(true);
  });

  it("fits the 1344×756 frame like cover, centred across on desktop and 60% down", () => {
    expect(artBox(1344, 756)).toEqual({ w: 1344, h: 756, x: 0, y: 0 });
    const wide = artBox(1280, 900);
    expect(wide.x).toBeCloseTo((1280 - wide.w) / 2, 5);
    expect(wide.y).toBeCloseTo((900 - wide.h) * 0.6, 5);
  });

  it("puts the guild tower (72% across the frame) in the middle of a phone screen without leaving a gap", () => {
    const tall = artBox(390, 844);
    expect(tall.h).toBeCloseTo(844, 5);
    expect(tall.x + tall.w * 0.72).toBeCloseTo(195, 5);
    // 夾在邊界內：畫格右緣不會露出空白
    const narrowTall = artBox(700, 400);
    expect(narrowTall.x + narrowTall.w).toBeGreaterThanOrEqual(700 - 1e-9);
    expect(narrowTall.x).toBeLessThanOrEqual(0);
  });
});

describe("create scene opening (ui.md v10 §4.5)", () => {
  /** 步 ① 內部進度 s → 場景進度 */
  const at = (s: number) => (BUILD_END / 5) * s;

  it("opens the terminal in the middle of the screen and types the idea there, from the top", () => {
    const f = createFrame(at(0.2), CREATE_SIZE);
    expect(f.open.dock).toBe(0);
    expect(f.open.term).toMatchObject({ w: 720, h: 320, font: 1.3 });
    expect(f.open.term.x).toBeCloseTo((1280 - 720) / 2, 5);
    expect(f.open.term.y).toBeCloseTo((800 - 320) / 2, 5);
    expect(f.cursor).toBe(0);
    expect(f.lines[0].progress).toBeGreaterThan(0);
    expect(f.lines[1].shown).toBe(false);
    // 世界還沒長：底下是夜空（元件常駐），不是空白
    expect(f.layers[0]).toBe(0);
  });

  it("presses Enter once the idea is typed: the return mark shows and the frame flashes", () => {
    const typed = createFrame(at(OPEN.type[1] + 0.01), CREATE_SIZE);
    expect(typed.lines[0].progress).toBeCloseTo(1, 9);
    expect(typed.open.enterKey).toBe(true);
    const peak = createFrame(at((OPEN.enter[0] + OPEN.enter[1]) / 2), CREATE_SIZE);
    expect(peak.open.flash).toBeCloseTo(1, 5);
    expect(createFrame(at(0.3), CREATE_SIZE).open.flash).toBe(0);
    expect(createFrame(at(0.6), CREATE_SIZE).open.flash).toBe(0);
  });

  it("slides the terminal to the side while the line-art world grows from the centre at the same time", () => {
    const mid = createFrame(at(0.61), CREATE_SIZE);
    expect(mid.open.dock).toBeGreaterThan(0.2);
    expect(mid.open.dock).toBeLessThan(0.8);
    expect(mid.open.grow).toBeGreaterThan(0.2);
    expect(mid.layers[0]).toBe(1);
    expect(mid.open.term.w).toBeLessThan(720);
    expect(mid.open.term.w).toBeGreaterThan(269);
    const docked = createFrame(at(0.75), CREATE_SIZE);
    // 終點與側邊窄條的 CSS 一致：left clamp(14, 2.2%, 32)、top 82、bottom 84、寬 clamp(250, 21%, 292)
    const side = { x: 28.16, y: 82, w: 268.8, h: 800 - 166, font: 1 };
    for (const k of Object.keys(side) as (keyof typeof side)[]) expect(docked.open.term[k], k).toBeCloseTo(side[k], 9);
    expect(docked.open.enterKey).toBe(false);
  });

  it("answers with the AI line only after the terminal has moved aside, then blooms the terrain and the world name", () => {
    expect(createFrame(at(0.66), CREATE_SIZE).lines[1].shown).toBe(false);
    expect(createFrame(at(0.7), CREATE_SIZE).lines[1].shown).toBe(true);
    expect(createFrame(at(0.79), CREATE_SIZE).layers[1]).toBe(0);
    expect(createFrame(at(0.9), CREATE_SIZE).layers[1]).toBeGreaterThan(0);
    expect(createFrame(at(0.77), CREATE_SIZE).title).toBe(0);
    expect(createFrame(at(0.98), CREATE_SIZE).title).toBeCloseTo(1, 9);
  });

  it("on phones opens a little above centre and docks as a bottom HUD no taller than 14% of the screen", () => {
    expect(termBox(0, 390, 800)).toEqual({ x: 16, y: (800 - 300) / 2 - 32, w: 358, h: 300, font: 1.3 });
    const hud = termBox(1, 390, 800);
    expect(hud).toMatchObject({ x: 10, w: 370, font: 1 });
    expect(hud.h).toBeLessThanOrEqual(800 * 0.14);
    expect(hud.y + hud.h).toBe(790);
  });

  it("reduced motion starts on the end state: terminal aside, world whole", () => {
    const f = createFrame(STILL.create, CREATE_SIZE, [], true);
    expect(f.open).toMatchObject({ dock: 1, grow: 1, flash: 0, enterKey: false });
  });
});
