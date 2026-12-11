import { describe, expect, it } from "vitest";
import { BUILD_END, CREATE_STEPS, HOLD, PLAY_STEPS, STILL, artBox, createFrame, pace, playFrame, type TermLine } from "../src/lib/landing-timeline";

const PLAY_SIZE = { W: 1280, H: 800, cardH: 368, fan: 9, hist: 5, relNodes: 6, relLines: 7, options: 3 };
const LINES: TermLine[] = [
  { step: 0, kind: "u" }, { step: 0, kind: "ai" }, { step: 1, kind: "ai" }, { step: 2, kind: "ai" }, { step: 3, kind: "ai" }, { step: 4, kind: "cmd" }, { step: 4, kind: "ok" },
];
const CREATE_SIZE = { W: 1280, H: 800, lines: LINES, people: 24, factions: 5, towns: 8, rels: 18, routes: 3 };
const grid = (n: number) => Array.from({ length: n + 1 }, (_, i) => i / n);

describe("pace", () => {
  it("runs from 0 to 1 and never goes backwards", () => {
    for (const steps of [PLAY_STEPS, CREATE_STEPS]) {
      expect(pace(0, steps)).toBe(0);
      expect(pace(1, steps)).toBe(1);
      const xs = grid(400).map((p) => pace(p, steps));
      xs.slice(1).forEach((x, i) => expect(x).toBeGreaterThanOrEqual(xs[i]));
    }
  });

  it("holds every step at its end for the last share of that step's scroll, so what just grew stays on screen", () => {
    let from = 0;
    for (const end of PLAY_STEPS) {
      const holdStart = from + (end - from) * (1 - HOLD);
      expect(pace(holdStart + 1e-6, PLAY_STEPS)).toBeCloseTo(end, 5);
      expect(pace(end, PLAY_STEPS)).toBeCloseTo(end, 5);
      // 停住之前還在動
      expect(pace(from + (end - from) * (1 - HOLD) * 0.5, PLAY_STEPS)).toBeLessThan(end);
      from = end;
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

  it("fits the 1344×756 frame like cover, centred across and 60% down", () => {
    expect(artBox(1344, 756)).toEqual({ w: 1344, h: 756, x: 0, y: 0 });
    const tall = artBox(390, 844);
    expect(tall.h).toBeCloseTo(844, 5);
    expect(tall.x).toBeCloseTo((390 - tall.w) / 2, 5);
  });
});
