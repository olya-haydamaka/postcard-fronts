import { drawBitmap, type Context2d } from '../io/downscale';
import type { Edit } from './edit';
import type { Box } from './mask';
import { repair, type ReadPixels } from './repair';

/**
 * A part of the picture as it is after an edit, at full size: the area the edit covers with some of the picture around
 * it. Drawn over the picture its border never shows, whatever the scale, because the paint on both sides of it is the
 * same. Drawn without that surround, a scaled layer would let the covered signature shine through along its edge.
 */
export interface Layer extends Box {
  cv: HTMLCanvasElement;
}

/** How much of the picture around the covered area belongs to a layer, px. */
const SURROUND = 32;

function canvas(w: number, h: number): CanvasRenderingContext2D {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  // Kept in main memory: reading a canvas back from the graphics card takes longer than the work on its pixels.
  const c = cv.getContext('2d', { willReadFrequently: true });
  if (!c) throw new Error('2D canvas unavailable');
  return c;
}

/** Draws the picture with its layers, in picture pixels at the context's scale; on white, like the card, where it is clear. */
export function drawPicture(c: Context2d, picture: ImageBitmap, layers: readonly Layer[]): void {
  c.fillStyle = '#fff';
  c.fillRect(0, 0, picture.width, picture.height);
  c.drawImage(picture, 0, 0);
  for (const l of layers) c.drawImage(l.cv, l.x, l.y);
}

/** Reads pixels of the picture with its layers. */
export const reader =
  (picture: ImageBitmap, layers: readonly Layer[]): ReadPixels =>
  (b, s) => {
    const c = canvas(b.w, b.h);
    c.imageSmoothingQuality = 'medium';
    c.setTransform(s, 0, 0, s, -b.x, -b.y);
    drawPicture(c, picture, layers);
    return c.getImageData(0, 0, b.w, b.h).data;
  };

/** Draws one edit over the ones before it; null when it covers nothing. */
export function renderEdit(e: Edit, picture: ImageBitmap, below: readonly Layer[]): Layer | null {
  const r = repair(e, picture.width, picture.height, reader(picture, below));
  if (!r) return null;
  const x = Math.max(0, r.x - SURROUND);
  const y = Math.max(0, r.y - SURROUND);
  const w = Math.min(picture.width, r.x + r.w + SURROUND) - x;
  const h = Math.min(picture.height, r.y + r.h + SURROUND) - y;
  const c = canvas(w, h);
  c.setTransform(1, 0, 0, 1, -x, -y);
  drawPicture(c, picture, below);
  const px = c.getImageData(r.x - x, r.y - y, r.w, r.h);
  for (let i = 0; i < r.data.length; i += 4) {
    if (r.data[i + 3]) for (let k = 0; k < 4; k++) px.data[i + k] = r.data[i + k];
  }
  c.putImageData(px, r.x - x, r.y - y);
  return { x, y, w, h, cv: c.canvas };
}

/** The picture and its layers as one bitmap at full size, so that whatever scales it later sees only the result. */
export async function flatten(picture: ImageBitmap, layers: readonly Layer[]): Promise<ImageBitmap> {
  const { width: w, height: h } = picture;
  const flat = await drawBitmap(
    w,
    h,
    (c) => {
      drawPicture(c, picture, layers);
      // A canvas too large for the browser stays empty, without an error. The signature must not come back that way.
      if (c.getImageData(w - 1, h - 1, 1, 1).data[3] !== 255) throw new Error(`No room for a ${w} × ${h} px canvas`);
    },
    { willReadFrequently: true },
  );
  if (!flat) throw new Error('2D canvas unavailable');
  return flat;
}

/** The picture with its edits, as a new bitmap; the one it gets is closed. Throws when they can't be applied. */
export async function applyEdits(picture: ImageBitmap, edits: readonly Edit[]): Promise<ImageBitmap> {
  try {
    const layers: Layer[] = [];
    for (const e of edits) {
      const l = renderEdit(e, picture, layers);
      if (l) layers.push(l);
      // One edit at a time: many of them must not hold up the page.
      await new Promise((r) => setTimeout(r));
    }
    return await flatten(picture, layers);
  } finally {
    picture.close();
  }
}
