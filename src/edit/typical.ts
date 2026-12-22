/** Colours closer than this to the usual one are never odd by default, whatever the paint around looks like (levels). */
const FLOOR = 24;
/** How many times the usual distance from the middle colour still counts as the paint's own variation. */
const SPREAD = 3;
/** Points looked at around each stretch; more would not change the middle colour. */
const ENOUGH = 120;

function middle(values: Float32Array): number {
  values.sort();
  return values[values.length >> 1];
}

/**
 * Marks (1) the colours that are typical of their stretch of an edge or an area, and leaves the odd ones 0. A letter
 * of the signature that crosses the edge is a short run of colours unlike the rest around it: matched to it, a repair
 * would carry its colour inward as a smear. A real border between two paints covers a good part of its stretch and is
 * kept. `rgb` holds three values per point; `reach` is the length of a stretch, in the unit of `xs` and `ys` (all
 * ≥ 0). A colour closer to the usual one than `floor` is never odd.
 */
export function typical(
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  rgb: ArrayLike<number>,
  reach: number,
  floor = FLOOR,
): Uint8Array {
  const keep = new Uint8Array(xs.length).fill(1);
  const COLS = 1 << 16;
  const cells = new Map<number, number[]>();
  for (let i = 0; i < xs.length; i++) {
    const k = (Math.floor(ys[i] / reach) + 1) * COLS + Math.floor(xs[i] / reach) + 1;
    const cell = cells.get(k);
    if (cell) cell.push(i);
    else cells.set(k, [i]);
  }
  for (const [k, own] of cells) {
    const around: number[] = [];
    for (const row of [-COLS, 0, COLS]) {
      for (const col of [-1, 0, 1]) for (const i of cells.get(k + row + col) ?? []) around.push(i);
    }
    const step = Math.max(1, Math.floor(around.length / ENOUGH));
    const n = Math.ceil(around.length / step);
    const some = new Float32Array(n);
    const mid = [0, 1, 2].map((c) => {
      for (let k = 0; k < n; k++) some[k] = rgb[around[k * step] * 3 + c];
      return middle(some);
    });
    const far = (i: number): number => {
      const r = rgb[i * 3] - mid[0];
      const g = rgb[i * 3 + 1] - mid[1];
      const b = rgb[i * 3 + 2] - mid[2];
      return Math.sqrt(r * r + g * g + b * b);
    };
    for (let k = 0; k < n; k++) some[k] = far(around[k * step]);
    const limit = Math.max(floor, SPREAD * middle(some));
    // They are sorted now: when the first of the last third is over the limit, this is another paint, not a letter.
    if (some[Math.ceil((n * 2) / 3)] > limit) continue;
    for (const i of own) if (far(i) > limit) keep[i] = 0;
  }
  return keep;
}
