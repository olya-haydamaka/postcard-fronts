import type { Edit, Piece } from './edit';
import { CLEAN, heal } from './heal';
import { shapeMask, type Box, type Mask } from './mask';
import { maskWithin, scaleBox, searchArea, splitStroke } from './parts';
import type { findSources } from './source';

/** Reads a box of the picture scaled by `s`, as it is before the edit: RGBA, clear outside the picture. */
export type ReadPixels = (b: Box, s: number) => Uint8ClampedArray;

/** `findSources`, wherever it runs: in a worker for the page, in place for the tests. */
export type Search = (...a: Parameters<typeof findSources>) => Promise<ReturnType<typeof findSources>>;

/** An edit drawn: RGBA of the box, the covered pixels opaque and all others clear. */
export interface Repair extends Box {
  data: Uint8ClampedArray<ArrayBuffer>;
}

/** The part of a mask-sized RGBA buffer under a smaller mask. */
function cut(data: Uint8ClampedArray, m: Mask, part: Mask): Uint8ClampedArray {
  const out = new Uint8ClampedArray(part.w * part.h * 4);
  for (let y = 0; y < part.h; y++) {
    const at = ((y + part.y - m.y) * m.w + part.x - m.x) * 4;
    out.set(data.subarray(at, at + part.w * 4), y * part.w * 4);
  }
  return out;
}

/** Draws an edit of an iw × ih picture, at full size or scaled by `s`; null when it covers no pixel of it. */
export function repair(e: Edit, iw: number, ih: number, read: ReadPixels, s = 1): Repair | null {
  const m = shapeMask(e, iw, ih, s);
  if (!m) return null;
  const { x, y, w, h } = m;
  const out = new Uint8ClampedArray(w * h * 4);
  // Nothing is known of the paint under the shape. Each piece that is covered belongs to the next one's surroundings.
  const now = read(m, s);
  for (let i = 0; i < m.data.length; i++) if (m.data[i]) now[i * 4 + 3] = 0;
  for (const p of e.pieces) {
    const part = maskWithin(m, scaleBox(p, s));
    if (!part) continue;
    const from = { ...part, x: part.x + Math.round(p.dx * s), y: part.y + Math.round(p.dy * s) };
    const done = heal(cut(now, m, part), read(from, s), part);
    for (let i = 0; i < part.data.length; i++) {
      if (!done[i * 4 + 3]) continue;
      const at = ((Math.floor(i / part.w) + part.y - y) * w + (i % part.w) + part.x - x) * 4;
      for (let c = 0; c < 4; c++) now[at + c] = out[at + c] = done[i * 4 + c];
      now[at + 3] = CLEAN;
    }
  }
  return { x, y, w, h, data: out };
}

/** Finds clean paint for a brush stroke, part by part; null when there is no place for it. */
export async function findPieces(
  { path, r }: Pick<Edit, 'path' | 'r'>,
  iw: number,
  ih: number,
  read: ReadPixels,
  search: Search,
): Promise<Piece[] | null> {
  const stroke = { kind: 'brush', path, r } as const;
  const m = shapeMask(stroke, iw, ih);
  if (!m) return null;
  const boxes = splitStroke(m, r);
  const { s, box } = searchArea(m, r, boxes.length, iw, ih);
  const small = shapeMask(stroke, iw, ih, s);
  if (!small) return null;
  const inBox = <T extends Box>(b: T): T => ({ ...b, x: b.x - box.x, y: b.y - box.y });
  const cuts = boxes.map((b) => inBox(scaleBox(b, s)));
  const found = await search(read(box, s), box.w, box.h, inBox(small), cuts);
  if (!found) return null;
  // Back to full size, where a rounded offset must not reach over the picture's border.
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  return boxes.map((b, i) => {
    const part = maskWithin(m, b) ?? b;
    const dx = clamp(Math.round(found[i].dx / s), -part.x, iw - part.x - part.w);
    const dy = clamp(Math.round(found[i].dy / s), -part.y, ih - part.y - part.h);
    return { ...b, dx, dy };
  });
}
