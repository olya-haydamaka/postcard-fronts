import { describe, expect, it } from 'vitest';
import {
  addStep,
  canRedo,
  canUndo,
  currentEdits,
  goTo,
  parseEdits,
  redo,
  startHistory,
  stepEdit,
  stepKind,
  undo,
  type Edit,
  type History,
} from '../src/edit/edit';

const patch = (x: number): Edit => ({
  kind: 'patch',
  path: [x, 0, x + 9, 0, x + 9, 9],
  r: 0,
  pieces: [{ x: x - 1, y: -1, w: 11, h: 11, dx: -40, dy: 3 }],
});
const stroke: Edit = {
  kind: 'brush',
  path: [4, 4, 90, 9],
  r: 6,
  pieces: [
    { x: 0, y: 0, w: 50, h: 20, dx: 0, dy: 40 },
    { x: 50, y: 0, w: 50, h: 20, dx: 7, dy: 41 },
  ],
};

describe('undo and redo', () => {
  it('starts with nothing to undo', () => {
    const h = startHistory([]);
    expect([canUndo(h), canRedo(h), currentEdits(h)]).toEqual([false, false, []]);
    expect(undo(h)).toBe(h);
    expect(redo(h)).toBe(h);
  });

  it('goes back and forth over every step', () => {
    const one = addStep(startHistory([]), [patch(1)]);
    const two = addStep(one, [patch(1), stroke]);
    expect(currentEdits(two)).toEqual([patch(1), stroke]);
    expect(currentEdits(undo(two))).toEqual([patch(1)]);
    expect(currentEdits(undo(undo(two)))).toEqual([]);
    expect(currentEdits(redo(undo(undo(two))))).toEqual([patch(1)]);
    expect([canUndo(two), canRedo(two), canRedo(undo(two))]).toEqual([true, false, true]);
  });

  it('a new step after an undo drops what was undone', () => {
    const h = addStep(undo(addStep(startHistory([patch(1)]), [patch(1), stroke])), [patch(1), patch(20)]);
    expect(currentEdits(h)).toEqual([patch(1), patch(20)]);
    expect(canRedo(h)).toBe(false);
    expect(currentEdits(undo(h))).toEqual([patch(1)]);
  });

  it('removing all edits is a step like any other', () => {
    const h = addStep(startHistory([patch(1), stroke]), []);
    expect(currentEdits(h)).toEqual([]);
    expect(currentEdits(undo(h))).toEqual([patch(1), stroke]);
  });

  it('after a reload the stored edits can be undone one by one', () => {
    const h = startHistory([patch(1), stroke]);
    expect(currentEdits(h)).toEqual([patch(1), stroke]);
    expect(currentEdits(undo(h))).toEqual([patch(1)]);
    expect(currentEdits(undo(undo(h)))).toEqual([]);
    expect(canUndo(undo(undo(h)))).toBe(false);
  });

  it('goes to any step, and nowhere else', () => {
    const h = startHistory([patch(1), stroke, patch(20)]);
    const back = goTo(h, 1);
    expect(currentEdits(back)).toEqual([patch(1)]);
    // The undone steps are still there, until the next edit takes their place.
    expect(currentEdits(goTo(back, 3))).toEqual([patch(1), stroke, patch(20)]);
    expect(addStep(back, [patch(1), patch(30)]).steps.length).toBe(3);
    for (const at of [1, -1, 4]) expect(goTo(back, at)).toBe(back);
  });
});

describe('the list of steps', () => {
  const kinds = (h: History) => h.steps.map((_, i) => stepKind(h, i));

  it('tells what each step did', () => {
    let h = startHistory([patch(1)]);
    h = addStep(h, [patch(5)]);
    h = addStep(h, [patch(5), stroke]);
    h = addStep(h, []);
    h = addStep(h, [stroke]);
    expect(kinds(h)).toEqual(['start', 'patch', 'moved', 'brush', 'cleared', 'brush']);
    expect(h.steps.map((_, i) => stepEdit(h, i))).toEqual([undefined, patch(1), patch(5), stroke, undefined, stroke]);
    // Undone steps say the same.
    expect(kinds(goTo(h, 0))).toEqual(kinds(h));
  });

  it('after a reload there is one for each stored edit', () => {
    expect(kinds(startHistory([patch(1), stroke, stroke]))).toEqual(['start', 'patch', 'brush', 'brush']);
    expect(kinds(startHistory([]))).toEqual(['start']);
  });
});

describe('edits read back from storage', () => {
  it('come back as they were', () => {
    expect(parseEdits(structuredClone([patch(1), stroke]))).toEqual([patch(1), stroke]);
  });

  it('a card from before the editor has none', () => {
    for (const v of [undefined, null, 'edits', {}, 7]) expect(parseEdits(v)).toEqual([]);
  });

  it('anything that is not an edit is left out, the others stay', () => {
    const [piece] = stroke.pieces;
    const damaged: unknown[] = [
      null,
      'brush',
      { ...stroke, kind: 'clone' },
      { ...stroke, r: 0 },
      { ...stroke, r: NaN },
      { ...stroke, path: [] },
      { ...stroke, path: [1, 2, 3] },
      { ...stroke, path: [1, '2'] },
      { ...stroke, path: [1.5, 2] },
      { ...stroke, pieces: [] },
      { ...stroke, pieces: undefined },
      { ...stroke, pieces: [piece, null] },
      { ...stroke, pieces: [{ ...piece, w: 0 }] },
      { ...stroke, pieces: [{ ...piece, dx: Infinity }] },
      { ...patch(1), r: 5 },
      { ...patch(1), path: [1, 2, 3, 4] },
      { ...patch(1), pieces: stroke.pieces },
    ];
    expect(parseEdits([patch(1), ...damaged, stroke])).toEqual([patch(1), stroke]);
  });

  it('keeps nothing it does not know', () => {
    expect(parseEdits([{ ...stroke, note: 'x', pieces: stroke.pieces.map((p) => ({ ...p, z: 1 })) }])).toEqual([stroke]);
  });
});
