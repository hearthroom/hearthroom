import { describe, expect, it } from "vitest";
import { PHONE_COLUMNS, WALL_MIN, columnShift, tileRatio, wallColumns } from "../src/lib/landing-wall";

const ids = (n: number) => Array.from({ length: n }, (_, i) => i);

describe("cover wall layout", () => {
  it("draws no wall below twelve covers", () => {
    expect(wallColumns(ids(WALL_MIN - 1))).toBeNull();
    expect(wallColumns([])).toBeNull();
  });

  it("puts the twelve best-ranked covers in the two columns phones show", () => {
    const cols = wallColumns(ids(30))!;
    const phone = PHONE_COLUMNS.flatMap((c) => cols[c]);
    expect([...phone].sort((a, b) => a - b)).toEqual(ids(12));
  });

  it("fills five columns of six with thirty different covers", () => {
    const cols = wallColumns(ids(30))!;
    expect(cols.map((c) => c.length)).toEqual([6, 6, 6, 6, 6]);
    expect(new Set(cols.flat()).size).toBe(30);
  });

  it("repeats from the top to fill the desktop columns when there are fewer than thirty", () => {
    const cols = wallColumns(ids(14))!;
    expect(cols.map((c) => c.length)).toEqual([6, 6, 6, 6, 6]);
    expect(new Set(cols.flat())).toEqual(new Set(ids(14)));
  });

  it("keeps cover proportions between 1:2 and 5:4, 3:4 until the image loads", () => {
    expect(tileRatio()).toBe(0.75);
    expect(tileRatio(300, 400)).toBe(0.75);
    expect(tileRatio(100, 1000)).toBe(0.5);
    expect(tileRatio(1000, 100)).toBe(1.25);
  });

  it("moves each column with the scroll, never more than 70px", () => {
    expect(columnShift(200, 0.05)).toBe(10);
    expect(columnShift(-5000, 0.09)).toBe(-70);
    expect(columnShift(5000, 0.09)).toBe(70);
  });
});
