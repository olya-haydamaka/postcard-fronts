import {
  addStep,
  canRedo,
  canUndo,
  currentEdits,
  goTo,
  patchEdit,
  redo,
  startHistory,
  stepEdit,
  stepKind,
  undo,
  type Edit,
  type History,
} from '../edit/edit';
import { bounds, inOutline, moved, shapeMask } from '../edit/mask';
import { drawPicture, flatten, reader, renderEdit, type Layer } from '../edit/render';
import { findPieces, repair, type Search } from '../edit/repair';
import type { Point } from '../geometry/view';
import { t } from '../i18n';
import { decodeFull, PREVIEW_MAX_SIDE } from '../io/decode';
import { downscale } from '../io/downscale';
import { padNumber } from '../io/filename';
import { setPreview, type Slot } from '../state/store';
import { saveSoon } from './autosave';
import { byId, keyLetter, wait } from './dom';
import {
  abortDrag,
  bindView,
  closeView,
  freezeView,
  openView,
  redraw,
  viewCentre,
  viewScale,
  type Drag,
} from './editor-view';
import { toast } from './toast';

/** The colours of the lines over the picture (tokens.css: ink, terracotta), each on a white casing. */
const INK = '#2b241d';
const TERRA = '#b5533a';
/** The stroke being painted, until its paint is found. */
const TINT = 'rgba(181, 83, 58, 0.45)';

/** The picture under a patch is worked out at most this large while it is dragged, px; at full size once it is dropped. */
const QUICK_PX = 120_000;
/** A shorter drag than this is a click, screen px. */
const CLICK_PX = 4;

/** The line a round brush followed. */
type Stroke = Pick<Edit, 'path' | 'r'>;

interface Session {
  sl: Slot;
  /** The picture at full size, without the edits. Until it is read, the card's preview stands in for it. */
  full: ImageBitmap | null;
  history: History;
  /**
   * A layer for each edit drawn so far: null for one that covers nothing. An edit lies on the same ones in every step
   * that has it, so its layer stays right, and going back and forth between steps draws nothing anew.
   */
  layers: WeakMap<Edit, Layer | null>;
  /** Around the clean piece. It stays, so that another copy can be dragged from it. */
  outline: number[] | null;
  /** The patch dropped last. It can be moved as long as it is the last edit. */
  placed: Edit | null;
  /** The outline being drawn. */
  line: readonly number[] | null;
  /** The patch being dragged, and what lies under it. */
  moving: { edit: Edit; below: Layer[] } | null;
  /** Where the brush is shown. */
  brushAt: Point | null;
  /** The step pointed at in the list: the picture shows where it is. */
  pointed: number | null;
  /** Strokes that are not covered yet: the one being painted, and those whose clean paint is being looked for. */
  strokes: Stroke[];
  /** Settles once all of them are done. They are healed one after another: each belongs to the next one's picture. */
  healing: Promise<void>;
}

let s: Session | null = null;
let finish = (): void => {};
/** Kept from one picture to the next. The size is the slider's position: pictures differ too much for a size in px. */
let tool: 'patch' | 'brush' = 'patch';
let brushStep = 40;

const button = (id: string) => byId<HTMLButtonElement>(id);
const layersOf = (x: Session, edits: readonly Edit[]): Layer[] =>
  edits.map((e) => x.layers.get(e)).filter((l): l is Layer => !!l);
const nextPaint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
const inPicture = ({ iw, ih }: Slot, p: Point, spare = 0) =>
  p.x > -spare && p.y > -spare && p.x < iw + spare && p.y < ih + spare;

/** The brush's width in picture px: from 0.4 % of the picture's long side to 10 %. */
const brushWidth = ({ iw, ih }: Slot): number =>
  Math.max(2, Math.round(Math.max(iw, ih) * 0.004 * 25 ** (brushStep / 100)));
const brushRadius = (sl: Slot): number => Math.max(1, Math.round(brushWidth(sl) / 2));

// ── Edits ──────────────────────────────────────────────────────────────────────────────────────────────────

/** Draws the layer of an edit that has none yet, over the edits before it. */
function drawEdit(x: Session, full: ImageBitmap, edits: readonly Edit[], i: number): void {
  if (!x.layers.has(edits[i])) x.layers.set(edits[i], renderEdit(edits[i], full, layersOf(x, edits.slice(0, i))));
}

/** Goes to a step of the history: drawn first, then kept with the card, so no edit is kept that can't be drawn. */
function show(x: Session, history: History): void {
  const { full } = x;
  if (!full) return;
  const edits = currentEdits(history);
  x.placed = null;
  edits.forEach((_, i) => drawEdit(x, full, edits, i));
  redraw(true);
  x.history = history;
  x.sl.edits = edits;
  saveSoon();
  renderTools();
  showCurrentStep();
}

/** Undo, redo, remove all, or a step of the list. The outline stays, for another copy. */
function go(to: (h: History) => History): void {
  if (!s?.full || abortDrag()) return;
  if (s.strokes.length) {
    // Strokes still being healed are the last things done: undo takes back the last of them, and there is nothing to
    // redo. Everything else takes them all back.
    if (to === undo) s.strokes = s.strokes.slice(0, -1);
    else if (to !== redo) s.strokes = [];
    renderTools();
    redraw();
    if (to === undo || to === redo) return;
  }
  const history = to(s.history);
  if (history !== s.history) show(s, history);
}

// ── Patch ──────────────────────────────────────────────────────────────────────────────────────────────────

/** Whether an outline covers anything of the picture: a line drawn there and back doesn't. */
const covers = ({ iw, ih }: Slot, path: readonly number[]): boolean => shapeMask({ kind: 'patch', path, r: 0 }, iw, ih) !== null;

/** Draws an outline around clean paint. A click instead of a drag clears the one before. */
function outlineDrag(x: Session, from: Point): Drag {
  const { outline, placed } = x;
  // The outline stays inside the picture: there is no paint beyond its border.
  const add = (p: Point) => {
    const to = [Math.max(0, Math.min(x.sl.iw, Math.round(p.x))), Math.max(0, Math.min(x.sl.ih, Math.round(p.y)))];
    const [lx, ly] = path.slice(-2);
    if (path.length && Math.max(Math.abs(to[0] - lx), Math.abs(to[1] - ly)) * viewScale() < 1.5) return;
    path.push(...to);
  };
  const path: number[] = [];
  add(from);
  x.outline = x.placed = null;
  x.line = path;
  return {
    move: add,
    end: (aborted) => {
      x.line = null;
      const { w, h } = bounds(path);
      if (aborted) Object.assign(x, { outline, placed });
      else if (Math.max(w, h) * viewScale() >= CLICK_PX && covers(x.sl, path)) x.outline = path;
      redraw();
    },
  };
}

/** Drags a copy of the clean piece, or the patch dropped last. */
function patchDrag(x: Session, from: Point, source: readonly number[], again: Edit | null): Drag {
  const start = again ? { x: -again.pieces[0].dx, y: -again.pieces[0].dy } : { x: 0, y: 0 };
  const before = currentEdits(x.history).slice(0, again ? -1 : undefined);
  const below = layersOf(x, before);
  let far = false;
  return {
    move: (p) => {
      far ||= Math.max(Math.abs(p.x - from.x), Math.abs(p.y - from.y)) * viewScale() >= CLICK_PX;
      if (!far) return;
      x.moving = { edit: patchEdit(source, Math.round(start.x + p.x - from.x), Math.round(start.y + p.y - from.y)), below };
      redraw(true);
    },
    end: (aborted) => {
      const edit = x.moving?.edit;
      x.moving = null;
      redraw(true);
      if (!edit || aborted) return;
      // Dropped beside the picture: no step, and a patch that was there before is back in its place.
      if (!covers(x.sl, edit.path)) return;
      show(x, addStep(x.history, [...before, edit]));
      x.placed = edit;
    },
  };
}

/** Where the patch's paint comes from: the outline it was copied from. */
const sourceOf = (e: Edit): number[] => moved(e.path, e.pieces[0].dx, e.pieces[0].dy);

function pressPatch(x: Session, p: Point): Drag | null {
  if (x.placed && inOutline(x.placed.path, p.x, p.y)) return patchDrag(x, p, sourceOf(x.placed), x.placed);
  if (x.outline && inOutline(x.outline, p.x, p.y)) return patchDrag(x, p, x.outline, null);
  return inPicture(x.sl, p) ? outlineDrag(x, p) : null;
}

/** The patch where it is now, blended at the screen's resolution or less: every frame of a drag draws it anew. */
const quick = document.createElement('canvas').getContext('2d');

function drawMoving(c: CanvasRenderingContext2D, scale: number, full: ImageBitmap, m: NonNullable<Session['moving']>): void {
  const { w, h } = bounds(m.edit.path);
  const q = Math.min(1, scale, Math.sqrt(QUICK_PX / Math.max(1, w * h)));
  const r = repair(m.edit, full.width, full.height, reader(full, m.below), q);
  if (!r || !quick) return;
  quick.canvas.width = r.w;
  quick.canvas.height = r.h;
  quick.putImageData(new ImageData(r.data, r.w, r.h), 0, 0);
  c.drawImage(quick.canvas, r.x / q, r.y / q, r.w / q, r.h / q);
}

// ── Healing brush ──────────────────────────────────────────────────────────────────────────────────────────

function brushDrag(x: Session, from: Point): Drag {
  const r = brushRadius(x.sl);
  const path = [Math.round(from.x), Math.round(from.y)];
  const stroke: Stroke = { path, r };
  x.strokes.push(stroke);
  return {
    move: (p) => {
      const [px, py] = [Math.round(p.x), Math.round(p.y)];
      const [lx, ly] = path.slice(-2);
      if (Math.max(Math.abs(px - lx), Math.abs(py - ly)) >= Math.max(1, r / 8)) path.push(px, py);
    },
    end: (aborted) => {
      if (aborted) drop(x, stroke);
      else x.healing = x.healing.then(() => healStroke(x, stroke));
      renderTools();
      redraw();
    },
  };
}

function drop(x: Session, stroke: Stroke): void {
  x.strokes = x.strokes.filter((q) => q !== stroke);
  renderTools();
  redraw();
}

let worker: Worker | null = null;

/** The search, in a worker (`source.worker.ts`). One at a time: strokes are healed one after another. */
const search: Search = (...a) =>
  new Promise((resolve, reject) => {
    worker ??= new Worker(new URL('../edit/source.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<Awaited<ReturnType<Search>>>) => resolve(e.data);
    worker.onerror = (e) => {
      worker?.terminate();
      worker = null;
      reject(new Error(e.message || 'The search for clean paint failed'));
    };
    worker.postMessage(a);
  });

/** Finds clean paint for a stroke and covers it. The stroke stays tinted while that takes a moment. */
async function healStroke(x: Session, stroke: Stroke): Promise<void> {
  const { full } = x;
  if (!full || !x.strokes.includes(stroke)) return;
  try {
    const { path, r } = stroke;
    const picture = reader(full, layersOf(x, currentEdits(x.history)));
    const pieces = await findPieces(stroke, full.width, full.height, picture, search);
    // Undone in the meantime.
    if (!x.strokes.includes(stroke)) return;
    if (pieces) show(x, addStep(x.history, [...currentEdits(x.history), { kind: 'brush', path, r, pieces }]));
    else toast(t('noSource'));
  } catch (err) {
    console.error(err);
    toast(t('noSource'));
  } finally {
    drop(x, stroke);
  }
}

// ── What is on screen ──────────────────────────────────────────────────────────────────────────────────────

function trace(c: CanvasRenderingContext2D, path: readonly number[], close: boolean): void {
  c.beginPath();
  for (let i = 0; i < path.length; i += 2) c.lineTo(path[i], path[i + 1]);
  if (close) c.closePath();
}

/** A line that shows on any paint: coloured, on a white casing. */
function strokeLine(c: CanvasRenderingContext2D, px: number, colour: string, dash: number[] = []): void {
  c.lineJoin = c.lineCap = 'round';
  c.setLineDash([]);
  c.lineWidth = 3.5 * px;
  c.strokeStyle = 'rgba(255, 255, 255, 0.9)';
  c.stroke();
  c.lineCap = 'butt';
  c.setLineDash(dash.map((d) => d * px));
  c.lineWidth = 1.5 * px;
  c.strokeStyle = colour;
  c.stroke();
}

/** Around the area of an edit. */
function outlineEdit(c: CanvasRenderingContext2D, px: number, { kind, path, r }: Edit): void {
  if (kind === 'patch') {
    trace(c, path, true);
    strokeLine(c, px, TERRA);
    return;
  }
  // A brush stroke, once for each colour of the line, always a little thinner. The last one clears the inside.
  traceBrush(c, path);
  for (const [wider, colour] of [[3.5, '#fff'], [1.5, TERRA], [-1.5, '#fff'], [-3.5, null]] as const) {
    c.lineWidth = Math.max(0.01, 2 * r + wider * px);
    c.strokeStyle = colour ?? '#000';
    c.globalCompositeOperation = colour ? 'source-over' : 'destination-out';
    c.stroke();
  }
  c.globalCompositeOperation = 'source-over';
}

/** The line a round brush followed, ready to be drawn as wide as the brush. */
function traceBrush(c: CanvasRenderingContext2D, path: readonly number[]): void {
  // A click is a line of no length: its round ends make the dot.
  trace(c, path.length > 2 ? path : [...path, ...path], false);
  c.lineJoin = c.lineCap = 'round';
  c.setLineDash([]);
}

function drawMarks(x: Session, c: CanvasRenderingContext2D, px: number): void {
  // First, because the inside of a stroke is cleared.
  const pointed = x.pointed === null ? undefined : stepEdit(x.history, x.pointed);
  if (pointed) outlineEdit(c, px, pointed);
  if (tool === 'patch') {
    const patch = x.moving?.edit ?? x.placed;
    const source = patch ? sourceOf(patch) : x.outline;
    if (source) {
      trace(c, source, true);
      strokeLine(c, px, INK, [5, 4]);
    }
    if (patch) {
      trace(c, patch.path, true);
      strokeLine(c, px, TERRA);
    }
    if (x.line) {
      trace(c, x.line, false);
      strokeLine(c, px, INK);
    }
  }
  for (const { path, r } of x.strokes) {
    traceBrush(c, path);
    c.lineWidth = 2 * r;
    c.strokeStyle = TINT;
    c.stroke();
  }
  if (tool === 'brush' && x.brushAt) {
    c.beginPath();
    c.arc(x.brushAt.x, x.brushAt.y, brushRadius(x.sl), 0, 2 * Math.PI);
    strokeLine(c, px, INK);
  }
}

function hover(x: Session, p: Point | null): string {
  x.brushAt = p;
  if (!p || !x.full) return '';
  if (tool === 'brush') return inPicture(x.sl, p, brushRadius(x.sl)) ? 'none' : '';
  if (x.strokes.length) return 'progress';
  const over = (path?: readonly number[] | null) => !!path && inOutline(path, p.x, p.y);
  if (x.moving || (!x.line && (over(x.placed?.path) || over(x.outline)))) return 'move';
  return x.line || inPicture(x.sl, p) ? 'crosshair' : '';
}

function press(x: Session, p: Point): Drag | null {
  // Not read yet, or on its way out: the view can still be moved.
  if (!x.full || s !== x) return null;
  // A patch goes on top of the strokes: it waits for them.
  if (tool === 'patch') return x.strokes.length ? { move: () => {}, end: () => {} } : pressPatch(x, p);
  return inPicture(x.sl, p, brushRadius(x.sl)) ? brushDrag(x, p) : null;
}

function renderTools(): void {
  if (!s) return;
  const ready = !!s.full;
  button('edUndo').disabled = !ready || !(s.strokes.length || canUndo(s.history));
  button('edRedo').disabled = !ready || !canRedo(s.history);
  button('edReset').disabled = !ready || !currentEdits(s.history).length;
  for (const [id, of] of [
    ['toolPatch', 'patch'],
    ['toolBrush', 'brush'],
  ] as const) {
    button(id).classList.toggle('on', tool === of);
    button(id).setAttribute('aria-pressed', String(tool === of));
  }
  byId('toolHow').textContent = t(tool === 'patch' ? 'patchHow' : 'brushHow');
  byId('brushRow').hidden = tool !== 'brush';
  byId<HTMLInputElement>('brushSize').value = String(brushStep);
  byId('brushV').textContent = `${brushWidth(s.sl)} px`;
  byId('edLoading').hidden = ready;
  renderSteps(s.history, ready);
}

const STEP_NAMES = {
  start: 'stepStart',
  patch: 'toolPatch',
  brush: 'toolBrush',
  moved: 'stepMoved',
  cleared: 'stepCleared',
} as const;

function buildStep(): HTMLElement {
  const row = document.createElement('li');
  const b = document.createElement('button');
  const n = document.createElement('span');
  n.className = 'n';
  b.append(n, document.createElement('span'));
  row.append(b);
  return row;
}

/** The list of steps. Those undone stay in it, crossed out. Rows are reused: the one with the focus must keep it. */
function renderSteps(h: History, ready: boolean): void {
  const list = byId('edSteps');
  while (list.children.length > h.steps.length) list.lastElementChild?.remove();
  while (list.children.length < h.steps.length) list.append(buildStep());
  [...list.querySelectorAll('button')].forEach((b, i) => {
    b.children[0].textContent = i ? String(i) : '';
    b.children[1].textContent = t(STEP_NAMES[stepKind(h, i)]);
    b.title = t('stepTip');
    b.disabled = !ready;
    b.className = i === h.at ? 'cur' : i > h.at ? 'off' : '';
    b.ariaCurrent = i === h.at ? 'step' : null;
  });
}

/** Scrolls the list, and nothing around it, until the step shown now is in view. */
function showCurrentStep(): void {
  const list = byId('edSteps');
  const row = list.querySelector('.cur')?.parentElement;
  if (!row) return;
  const { offsetTop: top, offsetHeight: h } = row;
  list.scrollTop = Math.max(top + h - list.clientHeight, Math.min(list.scrollTop, top));
}

// ── Opening and closing ────────────────────────────────────────────────────────────────────────────────────

/** The page under the editor, out of reach while it is open. */
const page = () => document.querySelectorAll<HTMLElement>('body > header, body > main');

/** Reads the original picture at full size and draws its edits over it. The preview stays on screen until all are in. */
async function load(x: Session): Promise<void> {
  const { bitmap, iw, ih } = await decodeFull(x.sl.file);
  try {
    if (iw !== x.sl.iw || ih !== x.sl.ih) throw new Error(`${x.sl.file.name} changed since it was added`);
    const edits = currentEdits(x.history);
    for (let i = 0; i < edits.length; i++) {
      drawEdit(x, bitmap, edits, i);
      await nextPaint();
    }
  } catch (err) {
    bitmap.close();
    throw err;
  }
  x.full = bitmap;
  renderTools();
  redraw(true);
}

/** The card's preview with the edits as they are now, made the way a reload makes it. Takes over the full picture. */
async function newPreview(full: ImageBitmap, layers: readonly Layer[]): Promise<ImageBitmap> {
  if (!layers.length) return downscale(full, PREVIEW_MAX_SIDE);
  try {
    return await downscale(await flatten(full, layers), PREVIEW_MAX_SIDE);
  } finally {
    full.close();
  }
}

/**
 * The picture editor on one card, over the whole page. Every edit is kept with the card at once; the file itself never
 * changes. Resolves once it is closed and the card's preview shows the result.
 */
export async function openEditor(sl: Slot): Promise<void> {
  const before = sl.edits;
  const x: Session = {
    sl,
    full: null,
    history: startHistory(before),
    layers: new WeakMap(),
    outline: null,
    placed: null,
    line: null,
    moving: null,
    brushAt: null,
    pointed: null,
    strokes: [],
    healing: Promise.resolve(),
  };
  s = x;
  const done = new Promise<void>((resolve) => (finish = resolve));
  const editor = byId('editor');
  byId('edName').textContent = sl.num === null ? sl.t : `${padNumber(sl.num)} ${sl.t}`;
  editor.hidden = false;
  for (const el of page()) el.inert = true;
  button('edDone').disabled = false;
  renderTools();
  openView({
    size: { w: sl.iw, h: sl.ih },
    picture: (c, scale) => {
      if (!x.full) c.drawImage(sl.preview, 0, 0, sl.iw, sl.ih);
      else {
        drawPicture(c, x.full, x.moving ? x.moving.below : layersOf(x, currentEdits(x.history)));
        if (x.moving) drawMoving(c, scale, x.full, x.moving);
      }
    },
    marks: (c, px) => drawMarks(x, c, px),
    press: (p) => press(x, p),
    hover: (p) => hover(x, p),
  });
  editor.focus();
  try {
    await Promise.all([
      done,
      load(x).catch((err: unknown) => {
        console.error(err);
        toast(t('cantRead', sl.name));
        finish();
      }),
    ]);
    // No more edits. The strokes still being healed belong to the result.
    abortDrag();
    s = null;
    await x.healing;
    // What is on screen stays there until the card's new preview is ready.
    freezeView();
    await wait(30);
    const same = sl.edits.length === before.length && sl.edits.every((e, i) => e === before[i]);
    if (!x.full) return;
    if (same) x.full.close();
    else setPreview(sl, await newPreview(x.full, layersOf(x, sl.edits)));
  } catch (err) {
    // The edits are kept with the card all the same; only its preview could not be drawn.
    console.error(err);
    toast(t('cantRead', sl.name));
  } finally {
    s = null;
    for (const el of page()) el.inert = false;
    editor.hidden = true;
    closeView();
  }
}

/** The editor's controls and keys, bound once. */
export function bindEditor(): void {
  bindView();
  button('edDone').addEventListener('click', () => {
    button('edDone').disabled = true;
    finish();
  });
  button('edUndo').addEventListener('click', () => go(undo));
  button('edRedo').addEventListener('click', () => go(redo));
  // A step too, so it can be undone.
  button('edReset').addEventListener('click', () => go((h) => addStep(h, [])));
  const steps = byId('edSteps');
  /** The step whose row an event is on, or null between them. */
  const stepOf = (e: Event): number | null => {
    const row = (e.target as Element).closest('li');
    return row && [...steps.children].indexOf(row);
  };
  steps.addEventListener('click', (e) => {
    const i = stepOf(e);
    if (i !== null) go((h) => goTo(h, i));
  });
  const point = (i: number | null) => {
    if (!s) return;
    s.pointed = i;
    redraw();
  };
  for (const type of ['pointerover', 'focusin']) steps.addEventListener(type, (e) => point(stepOf(e)));
  for (const type of ['pointerleave', 'focusout']) steps.addEventListener(type, () => point(null));
  // Opened, or shorter than before: the brush's size takes some of its room.
  new ResizeObserver(showCurrentStep).observe(steps);
  for (const [id, of] of [
    ['toolPatch', 'patch'],
    ['toolBrush', 'brush'],
  ] as const) {
    button(id).addEventListener('click', () => {
      tool = of;
      renderTools();
      redraw();
    });
  }
  const size = byId<HTMLInputElement>('brushSize');
  size.addEventListener('input', () => {
    brushStep = Number(size.value);
    renderTools();
    // The brush itself, in the middle of the view until the pointer is back over it: its width in px says little.
    if (s) s.brushAt = viewCentre();
    redraw();
  });

  addEventListener('keydown', (e) => {
    if (!s) return;
    if (e.key === 'Escape') {
      if (abortDrag()) return;
      s.outline = s.placed = null;
      redraw();
      return;
    }
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const key = keyLetter(e);
    if (key !== 'z' && key !== 'y') return;
    e.preventDefault();
    go(key === 'y' || e.shiftKey ? redo : undo);
  });
}
