import { describe, expect, it } from 'vitest';
import { inOutline, moved, shapeMask, type Mask, type Shape } from '../src/edit/mask';
import { maskWithin, scaleBox, searchArea, splitStroke } from '../src/edit/parts';
import { covered } from './picture-fixture';

const patch = (...path: number[]): Shape => ({ kind: 'patch', path, r: 0 });
const brush = (r: number, ...path: number[]): Shape => ({ kind: 'brush', path, r });
const mask = (s: Shape, w = 100, h = 100, scale = 1): Mask => {
  const m = shapeMask(s, w, h, scale);
  if (!m) throw new Error('covers nothing');
  return m;
};
/** Drawn as text: one line per row of the box. */
const rows = (m: Mask): string[] =>
  Array.from({ length: m.h }, (_, y) => [...m.data.subarray(y * m.w, (y + 1) * m.w)].map((v) => (v ? '#' : '.')).join(''));

describe('the area under an outline', () => {
  it('a rectangle covers exactly its pixels, with one to spare around them', () => {
    const m = mask(patch(2, 3, 6, 3, 6, 5, 2, 5));
    expect(m).toMatchObject({ x: 1, y: 2, w: 6, h: 4 });
    expect(rows(m)).toEqual(['......', '.####.', '.####.', '......']);
  });

  it('drawn the other way round, it covers the same', () => {
    expect(rows(mask(patch(2, 5, 6, 5, 6, 3, 2, 3)))).toEqual(rows(mask(patch(2, 3, 6, 3, 6, 5, 2, 5))));
  });

  it('a notch stays out', () => {
    // A U: 9 wide, 6 high, open at the top between 3 and 6.
    expect(rows(mask(patch(1, 1, 4, 1, 4, 4, 7, 4, 7, 1, 10, 1, 10, 7, 1, 7)))).toEqual([
      '...........',
      '.###...###.',
      '.###...###.',
      '.###...###.',
      '.#########.',
      '.#########.',
      '.#########.',
      '...........',
    ]);
  });

  it('where a free-hand line crosses itself, every loop counts', () => {
    // An eight: both halves, though one is drawn clockwise and the other isn't.
    const eight = mask(patch(10, 10, 30, 10, 10, 40, 30, 40));
    const at = covered(eight).map(([x, y]) => `${x} ${y}`);
    expect(at).toContain('20 12');
    expect(at).toContain('20 37');
    // The start and the end overlap: the shared part is no hole.
    const twice = mask(patch(10, 10, 30, 10, 30, 30, 10, 30, 10, 10, 20, 10, 20, 20, 10, 20));
    expect(covered(twice)).toHaveLength(20 * 20);
  });

  it('stops at the border of the picture, and is nothing outside it', () => {
    const m = mask(patch(-5, 95, 5, 95, 5, 120, -5, 120));
    expect(m).toMatchObject({ x: 0, y: 94, w: 6, h: 6 });
    expect(covered(m)).toHaveLength(5 * 5);
    expect(shapeMask(patch(-9, 10, -3, 10, -3, 20, -9, 20), 100, 100)).toBeNull();
    expect(shapeMask(patch(10, 10, 20, 10, 30, 10), 100, 100)).toBeNull();
  });

  it('a click is inside by the same rule', () => {
    const path = [10, 10, 60, 14, 31, 33, 58, 61, 8, 52, 25, 30];
    const inside = new Set(covered(mask(patch(...path))).map(([x, y]) => y * 100 + x));
    for (let y = 0; y < 80; y++) {
      for (let x = 0; x < 80; x++) expect(inOutline(path, x + 0.5, y + 0.5), `${x}, ${y}`).toBe(inside.has(y * 100 + x));
    }
  });

  it('moves', () => {
    expect(moved([1, 2, 3, 4], 10, -1)).toEqual([11, 1, 13, 3]);
  });
});

describe('the area under a brush', () => {
  it('covers the pixels no further than its radius from the line', () => {
    const path = [20, 20, 48, 31, 47, 60, 24, 58];
    const r = 7;
    const near = (x: number, y: number): number => {
      let least = Infinity;
      for (let i = 0; i + 3 < path.length; i += 2) {
        const [ax, ay, bx, by] = path.slice(i, i + 4);
        const t = ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2);
        const k = Math.max(0, Math.min(1, t));
        least = Math.min(least, Math.hypot(x - ax - k * (bx - ax), y - ay - k * (by - ay)));
      }
      return least;
    };
    const inside = new Set(covered(mask(brush(r, ...path))).map(([x, y]) => y * 100 + x));
    for (let y = 0; y < 100; y++) {
      for (let x = 0; x < 100; x++) {
        const d = near(x + 0.5, y + 0.5);
        // On the very edge rounding decides.
        if (Math.abs(d - r) > 1e-6) expect(inside.has(y * 100 + x), `${x}, ${y}`).toBe(d < r);
      }
    }
  });

  it('a click is a disc', () => {
    const m = mask(brush(10, 50, 50));
    expect(m).toMatchObject({ x: 39, y: 39, w: 22, h: 22 });
    expect(covered(m).length).toBeCloseTo(Math.PI * 100, -1);
  });

  it('scaled down, it covers as much of the smaller picture, and never less than a pixel', () => {
    const full = covered(mask(brush(12, 30, 40, 70, 44))).length;
    const small = covered(mask(brush(12, 30, 40, 70, 44), 100, 100, 0.25)).length;
    expect(small * 16).toBeGreaterThan(full * 0.85);
    expect(small * 16).toBeLessThan(full * 1.15);
    expect(covered(mask(brush(1, 50, 50), 100, 100, 0.1)).length).toBeGreaterThan(0);
  });
});

describe('a stroke cut into parts', () => {
  const line = mask(brush(20, 40, 60, 360, 70), 400, 200);

  it('the parts cover all of it, and no pixel twice', () => {
    const boxes = splitStroke(line, 20);
    expect(boxes.length).toBeGreaterThan(3);
    const parts = boxes.flatMap((b) => {
      const part = maskWithin(line, b);
      return part ? covered(part).filter(([x, y]) => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h) : [];
    });
    expect(parts).toHaveLength(covered(line).length);
    expect(new Set(parts.map(String)).size).toBe(parts.length);
  });

  it('empty boxes are left out, and there are never more than nine', () => {
    // Along two sides of a square: nothing in its middle.
    const corner = mask(brush(8, 20, 20, 20, 180, 180, 180), 200, 200);
    const boxes = splitStroke(corner, 8);
    expect(boxes.length).toBeLessThan(9);
    for (const b of boxes) expect(maskWithin(corner, b)).not.toBeNull();
    expect(splitStroke(mask(brush(3, 5, 5, 390, 190), 400, 200), 3).length).toBeLessThanOrEqual(9);
  });

  it('scaled boxes still share their borders', () => {
    for (const s of [0.1, 0.33, 0.5, 0.777]) {
      for (let w = 1; w < 40; w++) {
        const [a, b] = [scaleBox({ x: 13, y: 7, w, h: 21 }, s), scaleBox({ x: 13 + w, y: 7, w: 50, h: 21 }, s)];
        expect(a.x + a.w, `${w} px wide at ${s}`).toBe(b.x);
      }
    }
  });

  it('the search looks at a square around it, inside the picture, small enough to be quick', () => {
    const large = mask(brush(60, 5000, 4700, 5900, 4720), 6000, 4800);
    const { s, box } = searchArea(large, 60, 4, 6000, 4800);
    expect(s).toBeLessThan(0.5);
    expect(box.w * box.h).toBeLessThanOrEqual(701 * 701);
    expect(box.x).toBeGreaterThan(0);
    expect(box.x + box.w).toBe(Math.ceil(6000 * s - 0.5));
    expect(box.y + box.h).toBe(Math.ceil(4800 * s - 0.5));
    // A small picture is looked at whole.
    expect(searchArea(line, 20, 5, 400, 200)).toMatchObject({ box: { x: 0, y: 0 } });
  });
});
