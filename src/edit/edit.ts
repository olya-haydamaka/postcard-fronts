import { bounds, moved, type Box } from './mask';

/** Where clean paint is, seen from the place it is for. */
export interface Offset {
  readonly dx: number;
  readonly dy: number;
}

/** The part of an edit inside this box takes its paint from there. */
export interface Piece extends Readonly<Box>, Offset {}

/**
 * One repair of a picture: the pixels under a shape are covered with clean paint from elsewhere in the same picture,
 * its colours matched at the edge. It is kept as this recipe, in the picture's own whole pixels, never as pixels: the
 * original file stays as it is, and the stage and the export redraw the repair from it (`render.ts`).
 */
export interface Edit {
  /** 'patch': `path` is the outline of the area that changes. 'brush': it is the line a round brush followed. */
  readonly kind: 'patch' | 'brush';
  /** x0, y0, x1, y1, … */
  readonly path: readonly number[];
  /** Brush radius; 0 for a patch. */
  readonly r: number;
  /** One piece for a patch. A long brush stroke is made of several, covered in this order. */
  readonly pieces: readonly Piece[];
}

/** The patch that copies the paint inside an outline to the place dx, dy away from it. */
export function patchEdit(outline: readonly number[], dx: number, dy: number): Edit {
  const path = moved(outline, dx, dy);
  const { x, y, w, h } = bounds(path);
  // A pixel to spare: scaled down for a quick look, the box is rounded and must still hold the whole area.
  return { kind: 'patch', path, r: 0, pieces: [{ x: x - 1, y: y - 1, w: w + 2, h: h + 2, dx: -dx, dy: -dy }] };
}

const isInt = (v: unknown): v is number => Number.isSafeInteger(v);
type Unknown<T> = Partial<Record<keyof T, unknown>> | null;

function parsePiece(v: unknown): Piece | null {
  const p = v as Unknown<Piece>;
  if (!p || typeof p !== 'object') return null;
  const { x, y, w, h, dx, dy } = p;
  if (!isInt(x) || !isInt(y) || !isInt(w) || !isInt(h) || !isInt(dx) || !isInt(dy) || w < 1 || h < 1) return null;
  return { x, y, w, h, dx, dy };
}

function parseEdit(v: unknown): Edit | null {
  const e = v as Unknown<Edit>;
  if (!e || typeof e !== 'object') return null;
  const { kind, path, r } = e;
  if (kind !== 'patch' && kind !== 'brush') return null;
  if (!Array.isArray(path) || path.length % 2 || path.length < (kind === 'patch' ? 6 : 2) || !path.every(isInt)) return null;
  if (!isInt(r) || (kind === 'patch' ? r !== 0 : r < 1)) return null;
  const pieces = Array.isArray(e.pieces) ? e.pieces.map(parsePiece) : [];
  if (!pieces.length || (kind === 'patch' && pieces.length > 1) || !pieces.every((p) => p !== null)) return null;
  return { kind, path, r, pieces };
}

/** Stored edits read back, each one checked; anything that isn't an edit is left out. Older cards have none. */
export const parseEdits = (v: unknown): Edit[] =>
  Array.isArray(v) ? v.map(parseEdit).filter((e): e is Edit => e !== null) : [];

/** Undo and redo: the list of edits after every step, oldest first, and the step shown now. */
export interface History {
  readonly steps: readonly (readonly Edit[])[];
  readonly at: number;
}

/** Starts from the edits a card already has, one step each: they can still be undone after a reload. */
export const startHistory = (edits: readonly Edit[]): History => ({
  steps: Array.from({ length: edits.length + 1 }, (_, i) => edits.slice(0, i)),
  at: edits.length,
});

export const currentEdits = (h: History): readonly Edit[] => h.steps[h.at];

/** A new step after the one shown now. The steps undone before it are gone. */
export const addStep = (h: History, edits: readonly Edit[]): History => ({
  steps: [...h.steps.slice(0, h.at + 1), edits],
  at: h.at + 1,
});

/** Back to a step, or forward to one that was undone. */
export const goTo = (h: History, at: number): History => (at === h.at || !h.steps[at] ? h : { ...h, at });

export const canUndo = (h: History): boolean => h.at > 0;
export const canRedo = (h: History): boolean => h.at < h.steps.length - 1;
export const undo = (h: History): History => goTo(h, h.at - 1);
export const redo = (h: History): History => goTo(h, h.at + 1);

/** What a step did: nothing yet, an edit with one of the tools, the last patch moved, or all edits removed. */
export type StepKind = 'start' | Edit['kind'] | 'moved' | 'cleared';
export function stepKind(h: History, i: number): StepKind {
  const last = stepEdit(h, i);
  if (!last) return i ? 'cleared' : 'start';
  return h.steps[i].length > h.steps[i - 1].length ? last.kind : 'moved';
}
/** The edit that a step made or moved, if it did. */
export const stepEdit = (h: History, i: number): Edit | undefined => h.steps[i]?.at(-1);
