import type { Mask } from './mask';
import { typical } from './typical';

/** What a cell of the colour correction is: to be worked out, or known at the area's edge. 0 is outside the area. */
const OPEN = 1;
const KNOWN = 2;
/** Alpha of a pixel that an earlier part of the same repair covered: clean paint for certain, never a letter. */
export const CLEAN = 254;

/** A side of the area where the two paints differ by so much more than elsewhere is an edge in the picture (levels). */
const EDGE = 80;
/** Passes over the finest scale; each coarser one, four times smaller, gets twice as many. */
const SWEEPS = 4;

/** The correction at one scale: w × h cells, a border of outside cells around them, three colours per cell. */
interface Level {
  w: number;
  h: number;
  kind: Uint8Array;
  v: Float32Array;
}

const level = (w: number, h: number): Level => ({
  w,
  h,
  kind: new Uint8Array((w + 2) * (h + 2)),
  v: new Float32Array((w + 2) * (h + 2) * 3),
});

/** Half the size: a cell over any known cell is known, their mean; over open ones alone it is open. */
function halve(f: Level): Level {
  const c = level((f.w + 1) >> 1, (f.h + 1) >> 1);
  const row = f.w + 2;
  for (let y = 0; y < c.h; y++) {
    for (let x = 0; x < c.w; x++) {
      const o = (y + 1) * (c.w + 2) + x + 1;
      const p = (2 * y + 1) * row + 2 * x + 1;
      let known = 0;
      for (let n = 0; n < 4; n++) {
        const q = p + (n & 1) + (n >> 1) * row;
        if (f.kind[q] === KNOWN) {
          known++;
          for (let i = 0; i < 3; i++) c.v[o * 3 + i] += f.v[q * 3 + i];
        } else if (f.kind[q] === OPEN) c.kind[o] = OPEN;
      }
      if (!known) continue;
      c.kind[o] = KNOWN;
      for (let i = 0; i < 3; i++) c.v[o * 3 + i] /= known;
    }
  }
  return c;
}

/** First guess for the open cells: the half-size correction, smoothly enlarged. */
function enlarge(c: Level, f: Level): void {
  const row = c.w + 2;
  for (let y = 0; y < f.h; y++) {
    const cy = ((y >> 1) + 1) * row;
    const ny = cy + (y & 1 ? row : -row);
    for (let x = 0; x < f.w; x++) {
      const o = (y + 1) * (f.w + 2) + x + 1;
      if (f.kind[o] !== OPEN) continue;
      const cx = (x >> 1) + 1;
      const nx = cx + (x & 1 ? 1 : -1);
      // The four nearest cells, the closest one counting most; those outside the area don't count.
      const a = c.kind[cy + cx] ? 9 : 0;
      const b = c.kind[cy + nx] ? 3 : 0;
      const d = c.kind[ny + cx] ? 3 : 0;
      const e = c.kind[ny + nx] ? 1 : 0;
      const sum = a + b + d + e;
      if (!sum) continue;
      for (let i = 0; i < 3; i++) {
        f.v[o * 3 + i] =
          (a * c.v[(cy + cx) * 3 + i] +
            b * c.v[(cy + nx) * 3 + i] +
            d * c.v[(ny + cx) * 3 + i] +
            e * c.v[(ny + nx) * 3 + i]) /
          sum;
      }
    }
  }
}

/** Pulls every open cell towards the mean of its neighbours, `sweeps` times, there and back. */
function relax(l: Level, sweeps: number): void {
  const { kind, v } = l;
  const row = l.w + 2;
  let n = 0;
  for (let i = 0; i < kind.length; i++) if (kind[i] === OPEN) n++;
  const open = new Int32Array(n);
  n = 0;
  for (let i = 0; i < kind.length; i++) if (kind[i] === OPEN) open[n++] = i;
  // A little past the mean: it settles in far fewer sweeps.
  const pull = 1.5;
  for (let s = 0; s < sweeps; s++) {
    for (let j = 0; j < n; j++) {
      const i = open[s & 1 ? n - 1 - j : j];
      const o = i * 3;
      const left = kind[i - 1] ? 1 : 0;
      const right = kind[i + 1] ? 1 : 0;
      const up = kind[i - row] ? 1 : 0;
      const down = kind[i + row] ? 1 : 0;
      const k = left + right + up + down;
      if (!k) continue;
      const u = o - row * 3;
      const d = o + row * 3;
      const part = pull / k;
      // Cells outside the area hold zeros, so they add nothing to the sums.
      v[o] += part * (v[o - 3] + v[o + 3] + v[u] + v[d]) - pull * v[o];
      v[o + 1] += part * (v[o - 2] + v[o + 4] + v[u + 1] + v[d + 1]) - pull * v[o + 1];
      v[o + 2] += part * (v[o - 1] + v[o + 5] + v[u + 2] + v[d + 2]) - pull * v[o + 2];
    }
  }
}

/** Works out the open cells from the known ones, from the coarsest scale down to this one. */
function solve(l: Level, sweeps = SWEEPS): void {
  if (!l.kind.includes(OPEN)) return;
  if (l.w > 1 || l.h > 1) {
    const half = halve(l);
    solve(half, Math.min(64, sweeps * 2));
    enlarge(half, l);
  }
  relax(l, sweeps);
}

/**
 * Fills the masked pixels of `to` with the paint of `from` (both RGBA, the size of the mask's box): the clean paint
 * with its own brushwork, plus a smooth colour correction, so that at the edge it meets the paint around it exactly
 * (seamless cloning, Pérez et al. 2003). The correction is the smoothest one between its values at the edge, where it
 * is known: the paint there minus the clean paint. Odd stretches of the edge, such as a letter crossing it, are left
 * out of it (`typical.ts`), unless they are `CLEAN`. So is a side where something else altogether begins, such as the
 * black beside the canvas: a clean step looks better there than a smear. And so are clear pixels: those beyond the
 * picture's border, or under the rest of a stroke.
 *
 * Returns RGBA with the filled pixels opaque and every other one clear. Saved cards are redrawn from their edits: a
 * change of the result here changes them too (`tests/edit-heal.test.ts` pins it).
 */
export function heal(to: Uint8ClampedArray, from: Uint8ClampedArray, m: Mask): Uint8ClampedArray<ArrayBuffer> {
  const { w, h, data } = m;
  const l = level(w, h);
  const cell = (x: number, y: number) => (y + 1) * (w + 2) + x + 1;

  const xs: number[] = [];
  const ys: number[] = [];
  const diff: number[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (from[i * 4 + 3] < 128) continue;
      if (data[i]) {
        l.kind[cell(x, y)] = OPEN;
        continue;
      }
      if (to[i * 4 + 3] < 128) continue;
      const edge = (x && data[i - 1]) || (x + 1 < w && data[i + 1]) || (y && data[i - w]) || (y + 1 < h && data[i + w]);
      if (!edge) continue;
      xs.push(x);
      ys.push(y);
      for (let c = 0; c < 3; c++) diff.push(to[i * 4 + c] - from[i * 4 + c]);
    }
  }
  const paint = typical(xs, ys, diff, Math.max(6, xs.length / 24));
  const alike = typical(xs, ys, diff, Infinity, EDGE);
  for (let k = 0; k < xs.length; k++) {
    if (!(paint[k] && alike[k]) && to[(ys[k] * w + xs[k]) * 4 + 3] !== CLEAN) continue;
    const o = cell(xs[k], ys[k]);
    l.kind[o] = KNOWN;
    for (let c = 0; c < 3; c++) l.v[o * 3 + c] = diff[k * 3 + c];
  }
  solve(l);

  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = cell(x, y);
      if (l.kind[o] !== OPEN) continue;
      const i = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) out[i + c] = from[i + c] + l.v[o * 3 + c];
      out[i + 3] = 255;
    }
  }
  return out;
}
