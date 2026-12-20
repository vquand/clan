import { expect, test } from '@playwright/test';

test('exposes install metadata and registers the app shell service worker', async ({
  page,
}) => {
  await page.route('**/api/clan', async (route) => {
    await route.fulfill({ json: { members: [], events: [] } });
  });
  await page.route('**/api/admin/session', async (route) => {
    await route.fulfill({ json: { authenticated: false } });
  });

  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto('/');

  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
    'href',
    '/manifest.webmanifest',
  );
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute(
    'href',
    '/icons/apple-touch-icon.png',
  );
  await expect(
    page.locator('meta[name="apple-mobile-web-app-capable"]'),
  ).toHaveAttribute('content', 'yes');

  const manifestResponse = await page.request.get('/manifest.webmanifest');
  expect(manifestResponse.ok()).toBe(true);
  expect(manifestResponse.headers()['content-type']).toContain('manifest+json');
  const manifest = await manifestResponse.json();
  expect(manifest.display).toBe('standalone');
  expect(manifest.icons).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ src: '/icons/icon-192.png' }),
      expect.objectContaining({ src: '/icons/icon-512.png' }),
    ]),
  );

  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const registration =
            await navigator.serviceWorker?.getRegistration('/');
          return Boolean(
            registration?.active ||
            registration?.waiting ||
            registration?.installing,
          );
        }),
      { timeout: 10_000 },
    )
    .toBe(true);
  expect(pageErrors).toEqual([]);
});

test('serves the cached app shell when reopened offline', async ({ page }) => {
  await page.route('**/api/clan', async (route) => {
    await route.fulfill({ json: { members: [], events: [] } });
  });
  await page.route('**/api/admin/session', async (route) => {
    await route.fulfill({ json: { authenticated: false } });
  });

  await page.goto('/');

  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const registration =
            await navigator.serviceWorker?.getRegistration('/');
          if (!registration?.active) return false;

          const cache = await caches.open('clan-archive-shell-v3');
          return Boolean(await cache.match('/'));
        }),
      { timeout: 10_000 },
    )
    .toBe(true);

  await page.context().setOffline(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('body')).toBeVisible();
  await expect(page).toHaveTitle('Họ Đỗ Văn');
});

test('loads the current page online even when an older page is cached', async ({
  page,
}) => {
  await page.route('**/api/clan', async (route) => {
    await route.fulfill({ json: { members: [], events: [] } });
  });
  await page.route('**/api/admin/session', async (route) => {
    await route.fulfill({ json: { authenticated: false } });
  });

  await page.goto('/');
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const registration =
            await navigator.serviceWorker?.getRegistration('/');
          if (!registration?.active || !navigator.serviceWorker.controller)
            return false;
          // An earlier deploy's page, naming asset files that no longer exist.
          const cache = await caches.open('clan-archive-shell-v3');
          await cache.put(
            '/',
            new Response('<!doctype html><title>stale deploy</title>', {
              headers: { 'content-type': 'text/html' },
            }),
          );
          return true;
        }),
      { timeout: 10_000 },
    )
    .toBe(true);

  await page.reload();
  await expect(page).toHaveTitle('Họ Đỗ Văn');
});

test('reloads once when the page names asset files that are gone', async ({
  page,
}) => {
  await page.route('**/api/clan', async (route) => {
    await route.fulfill({ json: { members: [], events: [] } });
  });
  await page.route('**/api/admin/session', async (route) => {
    await route.fulfill({ json: { authenticated: false } });
  });
  // First page load names a stylesheet that is gone, as a page from an older deploy would.
  let loads = 0;
  await page.route('http://localhost:4173/', async (route) => {
    loads += 1;
    if (loads > 1) return route.fallback();
    const response = await route.fetch();
    const html = (await response.text()).replace(
      '</head>',
      '<link rel="stylesheet" href="/_next/static/css/gone.css"></head>',
    );
    await route.fulfill({ response, body: html });
  });
  await page.route('**/_next/static/css/gone.css', async (route) => {
    await route.fulfill({ status: 404, body: 'gone' });
  });

  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-app-ready', 'true');
  expect(loads).toBe(2);
  await expect(page.locator('link[href$="gone.css"]')).toHaveCount(0);
});
