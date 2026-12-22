import type { Offset } from './edit';
import { CLEAN, heal } from './heal';
import type { Box, Mask } from './mask';
import { typical } from './typical';

/** How deep a rim of paint around a part is compared, px. */
const RIM = 5;
/** Sample points of the rim, and of the paint that shows inside; the quick pass takes one in so many of them. */
const RIM_SAMPLES = 200;
const SHOWING_SAMPLES = 100;
const QUICK = 5;
/** Sample points inside a part, and many more for the shortlist: a letter's dot is a few pixels here. */
const INNER_SAMPLES = 60;
const DENSE_SAMPLES = 1000;
/** Sample points that say what paint belongs at a spot: so many of those up to so much further than the nearest. */
const BESIDE = 24;
const AROUND = 1.5;
/** Places left after the quick pass; those checked densely, no two in one square of so many px; those really blended. */
const LIKELY = 800;
const SHORTLIST = 80;
const SPACING = 4;
const FINALISTS = 8;

/** Weights of the score, in squared colour levels: lower is better. */
const SHIFT = 0.3; // the colour correction the place would need
const UNEVEN = 1; // a correction that differs from one side to the other
const ODD = 10; // colours that the paint beside a spot doesn't have
const TEXTURE = 20; // brushwork rougher or smoother than around the part, across or down
const FAR = 4; // per px away
const REUSED = 1000; // paint that an earlier part has already: the same mark twice is easily seen
/** One channel's difference counts up to this: beyond it, a mismatch is a mismatch. */
const CAP = 128;
/** In line with a stroke: so many of its heights beyond both ends, and so much of one above and below. */
const REACH = 3;
const MARGIN = 0.25;
/** The capped difference and its square, for −255 … 255 at index 0 … 510. Looking them up is far faster. */
const CAPPED = Int32Array.from({ length: 511 }, (_, i) => Math.max(-CAP, Math.min(CAP, i - 255)));
const SQUARED = CAPPED.map((v) => v * v);

/** A pixel nothing is known of: a letter of the signature, not covered yet. Known ones are 0xRRGGBB. */
const UNKNOWN = -1;
/** Where clean paint can't come from: right beside the stroke, under it, and where a part of it is covered already. */
const BORDER = 1;
const UNDER = 2;
const COVERED = 3;

/** The picture, or a reduced copy of a part of it; a pixel is a number, row by row. */
interface Copy {
  w: number;
  h: number;
  rgb: Int32Array;
  /** BORDER, UNDER or COVERED where clean paint can't come from, else 0, and the box of those pixels. */
  taken: Uint8Array;
  takenBox: Box;
  /** Where the parts covered so far took their paint from. */
  used: Box[];
  /** Where the rest of the signature would be, if the stroke covers only a part of it. */
  rest: Box[];
  /**
   * How much the brightness changes from a pixel to the next one, across and down, summed over everything above and to
   * the left of each corner: the sum over any box takes four of these.
   */
  across: Float64Array;
  down: Float64Array;
}

const bright = (v: number) => ((v >> 16) + 2 * ((v >> 8) & 255) + (v & 255)) / 4;
/** How much the brightness changes between two pixels, up to CAP: an outline counts as rough paint, not as more. */
const change = (a: number, b: number) => Math.min(CAP, Math.abs(bright(a) - bright(b)));

function measureTexture({ w, h, rgb, across, down }: Copy): void {
  for (let y = 0; y < h; y++) {
    let a = 0;
    let d = 0;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (x + 1 < w) a += change(rgb[i], rgb[i + 1]);
      if (y + 1 < h) d += change(rgb[i], rgb[i + w]);
      const o = (y + 1) * (w + 1) + x + 1;
      across[o] = across[o - w - 1] + a;
      down[o] = down[o - w - 1] + d;
    }
  }
}
/** The mean of a box, out of such sums. */
const boxMean = (sums: Float64Array, w: number, x0: number, y0: number, x1: number, y1: number): number => {
  const row = w + 1;
  const total = sums[y1 * row + x1] - sums[y0 * row + x1] - sums[y1 * row + x0] + sums[y0 * row + x0];
  return total / ((x1 - x0) * (y1 - y0));
};

interface Place extends Offset {
  score: number;
}
const better = (a: Place, b: Place): Place => (b.score < a.score ? b : a);

/** At most `n` of the items, evenly spread. */
const spread = (items: ArrayLike<number>, n: number): number[] => {
  const step = Math.max(1, items.length / n);
  return Array.from({ length: Math.min(n, items.length) }, (_, i) => items[Math.floor(i * step)]);
};

const byte = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
const pack = (r: number, g: number, b: number) => (byte(r) << 16) | (byte(g) << 8) | byte(b);

/**
 * How far a colour is from the nearest one of a list. It stops looking at one closer than `enough`; the colour itself,
 * if it is on the list, is `own`.
 */
function toNearest(colour: number, list: Int32Array, enough = 0, own = -1): number {
  let least = Infinity;
  for (let i = 0; i < list.length; i++) {
    if (i === own) continue;
    const r = (colour >> 16) - (list[i] >> 16);
    const g = ((colour >> 8) & 255) - ((list[i] >> 8) & 255);
    const b = (colour & 255) - (list[i] & 255);
    const d = r * r + g * g + b * b;
    if (d < least) least = d;
    if (d <= enough * enough) break;
  }
  return Math.sqrt(least);
}

/** Some pixels, and their columns and rows. */
interface Points {
  at: Int32Array;
  x: Int32Array;
  y: Int32Array;
}
const points = (c: Copy, pixels: readonly number[]): Points => {
  const at = Int32Array.from(pixels);
  return { at, x: at.map((i) => i % c.w), y: at.map((i) => Math.floor(i / c.w)) };
};

const neighbours = ({ w, h }: Copy, i: number): number[] =>
  [i % w ? i - 1 : -1, (i + 1) % w ? i + 1 : -1, i - w, i + w].filter((j) => j >= 0 && j < w * h);

/** The red, green and blue of some pixels, one after another. */
const channels = (c: Copy, pixels: readonly number[]): number[] =>
  pixels.flatMap((i) => [c.rgb[i] >> 16, (c.rgb[i] >> 8) & 255, c.rgb[i] & 255]);

/** The places in line with a stroke. An upright one can be a letter of a line as well as a line that runs upwards. */
function inLine({ x, y, w, h }: Box): Box[] {
  const across = { x: x - REACH * h, y: y - MARGIN * h, w: w + 2 * REACH * h, h: h + 2 * MARGIN * h };
  const upwards = { x: x - MARGIN * w, y: y - REACH * w, w: w + 2 * MARGIN * w, h: h + 2 * REACH * w };
  return h > 1.5 * w ? [across, upwards] : [across];
}

/** The known paint up to RIM steps around some pixels, without the letters that touch them. */
function around(c: Copy, pixels: readonly number[]): number[] {
  const seen = new Uint8Array(c.w * c.h);
  for (const i of pixels) seen[i] = 1;
  const rim: number[] = [];
  let front = pixels;
  for (let d = 0; d <= RIM; d++) {
    const next: number[] = [];
    for (const i of front) {
      for (const j of neighbours(c, i)) {
        if (seen[j]) continue;
        seen[j] = 1;
        if (c.rgb[j] !== UNKNOWN) next.push(j);
      }
    }
    front = next;
    rim.push(...next);
  }
  const { x, y } = points(c, rim);
  const keep = typical(x, y, channels(c, rim), Math.max(6, rim.length / RIM / 24));
  return rim.filter((_, k) => keep[k]);
}

/** What is known of the paint that belongs under a part: sample points, and how much it changes across and down. */
interface Known extends Points {
  across: number;
  down: number;
}
function knownOf(c: Copy, inside: readonly number[]): Known {
  const rim = around(c, inside);
  const showing = inside.filter((i) => c.rgb[i] !== UNKNOWN);
  const paint = new Set([...rim, ...showing]);
  const meanChange = (step: number): number => {
    const pairs = [...paint].filter((i) => paint.has(i + step));
    return pairs.reduce((sum, i) => sum + change(c.rgb[i], c.rgb[i + step]), 0) / (pairs.length || 1);
  };
  const samples = [...spread(rim, RIM_SAMPLES), ...spread(showing, SHOWING_SAMPLES)];
  return { ...points(c, samples), across: meanChange(1), down: meanChange(c.w) };
}

/** What paint belongs at a spot: its colours, and how close two of them usually are. */
interface Palette {
  colours: Int32Array;
  usual: number;
}
function paletteOf(colours: Int32Array): Palette {
  const gaps = colours.map((v, k) => toNearest(v, colours, 0, k)).sort();
  return { colours, usual: 6 + 2 * (colours.length > 1 ? gaps[gaps.length >> 1] : 0) };
}
const belongs = (colour: number, p: Palette) => toNearest(colour, p.colours, p.usual) <= p.usual;

/** What a colour costs at a spot: nothing if it belongs there, else more the odder it is. */
function oddness(colour: number, p: Palette): number {
  const d = toNearest(colour, p.colours, p.usual);
  return d <= p.usual ? 0 : ODD * (d - p.usual) ** 2;
}

/** The colours of the known paint beside a spot. */
function besideOf(c: Copy, known: Points, i: number): Palette {
  const x = i % c.w;
  const y = Math.floor(i / c.w);
  // The distance and the place in the list in one number: plain numbers sort much faster.
  const nearest = new Float64Array(known.at.length);
  for (let k = 0; k < nearest.length; k++) nearest[k] = ((known.x[k] - x) ** 2 + (known.y[k] - y) ** 2) * 1024 + k;
  nearest.sort();
  // Between the letters that is the paint right there. Under a stain it is the rim: one side of it near the edge, all of
  // it in the middle.
  let n = Math.min(BESIDE, nearest.length);
  while (n < nearest.length && nearest[n] <= nearest[0] * AROUND ** 2) n++;
  return paletteOf(Int32Array.from(spread(nearest.subarray(0, n), BESIDE), (v) => c.rgb[known.at[v % 1024]]));
}
/** A pixel inside a part, with what belongs there. */
interface Sample {
  i: number;
  beside: Palette;
}

/**
 * The paint that shows between the letters, out of the pixels under a stroke. It is common in its stretch of the
 * stroke, which a letter is not, and there is paint like it around the stroke, which a stain has not. Pixels next to
 * others are left out: a letter's edge is blurred. `rim` is the paint around, `reach` the length of a stretch.
 */
function showingOf(c: Copy, under: readonly number[], rim: readonly number[], reach: number): Set<number> {
  const { x, y } = points(c, under);
  const common = typical(x, y, channels(c, under), reach);
  const palette = paletteOf(Int32Array.from(spread(rim, RIM_SAMPLES), (i) => c.rgb[i]));
  const plain = new Set(under.filter((i, k) => common[k] && belongs(c.rgb[i], palette)));
  return new Set([...plain].filter((i) => neighbours(c, i).every((j) => plain.has(j) || c.taken[j] !== UNDER)));
}

/** One part of the stroke, ready to be compared with other places: the samples of the paint known there. */
interface Part extends Points {
  /** The first and last of the columns and rows that are checked: the part's own, and one more on its open sides. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** The samples' colours + 255 (`CAPPED`). */
  r: Int32Array;
  g: Int32Array;
  b: Int32Array;
  /** The colour shift from the place last scored to this one. */
  shift: Float64Array;
}

/**
 * How badly the known paint matches at an offset, by every `step`-th sample: its brushwork, its colour, the distance.
 * The mismatch only grows with every sample, so it stops with Infinity as soon as it is over `limit`.
 */
function paintScore({ w, h, rgb }: Copy, p: Part, dx: number, dy: number, step = 1, limit = Infinity): number {
  const { at, x, y, r, g, b } = p;
  const o = dy * w + dx;
  // The rim reaches this much further than the part itself.
  const over = RIM + 1;
  const most = (limit * at.length) / step;
  const whole = p.x0 + dx >= over && p.y0 + dy >= over && p.x1 + dx < w - over && p.y1 + dy < h - over;
  let n = 0;
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let sq = 0;
  for (let k = 0; k < at.length; k += step) {
    if (!whole && (x[k] + dx < 0 || y[k] + dy < 0 || x[k] + dx >= w || y[k] + dy >= h)) continue;
    const c = rgb[at[k] + o];
    if (c === UNKNOWN) continue;
    const dr = r[k] - (c >> 16);
    const dg = g[k] - ((c >> 8) & 255);
    const db = b[k] - (c & 255);
    n++;
    sr += CAPPED[dr];
    sg += CAPPED[dg];
    sb += CAPPED[db];
    sq += SQUARED[dr] + SQUARED[dg] + SQUARED[db];
    if ((n & 7) === 0 && sq - (sr * sr + sg * sg + sb * sb) / n > most) return Infinity;
  }
  // At the picture's border a place may lack part of its rim; it needs at least half of the samples to be judged.
  if (n * step * 2 < at.length) return Infinity;
  p.shift[0] = sr / n;
  p.shift[1] = sg / n;
  p.shift[2] = sb / n;
  const mean = (sr * sr + sg * sg + sb * sb) / (n * n);
  return sq / n - mean + SHIFT * mean + FAR * Math.sqrt(dx * dx + dy * dy);
}

/** Finds the place for one part (its pixels, in rows from the top) and covers it, as surroundings for the next one. */
function findSource(c: Copy, inside: readonly number[], last?: Offset): Offset | null {
  const { w: W, h: H, rgb, taken } = c;
  const known = knownOf(c, inside);
  if (!known.at.length) return null;
  // Towards the parts not covered yet there is less paint to compare with. A place is checked a pixel further out
  // there, or the edge of a figure beside it would come along, and the next part would carry it on.
  const own = new Set(inside);
  const beyond = inside.flatMap((i) => neighbours(c, i)).filter((j) => taken[j] === UNDER && !own.has(j));
  const checked = [...new Set([...inside, ...beyond])].sort((a, b) => a - b);
  const columns = points(c, checked).x;
  const part: Part = {
    ...known,
    x0: columns.reduce((a, b) => Math.min(a, b)),
    x1: columns.reduce((a, b) => Math.max(a, b)),
    y0: Math.floor(checked[0] / W),
    y1: Math.floor(checked[checked.length - 1] / W),
    r: known.at.map((i) => 255 + (rgb[i] >> 16)),
    g: known.at.map((i) => 255 + ((rgb[i] >> 8) & 255)),
    b: known.at.map((i) => 255 + (rgb[i] & 255)),
    shift: new Float64Array(3),
  };
  const { x0, y0, x1, y1, shift } = part;
  const few: Sample[] = spread(checked, INNER_SAMPLES).map((i) => ({ i, beside: besideOf(c, known, i) }));
  // Many samples, each with the surroundings of the nearest of the few.
  const near = points(c, few.map((q) => q.i));
  const dense: Sample[] = spread(checked, DENSE_SAMPLES).map((i) => {
    let k = 0;
    let least = Infinity;
    for (let j = 0; j < few.length; j++) {
      const d = (near.x[j] - (i % W)) ** 2 + (near.y[j] - Math.floor(i / W)) ** 2;
      if (d < least) [k, least] = [j, d];
    }
    return { i, beside: few[k].beside };
  });

  /** How much of a place lies in these boxes, 0 … 1 for each. */
  const shareIn = (boxes: readonly Box[], dx: number, dy: number): number => {
    let sum = 0;
    for (const b of boxes) {
      const wide = Math.min(x1 + 1 + dx, b.x + b.w) - Math.max(x0 + dx, b.x);
      const high = Math.min(y1 + 1 + dy, b.y + b.h) - Math.max(y0 + dy, b.y);
      if (wide > 0 && high > 0) sum += wide * high;
    }
    return sum / ((x1 + 1 - x0) * (y1 + 1 - y0));
  };
  /**
   * In line with the stroke a place has to match twice as well. A signature is often painted over in pieces, and its
   * faint letters pass for paint: what is left of it would be copied. Letters can't be told from paint for certain,
   * but it is known where they would be.
   */
  const doubted = (score: number, dx: number, dy: number): number => score * (1 + shareIn(c.rest, dx, dy));

  /** The known paint's score, plus how different the brushwork is all over that place, and how much of it is reused. */
  const placeScore = ({ dx, dy }: Offset): number => {
    const across = boxMean(c.across, W, x0 + dx, y0 + dy, x1 + 1 + dx, y1 + 1 + dy) - known.across;
    const down = boxMean(c.down, W, x0 + dx, y0 + dy, x1 + 1 + dx, y1 + 1 + dy) - known.down;
    const rough = TEXTURE * (across * across + down * down);
    return paintScore(c, part, dx, dy) + rough + REUSED * shareIn(c.used, dx, dy);
  };

  /** The place's score, plus its colours that don't belong where the part would put them. */
  const fullScore = (q: Offset, samples: readonly Sample[]): number => {
    const score = placeScore(q);
    if (score === Infinity) return score;
    const [r, g, b] = shift;
    let odd = 0;
    for (const { i, beside } of samples) {
      const v = rgb[i + q.dy * W + q.dx];
      if (v === UNKNOWN) return Infinity;
      odd += oddness(pack((v >> 16) + r, ((v >> 8) & 255) + g, (v & 255) + b), beside);
    }
    return doubted(score + odd / samples.length, q.dx, q.dy);
  };
  const fits = ({ dx, dy }: Offset): boolean =>
    x0 + dx >= 0 && y0 + dy >= 0 && x1 + dx < W && y1 + dy < H && !checked.some((i) => taken[i + dy * W + dx]);

  // The nearest places match best of all, but they still lie on the stroke itself. A few points tell most of them.
  const { x: tx, y: ty, w: tw, h: th } = c.takenBox;
  const touches = (dx: number, dy: number): boolean => {
    if (x1 + dx < tx || y1 + dy < ty || x0 + dx >= tx + tw || y0 + dy >= ty + th) return false;
    for (let k = 0; k < near.at.length; k++) if (taken[near.at[k] + dy * W + dx]) return true;
    return false;
  };
  // Every other offset, quickly. Straight across and straight up are among them: brushwork often runs that way.
  const step = W * H > 40_000 ? 2 : 1;
  const quick = (every: number, limit?: number): Place[] => {
    const places: Place[] = [];
    for (let dy = (y0 % every) - y0; dy < H - y1; dy += every) {
      for (let dx = (x0 % every) - x0; dx < W - x1; dx += every) {
        if (touches(dx, dy)) continue;
        const score = doubted(paintScore(c, part, dx, dy, QUICK, limit), dx, dy);
        if (score < Infinity) places.push({ dx, dy, score });
      }
    }
    return places.sort((a, b) => a.score - b.score);
  };
  const rank = (list: readonly Offset[], samples: readonly Sample[]): Place[] =>
    list
      .map(({ dx, dy }) => ({ dx, dy, score: fullScore({ dx, dy }, samples) }))
      .filter((q) => q.score < Infinity)
      .sort((a, b) => a.score - b.score);
  // Neighbouring offsets score alike: one of each group, so that the shortlist holds different places.
  const choose = (places: readonly Place[]): Offset[] => {
    const seen = new Set<string>();
    const shortlist: Offset[] = [];
    for (const q of rank(places, few)) {
      const square = `${Math.floor(q.dx / SPACING)} ${Math.floor(q.dy / SPACING)}`;
      if (shortlist.length === SHORTLIST) break;
      if (seen.has(square) || !fits(q)) continue;
      seen.add(square);
      shortlist.push(q);
    }
    return rank(shortlist, dense).slice(0, FINALISTS);
  };
  // A look at a few places tells how good the likely ones are. If none of those fits, all are looked at.
  const limit = quick(step * 4)[Math.ceil(LIKELY / 16)]?.score;
  let finalists = choose(quick(step, limit).slice(0, LIKELY));
  if (!finalists.length) finalists = choose(quick(1));
  // The place of the part before goes on where it left off, with no seam between the two.
  if (last && fits(last)) finalists.push(last);
  if (!finalists.length) return null;

  // The blend decides. It works on the part's own mask, with a pixel to spare around it.
  const m: Mask = { x: x0 - 1, y: y0 - 1, w: x1 - x0 + 3, h: y1 - y0 + 3, data: new Uint8Array(0) };
  const inMask = (i: number) => (Math.floor(i / W) - m.y) * m.w + (i % W) - m.x;
  m.data = new Uint8Array(m.w * m.h);
  for (const i of inside) m.data[inMask(i)] = 1;
  const here = cut(c, m, 0, 0);
  /** The place's score, plus what the blend itself makes of it: colours that don't belong, uneven correction. */
  const blendScore = (place: Offset): number => {
    const from = cut(c, m, place.dx, place.dy);
    const out = heal(here, from, m);
    const sum = [0, 0, 0];
    let sq = 0;
    let odd = 0;
    for (const q of dense) {
      const at = inMask(q.i) * 4;
      if (!out[at + 3]) continue;
      odd += oddness(pack(out[at], out[at + 1], out[at + 2]), q.beside);
      for (let i = 0; i < 3; i++) {
        const d = out[at + i] - from[at + i];
        sum[i] += d;
        sq += d * d;
      }
    }
    const uneven = sq / dense.length - sum.reduce((a, v) => a + (v / dense.length) ** 2, 0);
    return doubted(placeScore(place) + UNEVEN * uneven + odd / dense.length, place.dx, place.dy);
  };
  let { dx, dy } = finalists.map((q) => ({ ...q, score: blendScore(q) })).reduce(better);
  if (step > 1 && !(last?.dx === dx && last.dy === dy)) {
    const close = [-1, 0, 1].flatMap((j) => [-1, 0, 1].map((i) => ({ dx: dx + i, dy: dy + j })));
    ({ dx, dy } = rank(close.filter(fits), dense)[0]);
  }

  const out = heal(here, cut(c, m, dx, dy), m);
  for (const i of inside) {
    rgb[i] = pack(out[inMask(i) * 4], out[inMask(i) * 4 + 1], out[inMask(i) * 4 + 2]);
    taken[i] = COVERED;
  }
  c.used.push({ x: x0 + dx, y: y0 + dy, w: x1 + 1 - x0, h: y1 + 1 - y0 });
  return { dx, dy };
}

/** A box of the copy that far away, as RGBA; clear beyond the copy and under the stroke, as in the real blend. */
function cut(c: Copy, box: Box, dx: number, dy: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(box.w * box.h * 4);
  for (let y = 0; y < box.h; y++) {
    for (let x = 0; x < box.w; x++) {
      const px = x + box.x + dx;
      const py = y + box.y + dy;
      const i = py * c.w + px;
      if (px < 0 || py < 0 || px >= c.w || py >= c.h || c.taken[i] === UNDER) continue;
      const v = c.rgb[i];
      const o = (y * box.w + x) * 4;
      out[o] = v >> 16;
      out[o + 1] = (v >> 8) & 255;
      out[o + 2] = v & 255;
      out[o + 3] = c.taken[i] === COVERED ? CLEAN : 255;
    }
  }
  return out;
}

/**
 * Finds clean paint for a brush stroke, for one part of it after another: an offset for each box, or null when some
 * part has no place that is large enough. `data` is the picture, w × h, RGBA; `stroke` lies in its pixels, and the
 * boxes cut it up.
 *
 * For every part the search slides it over the picture and compares the paint known there, around the part and between
 * the letters, with the paint at the same spots of the other place: the brushwork should match, the colour be close,
 * the place near. Inside it, there must be no colour that doesn't belong, such as the signature's next letter, and in
 * line with the stroke, where that letter would be, a place has to match better than elsewhere. At the end the blend
 * itself is tried on the best places. Nothing is ever taken from under the stroke, and a part that is covered belongs
 * to the surroundings of the next one.
 */
export function findSources(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  stroke: Mask,
  boxes: readonly Box[],
): Offset[] | null {
  const takenBox = { x: stroke.x - 1, y: stroke.y - 1, w: stroke.w + 2, h: stroke.h + 2 };
  const c: Copy = {
    w,
    h,
    rgb: new Int32Array(w * h),
    taken: new Uint8Array(w * h),
    takenBox,
    used: [],
    rest: inLine(stroke),
    across: new Float64Array((w + 1) * (h + 1)),
    down: new Float64Array((w + 1) * (h + 1)),
  };
  for (let i = 0; i < c.rgb.length; i++) c.rgb[i] = pack(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
  measureTexture(c);
  const under: number[] = [];
  for (let y = 0; y < stroke.h; y++) {
    for (let x = 0; x < stroke.w; x++) if (stroke.data[y * stroke.w + x]) under.push((y + stroke.y) * w + x + stroke.x);
  }
  for (const i of under) c.taken[i] = UNDER;
  // The pixels right beside the stroke may hold a bit of a letter too.
  const border = new Set(under.flatMap((i) => neighbours(c, i)).filter((j) => !c.taken[j]));
  for (const j of border) c.taken[j] = BORDER;
  const rim = around(c, under);
  if (!rim.length) return null;
  const showing = showingOf(c, under, rim, Math.max(6, under.length / border.size));
  for (const i of under) if (!showing.has(i)) c.rgb[i] = UNKNOWN;

  const found: (Offset | undefined)[] = [];
  let last: Offset | undefined;
  for (const b of boxes) {
    const inside = under.filter((i) => {
      const x = i % w;
      const y = Math.floor(i / w);
      return x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h;
    });
    if (inside.length) {
      const offset = findSource(c, inside, last);
      if (!offset) return null;
      last = offset;
    }
    // A sliver of the stroke, too thin for a pixel here, goes with the part before it, or else with the next one.
    found.push(inside.length ? last : undefined);
  }
  return found.map((o, i) => o ?? found.slice(0, i).findLast(Boolean) ?? found.find(Boolean)!);
}
