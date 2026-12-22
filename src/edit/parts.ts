import { scaledSide, type Box, type Mask } from './mask';

/** A stroke is cut into parts of about so many brush radii, but into no more parts than this. */
const PART = 3;
const MOST_PARTS = 9;

/** The reduced copy the search works on: a part of about this many pixels, no thinner than this, in a square, px. */
const PART_AREA = 1500;
const PART_RADIUS = 2;
const SIDE = 700;

/** The same box in a picture scaled by `s`. Boxes that share a border still do. */
export function scaleBox(b: Box, s: number): Box {
  const x = Math.round(b.x * s);
  const y = Math.round(b.y * s);
  return { x, y, w: Math.round((b.x + b.w) * s) - x, h: Math.round((b.y + b.h) * s) - y };
}

/** The mask's pixels inside a box, with a pixel to spare around them wherever the mask's own box has it. */
export function maskWithin(m: Mask, b: Box): Mask | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const fromX = Math.max(0, b.x - m.x);
  const fromY = Math.max(0, b.y - m.y);
  const toX = Math.min(m.w, b.x + b.w - m.x);
  const toY = Math.min(m.h, b.y + b.h - m.y);
  for (let y = fromY; y < toY; y++) {
    for (let x = fromX; x < toX; x++) {
      if (!m.data[y * m.w + x]) continue;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  }
  if (x1 < x0) return null;
  const x = Math.max(0, x0 - 1);
  const y = Math.max(0, y0 - 1);
  const part: Mask = {
    x: m.x + x,
    y: m.y + y,
    w: Math.min(m.w, x1 + 2) - x,
    h: Math.min(m.h, y1 + 2) - y,
    data: new Uint8Array(0),
  };
  part.data = new Uint8Array(part.w * part.h);
  for (let row = y0; row <= y1; row++) {
    const at = row * m.w;
    part.data.set(m.data.subarray(at + x0, at + x1 + 1), (row - y) * part.w + x0 - x);
  }
  return part;
}

/**
 * Cuts a brush stroke into parts, each of which gets clean paint of its own: a whole signature has hardly any place in
 * a painting that fits it, a letter or two has many. Only boxes that hold some of the stroke, from the top left on.
 */
export function splitStroke(m: Mask, r: number): Box[] {
  let side = PART * r;
  const across = (size: number) => Math.max(1, Math.round(size / side));
  while (across(m.w) * across(m.h) > MOST_PARTS) side *= 1.1;
  const nx = across(m.w);
  const ny = across(m.h);
  const boxes: Box[] = [];
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const x = m.x + Math.round((m.w * i) / nx);
      const y = m.y + Math.round((m.h * j) / ny);
      const box = { x, y, w: m.x + Math.round((m.w * (i + 1)) / nx) - x, h: m.y + Math.round((m.h * (j + 1)) / ny) - y };
      if (maskWithin(m, box)) boxes.push(box);
    }
  }
  return boxes;
}

/**
 * Where to look for a stroke's clean paint in an iw × ih picture, and the scale `s` to look at it. The box is in the
 * pixels of the picture scaled by that.
 */
export function searchArea(m: Mask, r: number, parts: number, iw: number, ih: number): { s: number; box: Box } {
  const area = m.data.reduce((sum, v) => sum + v, 0) / parts;
  const s = Math.min(1, Math.max(Math.sqrt(PART_AREA / area), PART_RADIUS / r));
  const range = (from: number, size: number, full: number): [number, number] => {
    const reach = Math.max(0, (SIDE - size * s) / 2);
    const start = Math.max(0, Math.floor(from * s - reach));
    return [start, Math.min(scaledSide(full, s), Math.ceil((from + size) * s + reach)) - start];
  };
  const [x, w] = range(m.x, m.w, iw);
  const [y, h] = range(m.y, m.h, ih);
  return { s, box: { x, y, w, h } };
}
