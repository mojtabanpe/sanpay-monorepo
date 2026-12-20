// Run after pnpm nx build app with pnpm exec playwright test login-layout.spec.mjs
import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';

const root = resolve(process.env.APP_DIST || 'dist/apps/app/browser');
const tabs = '[aria-label="روش ورود"]';
for (const [width, height, origin = 'https://localhost'] of [
  [360, 800],
  [768, 1024],
  [768, 1024, 'https://sanpai.ir'],
  [768, 1024, 'https://www.sanpai.ir'],
  [1440, 1080],
]) {
  test(`stable login anchors on ${origin} at ${width}x${height}`, async ({
    page,
  }) => {
    const sealLoaded = origin === 'https://www.sanpai.ir';
    await page.setViewportSize({ width, height });
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (sealLoaded && url.hostname === 'trustseal.enamad.ir') {
        return route.fulfill({
          contentType: 'image/svg+xml',
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="65" height="160"/>',
        });
      }
      if (url.origin !== origin || url.pathname.startsWith('/api/'))
        return route.abort();
      return route.fulfill({
        path: resolve(
          root,
          url.pathname === '/login' ? 'index.html' : '.' + url.pathname,
        ),
      });
    });
    await page.goto(origin + '/login');
    await expect(page.locator('#password-phone')).toBeVisible();
    await expect(page.locator('#sanpay-splash')).toBeHidden({ timeout: 10000 });
    await page.evaluate(() => document.fonts.ready);
    const anchors = page.locator(
      `main > div:first-child img, main section, main h1, ${tabs}, ${tabs} button`,
    );
    await expect(anchors).toHaveCount(6);
    const positions = () =>
      anchors.evaluateAll((nodes) =>
        nodes.map((node) => {
          const { x, y } = node.getBoundingClientRect();
          return { x, y };
        }),
      );
    await page.waitForFunction((selector) => {
      const b = document.querySelector(selector);
      const r = b.getBoundingClientRect();
      return b.contains(
        document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
      );
    }, tabs + ' button');
    // The production hostname enables the trust seal. Its offline fallback
    // must fit alongside the store link without scrolling the tablet.
    const production = sealLoaded || origin === 'https://sanpai.ir';
    if (production) {
      await expect(
        page.locator('a[href="https://store.sanpai.ir/login"]'),
      ).toBeVisible();
      await expect(
        page.locator(
          sealLoaded
            ? 'img[src^="https://trustseal.enamad.ir/"]'
            : 'img[src="/brand/enamad-fallback-source.png"]',
        ),
      ).toBeVisible();
    }
    const checkTablet = async () => {
      if (!production) return;
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      expect(
        await page.evaluate(() => document.documentElement.scrollHeight),
      ).toBeLessThanOrEqual(height);
    };
    await checkTablet();
    const baseline = await positions();
    for (const index of [1, 0, 1, 0]) {
      await page.locator(tabs).getByRole('button').nth(index).click();
      await expect(
        page.locator(index ? '#otp-national-code' : '#password-phone'),
      ).toBeVisible();
      await checkTablet();
      expect(await positions()).toEqual(baseline);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    }
  });
}
