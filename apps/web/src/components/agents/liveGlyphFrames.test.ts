import { expect, it } from "vite-plus/test";
import { frame, loopMs } from "./liveGlyphFrames.ts";

/** The 5x5 cells the squares cover, as rows of 0 and 1. */
function cellsOf(squares: ReadonlyArray<{ x: number; y: number }>) {
  const rows = Array.from({ length: 5 }, () => [0, 0, 0, 0, 0]);
  for (const { x, y } of squares) {
    const row = rows[Math.floor((y + 5) / 2)];
    if (row) row[Math.floor((x + 5) / 2)] = 1;
  }
  return rows.map((row) => row.join(""));
}

it.each([
  ["W", ["10001", "10001", "10101", "10101", "01010"]],
  ["T", ["11111", "00100", "00100", "00100", "00100"]],
] as const)("holds the %s bitmap with four squares per cell", (letter, rows) => {
  const held = frame(letter, 350);
  expect(cellsOf(held)).toEqual([...rows]);
  expect(held).toHaveLength(4 * rows.join("").replaceAll("0", "").length);
});

it.each(["W", "T", "?"])("keeps every %s square through a periodic loop", (letter) => {
  for (const t of [0, 930, 3600, 6700]) {
    expect(frame(letter, t)).toHaveLength(frame(letter, 0).length);
    expect(frame(letter, t + loopMs)).toEqual(frame(letter, t));
  }
});

it.each(["W", "T", "?"])("swirls %s as a ring with a hollow centre", (letter) => {
  for (const t of [1300, 3600, 6200]) {
    for (const { x, y } of frame(letter, t)) {
      expect(Math.hypot(x, y)).toBeGreaterThanOrEqual(2.9);
      expect(Math.hypot(x, y)).toBeLessThanOrEqual(6.4);
    }
  }
});

it("returns each square to its own cell without crossing the middle", () => {
  // Just before the loop ends the squares are almost home, on their own side of the glyph.
  const home = frame("W", 0);
  const nearlyHome = frame("W", loopMs - 40);
  nearlyHome.forEach(({ x, y }, index) => {
    const target = home[index];
    expect(Math.hypot(x - (target?.x ?? 0), y - (target?.y ?? 0))).toBeLessThan(0.5);
  });
});
