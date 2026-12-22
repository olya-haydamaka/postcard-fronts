import { stepZoom, wheelZoomFactor } from '../geometry/stage';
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
  type Point,
  type Size,
  type View,
} from '../geometry/view';
import { byId, canvasRatio } from './dom';

/** What a press started: the moves that follow it, in picture pixels, and its end. */
export interface Drag {
  move(p: Point): void;
  /** `aborted`: by Esc, or because the browser took the pointer away. */
  end(aborted: boolean): void;
}

/** What the view shows and what a press on it does. All points are in the picture's own pixels. */
export interface Scene {
  size: Size;
  /** Draws the picture. One unit of the context is a pixel of the picture, `scale` of the canvas's own. */
  picture(c: CanvasRenderingContext2D, scale: number): void;
  /** Draws what lies over it: outlines, the brush. `px` is one screen pixel in units of the context. */
  marks(c: CanvasRenderingContext2D, px: number): void;
  /** A press: the drag it starts, or null to move the view instead. */
  press(p: Point): Drag | null;
  /** Where the pointer is now, or null when it left; gives the cursor to show there ('' to move the view). */
  hover(p: Point | null): string;
}

let scene: Scene | null = null;
let v: View = { k: 1, x: 0, y: 0 };
/** Size of the view in CSS px, and the canvases' pixels in one of them. */
let size: Size = { w: 0, h: 0 };
let ratio = 1;
let drag: Drag | null = null;
let pan: Point | null = null;
/** The pointer that does either of the two; the fingers on the view, and where. */
let held = -1;
const fingers = new Map<number, Point>();
/** Where the pointer is in the view, null outside it; whether Space is held down over it. */
let pointer: Point | null = null;
let space = false;
let frame = 0;
let pictureToo = false;

const el = () => byId('edView');
const context = (id: string): CanvasRenderingContext2D => {
  const c = byId<HTMLCanvasElement>(id).getContext('2d');
  if (!c) throw new Error('2D canvas unavailable');
  return c;
};

function paint(): void {
  frame = 0;
  if (!scene) return;
  const k = v.k * ratio;
  const start = (id: string): CanvasRenderingContext2D => {
    const c = context(id);
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, c.canvas.width, c.canvas.height);
    c.setTransform(k, 0, 0, k, v.x * ratio, v.y * ratio);
    return c;
  };
  if (pictureToo) {
    pictureToo = false;
    const c = start('edPic');
    c.imageSmoothingQuality = 'high';
    scene.picture(c, k);
  }
  scene.marks(start('edMarks'), 1 / v.k);
}

/** Draws the marks anew with the next frame, and with `picture` the picture under them too. */
export function redraw(picture = false): void {
  pictureToo ||= picture;
  frame ||= requestAnimationFrame(paint);
}

function showCursor(): void {
  if (!scene) return;
  const over = scene.hover(pointer && toPicture(v, pointer));
  el().style.cursor = pan ? 'grabbing' : space || !over ? 'grab' : over;
}

function show(next: View): void {
  v = next;
  if (!scene) return;
  const fit = fitScale(scene.size, size);
  byId('edZoom').textContent = `${Math.round((v.k / fit) * 100)}%`;
  byId<HTMLButtonElement>('edOut').disabled = byId<HTMLButtonElement>('edFit').disabled = v.k <= fit * 1.001;
  byId<HTMLButtonElement>('edIn').disabled = v.k >= maxScale(scene.size, size) / 1.001;
  showCursor();
  redraw(true);
}

/** Measures the view and its canvases; the zoom, and what is in the middle, stay as they are. */
function measure(): void {
  const view = el();
  const next = { w: view.clientWidth, h: view.clientHeight };
  if (!scene || !next.w || !next.h) return;
  ratio = canvasRatio(next.w, next.h);
  for (const id of ['edPic', 'edMarks']) {
    const cv = byId<HTMLCanvasElement>(id);
    cv.width = Math.round(next.w * ratio);
    cv.height = Math.round(next.h * ratio);
  }
  const before = size;
  size = next;
  show(before.w ? resized(v, scene.size, before, size) : fitView(scene.size, size));
  // Now, not with the next frame: a canvas is empty once its size is set.
  cancelAnimationFrame(frame);
  paint();
}

export function openView(s: Scene): void {
  scene = s;
  size = { w: 0, h: 0 };
  drag = pan = pointer = null;
  fingers.clear();
  space = false;
  measure();
}

/** The view stops answering and keeps showing what it shows. */
export function freezeView(): void {
  abortDrag();
  if (frame) {
    cancelAnimationFrame(frame);
    paint();
  }
  scene = null;
}

export function closeView(): void {
  freezeView();
  // Canvases this large are memory better used by the next picture.
  for (const id of ['edPic', 'edMarks']) byId<HTMLCanvasElement>(id).width = 0;
}

/** Ends what the pointer is doing, if anything, and takes it back. */
export function abortDrag(): boolean {
  if (!drag) return false;
  const d = drag;
  drag = null;
  d.end(true);
  showCursor();
  return true;
}

/** The point of the picture in the middle of the view. */
export const viewCentre = (): Point => toPicture(v, { x: size.w / 2, y: size.h / 2 });
/** Screen px per pixel of the picture. */
export const viewScale = (): number => v.k;

/** Wheel, pointer, two fingers, Space and the zoom buttons. Bound once; without an open scene they do nothing. */
export function bindView(): void {
  const view = el();
  const at = (e: MouseEvent): Point => {
    const box = view.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };
  new ResizeObserver(measure).observe(view);

  view.addEventListener(
    'wheel',
    (e) => {
      if (!scene) return;
      // Also a trackpad's pinch (it comes with ctrlKey), which would zoom the page.
      e.preventDefault();
      const lines = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? size.h : 1;
      show(zoomTo(v, v.k * wheelZoomFactor(e.deltaY * lines), at(e), scene.size, size));
    },
    { passive: false },
  );
  const zoomBy = (step: (zoom: number) => number) => () => {
    if (!scene) return;
    const fit = fitScale(scene.size, size);
    show(zoomTo(v, step(v.k / fit) * fit, { x: size.w / 2, y: size.h / 2 }, scene.size, size));
  };
  byId('edIn').addEventListener('click', zoomBy((z) => stepZoom(z, 1, EDITOR_ZOOM_STEPS)));
  byId('edOut').addEventListener('click', zoomBy((z) => stepZoom(z, -1, EDITOR_ZOOM_STEPS)));
  byId('edFit').addEventListener('click', zoomBy(() => 1));

  const marks = byId<HTMLCanvasElement>('edMarks');
  marks.addEventListener('pointerdown', (e) => {
    if (!scene || (e.button !== 0 && e.button !== 1)) return;
    const finger = e.pointerType === 'touch';
    // Only a finger joins another one: a hand resting on the screen must not disturb the pen.
    if ((drag || pan) && !(finger && fingers.has(held))) return;
    // The middle button would start the browser's own scrolling.
    e.preventDefault();
    if (finger) fingers.set(e.pointerId, at(e));
    if (fingers.size > 1) {
      // Two fingers move and zoom the view. What the first one began is taken back.
      abortDrag();
      pan = pointer = null;
      showCursor();
      redraw();
      return;
    }
    marks.setPointerCapture(e.pointerId);
    held = e.pointerId;
    pointer = at(e);
    if (e.button === 0 && !space) drag = scene.press(toPicture(v, pointer));
    if (!drag) pan = pointer;
    showCursor();
  });
  marks.addEventListener('pointermove', (e) => {
    if (!scene) return;
    const to = at(e);
    const from = fingers.get(e.pointerId);
    if (from) {
      const other = [...fingers.entries()].find(([id]) => id !== e.pointerId)?.[1];
      fingers.set(e.pointerId, to);
      if (other) {
        show(pinch(v, [from, other], [to, other], scene.size, size));
        return;
      }
    }
    if ((drag || pan) && e.pointerId !== held) return;
    pointer = to;
    if (pan) {
      const { x, y } = pan;
      pan = to;
      show(panBy(v, to.x - x, to.y - y, scene.size, size));
      return;
    }
    // A quick stroke has more points than the screen has frames; the browser hands them over together.
    const points = drag && e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    for (const p of points.length ? points : [e]) drag?.move(toPicture(v, at(p)));
    showCursor();
    redraw();
  });
  const release = (aborted: boolean) => (e: PointerEvent) => {
    fingers.delete(e.pointerId);
    if (e.pointerId !== held) return;
    pan = null;
    if (aborted) abortDrag();
    const d = drag;
    drag = null;
    d?.end(false);
    showCursor();
  };
  marks.addEventListener('pointerup', release(false));
  marks.addEventListener('pointercancel', release(true));
  marks.addEventListener('pointerleave', () => {
    if (drag || pan) return;
    pointer = null;
    showCursor();
    redraw();
  });

  // Space moves the view while the pointer is over it. Elsewhere it still presses the button that has the focus.
  const onSpace = (down: boolean) => (e: KeyboardEvent) => {
    if (e.code !== 'Space' || !scene || (!pointer && !space)) return;
    e.preventDefault();
    space = down;
    showCursor();
  };
  addEventListener('keydown', onSpace(true));
  addEventListener('keyup', onSpace(false));
  addEventListener('blur', () => (space = false));
}
