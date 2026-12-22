import { describe, expect, it } from 'vitest';
import { stepZoom } from '../src/geometry/stage';
import {
  EDITOR_ZOOM_STEPS,
  fitScale,
  fitView,
  maxScale,
  panBy,
  pinch,
  resized,
  toPicture,
  zoomTo,
  type Size,
  type View,
} from '../src/geometry/view';

const pic: Size = { w: 6000, h: 4000 };
const view: Size = { w: 1248, h: 848 };
const right = (v: View) => v.x + pic.w * v.k;
const bottom = (v: View) => v.y + pic.h * v.k;

describe('the picture in the editor', () => {
  it('at 100 % the whole picture is in the middle, with room around it', () => {
    // 1200 × 800 left: 0.2 px per picture px both ways.
    expect(fitView(pic, view)).toEqual({ k: 0.2, x: 24, y: 24 });
    const tall = fitView({ w: 1000, h: 4000 }, view);
    expect(tall).toEqual({ k: 0.2, x: 524, y: 24 });
  });

  it('a view with no size yet does no harm', () => {
    const v = fitView(pic, { w: 0, h: 0 });
    expect(v.k).toBeGreaterThan(0);
    expect(Object.values(v).every(Number.isFinite)).toBe(true);
  });

  it('zooms around the pointer, wherever on the picture that is: a signature in the corner stays under it', () => {
    for (const p of [pic, { w: 1000, h: 4000 }, { w: 6000, h: 900 }]) {
      const before = fitView(p, view);
      for (const [fx, fy] of [[1, 1], [0, 1], [0.8, 0.97], [0.5, 0.5]]) {
        const at = { x: before.x + fx * p.w * before.k, y: before.y + fy * p.h * before.k };
        let v = before;
        for (const k of [0.21, 0.3, 0.7, 1.9]) {
          v = zoomTo(v, k, at, p, view);
          expect(v.k).toBe(k);
          expect(toPicture(v, at).x).toBeCloseTo(fx * p.w, 6);
          expect(toPicture(v, at).y).toBeCloseTo(fy * p.h, 6);
        }
      }
    }
  });

  it('also from a view that was moved', () => {
    const at = { x: view.w / 2, y: view.h / 2 };
    let v = fitView(pic, view);
    for (const k of [0.25, 0.35, 0.5, 0.9, 1.5]) {
      v = panBy(zoomTo(v, k, at, pic, view), -1e6, 1e6, pic, view);
      const corner = { x: right(v), y: v.y };
      const next = zoomTo(v, k * 1.3, corner, pic, view);
      expect(right(next)).toBeCloseTo(corner.x, 6);
      expect(next.y).toBeCloseTo(corner.y, 6);
    }
  });

  it('never below the whole picture, and close enough to work on single strokes', () => {
    const fit = fitView(pic, view);
    expect(zoomTo(fit, 0.01, { x: 0, y: 0 }, pic, view)).toEqual(fit);
    expect(zoomTo(fit, 99, { x: 600, y: 400 }, pic, view).k).toBe(2);
    // A small picture still goes to 400 %.
    const small = { w: 300, h: 200 };
    expect(maxScale(small, view)).toBe(4 * fitScale(small, view));
  });

  it('a corner can be moved to the middle of the view, no further', () => {
    const close = zoomTo(fitView(pic, view), 1, { x: 600, y: 400 }, pic, view);
    const corner = panBy(close, -1e6, -1e6, pic, view);
    expect([right(corner), bottom(corner)]).toEqual([view.w / 2, view.h / 2]);
    const other = panBy(close, 1e6, 1e6, pic, view);
    expect([other.x, other.y]).toEqual([view.w / 2, view.h / 2]);
  });

  it('at 100 % it can not be moved at all', () => {
    const fit = fitView(pic, view);
    expect(panBy(fit, 300, -200, pic, view)).toEqual(fit);
  });

  it('zooming out from a corner never makes the picture jump', () => {
    let v = panBy(zoomTo(fitView(pic, view), 1, { x: 600, y: 400 }, pic, view), -1e6, -1e6, pic, view);
    while (v.k > fitScale(pic, view)) {
      const next = zoomTo(v, v.k * 0.99, { x: view.w / 2, y: view.h / 2 }, pic, view);
      expect(Math.hypot(right(next) - right(v), bottom(next) - bottom(v))).toBeLessThan(40);
      v = next;
    }
    expect(v).toEqual(fitView(pic, view));
  });

  it('two fingers keep the paint that is under them', () => {
    const start = zoomTo(fitView(pic, view), 0.5, { x: 600, y: 400 }, pic, view);
    const from = [{ x: 500, y: 300 }, { x: 700, y: 500 }];
    // Apart by half as much again, and to the left and down.
    const to = [{ x: 350, y: 290 }, { x: 650, y: 590 }];
    const v = pinch(start, from, to, pic, view);
    expect(v.k).toBeCloseTo(0.75, 9);
    for (const i of [0, 1]) {
      expect(toPicture(v, to[i]).x).toBeCloseTo(toPicture(start, from[i]).x, 6);
      expect(toPicture(v, to[i]).y).toBeCloseTo(toPicture(start, from[i]).y, 6);
    }
    // Two fingers on one spot say nothing about a size.
    const spot = [{ x: 500, y: 300 }, { x: 500, y: 300 }];
    expect(pinch(start, spot, spot, pic, view)).toEqual(start);
  });

  it('a resized window keeps the zoom and what is in the middle', () => {
    const v = panBy(zoomTo(fitView(pic, view), 1, { x: 600, y: 400 }, pic, view), -300, 200, pic, view);
    const to = { w: 948, h: 648 };
    const next = resized(v, pic, view, to);
    expect(next.k / fitScale(pic, to)).toBeCloseTo(v.k / fitScale(pic, view), 9);
    const middle = (s: Size) => ({ x: s.w / 2, y: s.h / 2 });
    expect(toPicture(next, middle(to)).x).toBeCloseTo(toPicture(v, middle(view)).x, 6);
    expect(toPicture(next, middle(to)).y).toBeCloseTo(toPicture(v, middle(view)).y, 6);
  });

  it('the buttons go up and down the same steps', () => {
    expect(stepZoom(1, 1, EDITOR_ZOOM_STEPS)).toBe(1.5);
    expect(stepZoom(5, 1, EDITOR_ZOOM_STEPS)).toBe(6);
    expect(stepZoom(5, -1, EDITOR_ZOOM_STEPS)).toBe(4);
    expect(stepZoom(1, -1, EDITOR_ZOOM_STEPS)).toBe(1);
  });
});
