import type { Box, Mask } from '../src/edit/mask';
import type { ReadPixels } from '../src/edit/repair';

/** An RGBA picture drawn by a test: never a real painting. */
export interface Picture {
  w: number;
  h: number;
  data: Uint8ClampedArray;
}
export type Colour = readonly [number, number, number];

/** The same «random» numbers on every run, 0 … 1: a value for each x, y. */
export function noise(x: number, y: number, seed = 1): number {
  let n = Math.imul(x + 374_761, 668_265_263) ^ Math.imul(y + 1_274_126, 1_103_515_245) ^ Math.imul(seed, 987_654_321);
  n = Math.imul(n ^ (n >>> 13), 1_274_126_177);
  return ((n ^ (n >>> 16)) >>> 0) / 2 ** 32;
}

/** A colour varied like brushwork: dabs `dw` × `dh` px, up to `by` levels lighter or darker. */
export function dabs(base: Colour, x: number, y: number, dw = 6, dh = 2, by = 14): Colour {
  const v = (noise(Math.floor(x / dw), Math.floor(y / dh)) - 0.5) * 2 * by + (noise(x, y, 2) - 0.5) * 6;
  return [base[0] + v, base[1] + v, base[2] + v];
}

export function paint(w: number, h: number, at: (x: number, y: number) => Colour): Picture {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) data.set([...at(x, y), 255], (y * w + x) * 4);
  }
  return { w, h, data };
}

export const pixel = (p: Picture, x: number, y: number): number[] => [
  ...p.data.subarray((y * p.w + x) * 4, (y * p.w + x) * 4 + 3),
];

/** Reads a box of the picture as the canvas does: clear outside it, and the mean of the pixels when scaled down. */
export const reader =
  (p: Picture): ReadPixels =>
  (b, s) => {
    const out = new Uint8ClampedArray(b.w * b.h * 4);
    for (let y = 0; y < b.h; y++) {
      for (let x = 0; x < b.w; x++) {
        const px = x + b.x;
        const py = y + b.y;
        if (px < 0 || py < 0 || (px + 0.5) / s >= p.w || (py + 0.5) / s >= p.h) continue;
        const sum = [0, 0, 0];
        let n = 0;
        for (let v = Math.floor(py / s); v < Math.min(p.h, Math.ceil((py + 1) / s)); v++) {
          for (let u = Math.floor(px / s); u < Math.min(p.w, Math.ceil((px + 1) / s)); u++) {
            for (let c = 0; c < 3; c++) sum[c] += p.data[(v * p.w + u) * 4 + c];
            n++;
          }
        }
        out.set([sum[0] / n, sum[1] / n, sum[2] / n, 255], (y * b.w + x) * 4);
      }
    }
    return out;
  };

/** Lays an edit's pixels over the picture. */
export function lay(p: Picture, r: Box & { data: Uint8ClampedArray }): Picture {
  const data = p.data.slice();
  for (let i = 0; i < r.w * r.h; i++) {
    if (r.data[i * 4 + 3]) data.set(r.data.subarray(i * 4, i * 4 + 4), ((Math.floor(i / r.w) + r.y) * p.w + (i % r.w) + r.x) * 4);
  }
  return { ...p, data };
}

/** The mask's pixels in the picture's own coordinates. */
export const covered = (m: Mask): [number, number][] =>
  [...m.data.keys()].filter((i) => m.data[i]).map((i) => [(i % m.w) + m.x, Math.floor(i / m.w) + m.y]);
