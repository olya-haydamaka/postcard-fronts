import type { Edit } from './edit';

/** Whole pixels of a picture: the top left one is x, y. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The pixels a shape covers (1), in a box of the picture. */
export interface Mask extends Box {
  data: Uint8Array;
}

export type Shape = Pick<Edit, 'kind' | 'path' | 'r'>;

/** How many pixels a side of `full` px has at scale `s`: those whose centres lie inside it. */
export const scaledSide = (full: number, s: number): number => Math.max(1, Math.ceil(full * s - 0.5));

/** Covers columns a … b of a row, both in px from the box's left edge: the pixels whose centres lie between them. */
function fillRow(m: Mask, row: number, a: number, b: number): void {
  const from = Math.max(0, Math.ceil(a - 0.5));
  const to = Math.min(m.w, Math.ceil(b - 0.5));
  if (to > from) m.data.fill(1, row * m.w + from, row * m.w + to);
}

/** The rows of the box whose centre lines run between two heights. */
const rowsBetween = (m: Mask, y0: number, y1: number): [number, number] => [
  Math.max(0, Math.ceil(Math.min(y0, y1) - m.y - 0.5)),
  Math.min(m.h, Math.ceil(Math.max(y0, y1) - m.y - 0.5)),
];

/** The inside of a closed outline. Where a free-hand outline crosses itself, every loop counts as inside. */
function fillOutline(m: Mask, path: readonly number[]): void {
  // Per row: where the outline crosses it, and whether going down (1) or up (−1).
  const crossings: [number, number][][] = Array.from({ length: m.h }, () => []);
  for (let i = 0; i < path.length; i += 2) {
    const x0 = path[i];
    const y0 = path[i + 1];
    const x1 = path[(i + 2) % path.length];
    const y1 = path[(i + 3) % path.length];
    const [from, to] = rowsBetween(m, y0, y1);
    for (let row = from; row < to; row++) {
      const x = x0 + ((row + 0.5 + m.y - y0) / (y1 - y0)) * (x1 - x0);
      crossings[row].push([x - m.x, y1 > y0 ? 1 : -1]);
    }
  }
  crossings.forEach((cs, row) => {
    cs.sort((a, b) => a[0] - b[0]);
    let winding = 0;
    for (let i = 0; i + 1 < cs.length; i++) {
      winding += cs[i][1];
      if (winding) fillRow(m, row, cs[i][0], cs[i + 1][0]);
    }
  });
}

/**
 * A round brush drawn from a to b: two discs and the band between them. The shape is convex, so on every row it covers
 * one run of pixels, from the leftmost of its parts to the rightmost.
 */
function fillStroke(m: Mask, ax: number, ay: number, bx: number, by: number, r: number): void {
  const len = Math.sqrt((bx - ax) * (bx - ax) + (by - ay) * (by - ay)) || 1;
  const nx = (-(by - ay) / len) * r;
  const ny = ((bx - ax) / len) * r;
  const [from, to] = rowsBetween(m, Math.min(ay, by) - r, Math.max(ay, by) + r);
  for (let row = from; row < to; row++) {
    const y = row + 0.5 + m.y;
    let lo = Infinity;
    let hi = -Infinity;
    for (const [cx, cy] of [
      [ax, ay],
      [bx, by],
    ]) {
      const d = r * r - (y - cy) * (y - cy);
      if (d < 0) continue;
      lo = Math.min(lo, cx - Math.sqrt(d));
      hi = Math.max(hi, cx + Math.sqrt(d));
    }
    // The band's two long sides; between the discs they reach further out than the discs do.
    for (const side of [1, -1]) {
      const y0 = ay + ny * side;
      const y1 = by + ny * side;
      if ((y0 <= y) === (y1 <= y)) continue;
      const x = ax + nx * side + ((y - y0) / (y1 - y0)) * (bx - ax);
      lo = Math.min(lo, x);
      hi = Math.max(hi, x);
    }
    fillRow(m, row, lo - m.x, hi - m.x);
  }
}

/**
 * The pixels of an iw × ih picture that a shape covers; null when there are none. The box reaches one pixel past the
 * shape wherever the picture does, because the blend reads the paint around the area there. `s` works on a picture
 * scaled by that much (a quick preview, the brush's search).
 */
export function shapeMask(shape: Shape, iw: number, ih: number, s = 1): Mask | null {
  const path = s === 1 ? shape.path : shape.path.map((v) => v * s);
  const r = shape.kind === 'brush' ? Math.max(0.75, shape.r * s) : 0;
  const b = bounds(path);
  const x = Math.max(0, Math.floor(b.x - r) - 1);
  const y = Math.max(0, Math.floor(b.y - r) - 1);
  const w = Math.min(scaledSide(iw, s), Math.ceil(b.x + b.w + r) + 1) - x;
  const h = Math.min(scaledSide(ih, s), Math.ceil(b.y + b.h + r) + 1) - y;
  if (!(w > 0 && h > 0)) return null;
  const m: Mask = { x, y, w, h, data: new Uint8Array(w * h) };
  if (shape.kind === 'patch') fillOutline(m, path);
  else {
    const last = path.length - 2;
    for (let i = 0; i <= last; i += 2) {
      const j = Math.min(i + 2, last);
      if (j > i || last === 0) fillStroke(m, path[i], path[i + 1], path[j], path[j + 1], r);
    }
  }
  return m.data.includes(1) ? m : null;
}

/** Whether a point lies inside a closed outline, by the same rule the outline is filled with. */
export function inOutline(path: readonly number[], x: number, y: number): boolean {
  let winding = 0;
  for (let i = 0; i < path.length; i += 2) {
    const y0 = path[i + 1];
    const y1 = path[(i + 3) % path.length];
    if ((y0 <= y) === (y1 <= y)) continue;
    const at = path[i] + ((y - y0) / (y1 - y0)) * (path[(i + 2) % path.length] - path[i]);
    if (x < at) winding += y1 > y0 ? 1 : -1;
  }
  return winding !== 0;
}

/** The same outline moved by dx, dy. */
export const moved = (path: readonly number[], dx: number, dy: number): number[] =>
  path.map((v, i) => v + (i % 2 ? dy : dx));

/** The smallest box around the points of a path. */
export function bounds(path: readonly number[]): Box {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < path.length; i += 2) {
    x0 = Math.min(x0, path[i]);
    x1 = Math.max(x1, path[i]);
    y0 = Math.min(y0, path[i + 1]);
    y1 = Math.max(y1, path[i + 1]);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
