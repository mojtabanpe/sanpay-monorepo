// pnpm nx build app && pnpm exec playwright test splash.spec.mjs
import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';

const root = resolve('dist/apps/app/browser');
for (const [width, height] of [
  [360, 800],
  [768, 1024],
  [1440, 1080],
]) {
  test(`splash fades automatically without a skip button or dark band at ${width}x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (
        url.origin !== 'https://localhost' ||
        url.pathname.startsWith('/api/')
      )
        return route.abort();
      return route.fulfill({
        path: resolve(
          root,
          url.pathname === '/login' ? 'index.html' : '.' + url.pathname,
        ),
      });
    });
    await page.goto('https://localhost/login', {
      waitUntil: 'domcontentloaded',
    });
    const overlay = page.getByTestId('splash-overlay');
    const video = overlay.locator('video');
    await expect(video).toBeVisible();
    await expect(overlay.locator('button')).toHaveCount(0);
    await expect(overlay).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(video).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(page.locator('#sanpay-splash')).toHaveCount(0);
    await expect
      .poll(() => video.evaluate((v) => v.currentTime))
      .toBeGreaterThan(0);
    const top = await page.screenshot({
      clip: { x: 0, y: 0, width, height: 48 },
    });
    const darkestRow = await page.evaluate(async (data) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + data;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, 1, img.height);
      return Math.min(...ctx.getImageData(0, 0, 1, img.height).data);
    }, top.toString('base64'));
    expect(darkestRow).toBeGreaterThan(220);
    await expect(overlay).toHaveCount(0, { timeout: 8000 });
    await page.locator('[aria-label="روش ورود"] button').last().click();
    await expect(page.locator('#otp-national-code')).toBeVisible();
  });
}
