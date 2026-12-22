import { expect, test, type Page } from '@playwright/test';
import { nextDownloads, toast } from './helpers';

/**
 * Acceptance #9: fifteen ~40 MP pictures load and export without freezing the tab. Opt-in (slow, memory-hungry):
 *   STRESS=1 npm run e2e
 * Reports the longest main-thread tasks while loading and while exporting.
 */
test('15 pictures of ~40 MP load and export without freezing the tab @stress', async ({ page }) => {
  await page.goto('/');
  const W = 7300;
  const H = 5475; // 40 MP, 3:4-ish

  // Generate the pictures in the page first (this part is test set-up, not measured).
  await page.evaluate(
    async ({ w, h }) => {
      const files: File[] = [];
      for (let i = 0; i < 15; i++) {
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const c = canvas.getContext('2d')!;
        const g = c.createLinearGradient(0, 0, w, h);
        g.addColorStop(0, `hsl(${i * 24} 70% 45%)`);
        g.addColorStop(1, `hsl(${i * 24 + 90} 60% 70%)`);
        c.fillStyle = g;
        c.fillRect(0, 0, w, h);
        c.fillStyle = '#000';
        c.font = '600px serif';
        c.fillText(String(i + 1), w / 3, h / 2);
        const blob = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), 'image/jpeg', 0.9));
        files.push(new File([blob], `${String(i + 1).padStart(2, '0')} stress.jpg`, { type: 'image/jpeg' }));
        canvas.width = canvas.height = 1; // free the 160 MB backing store
      }
      (window as unknown as { __files: File[] }).__files = files;
    },
    { w: W, h: H },
  );

  await page.evaluate(() => {
    const win = window as unknown as { __long: number[]; __files: File[] };
    win.__long = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) win.__long.push(Math.round(e.duration));
    }).observe({ type: 'longtask' });
    const dt = new DataTransfer();
    win.__files.forEach((f) => dt.items.add(f));
    const input = document.getElementById('files') as HTMLInputElement;
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const t0 = Date.now();
  await expect(toast(page)).toHaveText('Додано: 15', { timeout: 5 * 60_000 });
  const loadMs = Date.now() - t0;
  const loadLong = await page.evaluate(() => (window as unknown as { __long: number[] }).__long.splice(0));

  const t1 = Date.now();
  const files = await nextDownloads(page, 30, () => page.click('#expAll'));
  await expect(toast(page)).toHaveText('Експортовано файлів: 15 лицьових + звороти', { timeout: 60_000 });
  const exportMs = Date.now() - t1;
  const exportLong = await page.evaluate(() => (window as unknown as { __long: number[] }).__long.splice(0));
  expect(files).toHaveLength(30);

  const stat = (xs: number[]) => ({ count: xs.length, max: Math.max(0, ...xs) });
  console.log(
    JSON.stringify({ loadMs, load: stat(loadLong), exportMs, exportPerCardMs: Math.round(exportMs / 15), export: stat(exportLong) }),
  );
  // "Without freezing": no single main-thread task anywhere near a second.
  expect(stat(loadLong).max).toBeLessThan(500);
  expect(stat(exportLong).max).toBeLessThan(1000);
});

/**
 * The picture editor on one picture of ~40 MP: opening it, dragging a patch, a brush stroke, Done, and the export.
 * Reports how long each takes, the longest main-thread task, and the longest wait for a frame while the patch moves.
 */
test('the picture editor works on a picture of ~40 MP without freezing the tab @stress', async ({ page }) => {
  await page.goto('/');
  const [W, H] = [5475, 7300];
  const sign = { x: 3900, y: 6900, w: 1200, h: 220 };
  await page.evaluate(
    async ({ w, h, sign }) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const c = canvas.getContext('2d')!;
      c.fillStyle = 'hsl(95 30% 45%)';
      c.fillRect(0, 0, w, h);
      // Brushwork: dabs of close colours, all over.
      let seed = 1;
      const random = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
      for (let i = 0; i < 120_000; i++) {
        c.fillStyle = `hsl(${80 + random() * 40} ${20 + random() * 30}% ${32 + random() * 26}%)`;
        c.fillRect(random() * w, random() * h, 20 + random() * 90, 6 + random() * 18);
      }
      c.fillStyle = '#1c1420';
      for (let i = 0; i < 9; i++) c.fillRect(sign.x + (i * sign.w) / 9, sign.y, 36, sign.h);
      const blob = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), 'image/jpeg', 0.92));
      canvas.width = canvas.height = 1;
      const win = window as unknown as { __long: number[]; __gap: number };
      win.__long = [];
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) win.__long.push(Math.round(e.duration));
      }).observe({ type: 'longtask' });
      win.__gap = 0;
      let last = performance.now();
      const tick = (now: number) => {
        win.__gap = Math.max(win.__gap, now - last);
        last = now;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      const dt = new DataTransfer();
      dt.items.add(new File([blob], '01 stress.jpg', { type: 'image/jpeg' }));
      const input = document.getElementById('files') as HTMLInputElement;
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    },
    { w: W, h: H, sign },
  );
  await expect(toast(page)).toHaveText('Додано: 1', { timeout: 60_000 });

  const report: Record<string, { ms: number; longest: number; frame: number }> = {};
  const measure = async (name: string, action: () => Promise<unknown>) => {
    const reset = (p: Page) =>
      p.evaluate(() => {
        const win = window as unknown as { __long: number[]; __gap: number };
        const out = { longest: Math.max(0, ...win.__long.splice(0)), frame: Math.round(win.__gap) };
        win.__gap = 0;
        return out;
      });
    await reset(page);
    const t = Date.now();
    await action();
    const ms = Date.now() - t;
    await page.waitForTimeout(300);
    report[name] = { ms, ...(await reset(page)) };
  };
  const at = (x: number, y: number) =>
    page.locator('#edPic').evaluate(
      (el, [x, y]) => {
        const cv = el as HTMLCanvasElement;
        const box = cv.getBoundingClientRect();
        const m = cv.getContext('2d')!.getTransform();
        const ratio = cv.width / box.width;
        return [box.left + (m.a * x + m.e) / ratio, box.top + (m.d * y + m.f) / ratio] as const;
      },
      [x, y],
    );
  const enabled = (id: string) => expect(page.locator(id)).toBeEnabled({ timeout: 30_000 });

  await measure('open', async () => {
    await page.click('#edit');
    await expect(page.locator('#edLoading')).toBeHidden({ timeout: 30_000 });
  });
  // A patch over the whole signature: 1500 × 420 px.
  const from = [1200, 6800];
  await page.mouse.move(...(await at(from[0], from[1])));
  await page.mouse.down();
  for (const [dx, dy] of [[1500, 0], [1500, 420], [0, 420], [0, 0]]) {
    await page.mouse.move(...(await at(from[0] + dx, from[1] + dy)), { steps: 5 });
  }
  await page.mouse.up();
  await page.mouse.move(...(await at(1900, 7000)));
  await page.mouse.down();
  const to = await at(4450, 7010);
  await measure('drag the patch', () => page.mouse.move(...to, { steps: 60 }));
  await measure('drop the patch', async () => {
    await page.mouse.up();
    await enabled('#edReset');
  });
  await page.click('#edUndo');
  await page.click('#toolBrush');
  await page.fill('#brushSize', '72');
  await page.mouse.move(...(await at(sign.x - 60, sign.y + sign.h / 2)));
  await page.mouse.down();
  await page.mouse.move(...(await at(sign.x + sign.w + 20, sign.y + sign.h / 2)), { steps: 12 });
  await measure('a brush stroke', async () => {
    await page.mouse.up();
    await enabled('#edReset');
  });
  // Back to the start and forward over all steps at once. Their layers are kept, so nothing is worked out again.
  await page.fill('#brushSize', '60');
  const row = page.locator('#edSteps button');
  for (let i = 1; i <= 4; i++) {
    await page.mouse.move(...(await at(sign.x, 1000 * i)));
    await page.mouse.down();
    await page.mouse.move(...(await at(sign.x + sign.w, 1000 * i)), { steps: 6 });
    await page.mouse.up();
    await expect(row).toHaveCount(i + 2, { timeout: 30_000 });
  }
  await row.first().click();
  await expect(row.first()).toHaveClass('cur');
  await measure('forward over 5 steps', async () => {
    await row.last().click();
    await expect(row.last()).toHaveClass('cur');
  });
  await measure('done', async () => {
    await page.click('#edDone');
    await expect(page.locator('#editor')).toBeHidden({ timeout: 30_000 });
  });
  await measure('export', () => nextDownloads(page, 2, () => page.click('#expOne')));
  await measure('open again', async () => {
    await page.click('#edit');
    await expect(page.locator('#edLoading')).toBeHidden({ timeout: 30_000 });
  });
  console.log(JSON.stringify(report, null, 1).replace(/\n {2}/g, ' '));
  for (const [name, r] of Object.entries(report)) expect(r.longest, name).toBeLessThan(1000);
});
