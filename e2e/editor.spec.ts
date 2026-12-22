import { expect, test, type Page } from '@playwright/test';
import type { Box } from '../src/edit/mask';
import { LANGS } from '../src/i18n';
import { dabs, type Colour } from '../tests/picture-fixture';
import {
  addGeneratedImages,
  bytes,
  decodeDownload,
  nextDownloads,
  pixel,
  saved,
  tiffFixture,
  toast,
  watchErrors,
  type DecodedTiff,
  type ImageSpec,
} from './helpers';

type Point = [x: number, y: number];

/** 20 px per mm of the card with its bleed, so it fills the card exactly; larger than the preview, so that is scaled. */
const W = 2180;
const H = 3040;
const SIGNATURE: Box = { x: 1400, y: 2700, w: 400, h: 100 };
const signed = (name = '01 Багрянці.jpg'): ImageSpec => ({ name, w: W, h: H, color: '#e0b080', signature: SIGNATURE });
/** Clean paint to the left of the signature, the point to take it by, and how far to drag it. */
const CLEAN: Point[] = [[500, 2650], [1000, 2650], [1000, 2850], [500, 2850], [500, 2650]];
const GRIP: Point = [750, 2750];
const ONTO = 850;

let errors: string[] = [];

test.beforeEach(async ({ page, browserName }) => {
  errors = watchErrors(page, browserName);
  await page.goto('/');
});

test.afterEach(() => {
  expect(errors, 'console errors (CSP violations included)').toEqual([]);
});

async function openEditor(page: Page): Promise<void> {
  await page.click('#edit');
  await expect(page.locator('#editor')).toBeVisible();
  await expect(page.locator('#edLoading')).toBeHidden();
}
async function closeEditor(page: Page): Promise<void> {
  await page.click('#edDone');
  await expect(page.locator('#editor')).toBeHidden();
}

/** Where a point of the picture is on screen, by the transform that the view was drawn with. */
const onScreen = (page: Page, at: Point): Promise<Point> =>
  page.locator('#edPic').evaluate((el, [x, y]) => {
    const cv = el as HTMLCanvasElement;
    const box = cv.getBoundingClientRect();
    const m = cv.getContext('2d')!.getTransform();
    const ratio = cv.width / box.width;
    return [box.left + (m.a * x + m.e) / ratio, box.top + (m.d * y + m.f) / ratio];
  }, at);

/** Presses at the first point of the picture and moves through the others. */
async function press(page: Page, ...path: Point[]): Promise<void> {
  const [from, ...to] = await Promise.all(path.map((p) => onScreen(page, p)));
  await page.mouse.move(...from);
  await page.mouse.down();
  for (const p of to) await page.mouse.move(...p, { steps: 4 });
}
async function drag(page: Page, ...path: Point[]): Promise<void> {
  await press(page, ...path);
  await page.mouse.up();
}
/** Draws around the clean paint and drags a copy of it onto the signature. */
async function patch(page: Page): Promise<void> {
  await drag(page, ...CLEAN);
  await drag(page, GRIP, [GRIP[0] + ONTO, GRIP[1]]);
}
/** One stroke along the signature, wider than it is high. */
async function brush(page: Page, b = SIGNATURE): Promise<void> {
  await page.click('#toolBrush');
  await page.fill('#brushSize', '80');
  await drag(page, [b.x, b.y + b.h / 2], [b.x + b.w, b.y + b.h / 2]);
}

/** Dark pixels on a canvas, in a box of the picture: in the editor, or on the card (which it fills). */
const inkOn = (page: Page, id: 'edPic' | 'front', box = SIGNATURE, w = W): Promise<number> =>
  page.locator(`#${id}`).evaluate(
    (el, { box, w }) => {
      const cv = el as HTMLCanvasElement;
      const c = cv.getContext('2d')!;
      const m = cv.id === 'front' ? new DOMMatrix([cv.width / w, 0, 0, cv.width / w, 0, 0]) : c.getTransform();
      const at = [m.a * box.x + m.e, m.d * box.y + m.f, m.a * box.w, m.d * box.h].map(Math.round);
      const { data } = c.getImageData(at[0], at[1], at[2], at[3]);
      let n = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i] < 120) n++;
      return n;
    },
    { box, w },
  );
const expectInk = (page: Page, id: 'edPic' | 'front', shown: boolean, box = SIGNATURE, w = W) =>
  expect.poll(async () => (await inkOn(page, id, box, w)) > 0, `the signature on #${id}`).toBe(shown);

/** The rows of the list of edits: «> » before the step shown now, «- » before the undone ones, which are crossed out. */
const steps = (page: Page): Promise<string[]> =>
  page.locator('#edSteps button').evaluateAll((rows) =>
    rows.map((b) => {
      const [n, name] = [...b.children] as HTMLElement[];
      const undone = getComputedStyle(name).textDecorationLine === 'line-through';
      return (b.ariaCurrent === 'step' ? '> ' : undone ? '- ' : '') + `${n.textContent} ${name.textContent}`.trim();
    }),
  );
const step = (page: Page, i: number) => page.locator('#edSteps button').nth(i);
const expectSteps = (page: Page, ...rows: string[]) => expect.poll(() => steps(page)).toEqual(rows);

/** The box of the lines drawn over the picture, in the picture's pixels, and whether its middle is clear. */
const marks = (page: Page): Promise<{ box: number[]; clear: boolean } | null> =>
  page.locator('#edMarks').evaluate((el) => {
    const { width: w, height: h } = el as HTMLCanvasElement;
    const c = (el as HTMLCanvasElement).getContext('2d')!;
    const { data } = c.getImageData(0, 0, w, h);
    let [x0, y0, x1, y1] = [w, h, -1, -1];
    for (let i = 3; i < data.length; i += 4) {
      const [x, y] = [((i - 3) / 4) % w, Math.floor((i - 3) / 4 / w)];
      if (data[i]) [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
    }
    if (x1 < 0) return null;
    const m = c.getTransform();
    const box = [(x0 - m.e) / m.a, (y0 - m.f) / m.d, (x1 + 1 - m.e) / m.a, (y1 + 1 - m.f) / m.d];
    return { box, clear: !data[(((y0 + y1) >> 1) * w + ((x0 + x1) >> 1)) * 4 + 3] };
  });

/** The front of the current card as it is printed. */
async function exportFront(page: Page): Promise<{ file: Buffer; tiff: DecodedTiff }> {
  await page.uncheck('#withBack');
  const [front] = await nextDownloads(page, 1, () => page.click('#expOne'));
  return { file: await bytes(front), tiff: await decodeDownload(front) };
}
/** The box of the pixels of a file for which this is true; null when there are none. */
function boxOf(f: DecodedTiff, is: (x: number, y: number) => boolean): Box | null {
  let [x0, y0, x1, y1] = [f.w, f.h, -1, -1];
  for (let y = 0; y < f.h; y++) {
    for (let x = 0; x < f.w; x++) {
      if (is(x, y)) [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
const inkBox = (f: DecodedTiff) => boxOf(f, (x, y) => pixel(f, x, y)[0] < 120);

test('a patch covers the signature on the stage and in the file; it is kept, and can be undone after a reload @smoke', async ({
  page,
  browserName,
}) => {
  await addGeneratedImages(page, [signed()]);
  await expect(toast(page)).toHaveText('Додано: 1');
  await expectInk(page, 'front', true);
  const before = await exportFront(page);
  expect(inkBox(before.tiff), 'the signature is in the file').not.toBeNull();

  await openEditor(page);
  await expect(page.locator('#edName')).toHaveText('01 Багрянці');
  await expect(page.locator('#edUndo')).toBeDisabled();
  await expectInk(page, 'edPic', true);
  await drag(page, ...CLEAN);
  // While it is dragged, the picture shows what it would look like.
  await press(page, GRIP, [GRIP[0] + ONTO, GRIP[1]]);
  await expectInk(page, 'edPic', false);
  await expect(page.locator('#edUndo')).toBeDisabled();
  await page.mouse.up();
  await expectInk(page, 'edPic', false);
  // It can be moved again: a step of its own, but the same patch.
  await drag(page, [GRIP[0] + ONTO, GRIP[1]], [GRIP[0] + ONTO + 20, GRIP[1] - 10]);
  await page.click('#edUndo');
  await expectInk(page, 'edPic', false);
  await page.click('#edUndo');
  await expectInk(page, 'edPic', true);
  await expect(page.locator('#edUndo')).toBeDisabled();
  await page.click('#edRedo');
  await page.click('#edRedo');
  await expectInk(page, 'edPic', false);
  await expect(page.locator('#edRedo')).toBeDisabled();
  await closeEditor(page);
  await expect(page.locator('#edit')).toBeFocused();

  await expectInk(page, 'front', false);
  const after = await exportFront(page);
  expect(inkBox(after.tiff), 'no signature in the file').toBeNull();
  // Nothing else changed: every pixel that did is one the patch covers, give or take the scaling's reach.
  const changed = boxOf(after.tiff, (x, y) => pixel(after.tiff, x, y).some((v, c) => v !== pixel(before.tiff, x, y)[c]))!;
  const k = before.tiff.w / W;
  expect(changed.x).toBeGreaterThan((CLEAN[0][0] + ONTO + 20) * k - 4);
  expect(changed.y).toBeGreaterThan((CLEAN[0][1] - 10) * k - 4);
  expect(changed.x + changed.w).toBeLessThan((CLEAN[2][0] + ONTO + 20) * k + 4);
  expect(changed.y + changed.h).toBeLessThan((CLEAN[2][1] - 10) * k + 4);

  if (browserName === 'webkit') return; // it stores no files in a private window, and its tests run in one
  await saved(page);
  await page.reload();
  await expect(toast(page)).toHaveText('Відновлено з минулого разу: 1');
  await expectInk(page, 'front', false);
  expect((await exportFront(page)).file.equals(after.file), 'the same file again').toBe(true);

  await openEditor(page);
  await expectInk(page, 'edPic', false);
  await page.click('#edUndo');
  await expectInk(page, 'edPic', true);
  await expect(page.locator('#edUndo')).toBeDisabled();
  await closeEditor(page);
  await expectInk(page, 'front', true);
  expect((await exportFront(page)).file.equals(before.file), 'the file from before the edits').toBe(true);
});

test('the healing brush finds the paint by itself, on a TIFF too @smoke', async ({ page, browserName }) => {
  // Half the size, with brushwork.
  const [w, h] = [W / 2, H / 2];
  const mark: Box = { x: SIGNATURE.x / 2, y: SIGNATURE.y / 2, w: SIGNATURE.w / 2, h: SIGNATURE.h / 2 };
  const ground: Colour = [224, 176, 128];
  const rgb = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const letter = y >= mark.y && y < mark.y + mark.h && x >= mark.x && x < mark.x + mark.w && (x - mark.x) % 56 < 28;
      rgb.set(letter ? [35, 25, 40] : dabs(ground, x, y, 12, 4), (y * w + x) * 3);
    }
  }
  await page.setInputFiles('#files', {
    name: '01 Ожина.tif',
    mimeType: 'image/tiff',
    buffer: tiffFixture(w, h, rgb, 'deflate'),
  });
  await expect(toast(page)).toHaveText('Додано: 1');
  await openEditor(page);
  await brush(page, mark);
  await expectInk(page, 'edPic', false, mark, w);
  await closeEditor(page);
  await expectInk(page, 'front', false, mark, w);
  const { file, tiff } = await exportFront(page);
  expect(inkBox(tiff)).toBeNull();

  if (browserName === 'webkit') return; // as above
  await saved(page);
  await page.reload();
  await expectInk(page, 'front', false, mark, w);
  expect((await exportFront(page)).file.equals(file), 'the same file again').toBe(true);
});

test('strokes painted while others are still being healed all count; undo takes back the last one', async ({ page }) => {
  // The search for clean paint takes half a second longer.
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, ...a: Parameters<typeof post>) {
      setTimeout(() => post.apply(this, a), 500);
    } as typeof post;
  });
  await page.reload();
  await addGeneratedImages(page, [signed()]);
  await openEditor(page);
  const half = (i: number): Box => ({ ...SIGNATURE, x: SIGNATURE.x + (i * SIGNATURE.w * 4) / 7, w: (SIGNATURE.w * 3) / 7 });
  await brush(page, half(0));
  await brush(page, half(1));
  // Both are still waiting: nothing is covered yet, and undo is already there for them.
  await expectInk(page, 'edPic', true, half(0));
  await expect(page.locator('#edReset')).toBeDisabled();
  await page.click('#edUndo');
  await expectInk(page, 'edPic', false, half(0));
  await page.waitForTimeout(1200);
  await expectInk(page, 'edPic', true, half(1));
  await page.click('#edUndo');
  await expectInk(page, 'edPic', true, half(0));
  await expect(page.locator('#edUndo')).toBeDisabled();

  // Done right after a stroke: it still belongs to the result.
  await brush(page);
  await closeEditor(page);
  await expectInk(page, 'front', false);

  // Remove all edits is a step of its own.
  await openEditor(page);
  await page.click('#edReset');
  await expectInk(page, 'edPic', true);
  await expect(page.locator('#edReset')).toBeDisabled();
  await page.click('#edUndo');
  await expectInk(page, 'edPic', false);

  // Going to a step takes back what is still being healed: it came later.
  await brush(page, { ...SIGNATURE, y: 500 });
  await step(page, 0).click();
  await expectInk(page, 'edPic', true);
  await page.waitForTimeout(1200);
  await expectSteps(page, '> Без правок', '- 1 Пензель відновлення', '- 2 Усі правки прибрано');
  await closeEditor(page);
});

test('the edits are listed step by step: a click goes to one, pointing at it shows where it is', async ({ page }) => {
  await addGeneratedImages(page, [signed()]);
  await openEditor(page);
  await expectSteps(page, '> Без правок');
  await patch(page);
  await drag(page, [GRIP[0] + ONTO, GRIP[1]], [GRIP[0] + ONTO + 20, GRIP[1] - 10]);
  await brush(page, { x: 300, y: 500, w: 300, h: 60 });
  await expectSteps(page, 'Без правок', '1 Латка', '2 Латку пересунуто', '> 3 Пензель відновлення');
  await page.click('#edUndo');
  await expectSteps(page, 'Без правок', '1 Латка', '> 2 Латку пересунуто', '- 3 Пензель відновлення');

  await step(page, 0).click();
  await expectSteps(page, '> Без правок', '- 1 Латка', '- 2 Латку пересунуто', '- 3 Пензель відновлення');
  await expectInk(page, 'edPic', true);
  await expect(page.locator('#edUndo')).toBeDisabled();
  await step(page, 1).click();
  await expectInk(page, 'edPic', false);

  // The brush's own circle is gone while the pointer is over the list: only the line around the step's place shows.
  const expectMarks = async (i: number, box: number[] | null) => {
    await step(page, i).hover();
    const off = async () => {
      const m = await marks(page);
      if (!m || !box) return m === box ? 0 : Infinity;
      return m.clear ? Math.max(...m.box.map((v, k) => Math.abs(v - box[k]))) : Infinity;
    };
    await expect.poll(off, `the place of step ${i}`).toBeLessThan(14);
  };
  // The stroke went from 300 to 600 at y = 530, with a brush 160 px wide.
  await expectMarks(3, [220, 450, 680, 610]);
  const [x, y, , , x1, y1] = CLEAN.flat();
  await expectMarks(1, [x + ONTO, y, x1 + ONTO, y1]);
  await expectMarks(2, [x + ONTO + 20, y - 10, x1 + ONTO + 20, y1 - 10]);
  await expectMarks(0, null);
  await expectMarks(3, [220, 450, 680, 610]);
  await page.locator('#edZoom').hover();
  await expect.poll(() => marks(page), 'nothing once the pointer has left the list').toBeNull();

  // By keyboard: the row keeps the focus, and its place shows too.
  await step(page, 2).focus();
  await page.locator('#edZoom').hover();
  await page.keyboard.press('Enter');
  await expectSteps(page, 'Без правок', '1 Латка', '> 2 Латку пересунуто', '- 3 Пензель відновлення');
  await expect(step(page, 2)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(step(page, 3)).toBeFocused();
  expect((await marks(page))?.box[0]).toBeCloseTo(220, -2);

  // The next edit takes the place of the undone ones, and removing all is a step like any other.
  await brush(page, { x: 300, y: 1500, w: 300, h: 60 });
  await expectSteps(page, 'Без правок', '1 Латка', '2 Латку пересунуто', '> 3 Пензель відновлення');
  await page.click('#edReset');
  await expectSteps(page, 'Без правок', '1 Латка', '2 Латку пересунуто', '3 Пензель відновлення', '> 4 Усі правки прибрано');
  await step(page, 3).click();
  await expectInk(page, 'edPic', false);
  await page.locator('#edZoom').hover();
  const picture = () => page.locator('#edPic').evaluate((el) => (el as HTMLCanvasElement).toDataURL());
  const shown = await picture();
  await closeEditor(page);
  await expectInk(page, 'front', false);

  // Opened again, every edit is drawn anew: the picture is the same, with one step for each edit it has.
  await openEditor(page);
  await expectSteps(page, 'Без правок', '1 Латка', '> 2 Пензель відновлення');
  expect((await picture()) === shown, 'the same picture').toBe(true);
  await closeEditor(page);
});

test('a long list of edits scrolls by itself: the step shown now and Undo stay in view', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 620 });
  await addGeneratedImages(page, [signed()]);
  await openEditor(page);
  await page.click('#toolPatch');
  await drag(page, ...CLEAN);
  for (let i = 0; i < 12; i++) {
    const from: Point = i ? [GRIP[0] + 50 * i, GRIP[1] - 300] : GRIP;
    await drag(page, from, [GRIP[0] + 50 * (i + 1), GRIP[1] - 300]);
  }
  await expect(page.locator('#edSteps li')).toHaveCount(13);
  const inView = (i: number) =>
    step(page, i).evaluate((el) => {
      const [row, list] = [el.getBoundingClientRect(), el.closest('ol')!.getBoundingClientRect()];
      return row.top >= list.top - 1 && row.bottom <= list.bottom + 1;
    });
  expect(await inView(0), 'the list is longer than its room').toBe(false);
  await expect.poll(() => inView(12)).toBe(true);
  // The brush's size takes some of the list's room.
  await page.click('#toolBrush');
  await expect.poll(() => inView(12)).toBe(true);
  for (let i = 0; i < 12; i++) await page.click('#edUndo');
  await expect.poll(() => inView(0)).toBe(true);
  expect(await page.locator('.ed-tools').evaluate((el) => el.scrollTop)).toBe(0);
  await expect(page.locator('#edReset')).toBeInViewport({ ratio: 1 });
  await closeEditor(page);
});

test('no clean paint for a stroke: it says so, and nothing changes', async ({ page }) => {
  await addGeneratedImages(page, [{ name: '01 A.jpg', w: 300, h: 400, color: '#e0b080' }]);
  await openEditor(page);
  await page.click('#toolBrush');
  await page.fill('#brushSize', '100');
  await drag(page, ...Array.from({ length: 9 }, (_, i): Point => [i % 2 ? 300 : 0, 20 + i * 45]));
  await expect(toast(page)).toHaveText('Для цього мазка не знайшлося чистого місця. Спробуйте коротший або візьміть латку.');
  await expect(page.locator('#edUndo')).toBeDisabled();
  await closeEditor(page);
});

test('the keys work in every layout, and the page under the editor stays as it is', async ({ page }) => {
  await addGeneratedImages(page, [signed(), { name: '02 B.jpg', w: 600, h: 800, color: '#3355aa' }]);
  await expect(toast(page)).toHaveText('Додано: 2');
  await openEditor(page);
  await patch(page);
  await expectInk(page, 'edPic', false);

  const key = (key: string, code: string, shiftKey = false) =>
    page.evaluate(
      (init) => {
        const all = { ...init, ctrlKey: true, bubbles: true, cancelable: true };
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', all));
      },
      { key, code, shiftKey },
    );
  // Ukrainian: the key of Z types я. German: Z and Y have changed places.
  for (const [undo, redo] of [
    [() => key('я', 'KeyZ'), () => key('Я', 'KeyZ', true)],
    [() => key('z', 'KeyY'), () => key('y', 'KeyZ')],
    [() => page.keyboard.press('Control+z'), () => page.keyboard.press('Control+Shift+z')],
  ]) {
    await undo();
    await expectInk(page, 'edPic', true);
    await redo();
    await expectInk(page, 'edPic', false);
  }

  // The card's own shortcuts and dropped files are for the page.
  for (const k of ['PageDown', 'ArrowRight', 'ArrowDown', '+']) await page.keyboard.press(k);
  await page.evaluate(() => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([new Uint8Array(9)], '03 C.jpg', { type: 'image/jpeg' }));
    const editor = document.getElementById('editor')!;
    for (const type of ['dragover', 'drop']) editor.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
  });
  await expect(page.locator('body')).not.toHaveClass(/dragging/);
  expect(await page.locator('body > header, body > main').evaluateAll((els) => els.every((e) => (e as HTMLElement).inert))).toBe(true);
  await closeEditor(page);
  await expect(page.locator('.slot')).toHaveCount(2);
  await expect(page.locator('.slot.cur .t b')).toHaveText('Багрянці');
  await expect(page.locator('#mAuto')).toHaveClass(/on/);
  await page.keyboard.press('PageDown');
  await expect(page.locator('.slot.cur .t b')).toHaveText('B');
});

test('Esc takes back a drag, then clears the outline', async ({ page }) => {
  await addGeneratedImages(page, [signed()]);
  await openEditor(page);
  await drag(page, ...CLEAN);
  await press(page, GRIP, [GRIP[0] + ONTO, GRIP[1]]);
  await expectInk(page, 'edPic', false);
  await page.keyboard.press('Escape');
  await expectInk(page, 'edPic', true);
  await page.mouse.up();
  await expect(page.locator('#edUndo')).toBeDisabled();
  // The outline is still there to be dragged; the next Esc clears it, and a drag draws a new one instead.
  const cursor = () => page.locator('#edView').evaluate((el) => el.style.cursor);
  await page.mouse.move(...(await onScreen(page, GRIP)));
  expect(await cursor()).toBe('move');
  await page.keyboard.press('Escape');
  await page.mouse.move(...(await onScreen(page, [GRIP[0] + 10, GRIP[1]])));
  expect(await cursor()).toBe('crosshair');
  await closeEditor(page);
});

test('the view zooms where the pointer is; Space and the middle button move it, up to the signature in the corner', async ({
  page,
}) => {
  await addGeneratedImages(page, [signed()]);
  await openEditor(page);
  const zoom = page.locator('#edZoom');
  await expect(zoom).toHaveText('100%');
  await expect(page.locator('#edFit')).toBeDisabled();
  const corner: Point = [W - 1, H - 1];
  const start = await onScreen(page, corner);
  await page.mouse.move(...start);
  for (let i = 0; i < 10; i++) await page.mouse.wheel(0, -100);
  await expect(zoom).not.toHaveText('100%');
  // A wheel event gives the pointer in whole pixels: what that is off by has grown with the picture.
  const expectCorner = (at: Point) =>
    expect
      .poll(async () => {
        const [x, y] = await onScreen(page, corner);
        return Math.max(Math.abs(x - at[0]), Math.abs(y - at[1]));
      }, `the corner is at ${at}`)
      .toBeLessThan(5);
  await expectCorner(start);

  // Into the middle of the view, with nothing drawn on the way.
  const view = (await page.locator('#edView').boundingBox())!;
  const middle: Point = [view.x + view.width / 2, view.y + view.height / 2];
  const move = async (button: 'left' | 'middle', to: Point) => {
    await page.mouse.down({ button });
    await page.mouse.move(...to, { steps: 4 });
    await page.mouse.up({ button });
  };
  await page.keyboard.down('Space');
  await move('left', middle);
  await page.keyboard.up('Space');
  await expectCorner(middle);
  const beside: Point = [middle[0] + 60, middle[1] + 40];
  await move('middle', beside);
  await expectCorner(beside);
  // No further than the middle: the picture can't be lost.
  await move('middle', [middle[0] - 300, middle[1] - 300]);
  await expectCorner(middle);
  await expect(page.locator('#edUndo')).toBeDisabled();

  await page.click('#edFit');
  await expect(zoom).toHaveText('100%');
  await page.click('#edIn');
  await expect(zoom).toHaveText('150%');
  await page.click('#edOut');
  await expect(zoom).toHaveText('100%');
  await closeEditor(page);
});

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true });

  test('two fingers zoom and move the view, and take back what the first one began', async ({ page }) => {
    await addGeneratedImages(page, [signed()]);
    await openEditor(page);
    const cdp = await page.context().newCDPSession(page);
    const fingers = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...at: Point[]) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at.map(([x, y], id) => ({ x, y, id })) });
    const swipe = async (...path: Point[]) => {
      const [from, ...to] = await Promise.all(path.map((p) => onScreen(page, p)));
      await fingers('touchStart', from);
      for (const p of to) await fingers('touchMove', p);
      await fingers('touchEnd');
    };
    const zoom = async () => parseInt((await page.locator('#edZoom').textContent())!);
    await swipe(...CLEAN);

    // The first finger lands beside the outline, where it would begin another one.
    const corner: Point = [W - 1, H - 1];
    const [x, y] = await onScreen(page, [SIGNATURE.x, SIGNATURE.y - 300]);
    await fingers('touchStart', [x, y]);
    await fingers('touchMove', [x - 30, y - 30]);
    await fingers('touchStart', [x - 30, y - 30], [x + 30, y + 30]);
    for (const d of [40, 50, 60]) await fingers('touchMove', [x - d, y - d], [x + d, y + d]);
    await expect.poll(zoom).toBe(200);
    const before = await onScreen(page, corner);
    await fingers('touchMove', [x - 90, y - 80], [x + 30, y + 40]);
    await expect.poll(async () => (await onScreen(page, corner)).map(Math.round)).toEqual(
      [before[0] - 30, before[1] - 20].map(Math.round),
    );
    // One finger lifted: the other one draws nothing.
    await fingers('touchEnd');
    await expect(page.locator('#edUndo')).toBeDisabled();

    // The outline from before is still there, and one finger works as ever.
    await swipe(GRIP, [GRIP[0] + 300, GRIP[1]], [GRIP[0] + ONTO, GRIP[1]]);
    await expectInk(page, 'edPic', false);
    await expect(page.locator('#edUndo')).toBeEnabled();
    await closeEditor(page);
  });
});

test('every language fits the editor', async ({ page }) => {
  await addGeneratedImages(page, [signed('05 Сосна. Пісня гірського вітру.jpg')]);
  for (const [code, dict] of Object.entries(LANGS)) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.selectOption('#lang', code);
    await openEditor(page);
    await expect(page.locator('#edTitle')).toHaveText(dict.edit);
    // Every kind of step.
    await page.click('#toolPatch');
    await patch(page);
    await drag(page, [GRIP[0] + ONTO, GRIP[1]], [GRIP[0] + ONTO + 20, GRIP[1]]);
    await page.click('#edReset');
    await expectSteps(page, dict.stepStart, `1 ${dict.toolPatch}`, `2 ${dict.stepMoved}`, `> 3 ${dict.stepCleared}`);
    await expect(page.locator('#edUndo')).toHaveAttribute('title', dict.undoTip);
    for (const [tool, how] of [
      ['#toolPatch', dict.patchHow],
      ['#toolBrush', dict.brushHow],
    ]) {
      await page.click(tool);
      await expect(page.locator('#toolHow')).toHaveText(how);
      for (const [width, height] of [[1440, 900], [1100, 700]]) {
        await page.setViewportSize({ width, height });
        const cut = await page.locator('#editor').evaluate((ed) =>
          [...ed.querySelectorAll<HTMLElement>('.bar, .ed-foot, .ed-tools, .hint, button, label, h2, #toolHow')]
            .filter((e) => e.offsetParent && (e.scrollWidth > e.clientWidth || (e.scrollHeight > e.clientHeight + 1 && !e.matches('h2'))))
            .map((e) => e.id || e.className || e.textContent),
        );
        expect(cut, `${code}, ${width} px: cut off`).toEqual([]);
        const bar = (await page.locator('.bar').boundingBox())!;
        expect(bar.height, `${code}, ${width} px: the bar stays one row`).toBeLessThan(70);
      }
    }
    await closeEditor(page);
  }
});

test('edits that can not be applied are never dropped in silence: no file, and the card says so', async ({ page }) => {
  // As in a browser that has no canvas for a picture this large.
  await page.addInitScript((w) => {
    if (!localStorage.getItem('test-no-room')) return;
    const get = OffscreenCanvas.prototype.getContext;
    OffscreenCanvas.prototype.getContext = function (this: OffscreenCanvas, ...a: Parameters<typeof get>) {
      return this.width === w ? null : get.apply(this, a);
    } as typeof get;
  }, W);
  await addGeneratedImages(page, [signed()]);
  await openEditor(page);
  await patch(page);
  await closeEditor(page);
  await saved(page);

  await page.evaluate(() => localStorage.setItem('test-no-room', 'yes'));
  await page.reload();
  await expect(toast(page)).toHaveText('Відновлено з минулого разу: 1 · Не вдалося прочитати 01 Багрянці.jpg');
  await expectInk(page, 'front', true);
  let downloads = 0;
  page.on('download', () => downloads++);
  await page.click('#expOne');
  await expect(toast(page)).toHaveText('Не вдалося прочитати 01 Багрянці.jpg');
  await expect(page.locator('#expOne')).toBeEnabled();
  expect(downloads).toBe(0);
  expect(errors.splice(0).every((e) => e.includes('2D canvas unavailable')), 'the reason is in the console').toBe(true);

  // The edits are still there for a browser that can.
  await saved(page);
  await page.evaluate(() => localStorage.removeItem('test-no-room'));
  await page.reload();
  await expect(toast(page)).toHaveText('Відновлено з минулого разу: 1');
  await expectInk(page, 'front', false);
});
