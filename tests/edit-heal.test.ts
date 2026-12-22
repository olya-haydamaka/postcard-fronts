import { describe, expect, it } from 'vitest';
import { CLEAN, heal } from '../src/edit/heal';
import { shapeMask, type Mask } from '../src/edit/mask';
import { typical } from '../src/edit/typical';
import { covered, dabs, noise, paint, pixel, reader, type Colour, type Picture } from './picture-fixture';

/** A round-ish outline of about 70 × 40 px in a 120 × 80 picture. */
const OUTLINE = [30, 22, 60, 18, 92, 24, 98, 44, 80, 58, 48, 60, 26, 46];
const area = (): Mask => shapeMask({ kind: 'patch', path: OUTLINE, r: 0 }, 120, 80)!;

/** The area of `to` filled with the paint of `from` that lies in the same place there. */
function filled(to: Picture, from: Picture, m = area()): { at: (x: number, y: number) => number[]; data: Uint8ClampedArray } {
  const data = heal(reader(to)(m, 1), reader(from)(m, 1), m);
  const at = (x: number, y: number) => [...data.subarray(((y - m.y) * m.w + x - m.x) * 4).subarray(0, 3)];
  return { at, data };
}
const picture = (at: (x: number, y: number) => Colour) => paint(120, 80, at);
const flat = (r: number, g: number, b: number) => picture(() => [r, g, b]);

/** The largest difference in any colour of the covered pixels. */
function worst(got: (x: number, y: number) => number[], want: (x: number, y: number) => readonly number[], m = area()): number {
  return Math.max(...covered(m).map(([x, y]) => Math.max(...got(x, y).map((v, c) => Math.abs(v - want(x, y)[c])))));
}

describe('the blend', () => {
  it('fills the area, and touches nothing outside it', () => {
    const m = area();
    const { data } = filled(flat(200, 120, 40), flat(20, 60, 90), m);
    for (let i = 0; i < m.data.length; i++) {
      if (m.data[i]) expect(data[i * 4 + 3]).toBe(255);
      else expect([...data.subarray(i * 4, i * 4 + 4)]).toEqual([0, 0, 0, 0]);
    }
  });

  it('takes the colour of its surroundings', () => {
    expect(worst(filled(flat(200, 120, 40), flat(20, 160, 90)).at, () => [200, 120, 40])).toBeLessThanOrEqual(1);
  });

  it('carries a gradient on from one side to the other', () => {
    const sky = picture((x, y) => [40 + x * 1.5, 200 - y * 1.2, 90 + x * 0.4 + y * 0.6]);
    expect(worst(filled(sky, flat(128, 128, 128)).at, (x, y) => pixel(sky, x, y))).toBeLessThanOrEqual(1);
  });

  it('keeps the brushwork of the clean paint', () => {
    const paintwork = picture((x, y) => dabs([90, 140, 70], x, y));
    const got = filled(flat(170, 110, 120), paintwork);
    // Its own light and dark, moved to the new colour: the same steps from pixel to pixel.
    let off = 0;
    let steps = 0;
    for (const [x, y] of covered(area())) {
      if (!area().data[(y - area().y) * area().w + x + 1 - area().x]) continue;
      const step = got.at(x + 1, y)[1] - got.at(x, y)[1];
      off += Math.abs(step - (pixel(paintwork, x + 1, y)[1] - pixel(paintwork, x, y)[1]));
      steps++;
    }
    expect(off / steps).toBeLessThan(1);
  }, 20_000);

  it('a letter that crosses the edge is not smeared inward', () => {
    const ground: Colour = [205, 180, 150];
    const letter = (x: number, y: number) => x >= 58 && x < 64 && y < 40;
    const signed = picture((x, y) => (letter(x, y) ? [30, 30, 45] : ground));
    expect(worst(filled(signed, flat(150, 150, 140)).at, () => ground)).toBeLessThanOrEqual(2);
  });

  it('nor is the black beside the canvas, though it runs along a whole side', () => {
    const canvas: Colour = [110, 140, 60];
    const photo = picture((_, y) => (y < 56 ? canvas : [4, 4, 5]));
    expect(worst(filled(photo, flat(120, 130, 70)).at, () => canvas)).toBeLessThanOrEqual(2);
  });

  it('but clean paint that an earlier part of the repair put there is met, however odd it is', () => {
    const m = area();
    const to = reader(flat(205, 180, 150))(m, 1);
    for (let x = 58; x < 64; x++) for (let y = m.y; y < 20; y++) to.set([30, 30, 45, CLEAN], ((y - m.y) * m.w + x - m.x) * 4);
    const data = heal(to, reader(flat(150, 150, 140))(m, 1), m);
    // The first covered pixel below it, and one in the middle.
    const red = (x: number, y: number) => data[((y - m.y) * m.w + x - m.x) * 4];
    expect(m.data.subarray((17 - m.y) * m.w + 60 - m.x, (17 - m.y) * m.w + 61 - m.x)[0]).toBe(0);
    expect(red(60, 18)).toBeLessThan(80);
    expect(red(60, 45)).toBeGreaterThan(180);
  });

  it('a border between two paints is met on both sides', () => {
    const horizon = picture((_, y) => (y < 38 ? [120, 160, 210] : [80, 100, 40]));
    const { at } = filled(horizon, flat(128, 128, 128));
    expect(at(60, 19)[2]).toBeGreaterThan(190);
    expect(at(62, 58)[2]).toBeLessThan(60);
  });

  it('what is beyond the border of the picture is not known, and does not count', () => {
    // The area reaches the right border; the paint there would come from outside.
    const m = shapeMask({ kind: 'patch', path: [90, 20, 130, 20, 130, 50, 90, 50], r: 0 }, 120, 80)!;
    expect(worst(filled(flat(60, 90, 160), flat(200, 190, 20), m).at, () => [60, 90, 160], m)).toBeLessThanOrEqual(1);
    const from = reader(flat(200, 190, 20))({ ...m, x: m.x + 10 }, 1);
    const data = heal(reader(flat(60, 90, 160))(m, 1), from, m);
    const alpha = (x: number) => data[((30 - m.y) * m.w + x - m.x) * 4 + 3];
    expect([alpha(100), alpha(109), alpha(110), alpha(119)]).toEqual([255, 255, 0, 0]);
  });

  it('with nothing known around it, the clean paint is taken as it is', () => {
    const m = area();
    const clean = picture((x, y) => dabs([90, 140, 70], x, y));
    const nothing = new Uint8ClampedArray(m.w * m.h * 4);
    const data = heal(nothing, reader(clean)(m, 1), m);
    for (const [x, y] of covered(m)) {
      const i = ((y - m.y) * m.w + x - m.x) * 4;
      expect([...data.subarray(i, i + 3)]).toEqual(pixel(clean, x, y));
    }
  });

  /**
   * The repair of a saved card is redrawn from its edits, so the same edit must always give the same pixels. If this
   * fails after a change to the blend, cards that were finished with the old one will look different: make sure that is
   * what you want, then pin the new number and say so in the changelog.
   */
  it('always gives the same pixels', () => {
    const to = picture((x, y) => (noise(x >> 2, y >> 1, 5) < 0.06 ? [40, 30, 50] : dabs([190, 150 - y, 90 + x], x, y)));
    const { data } = filled(to, picture((x, y) => dabs([120, 130, 60], x, y, 9, 3, 25)));
    let hash = 2_166_136_261;
    for (const v of data) hash = Math.imul(hash ^ v, 16_777_619) >>> 0;
    expect(hash).toBe(4_159_955_428);
  });
});

describe('odd stretches of an edge', () => {
  const line = (n: number, at: (i: number) => Colour) => {
    const xs = Array.from({ length: n }, (_, i) => i);
    return [...typical(xs, xs.map(() => 0), xs.flatMap((i) => [...at(i)]), 12)];
  };

  it('a short dark run is left out', () => {
    const keep = line(60, (i) => (i >= 30 && i < 35 ? [-150, -140, -90] : [5, 8, 3]));
    expect(keep.map((v, i) => (v ? -1 : i)).filter((i) => i >= 0)).toEqual([30, 31, 32, 33, 34]);
  });

  it('a border between two paints is not', () => {
    expect(line(60, (i) => (i < 30 ? [5, 8, 3] : [-90, -40, 60]))).not.toContain(0);
  });

  it('nor is paint that varies all along', () => {
    expect(line(60, (i) => [40 * noise(i, 0), 30 * noise(i, 1), 50 * noise(i, 2)])).not.toContain(0);
  });
});
