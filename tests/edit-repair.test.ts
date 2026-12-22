import { describe, expect, it } from 'vitest';
import { patchEdit, type Edit, type Piece } from '../src/edit/edit';
import { shapeMask, type Box } from '../src/edit/mask';
import { findPieces, repair, type Search } from '../src/edit/repair';
import { findSources } from '../src/edit/source';
import { covered, dabs, lay, noise, paint, pixel, reader, type Colour, type Picture } from './picture-fixture';

const W = 420;
const H = 300;
const GRASS: Colour = [110, 140, 60];
const WATER: Colour = [70, 110, 170];
const INK: Colour = [35, 25, 40];

const isInk = (rgb: readonly number[]) => rgb[0] < 60 && rgb[1] < 60 && rgb[2] < 75;
/** Letters like those of a signature: upright strokes with gaps, 5 px wide, 26 px high, from x on. */
const letters = (x: number, y: number, at: { x: number; y: number; n: number }) =>
  y >= at.y && y < at.y + 26 && x >= at.x && x < at.x + at.n * 16 && (x - at.x) % 16 < 5;

/** The page runs it in a worker; the result is the same. */
const search: Search = async (...a) => findSources(...a);
const piecesFor = (p: Picture, r: number, ...path: number[]) => findPieces({ path, r }, p.w, p.h, reader(p), search);
async function brush(p: Picture, r: number, ...path: number[]): Promise<Edit & { pieces: Piece[] }> {
  const pieces = await piecesFor(p, r, ...path);
  if (!pieces) throw new Error('no clean paint found');
  return { kind: 'brush', path, r, pieces };
}
const draw = (p: Picture, e: Edit) => lay(p, repair(e, p.w, p.h, reader(p))!);
/** The pixels an edit changes, and where each one's paint comes from. */
const sources = (p: Picture, e: Edit) =>
  covered(shapeMask(e, p.w, p.h)!).map(([x, y]) => {
    const q = e.pieces.find((b) => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h)!;
    return [x + q.dx, y + q.dy];
  });
const inkIn = (p: Picture, b: Box) => {
  let n = 0;
  for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) if (isInk(pixel(p, x, y))) n++;
  return n;
};

describe('the healing brush', () => {
  const mark = { x: 290, y: 240, n: 4 };
  const grass = paint(W, H, (x, y) => (letters(x, y, mark) ? INK : dabs(GRASS, x, y)));
  const over = [292, 253, 346, 253];

  it('covers the mark with the paint around it', async () => {
    const e = await brush(grass, 20, ...over);
    const done = draw(grass, e);
    expect(inkIn(grass, { x: 270, y: 230, w: 100, h: 50 })).toBeGreaterThan(400);
    expect(inkIn(done, { x: 270, y: 230, w: 100, h: 50 })).toBe(0);
    // Still grass, brushwork and all.
    const greens = covered(shapeMask(e, W, H)!).map(([x, y]) => pixel(done, x, y)[1]);
    const mean = greens.reduce((a, v) => a + v, 0) / greens.length;
    const spread = Math.sqrt(greens.reduce((a, v) => a + (v - mean) ** 2, 0) / greens.length);
    expect(Math.abs(mean - GRASS[1])).toBeLessThan(6);
    expect(spread).toBeGreaterThan(5);
  });

  /** Rows of one colour each, no two stretches alike: the same paint goes on to the left and right, nowhere else. */
  const row = (y: number): Colour => (noise(0, y) < 0.5 ? GRASS : [140, 165, 85]);
  const striped = (more: (x: number, y: number) => Colour | null) => paint(W, H, (x, y) => more(x, y) ?? row(y));
  const middle = { x: 200, y: 140 };
  const dot = (x: number, y: number, at: { x: number; y: number }, r = 4) => (x - at.x) ** 2 + (y - at.y) ** 2 < r * r;

  it('takes the nearest place that matches, clear of the stroke and the pixels beside it', async () => {
    for (const r of [9, 10, 12]) {
      const p = striped((x, y) => (dot(x, y, middle) ? INK : null));
      const [{ dx, dy }] = (await brush(p, r, middle.x, middle.y)).pieces;
      expect([Math.abs(dx), dy], `radius ${r}`).toEqual([2 * r + 1, 0]);
    }
  });

  it('never from outside the picture, where the rounding of a scaled offset would end up', async () => {
    // The one place above the stroke is right at the border; looked at 4.4 times smaller, it is 2 px too high.
    const [w, h, r] = [198, 394, 97];
    const at = { x: w / 2, y: h - r - 2 };
    const p = paint(w, h, (x, y) => (dot(x, y, at, 20) ? INK : dabs(GRASS, x, y)));
    const e = await brush(p, r, at.x, at.y);
    expect(sources(p, e).filter(([x, y]) => x < 0 || y < 0 || x >= w || y >= h).length).toBe(0);
    expect(inkIn(draw(p, e), { x: 0, y: 0, w, h })).toBe(0);
  });

  it('beside another paint, it takes the right one', async () => {
    // Water above y = 200 and on the left; the mark is in the grass at the bottom right.
    const isWater = (x: number, y: number) => y < 200 || x < 120;
    const bank = paint(W, H, (x, y) => (letters(x, y, mark) ? INK : dabs(isWater(x, y) ? WATER : GRASS, x, y)));
    const e = await brush(bank, 20, ...over);
    const wet = sources(bank, e).filter(([x, y]) => isWater(x, y)).length;
    expect(wet).toBe(0);
    expect(inkIn(draw(bank, e), { x: 270, y: 230, w: 100, h: 50 })).toBe(0);
  });

  it('does not copy another letter in, however near it is', async () => {
    // One letter of nine is painted over; the others stand right beside it, in the same rows.
    const word = { x: middle.x - 64, y: middle.y - 13, n: 9 };
    const p = striped((x, y) => (letters(x, y, word) ? INK : null));
    const e = await brush(p, 6, middle.x + 2, middle.y - 14, middle.x + 2, middle.y + 14);
    const done = draw(p, e);
    expect(covered(shapeMask(e, W, H)!).filter(([x, y]) => isInk(pixel(done, x, y))).length).toBe(0);
  });

  it('nor anything else that is not around the stroke', async () => {
    const p = striped((x, y) => {
      if (dot(x, y, middle)) return INK;
      // Poppies on both sides, clear of the stroke's edge.
      return [-60, -30, 30, 60].some((d) => dot(x, y, { x: middle.x + d, y: middle.y })) ? [210, 40, 30] : null;
    });
    const done = draw(p, await brush(p, 10, middle.x, middle.y));
    const reds = covered(shapeMask({ kind: 'brush', path: [middle.x, middle.y], r: 10 }, W, H)!).filter(
      ([x, y]) => pixel(done, x, y)[0] > pixel(done, x, y)[1] + 40,
    );
    expect(reds.length).toBe(0);
  });

  it('nor what is left of a faint signature: it is in line with the stroke', async () => {
    // By their colour these letters could be paint, and the ground changes from top to bottom, so the strip they stand
    // in matches best.
    const signed = (x: number, y: number, word: typeof mark): Colour => {
      const [r, g, b] = dabs(GRASS, x, y, 6, 2, 24);
      const v = (150 - y) / 2 - (letters(x, y, word) ? 10 : 0);
      return [r + v, g + v, b + v];
    };
    for (const upwards of [false, true]) {
      const turn = (x: number, y: number): [number, number] => (upwards ? [y, x] : [x, y]);
      for (const [from, to, at] of [[0, 40, 210], [48, 88, 90], [100, 140, 210]]) {
        const word = { x: 140, y: at - 13, n: 9 };
        const p = paint(...turn(W, H), (x, y) => signed(...turn(x, y), word));
        const e = await brush(p, 20, ...turn(word.x + from, at), ...turn(word.x + to, at));
        const copied = sources(p, e).filter(([x, y]) => letters(...turn(x, y), word));
        expect(copied.length, `letters from ${from} on, upwards: ${upwards}`).toBe(0);
      }
    }
  });

  it('nor the edge of a figure that stands right beside the place', async () => {
    // A small figure where the first part's place ends on the side of the next part, in the rows of the line that is
    // painted over, so nothing shows of the paint that belongs there. The next part would carry the figure on.
    const line = (x: number, y: number) => x > 6 && x < 80 && y > 133 && y < 147;
    const over = [12, 140, 73, 140];
    const [first] = (await brush(striped((x, y) => (line(x, y) ? INK : null)), 10, ...over)).pieces;
    const side = first.x + first.w + first.dx;
    for (let at = side - 8; at < side + 8; at++) {
      const figure = (x: number, y: number) => x >= at && x < at + 8 && y > 137 && y < 142;
      const p = striped((x, y) => (line(x, y) || figure(x, y) ? INK : null));
      const { pieces } = await brush(p, 10, ...over);
      expect(pieces.length).toBe(3);
      for (const q of pieces.slice(0, 2)) expect(isInk(pixel(p, q.x + q.w + q.dx, 140)), `figure at ${at}`).toBe(false);
    }
  });

  it('where the stroke reaches over the edge of the canvas, that edge goes on', async () => {
    // The photo shows some black below the canvas. Nearest to the canvas's last rows is that black, not their paint.
    const NIGHT: Colour = [4, 4, 5];
    const edge = 262;
    for (const over of [1, 5, 12]) {
      const p = paint(W, H, (x, y) => (y >= edge ? NIGHT : letters(x, y, mark) ? INK : dabs(GRASS, x, y)));
      const e = await brush(p, 24, 292, edge + over - 24, 346, edge + over - 24);
      const done = draw(p, e);
      const wrong = covered(shapeMask(e, W, H)!).filter(([x, y]) => {
        // The edge itself may be a pixel or two off: it is found on a reduced copy.
        const want = y >= edge ? NIGHT : GRASS;
        return Math.abs(y - edge) > 3 && Math.abs(pixel(done, x, y)[1] - want[1]) > 30;
      });
      expect(wrong.length, `${over} px over the edge`).toBe(0);
    }
  });

  it('something dark beside the stroke lets no letters in, not even the same ones from elsewhere', async () => {
    // As dark as the ink, right below the stroke. The nearest place holds a figure. The signature stands there once
    // more, too far away for a place to be doubted because it is in line with the stroke.
    const dark = (x: number, y: number) =>
      y >= 262 || (Math.abs(x - 390) < 5 && y > 226 && y < 250) || letters(x, y, { ...mark, x: mark.x - 230 });
    const p = paint(W, H, (x, y) => (dark(x, y) || letters(x, y, mark) ? INK : dabs(GRASS, x, y)));
    const e = await brush(p, 20, ...over.map((v, i) => (i % 2 ? 243 : v)));
    const done = draw(p, e);
    expect(covered(shapeMask(e, W, H)!).filter(([x, y]) => y < 259 && isInk(pixel(done, x, y))).length).toBe(0);
  });

  it('a long stain goes too, though there is another one like it', async () => {
    const stain = (x: number, y: number) => x > 150 && x < 270 && [140, 200].some((at) => Math.abs(y - at) < 15);
    const p = paint(W, H, (x, y) => (stain(x, y) ? [150, 90, 60] : dabs(GRASS, x, y)));
    const e = await brush(p, 20, 150, 140, 270, 140);
    expect(e.pieces.length).toBeGreaterThan(1);
    const done = draw(p, e);
    // Grass is 30 levels more green than red, the stain 60 less.
    const stained = covered(shapeMask(e, W, H)!).filter(([x, y]) => pixel(done, x, y)[1] - pixel(done, x, y)[0] < 20);
    expect(stained.length).toBe(0);
  });

  it('a long stroke gets paint for each of its parts', async () => {
    const word = { x: 40, y: 200, n: 20 };
    const signed = paint(W, H, (x, y) => (letters(x, y, word) ? INK : dabs(GRASS, x, y)));
    const e = await brush(signed, 20, 42, 213, 360, 213);
    expect(e.pieces.length).toBeGreaterThan(2);
    expect(inkIn(draw(signed, e), { x: 0, y: 180, w: W, h: 70 })).toBe(0);
  });

  it('and not the same paint twice, while there is other paint', async () => {
    // Paint that matches is only in the same rows, with room for all the parts to the left and right of the stroke.
    const { pieces } = await brush(striped(() => null), 12, 150, 140, 270, 140);
    expect(pieces.length).toBe(4);
    const from = pieces.map((q) => [q.x + q.dx, q.x + q.dx + q.w]).sort((a, b) => a[0] - b[0]);
    for (const [i, [start]] of from.entries()) if (i) expect(start).toBeGreaterThanOrEqual(from[i - 1][1] - 3);
  });

  it('says so when the picture has no place for it', async () => {
    const small = paint(60, 40, (x, y) => dabs(GRASS, x, y));
    expect(await piecesFor(small, 18, 5, 20, 55, 20)).toBeNull();
    expect(await piecesFor(small, 10, -50, -50)).toBeNull();
  });
});

describe('an edit drawn', () => {
  const mark = { x: 290, y: 240, n: 4 };
  const signed = paint(W, H, (x, y) => (letters(x, y, mark) ? INK : dabs(GRASS, x, y)));
  /** Clean paint outlined above the mark on the left, and dragged onto it. */
  const outline = [130, 172, 206, 170, 210, 212, 134, 214];
  const e = patchEdit(outline, 150, 60);

  it('a patch brings the clean paint from where it was picked', () => {
    expect(e.path).toEqual([280, 232, 356, 230, 360, 272, 284, 274]);
    const r = repair(e, W, H, reader(signed))!;
    const done = lay(signed, r);
    expect(inkIn(done, { x: 270, y: 225, w: 100, h: 55 })).toBe(0);
    for (const [x, y] of [[300, 240], [320, 250], [340, 262]]) {
      const [was, is] = [pixel(signed, x - 150, y - 60), pixel(done, x, y)];
      for (let c = 0; c < 3; c++) expect(Math.abs(is[c] - was[c])).toBeLessThan(16);
    }
  });

  it('covers the outline and nothing else', () => {
    const r = repair(e, W, H, reader(signed))!;
    const opaque = [...Array(r.w * r.h).keys()].filter((i) => r.data[i * 4 + 3]);
    expect(opaque.map((i) => [(i % r.w) + r.x, Math.floor(i / r.w) + r.y])).toEqual(covered(shapeMask(e, W, H)!));
    expect(opaque.every((i) => r.data[i * 4 + 3] === 255)).toBe(true);
  });

  it('scaled down for a quick look, it covers the same area and shows the same paint', () => {
    for (const s of [0.5, 0.37, 0.25, 0.1]) {
      const r = repair(e, W, H, reader(signed), s)!;
      const m = shapeMask(e, W, H, s)!;
      const opaque = [...Array(r.w * r.h).keys()].filter((i) => r.data[i * 4 + 3]);
      expect(opaque.length, `at ${s}`).toBe(covered(m).length);
      const green = opaque.reduce((sum, i) => sum + r.data[i * 4 + 1], 0) / opaque.length;
      expect(Math.abs(green - GRASS[1]), `at ${s}`).toBeLessThan(6);
    }
  });

  it('the parts of a stroke meet, whatever paint the first one brought', () => {
    // The first part ends on a red dab, no longer than a letter is wide: the second must not begin with a hard step.
    const dab: Colour = [200, 60, 50];
    const p = paint(W, H, (x, y) => (x >= 100 && x < 110 && y >= 48 && y < 53 ? dab : GRASS));
    const pieces: Piece[] = [
      { x: 39, y: 129, w: 61, h: 42, dx: 10, dy: -100 },
      { x: 100, y: 129, w: 61, h: 42, dx: 100, dy: -100 },
    ];
    const done = draw(p, { kind: 'brush', path: [60, 150, 140, 150], r: 20, pieces });
    expect(pixel(done, 99, 150)).toEqual([...dab]);
    expect(Math.abs(pixel(done, 100, 150)[0] - dab[0])).toBeLessThan(40);
    expect(Math.abs(pixel(done, 130, 150)[0] - GRASS[0])).toBeLessThan(10);
  });

  it('reaching over the border of the picture, it covers what there is paint for', () => {
    const r = repair(patchEdit([340, 240, 380, 240, 380, 280, 340, 280], 60, 40), W, H, reader(signed))!;
    expect([r.x + r.w, r.y + r.h]).toEqual([W, H]);
    expect(r.data[((299 - r.y) * r.w + 419 - r.x) * 4 + 3]).toBe(255);
    expect(repair(patchEdit(outline, 500, 0), W, H, reader(signed))).toBeNull();
  });
});
