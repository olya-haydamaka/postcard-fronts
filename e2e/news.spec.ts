import { expect, test, type Page } from '@playwright/test';
import { LANGS } from '../src/i18n';
import { NOTES } from '../src/news/news';
import { addGeneratedImages, saved, toast, watchErrors } from './helpers';

/** Where the browser keeps the version of the newest note it has shown (src/ui/news.ts). */
const SEEN = 'haydamaka-postcard-news';

const news = (page: Page) => page.locator('#news');
const titles = (page: Page) => page.locator('#newsList h3');

let errors: string[] = [];

/** The splash has gone and the work is stored: whatever opens by itself is open by now. */
async function started(page: Page): Promise<void> {
  await expect(page.locator('#splash')).toHaveCount(0);
  await saved(page);
}

/** Comes back as someone whose newest seen note is `version`; null: they were here before there were notes. */
async function comeBack(page: Page, version: string | null): Promise<void> {
  await page.evaluate(
    ([key, v]) => (v === null ? localStorage.removeItem(key) : localStorage.setItem(key, JSON.stringify(v))),
    [SEEN, version] as const,
  );
  await page.reload();
  await started(page);
}

test.beforeEach(async ({ page, browserName }) => {
  errors = watchErrors(page, browserName);
  await page.goto('/');
  await started(page);
});

test.afterEach(() => {
  expect(errors, 'console errors (CSP violations included)').toEqual([]);
});

test('a newcomer gets no release notes, now or on the next visit; the link opens them all @smoke', async ({ page }) => {
  await expect(news(page)).toBeHidden();
  await page.reload();
  await started(page);
  await expect(news(page)).toBeHidden();

  await page.click('#newsLink');
  await expect(news(page)).toBeVisible();
  await expect(page.locator('#newsTitle')).toHaveText('Що нового');
  await expect(titles(page)).toHaveText(NOTES.map((n) => n.uk.title));
  const editor = page.locator('#newsList article', { hasText: 'Редактор картин' });
  await expect(editor.locator('time')).toHaveText('грудень 2026');
  await expect(editor.locator('p').last()).toHaveText('Кнопка «Редагувати картину» — у розділі «Картина».');
});

test('someone who used the tool before gets the notes they missed, until they close them @smoke', async ({ page }) => {
  await comeBack(page, null);
  await expect(news(page)).toBeVisible();
  // Not the first release's: that is what they used.
  await expect(titles(page)).toHaveText(NOTES.slice(0, -1).map((n) => n.uk.title));
  await expect(page.locator('#newsOk')).toBeFocused();

  // Left open, they come again; closed, they don't.
  await page.reload();
  await started(page);
  await expect(news(page)).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(news(page)).toBeHidden();
  await page.reload();
  await started(page);
  await expect(news(page)).toBeHidden();

  // The next time, only what is new since.
  await comeBack(page, NOTES[1].version);
  await expect(titles(page)).toHaveText([NOTES[0].uk.title]);
});

test('the notes close with the button, the cross, Esc or a click beside them, back to the link', async ({ page }) => {
  const ways: Record<string, () => Promise<void>> = {
    button: () => page.click('#newsOk'),
    cross: () => page.click('#newsClose'),
    Esc: () => page.keyboard.press('Escape'),
    beside: () => page.mouse.click(20, 400),
  };
  for (const [way, close] of Object.entries(ways)) {
    await page.click('#newsLink');
    await expect(news(page), way).toBeVisible();
    await close();
    await expect(news(page), way).toBeHidden();
    await expect(page.locator('#newsLink'), way).toBeFocused();
  }

  // Selecting text may end beside them: that is not a click there.
  await page.click('#newsLink');
  const text = (await page.locator('#newsList p').first().boundingBox())!;
  await page.mouse.move(text.x + 40, text.y + 8);
  await page.mouse.down();
  await page.mouse.move(20, 400, { steps: 4 });
  await page.mouse.up();
  await expect(news(page)).toBeVisible();
});

test('under the open notes the page ignores its keys; pictures dropped on it close them and become cards', async ({ page }) => {
  await addGeneratedImages(page, [
    { name: '01 A.jpg', w: 1500, h: 2000, color: '#aa5533' },
    { name: '02 B.jpg', w: 1500, h: 2000, color: '#3355aa' },
  ]);
  await expect(toast(page)).toHaveText('Додано: 2');
  await saved(page);
  await comeBack(page, null);
  await expect(news(page)).toBeVisible();

  const untouched = async () => {
    for (const key of ['ArrowDown', 'ArrowLeft', '+', '-', 'PageDown']) await page.keyboard.press(key);
    await expect(page.locator('.slot.cur .t b')).toHaveText('A');
    await expect(page.locator('#mAuto')).toHaveClass(/on/);
  };
  await untouched();
  await page.locator('#newsList p').first().click(); // the button has no focus now
  await untouched();

  await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 600;
    canvas.height = 800;
    canvas.getContext('2d')!.fillRect(0, 0, 600, 800);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg'));
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([blob!], '03 C.jpg', { type: 'image/jpeg' }));
    // The page is out of reach: what is dropped beside the notes lands on their backdrop, which is the window's own.
    const el = document.getElementById('news')!;
    for (const type of ['dragover', 'drop']) {
      el.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
    }
  });
  await expect(news(page)).toBeHidden();
  await expect(page.locator('.slot .t b')).toHaveText(['A', 'B', 'C']);
  await expect(page.locator('.slot.cur .t b')).toHaveText('C');
  await page.keyboard.press('PageUp');
  await expect(page.locator('.slot.cur .t b')).toHaveText('B');
});

test('the notes fit in every language, on a phone too, and scroll between their heading and their button', async ({ page }) => {
  for (const [width, height] of [
    [1440, 900],
    [360, 560],
  ]) {
    await page.setViewportSize({ width, height });
    for (const lang of Object.keys(LANGS)) {
      const where = `${lang} ${width}`;
      await page.selectOption('#lang', lang);
      await page.click('#newsLink');
      const box = (await news(page).boundingBox())!;
      expect(box.x, where).toBeGreaterThanOrEqual(8);
      expect(box.y, where).toBeGreaterThanOrEqual(8);
      expect(box.x + box.width, where).toBeLessThanOrEqual(width - 8);
      expect(box.y + box.height, where).toBeLessThanOrEqual(height - 8);
      expect(await news(page).evaluate((el) => el.scrollWidth - el.clientWidth), where).toBeLessThanOrEqual(0);

      // To the end from the keyboard, with the focus where it starts, on the button.
      await page.keyboard.press('End');
      const gap = () =>
        page.evaluate(() => {
          const y = (sel: string, side: 'top' | 'bottom') => document.querySelector(sel)!.getBoundingClientRect()[side];
          return Math.abs(y('.news-foot', 'top') - y('#newsList article:last-child', 'bottom'));
        });
      await expect.poll(gap, { message: where }).toBeLessThan(1);
      await expect(page.locator('#newsTitle'), where).toBeInViewport({ ratio: 1 });
      await expect(page.locator('#newsOk'), where).toBeInViewport({ ratio: 1 });
      await page.keyboard.press('Escape');
    }
  }
});

test('after a start that stalled, no notes open over work already begun; they wait for the next visit', async ({ page }) => {
  await addGeneratedImages(page, [{ name: '01 A.jpg', w: 1500, h: 2000, color: '#aa5533' }]);
  await expect(toast(page)).toHaveText('Додано: 1');
  await saved(page);
  await page.evaluate((key) => localStorage.removeItem(key), SEEN);

  // The card's picture decodes only when told to. The splash waits 15 s for it, then goes.
  await page.addInitScript(() => {
    const decode = window.createImageBitmap.bind(window);
    const told = new Promise<void>((r) => ((window as unknown as { goOn: () => void }).goOn = r));
    window.createImageBitmap = ((...a: Parameters<typeof decode>) => told.then(() => decode(...a))) as typeof decode;
  });
  await page.clock.install();
  await page.reload();
  await expect(page.locator('#splashText')).toHaveText('Відновлюю роботу: 0 з 1');
  await page.clock.runFor(20_000);
  await expect(page.locator('#splash')).toHaveCount(0);
  await expect(page.locator('.slot')).toHaveCount(0);

  await page.evaluate(() => (window as unknown as { goOn: () => void }).goOn());
  await expect(page.locator('.slot')).toHaveCount(1);
  await saved(page);
  await page.clock.runFor(1000);
  await expect(news(page)).toBeHidden();
  expect(await page.evaluate((key) => localStorage.getItem(key), SEEN)).toBeNull();
});
