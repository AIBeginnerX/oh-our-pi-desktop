// Each row is a five-bit mask, with the leftmost cell in the high bit.
const alphabet = {
  A: [14, 17, 31, 17, 17],
  B: [30, 17, 30, 17, 30],
  C: [15, 16, 16, 16, 15],
  D: [30, 17, 17, 17, 30],
  E: [31, 16, 30, 16, 31],
  F: [31, 16, 30, 16, 16],
  G: [15, 16, 23, 17, 15],
  H: [17, 17, 31, 17, 17],
  I: [31, 4, 4, 4, 31],
  J: [7, 2, 2, 18, 12],
  K: [17, 18, 28, 18, 17],
  L: [16, 16, 16, 16, 31],
  M: [17, 27, 21, 17, 17],
  N: [17, 25, 21, 19, 17],
  O: [14, 17, 17, 17, 14],
  P: [30, 17, 30, 16, 16],
  Q: [14, 17, 17, 19, 15],
  R: [30, 17, 30, 18, 17],
  S: [15, 16, 14, 1, 30],
  T: [31, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 14],
  V: [17, 17, 17, 10, 4],
  W: [17, 17, 21, 21, 10],
  X: [17, 10, 4, 10, 17],
  Y: [17, 10, 4, 4, 4],
  Z: [31, 2, 4, 8, 31],
};

// Every lit cell is four unit squares, so the ring reads as a dense swarm like the letter does.
function makeParticles(rows: number[]) {
  const squares = rows.flatMap((mask, row) =>
    Array.from({ length: 5 }, (_, col) => col)
      .filter((col) => mask & (16 >> col))
      .flatMap((col) =>
        [-0.5, 0.5].flatMap((dy) =>
          [-0.5, 0.5].map((dx) => ({ x: (col - 2) * 2 + dx, y: (row - 2) * 2 + dy })),
        ),
      ),
  );
  // Ring slots follow each square's own bearing, so squares fly outward instead of through the
  // middle. The radius is a fixed per-slot scatter that leaves the centre hollow.
  const order = squares
    .map((square, index) => ({ index, bearing: Math.atan2(square.y, square.x) }))
    .sort((a, b) => a.bearing - b.bearing || a.index - b.index);
  const slots = new Map(order.map(({ index }, slot) => [index, slot]));
  return squares.map((square, index) => {
    const slot = slots.get(index) ?? 0;
    const noise = Math.sin(slot * 12.9898) * 43758.5453;
    return {
      ...square,
      angle: -Math.PI + (slot * 2 * Math.PI) / squares.length,
      radius: 3.3 + 2.7 * (noise - Math.floor(noise)),
      seed: slot * 2.39996,
    };
  });
}

const letters = new Map(Object.entries(alphabet).map(([key, rows]) => [key, makeParticles(rows)]));
const dot = makeParticles([0, 4, 14, 4, 0]);
const hold = 700;
const scatter = 450;
const swirl = 5300;
const gather = 500;
export const loopMs = hold + scatter + swirl + gather;
/** Side of one square, in the same 14-unit space as the positions. */
export const squareSize = 1;
// Three whole turns per loop, so every square is back on its own bearing when it gathers.
const turnRate = (3 * 2 * Math.PI) / (loopMs - hold);

// Positions are square centres relative to the middle of a 14-unit canvas.
export function frame(letter: string, elapsedMs: number) {
  const particles = letters.get(letter.toUpperCase()) ?? dot;
  const t = ((elapsedMs % loopMs) + loopMs) % loopMs;
  if (t <= hold) return particles.map(({ x, y }) => ({ x, y }));
  const mix = Math.min(1, (t - hold) / scatter, (loopMs - t) / gather);
  const eased = mix * mix * (3 - 2 * mix);
  const rotation = (t - hold) * turnRate;
  return particles.map(({ x, y, angle, radius, seed }) => {
    const bearing = angle + rotation + 0.12 * Math.sin(seed + rotation * 2);
    const reach = radius + 0.3 * Math.cos(seed + rotation * 3);
    return {
      x: x + (Math.cos(bearing) * reach - x) * eased,
      y: y + (Math.sin(bearing) * reach - y) * eased,
    };
  });
}
