/** Room kept around the whole picture at 100 %, px. */
const PAD = 24;
/** Zoomed in all the way, a pixel of the picture is this large on screen, px, unless 400 % is larger still. */
const MAX_K = 2;

/** The zoom buttons' steps in the picture editor: a large scan needs far more than the stage's 400 %. */
export const EDITOR_ZOOM_STEPS = [1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64];

export interface Size {
  w: number;
  h: number;
}
export interface Point {
  x: number;
  y: number;
}

/** How a picture lies in a view: screen px per picture px, and its top left corner, px from the view's own. */
export interface View extends Point {
  k: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const room = (view: Size): Size => ({ w: Math.max(1, view.w - 2 * PAD), h: Math.max(1, view.h - 2 * PAD) });

/** The scale at which the whole picture fits the view: 100 %. */
export function fitScale(pic: Size, view: Size): number {
  const { w, h } = room(view);
  return Math.min(w / pic.w, h / pic.h);
}
export const maxScale = (pic: Size, view: Size): number => Math.max(4 * fitScale(pic, view), MAX_K);

/**
 * Keeps the picture in the view: in the middle at 100 %, and the larger it is, the further it can be moved, up to its
 * edge in the middle of the view. A signature sits in a corner, and there it can be worked on with space around it. The
 * limit grows from nothing, so zooming out never makes the picture jump, and fast enough for zooming in to keep any
 * point of the picture under the pointer.
 */
function kept({ k, x, y }: View, pic: Size, view: Size): View {
  const fit = fitScale(pic, view);
  const axis = (at: number, side: number, full: number): number => {
    const centred = (full - side * k) / 2;
    const most = Math.min((side * k) / 2, Math.max(0, side * (k - fit)));
    return centred + clamp(at - centred, -most, most);
  };
  return { k, x: axis(x, pic.w, view.w), y: axis(y, pic.h, view.h) };
}

export const fitView = (pic: Size, view: Size): View => kept({ k: fitScale(pic, view), x: 0, y: 0 }, pic, view);

export const panBy = (v: View, dx: number, dy: number, pic: Size, view: Size): View =>
  kept({ k: v.k, x: v.x + dx, y: v.y + dy }, pic, view);

/** Zooms to scale `k`, keeping the point of the picture that is under `at` (px in the view) where it is. */
export function zoomTo(v: View, k: number, at: Point, pic: Size, view: Size): View {
  const next = clamp(k, fitScale(pic, view), maxScale(pic, view));
  const f = next / v.k;
  return kept({ k: next, x: at.x - (at.x - v.x) * f, y: at.y - (at.y - v.y) * f }, pic, view);
}

/** Two fingers moved from one pair of points to another: what lay between them stays between them. */
export function pinch(v: View, from: readonly Point[], to: readonly Point[], pic: Size, view: Size): View {
  const apart = ([a, b]: readonly Point[]): number => Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
  const middle = ([a, b]: readonly Point[]): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const [was, is] = [middle(from), middle(to)];
  const zoomed = zoomTo(v, (v.k * apart(to)) / apart(from), was, pic, view);
  return panBy(zoomed, is.x - was.x, is.y - was.y, pic, view);
}

/** The view after its size changed: the same zoom, and the same point of the picture in the middle. */
export function resized(v: View, pic: Size, from: Size, to: Size): View {
  const f = fitScale(pic, to) / fitScale(pic, from);
  return kept({ k: v.k * f, x: to.w / 2 - (from.w / 2 - v.x) * f, y: to.h / 2 - (from.h / 2 - v.y) * f }, pic, to);
}

/** The point of the picture under a point of the view. */
export const toPicture = (v: View, p: Point): Point => ({ x: (p.x - v.x) / v.k, y: (p.y - v.y) / v.k });
