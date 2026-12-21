import { expect, test, type Page } from '@playwright/test';

import { clanEvents } from '../../data/events';
import { members } from '../../data/members';
import type { AdminData } from '../../lib/admin-contract';

const rootClan = {
  id: 'clan-1',
  name: 'Đỗ Văn',
  memberCount: 3,
  eventCount: 0,
  accountCount: 0,
};

/** Mocks the root space lists; root lands there after signing in. */
async function serveRootSpace(page: Page) {
  await page.route('**/api/admin/clans', async (route) => {
    await route.fulfill({ json: [rootClan] });
  });
  await page.route('**/api/admin/accounts', async (route) => {
    await route.fulfill({ json: [] });
  });
  await page.route('**/api/admin/api-key', async (route) => {
    await route.fulfill({ json: { createdAt: null } });
  });
}

async function openArchiveFromRootSpace(page: Page) {
  await expect(
    page.getByRole('heading', { name: 'Không gian root' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Xem gia phả' }).click();
}

async function serveSampleData(page: Page) {
  await page.route('**/api/clan*', async (route) => {
    await route.fulfill({ json: { members, events: clanEvents } });
  });
  await page.route('**/api/admin/session', async (route) => {
    await route.fulfill({ json: { authenticated: false } });
  });
  await page.route('**/api/calendar/link', async (route) => {
    await route.fulfill({ json: { path: '/api/calendar/test-token.ics' } });
  });
}

test('offers a webcal subscription link for the iOS Calendar app', async ({
  page,
}) => {
  await serveSampleData(page);
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-app-ready', 'true');
  await page.getByRole('button', { name: 'Lịch trên điện thoại' }).click();
  const subscribe = page.getByRole('menuitem', {
    name: 'Thêm vào Lịch iPhone',
  });
  await expect(subscribe).toBeVisible();
  const href = await subscribe.getAttribute('href');
  expect(href).toMatch(
    /^webcal:\/\/[^/]+\/api\/calendar\/test-token\.ics\?lang=vi/,
  );
  await expect(
    page.getByRole('menuitem', { name: 'Sao chép liên kết lịch' }),
  ).not.toHaveAttribute('data-disabled');
});

test('moves the tab bar to the bottom on iPhone', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 393, height: 852 },
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  });
  const page = await context.newPage();
  await serveSampleData(page);
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-app-ready', 'true');
  await expect(page.locator('html')).toHaveAttribute('data-platform', 'ios');
  const nav = await page.locator('.main-nav').boundingBox();
  expect(nav).not.toBeNull();
  expect(Math.round((nav?.y ?? 0) + (nav?.height ?? 0))).toBe(852);
  await context.close();
});

test('moves the tab bar to the bottom on iPad, which reports a Mac user agent', async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 820, height: 1180 },
    hasTouch: true,
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 5 });
  });
  await serveSampleData(page);
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-platform', 'ios');
  const nav = await page.locator('.main-nav').boundingBox();
  expect(Math.round((nav?.y ?? 0) + (nav?.height ?? 0))).toBe(1180);
  await context.close();
});

test('shows life status text only when it carries useful information', async ({
  page,
}) => {
  const statusMembers: AdminData['members'] = [
    {
      id: 'living-person',
      fullName: 'Living Person',
      gender: 'female',
      clanRelation: 'lineage',
      generation: 0,
      status: 'living',
      parentIds: [],
      spouseIds: [],
    },
    {
      id: 'unknown-person',
      fullName: 'Unknown Person',
      gender: 'female',
      clanRelation: 'lineage',
      generation: 0,
      status: 'unknown',
      parentIds: [],
      spouseIds: [],
    },
    {
      id: 'deceased-person',
      fullName: 'Deceased Person',
      gender: 'male',
      clanRelation: 'lineage',
      generation: 0,
      status: 'deceased',
      ageAtDeath: 80,
      ageAtDeathQualifier: 'exact',
      parentIds: [],
      spouseIds: [],
    },
  ];

  await page.route('**/api/clan', async (route) => {
    await route.fulfill({ json: { members: statusMembers, events: [] } });
  });
  await page.route('**/api/admin/session', async (route) => {
    await route.fulfill({ json: { authenticated: false } });
  });

  await page.goto('/');
  await page.getByRole('tab', { name: 'Thành viên' }).click();

  await page
    .getByRole('button', { name: /Living Person/ })
    .first()
    .click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('.detail-status')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Close' }).click();

  await page
    .getByRole('button', { name: /Unknown Person/ })
    .first()
    .click();
  await expect(page.getByRole('dialog').locator('.detail-status')).toHaveText(
    'Mất liên lạc/Không có thông tin cụ thể',
  );
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();

  await page
    .getByRole('button', { name: /Deceased Person/ })
    .first()
    .click();
  await expect(page.getByRole('dialog').locator('.detail-status')).toHaveText(
    'Hưởng dương 80 tuổi',
  );
});

test('unlocks the archive with one shared family password', async ({
  page,
}) => {
  let unlocked = false;
  await page.route('**/api/clan', async (route) => {
    if (!unlocked) {
      await route.fulfill({
        status: 401,
        json: {
          error: {
            code: 'GUEST_AUTHENTICATION_REQUIRED',
            message: 'Guest authentication is required',
          },
        },
      });
      return;
    }
    await route.fulfill({ json: { members, events: clanEvents } });
  });
  await page.route('**/api/guest/login', async (route) => {
    const body = route.request().postDataJSON() as { password?: string };
    if (body.password !== 'family-password') {
      await route.fulfill({
        status: 401,
        json: {
          error: {
            code: 'INVALID_GUEST_PASSWORD',
            message: 'Invalid guest password',
          },
        },
      });
      return;
    }
    unlocked = true;
    await route.fulfill({ json: { authenticated: true } });
  });
  await page.route('**/api/admin/session', async (route) => {
    await route.fulfill({ json: { authenticated: false } });
  });

  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'Gia phả họ Đỗ Văn' }),
  ).toBeVisible();

  const password = page.getByLabel('Mật khẩu gia đình');
  const accessPanel = page.locator('.guest-access__panel');
  const adminSwitch = page.getByRole('button', { name: 'Đăng nhập root' });
  const panelBox = await accessPanel.boundingBox();
  const adminSwitchBox = await adminSwitch.boundingBox();
  expect(panelBox).not.toBeNull();
  expect(adminSwitchBox).not.toBeNull();
  expect(adminSwitchBox?.y).toBeGreaterThan(
    (panelBox?.y ?? 0) + (panelBox?.height ?? 0),
  );

  await adminSwitch.click();
  await expect(password).toHaveCount(0);
  await expect(page.getByLabel('Tên đăng nhập')).toBeFocused();
  await expect(page.getByLabel('Mật khẩu root')).toBeVisible();

  await page
    .getByRole('button', { name: 'Quay lại mật khẩu gia đình' })
    .click();
  await expect(password).toBeFocused();

  await password.fill('wrong');
  await page.getByRole('button', { name: 'Mở gia phả' }).click();
  await expect(page.getByRole('alert')).toHaveText(
    'Mật khẩu chưa đúng. Vui lòng thử lại.',
  );

  await password.fill('family-password');
  await page.getByRole('button', { name: 'Mở gia phả' }).click();
  await expect(page.getByRole('heading', { name: 'Họ Đỗ Văn' })).toBeVisible();
});

test('root signs in from the shared access screen and lands in the root space', async ({
  page,
}) => {
  let authenticated = false;
  await serveRootSpace(page);
  await page.route('**/api/clan*', async (route) => {
    if (!authenticated) {
      await route.fulfill({
        status: 401,
        json: {
          error: {
            code: 'GUEST_AUTHENTICATION_REQUIRED',
            message: 'Guest authentication is required',
          },
        },
      });
      return;
    }
    await route.fulfill({ json: { members, events: clanEvents } });
  });
  await page.route('**/api/admin/login', async (route) => {
    const body = route.request().postDataJSON() as {
      username?: string;
      password?: string;
    };
    authenticated =
      body.username === 'admin' && body.password === 'admin-password';
    await route.fulfill({
      status: authenticated ? 200 : 401,
      json: authenticated
        ? { authenticated: true }
        : {
            error: {
              code: 'INVALID_CREDENTIALS',
              message: 'Invalid admin username or password',
            },
          },
    });
  });
  await page.route('**/api/admin/session', async (route) => {
    await route.fulfill({ json: { authenticated } });
  });
  await page.route('**/api/admin/data', async (route) => {
    await route.fulfill({
      json: { members, events: clanEvents, locations: [] },
    });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Đăng nhập root' }).click();
  await page.getByLabel('Tên đăng nhập').fill('admin');
  await page.getByLabel('Mật khẩu root').fill('admin-password');
  await page.getByRole('button', { name: 'Đăng nhập' }).click();

  await openArchiveFromRootSpace(page);
  await expect(page.getByRole('heading', { name: 'Họ Đỗ Văn' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Địa điểm' })).toHaveCount(0);
});

test('toggles and remembers dark mode', async ({ page }) => {
  await serveSampleData(page);
  await page.goto('/');

  const darkMode = page.getByRole('button', { name: 'Tối' });
  await expect(darkMode).toBeVisible();
  await expect(darkMode).toHaveText('Tối');
  await darkMode.click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  const lightMode = page.getByRole('button', { name: 'Sáng' });
  await expect(lightMode).toBeVisible();
  await expect(lightMode).toHaveText('Sáng');
  await expect(
    page.evaluate(() => localStorage.getItem('clan-theme')),
  ).resolves.toBe('dark');

  await page.reload();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.getByRole('button', { name: 'Sáng' }).click();
  await expect(page.locator('html')).not.toHaveClass(/dark/);
  await expect(darkMode).toBeVisible();
  await expect(darkMode).toHaveText('Tối');
  await page.reload();
  await expect(page.locator('html')).not.toHaveClass(/dark/);
});

test('keeps lunar date text readable in dark mode', async ({ page }) => {
  await serveSampleData(page);
  await page.goto('/');

  await page.getByRole('button', { name: 'Tối' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);

  const colors = await page.locator('.lunar-chip').evaluateAll((chips) => {
    const foreground = getComputedStyle(document.documentElement)
      .getPropertyValue('--foreground')
      .trim();
    return {
      foreground,
      chipColors: chips.map((chip) => getComputedStyle(chip).color),
    };
  });

  expect(colors.chipColors.length).toBeGreaterThan(0);
  expect(new Set(colors.chipColors)).toEqual(new Set([colors.foreground]));
});

test('member search, profile, tree, and calendar work without browser errors', async ({
  page,
}, testInfo) => {
  await serveSampleData(page);
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-app-ready', 'true');
  await expect(page).toHaveTitle('Họ Đỗ Văn');
  await expect(page.getByRole('heading', { name: 'Họ Đỗ Văn' })).toBeVisible();
  await expect(
    page.getByText('Ghi chép của gia đình', { exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole('tab').nth(0)).toHaveText('Lịch họ');
  await expect(page.getByRole('tab').nth(1)).toHaveText('Gia phả');
  await expect(page.getByRole('tab').nth(2)).toHaveText('Thành viên');
  await expect(page.locator('.calendar-day--today')).toHaveClass(
    /calendar-day--selected/,
  );
  await expect(
    page.locator('.event-list__heading > .moon-phase-banner--event-list'),
  ).toBeVisible();
  await expect(page.locator('.moon-phase-banner__label')).toHaveCount(0);

  await page.getByRole('tab', { name: 'Thành viên' }).click();
  await expect(
    page.getByRole('heading', { name: '10 thành viên · 3 thế hệ' }),
  ).toBeVisible();
  await expect(page.getByText(/^Đời \d+$/)).toHaveCount(0);
  await expect(page.locator('.member-card')).toHaveCount(10);
  await expect(
    page.locator('.member-card').getByText('Còn sống', { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.locator('.member-card').getByText('Đã qua đời', { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: /Nguyễn Văn An/ }).first(),
  ).toHaveClass(/member-card--male/);
  await expect(
    page.getByRole('button', { name: /Trần Thị Mai/ }).first(),
  ).toHaveClass(/member-card--female/);
  await expect(
    page.getByRole('button', { name: /Nguyễn Văn An/ }).first(),
  ).not.toHaveClass(/member-card--(lineage|marriage)/);
  await expect(page.getByText('Nội tộc', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Ngoại tộc', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Dâu / rể', { exact: true })).toHaveCount(0);
  const deceasedCard = page
    .getByRole('button', { name: /Nguyễn Văn An/ })
    .first();
  await expect(deceasedCard).toHaveClass(/member-card--deceased/);
  await expect(deceasedCard).toContainText('Tuổi: [80]');
  const deceasedAvatar = deceasedCard.locator('.member-avatar');
  await expect(deceasedAvatar).toHaveClass(/member-avatar--senior-man/);
  await expect(deceasedAvatar).toHaveClass(/member-avatar--deceased/);
  const memorialStyle = await deceasedAvatar.evaluate((element) => {
    const image = element.querySelector('img');
    const style = getComputedStyle(element);
    return {
      height: Number.parseFloat(style.height),
      width: Number.parseFloat(style.width),
      imageFilter: image ? getComputedStyle(image).filter : '',
    };
  });
  expect(memorialStyle.height).toBeGreaterThan(memorialStyle.width);
  expect(memorialStyle.imageFilter).toContain('grayscale');

  const search = page.getByLabel('Tìm thành viên');
  await search.fill('Giang');
  await expect(page.locator('.member-card')).toHaveCount(1);
  await expect(
    page.getByRole('button', { name: /Nguyễn Hoài Giang/ }),
  ).toBeVisible();
  await search.fill('');

  await page
    .getByRole('button', { name: /Nguyễn Văn An/ })
    .first()
    .click();
  await expect(page.getByRole('dialog')).toContainText('12/3 âm lịch');
  await expect(page.getByRole('dialog')).toContainText('Con gái');
  await page.getByRole('button', { name: 'Close' }).click();

  await page.getByRole('tab', { name: 'Gia phả' }).click();
  await expect(
    page.getByRole('heading', { name: '3 thế hệ', exact: true }),
  ).toBeVisible();
  await expect(page.locator('.family-tree')).toContainText('Nguyễn Minh Khánh');
  await expect(page.locator('.tree-roots > li')).toHaveCount(1);
  await expect(
    page.locator('.family-tree').getByText('Trần Thị Mai', { exact: true }),
  ).toHaveCount(1);
  await expect(
    page.locator('.person-pill').filter({ hasText: 'Nguyễn Văn An' }),
  ).toHaveClass(/person-pill--male/);
  await expect(
    page.locator('.person-pill').filter({ hasText: 'Trần Thị Mai' }),
  ).toHaveClass(/person-pill--female/);
  await expect(
    page.locator('.person-pill').filter({ hasText: 'Nguyễn Văn An' }),
  ).not.toHaveClass(/person-pill--(lineage|marriage)/);
  // In a couple, an arrow points from the one who married in to the one born in.
  const unionMark = (name: string) =>
    page
      .locator('.couple-node')
      .filter({ hasText: name })
      .locator('.union-mark')
      .first();
  await expect(unionMark('Trần Thị Mai').locator('svg')).toHaveClass(
    /lucide-arrow-left/,
  );
  await expect(unionMark('Phạm Quốc Hòa').locator('svg')).toHaveClass(
    /lucide-arrow-right/,
  );
  await expect(page.locator('.member-legend').first()).toContainText('Dâu, rể');
  await expect(
    page
      .locator('.couple-node')
      .filter({ hasText: 'Nguyễn Thị Chi' })
      .locator('.person-pill'),
  ).toHaveText([/Phạm Quốc Hòa/, /Nguyễn Thị Chi/]);
  await expect(
    page.locator('.family-tree').getByText('Lê Thu Lan', { exact: true }),
  ).toHaveCount(1);
  await page.screenshot({
    path: testInfo.outputPath('tree.png'),
    fullPage: true,
  });

  await page.getByRole('tab', { name: 'Lịch họ' }).click();
  await expect(page.locator('.calendar-day--today')).toHaveClass(
    /calendar-day--selected/,
  );
  await page.getByRole('button', { name: 'Tháng sau' }).click();
  await expect(page.locator('.calendar-day--selected')).toHaveCount(1);
  await page.getByRole('button', { name: 'Hôm nay' }).click();
  await expect(page.locator('.calendar-day--today')).toHaveClass(
    /calendar-day--selected/,
  );
  await expect(page.locator('.calendar-grid')).toBeVisible();

  await page.screenshot({
    path: testInfo.outputPath('archive.png'),
    fullPage: true,
  });
  expect(errors).toEqual([]);
});

async function checkFullSpaceTree(
  page: Page,
  outputPath: (name: string) => string,
) {
  await serveSampleData(page);
  await page.goto('/#tree');
  await expect(page.locator('html')).toHaveAttribute('data-app-ready', 'true');
  await page.getByRole('tab', { name: 'Gia phả' }).click();

  const heading = page.getByRole('heading', { name: '3 thế hệ', exact: true });
  const enter = page.getByRole('button', { name: 'Toàn màn hình' });
  const headingBox = await heading.boundingBox();
  const enterBox = await enter.boundingBox();
  // Button sits on the heading line, at the right edge of the panel.
  expect(enterBox!.y).toBeLessThan(headingBox!.y + headingBox!.height);
  expect(enterBox!.y + enterBox!.height).toBeGreaterThan(headingBox!.y);
  expect(enterBox!.x).toBeGreaterThan(headingBox!.x + headingBox!.width);
  await page.screenshot({ path: outputPath('tree-normal.png') });

  await enter.click();
  const viewport = page.viewportSize()!;
  await expect(heading).toBeHidden();
  await expect(page.locator('.tree-view .member-legend')).toBeHidden();
  const canvas = await page.locator('.tree-scroll').boundingBox();
  expect(canvas).toEqual({ x: 0, y: 0, ...viewport });
  const exit = page.getByRole('button', { name: 'Thoát toàn màn hình' });
  await expect(exit).toBeVisible();
  // Nothing else of the app (tab bar included) covers the exit button.
  const exitBox = (await exit.boundingBox())!;
  const topAtExit = await page.evaluate(
    ([x, y]) =>
      document.elementFromPoint(x, y)?.closest('button')?.textContent ?? '',
    [exitBox.x + exitBox.width / 2, exitBox.y + exitBox.height / 2],
  );
  expect(topAtExit).toContain('Thoát toàn màn hình');
  await page.screenshot({ path: outputPath('tree-fullscreen.png') });

  await page
    .locator('.family-tree')
    .getByText('Lê Thu Lan', { exact: true })
    .click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.screenshot({
    path: outputPath('tree-fullscreen-member.png'),
  });
  await page.getByRole('button', { name: 'Close' }).click();

  await exit.click();
  await expect(heading).toBeVisible();
  await expect(enter).toBeVisible();
}

test('full space tree view hides the rest of the app and exits from its floating button', async ({
  page,
}, testInfo) => {
  await checkFullSpaceTree(page, (name) => testInfo.outputPath(name));
});

test('full space tree view covers the iPhone bottom tab bar', async ({
  browser,
}, testInfo) => {
  const context = await browser.newContext({
    viewport: { width: 393, height: 852 },
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  });
  const page = await context.newPage();
  await checkFullSpaceTree(page, (name) =>
    testInfo.outputPath(`iphone-${name}`),
  );
  await context.close();
});

test('opens the requested archive tab from the URL hash', async ({ page }) => {
  await serveSampleData(page);
  await page.goto('/#members');
  await expect(page.getByRole('tab', { name: 'Thành viên' })).toHaveAttribute(
    'data-active',
    '',
  );
  await expect(page.getByRole('heading', { name: /thành viên/ })).toBeVisible();
});

test('shows current and previous clan head markers on member avatars', async ({
  page,
}) => {
  await page.route('**/api/clan', async (route) => {
    await route.fulfill({
      json: {
        members: members.map((member) => ({
          ...member,
          isClanHead: member.fullName === 'Trần Thị Mai',
          isPreviousClanHead: member.fullName === 'Nguyễn Văn An',
        })),
        events: clanEvents,
      },
    });
  });

  await page.goto('/');
  await page.getByRole('tab', { name: 'Thành viên' }).click();
  await expect(
    page
      .locator('.member-card')
      .filter({ hasText: 'Trần Thị Mai' })
      .locator('.member-avatar__head-marker--current'),
  ).toBeVisible();
  await expect(
    page
      .locator('.member-card')
      .filter({ hasText: 'Nguyễn Văn An' })
      .locator('.member-avatar__head-marker--previous'),
  ).toBeVisible();
});

test('calendar explains both calendars and opens event details', async ({
  page,
}) => {
  await page.clock.install({ time: new Date('2026-09-22T12:00:00+07:00') });
  await page.route('**/api/clan', async (route) => {
    await route.fulfill({
      json: {
        members,
        events: clanEvents.map((event) =>
          event.id === 'hop-ho-thang-tu'
            ? {
                ...event,
                locationAddress: '123 Family Road',
                locationGoogleMapUrl: 'https://maps.google.com/?q=family',
              }
            : event,
        ),
      },
    });
  });

  await page.goto('/');
  await expect(page.locator('.calendar-legend')).toContainText('Dương lịch');
  await expect(page.locator('.calendar-legend')).toContainText('Âm lịch');
  await expect(
    page.locator('[data-calendar-icon="solar"]').first(),
  ).toBeVisible();
  await expect(
    page.locator('[data-calendar-icon="lunar"]').first(),
  ).toBeVisible();
  await expect(page.locator('.calendar-day .lunar-chip').first()).toBeVisible();
  await expect(page.locator('.day-event').first()).toBeVisible();
  await expect(
    page.locator('.calendar-day--today .moon-phase-banner'),
  ).toBeVisible();
  await expect(page.locator('.event-list > .moon-phase-banner')).toHaveCount(0);

  await page.getByRole('button', { name: 'Xem tất cả ngày' }).click();

  await page
    .locator('.event-card')
    .filter({ hasText: 'Họp họ đầu hè' })
    .click();
  const eventDialog = page.getByRole('dialog');
  await expect(eventDialog).toContainText('Họp họ đầu hè');
  await expect(eventDialog).toContainText('Dương lịch');
  await expect(eventDialog).toContainText('Âm lịch');
  await expect(
    eventDialog.locator('[data-calendar-icon="solar"]'),
  ).toBeVisible();
  await expect(eventDialog).toContainText('123 Family Road');
  await expect(
    eventDialog.getByRole('link', { name: /Mở trên Google Maps/ }),
  ).toHaveAttribute('href', 'https://maps.google.com/?q=family');
});

test('uses themed icons for common lunar events', async ({ page }) => {
  await serveSampleData(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Xem tất cả ngày' }).click();

  for (const icon of [
    'tet',
    'nguyen-tieu',
    'han-thuc',
    'doan-ngo',
    'vu-lan',
    'trung-thu',
    'tao-quan',
  ]) {
    await expect(
      page.locator(`[data-event-icon="${icon}"]`).first(),
    ).toBeVisible();
  }
});

test('renders each calendar event as an accessible dot marker', async ({
  page,
}) => {
  const now = new Date();
  const longTitle =
    'Ngày hội đại gia đình với tên sự kiện rất dài cần được thu gọn trong ô lịch';
  await page.route('**/api/clan', async (route) => {
    await route.fulfill({
      json: {
        members,
        events: [
          {
            id: 'long-event-name',
            title: longTitle,
            type: 'gathering',
            calendar: 'solar',
            day: now.getDate(),
            month: now.getMonth() + 1,
            recurrence: 'annual',
            relatedMemberIds: [],
            location: '',
          },
        ],
      },
    });
  });

  await page.goto('/');
  const marker = page.locator('.day-event').first();
  await expect(marker).toHaveAttribute('aria-label', new RegExp(longTitle));
  await expect(marker.locator('.day-event__title')).toHaveCount(0);
  await expect(marker.locator('svg')).toBeVisible();
});

test('filters the event list when a calendar day is selected', async ({
  page,
}) => {
  const now = new Date();
  const eventForFirstDay = 'Event on the first day';
  const eventForSecondDay = 'Event on the second day';
  await page.route('**/api/clan', async (route) => {
    await route.fulfill({
      json: {
        members,
        events: [
          {
            id: 'first-day-event',
            title: eventForFirstDay,
            type: 'gathering',
            calendar: 'solar',
            day: 1,
            month: now.getMonth() + 1,
            recurrence: 'annual',
            relatedMemberIds: [],
            location: '',
          },
          {
            id: 'second-day-event',
            title: eventForSecondDay,
            type: 'gathering',
            calendar: 'solar',
            day: 2,
            month: now.getMonth() + 1,
            recurrence: 'annual',
            relatedMemberIds: [],
            location: '',
          },
        ],
      },
    });
  });

  await page.goto('/');
  await expect(page.locator('.calendar-day--today')).toHaveClass(
    /calendar-day--selected/,
  );
  const expandCalendar = page.getByRole('button', { name: 'Mở rộng lịch' });
  if (await expandCalendar.count()) await expandCalendar.click();
  const firstDay = page.locator(
    `.calendar-day[data-date="${now.getFullYear()}-${String(
      now.getMonth() + 1,
    ).padStart(2, '0')}-01"]`,
  );
  await firstDay.locator('.calendar-day__select').click();
  await expect(page.locator('.calendar-day--selected')).toHaveCount(1);
  await expect(page.locator('.event-list .event-card')).toHaveCount(1);
  await expect(page.locator('.event-list')).toContainText(eventForFirstDay);
  await expect(page.locator('.event-list')).not.toContainText(
    eventForSecondDay,
  );

  await page.getByRole('button', { name: 'Xem tất cả ngày' }).click();
  await expect(page.locator('.event-list .event-card')).toHaveCount(3);
  await expect(page.locator('.event-list')).toContainText('Giỗ Nguyễn Văn An');
});

test('uses a compact mobile week and scrolls event dots to the day list', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'Mobile-only calendar layout');

  const now = new Date();
  const eventTitle = 'Sự kiện được chọn từ chấm lịch';
  await page.route('**/api/clan', async (route) => {
    await route.fulfill({
      json: {
        members,
        events: [
          {
            id: 'mobile-dot-event',
            title: eventTitle,
            type: 'gathering',
            calendar: 'solar',
            day: now.getDate(),
            month: now.getMonth() + 1,
            recurrence: 'annual',
            relatedMemberIds: [],
            location: '',
          },
        ],
      },
    });
  });

  await page.goto('/');
  await expect(page.locator('.calendar-grid .calendar-day')).toHaveCount(7);
  await expect(
    page.getByRole('button', { name: 'Mở rộng lịch' }),
  ).toBeVisible();
  await expect(page.locator('.day-event')).toHaveCount(1);
  await expect(page.locator('.day-event svg').first()).toBeVisible();

  await page.locator('.day-event').click();
  await expect(page.locator('.event-list')).toContainText(eventTitle);
  await expect(
    page.locator('.event-list__selected-dates .event-list__selected-date'),
  ).toHaveCount(2);
  await expect(page.locator('.event-list .event-card__date')).toHaveCount(2);
  await expect(
    page.locator('.event-list .event-card__date').nth(0),
  ).toContainText('Dương lịch');
  await expect(
    page.locator('.event-list .event-card__date').nth(1),
  ).toContainText('Âm lịch');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('button', { name: 'Mở rộng lịch' }).click();
  await expect(
    page.getByRole('button', { name: 'Thu gọn lịch' }),
  ).toBeVisible();
  await expect
    .poll(() => page.locator('.calendar-grid .calendar-day').count())
    .toBeGreaterThan(7);
});

test('keeps the full calendar on tablet-sized screens', async ({ page }) => {
  await serveSampleData(page);
  await page.setViewportSize({ width: 700, height: 900 });
  await page.goto('/');

  await expect
    .poll(() => page.locator('.calendar-grid .calendar-day').count())
    .toBeGreaterThan(7);
  await expect(page.getByRole('button', { name: 'Mở rộng lịch' })).toHaveCount(
    0,
  );
});

test('scrolls a long event list without stretching empty calendar weeks', async ({
  page,
}) => {
  const now = new Date();
  const currentMonth = now.getMonth() + 1;
  const overflowMonth = ((now.getMonth() + 1) % 12) + 1;
  const overflowEvents = Array.from({ length: 24 }, (_, index) => ({
    id: `overflow-event-${index}`,
    title: `Sự kiện dài ${index + 1}`,
    type: 'gathering' as const,
    calendar: 'solar' as const,
    day: (index % 24) + 1,
    month: overflowMonth,
    recurrence: 'annual' as const,
    relatedMemberIds: [],
    location: '',
  }));
  const crowdedEvents = Array.from({ length: 6 }, (_, index) => ({
    id: `crowded-event-${index}`,
    title: `Sự kiện cùng ngày ${index + 1}`,
    type: 'gathering' as const,
    calendar: 'solar' as const,
    day: now.getDate(),
    month: currentMonth,
    recurrence: 'annual' as const,
    relatedMemberIds: [],
    location: '',
  }));
  const events = [...overflowEvents, ...crowdedEvents];

  await page.route('**/api/clan', async (route) => {
    await route.fulfill({ json: { members, events } });
  });
  await page.route('**/api/admin/session', async (route) => {
    await route.fulfill({ json: { authenticated: false } });
  });

  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Xem tất cả ngày' }).click();
  await expect(page.locator('.event-list .event-card')).toHaveCount(
    events.length + 1,
  );
  await expect(page.locator('.event-list')).toContainText('Giỗ Nguyễn Văn An');

  const dimensions = await page
    .locator('.calendar-layout')
    .evaluate((layout) => {
      const grid = layout.querySelector('.calendar-grid');
      const eventList = layout.querySelector('.event-list');
      const days = [...layout.querySelectorAll('.calendar-day')];

      if (
        !(grid instanceof HTMLElement) ||
        !(eventList instanceof HTMLElement)
      ) {
        throw new Error('Expected calendar grid and event list elements');
      }

      const crowdedDay = days.find(
        (day) => day.querySelectorAll('.day-event').length === 6,
      );
      const crowdedDayTop = crowdedDay?.getBoundingClientRect().top;
      const quietDay = days.find(
        (day) =>
          !day.classList.contains('calendar-day--muted') &&
          day.querySelectorAll('.day-event').length === 0 &&
          crowdedDayTop !== undefined &&
          Math.abs(day.getBoundingClientRect().top - crowdedDayTop) > 1,
      );

      if (
        !(crowdedDay instanceof HTMLElement) ||
        !(quietDay instanceof HTMLElement)
      ) {
        throw new Error('Expected crowded and quiet calendar days');
      }

      return {
        calendarHeight: grid.getBoundingClientRect().height,
        crowdedDayHeight: crowdedDay.getBoundingClientRect().height,
        // Every flag must be drawn inside its day cell, not clipped.
        crowdedFlagsInside: [
          ...crowdedDay.querySelectorAll('.day-event'),
        ].every(
          (flag) =>
            flag.getBoundingClientRect().bottom <=
            crowdedDay.getBoundingClientRect().bottom + 0.5,
        ),
        eventListClientHeight: eventList.clientHeight,
        eventListMaxHeight: Number.parseFloat(
          getComputedStyle(eventList).maxHeight,
        ),
        eventListScrollHeight: eventList.scrollHeight,
        eventListOverflowY: getComputedStyle(eventList).overflowY,
        quietDayHeight: quietDay.getBoundingClientRect().height,
      };
    });

  expect(dimensions.eventListOverflowY).toBe('auto');
  expect(
    Math.abs(dimensions.eventListMaxHeight - dimensions.calendarHeight),
  ).toBeLessThanOrEqual(1);
  expect(dimensions.eventListScrollHeight).toBeGreaterThan(
    dimensions.eventListClientHeight,
  );
  expect(dimensions.crowdedFlagsInside).toBe(true);
  expect(dimensions.crowdedDayHeight).toBeGreaterThanOrEqual(
    dimensions.quietDayHeight,
  );
  expect(dimensions.quietDayHeight).toBeLessThan(220);
});

test('says it is opening the clan list while data is loading', async ({
  page,
}, testInfo) => {
  await page.route('**/api/clan', async (route) => {
    // Long enough for the dev build to hydrate and name the view.
    await new Promise((resolve) => setTimeout(resolve, 2500));
    await route.fulfill({ json: { members, events: clanEvents } });
  });

  await page.goto('/');
  const loadingState = page.locator('.data-load-state');
  await expect(loadingState).toBeVisible();
  await expect(loadingState.locator('h1')).toHaveText('Gia phả dòng họ');
  await expect(loadingState.locator('p')).toHaveText('Đang mở danh sách');
  await page.screenshot({
    path: testInfo.outputPath('loading.png'),
    fullPage: true,
  });
  await expect(page.locator('html')).toHaveAttribute('data-app-ready', 'true');
});

test('admin access stays minimal at the bottom of the archive', async ({
  page,
}, testInfo) => {
  await serveSampleData(page);
  await page.goto('/');

  const adminAccess = page.locator('.archive-admin-login');
  await expect(adminAccess).toBeVisible();
  await expect(adminAccess).toHaveAttribute('data-expanded', 'false');
  await expect(
    adminAccess.getByRole('button', { name: 'Đăng nhập root' }),
  ).toBeVisible();
  await expect(adminAccess.getByLabel('Tên đăng nhập')).toHaveCount(0);

  await adminAccess.getByRole('button', { name: 'Đăng nhập root' }).click();

  await expect(adminAccess).toHaveAttribute('data-expanded', 'true');
  await expect(adminAccess.getByLabel('Tên đăng nhập')).toBeVisible();
  await expect(adminAccess.getByLabel('Mật khẩu')).toBeVisible();
  await expect(adminAccess.getByLabel('Tên đăng nhập')).toHaveAttribute(
    'placeholder',
    '',
  );
  await expect(adminAccess.getByLabel('Mật khẩu')).toHaveAttribute(
    'placeholder',
    '',
  );
  await page.screenshot({
    path: testInfo.outputPath('admin-access.png'),
    fullPage: true,
  });
});

test('root sign-in from the archive footer opens the root space, and the archive stays read-only', async ({
  page,
}) => {
  let authenticated = false;
  await serveSampleData(page);
  await serveRootSpace(page);
  await page.route('**/api/clan*', async (route) => {
    await route.fulfill({
      json: {
        members,
        events: clanEvents,
        viewer: authenticated ? { role: 'root', name: null } : undefined,
      },
    });
  });
  await page.route('**/api/admin/session', async (route) => {
    await route.fulfill({ json: { authenticated } });
  });
  await page.route('**/api/admin/login', async (route) => {
    authenticated = true;
    await route.fulfill({ json: { authenticated: true } });
  });
  await page.route('**/api/admin/data', async (route) => {
    await route.fulfill({
      json: {
        members,
        events: clanEvents,
        locations: [
          {
            id: 'location-1',
            name: 'Nhà thờ họ',
            address: '123 Đường Gia đình',
          },
        ],
      },
    });
  });
  await page.route('**/api/admin/logout', async (route) => {
    authenticated = false;
    await route.fulfill({ json: { authenticated: false } });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Đăng nhập root' }).click();
  await page.getByLabel('Tên đăng nhập').fill('admin');
  await page.getByLabel('Mật khẩu').fill('secret');
  await page.getByRole('button', { name: 'Đăng nhập root' }).click();

  await openArchiveFromRootSpace(page);
  await expect(page).toHaveURL(/\/clan\//);
  await expect(page.getByRole('tab', { name: 'Địa điểm' })).toHaveCount(0);
  await expect(page.getByText('Đang ở chế độ quản trị')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Thêm sự kiện' })).toHaveCount(
    0,
  );
  await page.getByRole('button', { name: 'Về không gian root' }).click();
  await expect(page).toHaveURL(/\/root$/);
  await expect(
    page.getByRole('heading', { name: 'Không gian root' }),
  ).toBeVisible();
});

test('root makes the API key, sees it once, replaces it and revokes it', async ({
  page,
}) => {
  await serveRootSpace(page);
  await page.route('**/api/admin/session', async (route) => {
    await route.fulfill({ json: { authenticated: true } });
  });
  let createdAt: string | null = null;
  let made = 0;
  await page.route('**/api/admin/api-key', async (route) => {
    const method = route.request().method();
    if (method === 'POST') {
      made += 1;
      createdAt = '2026-12-20 10:00:00';
      await route.fulfill({
        status: 201,
        json: { createdAt, key: `clan_secret-${made}` },
      });
      return;
    }
    if (method === 'DELETE') createdAt = null;
    await route.fulfill({
      json: method === 'DELETE' ? { deleted: true } : { createdAt },
    });
  });

  await page.goto('/root/keys');
  await expect(page.getByText('Chưa có khóa API.')).toBeVisible();
  await page.getByRole('button', { name: 'Tạo khóa' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Khóa API')).toHaveValue('clan_secret-1');
  await dialog.getByRole('button', { name: 'Xong' }).click();
  await expect(
    page.getByText('Khóa hiện tại được tạo ngày 2026-12-20.'),
  ).toBeVisible();
  await expect(page.getByText('clan_secret-1')).toHaveCount(0);

  page.once('dialog', (confirm) => void confirm.accept());
  await page.getByRole('button', { name: 'Tạo khóa mới' }).click();
  await expect(dialog.getByLabel('Khóa API')).toHaveValue('clan_secret-2');
  await dialog.getByRole('button', { name: 'Xong' }).click();

  page.once('dialog', (confirm) => void confirm.accept());
  await page.getByRole('button', { name: 'Thu hồi' }).click();
  await expect(page.getByText('Chưa có khóa API.')).toBeVisible();
});

test('root edits members, events and locations in the clan editor', async ({
  page,
}) => {
  await serveRootSpace(page);
  let data: AdminData = {
    members: members.map((member) => ({
      ...member,
      siblingOrder:
        member.id === 'chi'
          ? 1
          : member.id === 'binh'
            ? 2
            : member.id === 'dung'
              ? 3
              : member.siblingOrder,
    })),
    events: [],
    locations: [],
  };
  let createdCalendar = '';

  await page.route('**/api/clan*', async (route) => {
    await route.fulfill({ json: data });
  });
  await page.route('**/api/admin/session', async (route) => {
    await route.fulfill({ json: { authenticated: true } });
  });
  await page.route(/\/api\/admin\/data(\?|$)/, async (route) => {
    await route.fulfill({ json: data });
  });
  await page.route('**/api/admin/members/*', async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    const id = new URL(route.request().url()).pathname.split('/').at(-1);
    data = {
      ...data,
      // Keep the stored record valid, as the real API returns normalized members.
      members: data.members.map((member) =>
        member.id === id
          ? {
              ...member,
              fullName:
                typeof body.fullName === 'string'
                  ? body.fullName
                  : member.fullName,
              siblingOrder:
                typeof body.siblingOrder === 'number'
                  ? body.siblingOrder
                  : member.siblingOrder,
            }
          : member,
      ),
    };
    await route.fulfill({
      json: data.members.find((member) => member.id === id),
    });
  });
  await page.route('**/api/admin/events*', async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    createdCalendar = typeof body.calendar === 'string' ? body.calendar : '';
    const event = {
      ...body,
      id: 'main-event-1',
    } as AdminData['events'][number];
    data = { ...data, events: [...data.events, event] };
    await route.fulfill({ status: 201, json: event });
  });
  await page.route('**/api/admin/locations*', async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    const location = {
      ...body,
      id: 'main-location-1',
    } as NonNullable<AdminData['locations']>[number];
    data = { ...data, locations: [...(data.locations ?? []), location] };
    await route.fulfill({ status: 201, json: location });
  });

  await page.goto('/root');
  await page
    .getByRole('row', { name: /Đỗ Văn/ })
    .getByRole('button', { name: 'Chỉnh sửa' })
    .click();
  await expect(page).toHaveURL(/\/root\/clan\/clan-1\/edit$/);
  // Rows by the bold name cell: names also appear in parent/spouse cells.
  const memberRow = (name: string) =>
    page.getByRole('row').filter({
      has: page.getByText(name, { exact: true }).locator('xpath=self::strong'),
    });
  const chiRow = memberRow('Nguyễn Thị Chi');
  await expect(chiRow).toBeVisible();
  await chiRow.getByRole('button', { name: 'Sửa thành viên' }).click();
  await expect(page.locator('.admin-dialog #member-full-name')).toBeVisible();
  const memberControls = page.locator(
    '.admin-dialog .admin-form .admin-field > [data-slot="input"]:not([type="file"]), .admin-dialog .admin-form .admin-field > .admin-select',
  );
  const controlMetrics = await memberControls.evaluateAll((elements) =>
    elements.map((element) => {
      const style = getComputedStyle(element);
      return {
        height: style.height,
        width: style.width,
        // clientWidth ignores the dialog's opening scale animation.
        fieldWidth: element.parentElement?.clientWidth ?? 0,
        backgroundColor: style.backgroundColor,
      };
    }),
  );
  expect(new Set(controlMetrics.map((metric) => metric.height))).toEqual(
    new Set(['40px']),
  );
  expect(
    controlMetrics.every(
      (metric) =>
        Math.abs(Number.parseFloat(metric.width) - metric.fieldWidth) < 1,
    ),
  ).toBe(true);
  expect(
    new Set(controlMetrics.map((metric) => metric.backgroundColor)).size,
  ).toBe(1);
  const disabledBackgrounds = await page
    .locator('.admin-dialog .admin-form')
    .evaluate((form) => {
      const input = document.createElement('input');
      input.setAttribute('data-slot', 'input');
      input.disabled = true;
      const select = document.createElement('select');
      select.className = 'admin-select';
      select.disabled = true;
      form.append(input, select);
      const colors = [
        getComputedStyle(input).backgroundColor,
        getComputedStyle(select).backgroundColor,
      ];
      input.remove();
      select.remove();
      return colors;
    });
  expect(new Set(disabledBackgrounds).size).toBe(1);
  expect(disabledBackgrounds[0]).not.toBe(controlMetrics[0].backgroundColor);
  const parentsPicker = page.locator('.admin-field:has(#member-parents)');
  await parentsPicker.locator('#member-parents').fill('Nguyễn Văn Dũng');
  await expect(
    page.getByRole('option', { name: 'Nguyễn Văn Dũng' }),
  ).toBeVisible();
  await page.getByRole('option', { name: 'Nguyễn Văn Dũng' }).click();
  await expect(
    parentsPicker.getByText('Nguyễn Văn Dũng', { exact: true }),
  ).toBeVisible();
  await page.locator('#member-spouses').fill('Phạm Gia Linh');
  await expect(
    page.getByRole('option', { name: 'Phạm Gia Linh' }),
  ).toBeVisible();
  await page.getByRole('option', { name: 'Phạm Gia Linh' }).click();
  await expect(
    page
      .locator('.admin-field:has(#member-spouses)')
      .getByText('Phạm Gia Linh', { exact: true }),
  ).toBeVisible();
  await page.locator('#member-full-name').fill('Nguyễn Thị Chi (đã sửa)');
  await page.getByRole('button', { name: 'Save member' }).click();
  await expect(page.locator('.admin-dialog')).toHaveCount(0);
  await expect(memberRow('Nguyễn Thị Chi (đã sửa)')).toBeVisible();

  const sections = page.getByRole('navigation', { name: 'Mục chỉnh sửa' });
  await sections.getByRole('button', { name: 'Sự kiện' }).click();
  await page.getByRole('button', { name: 'Thêm sự kiện' }).click();
  const solarCalendar = page.getByRole('radio', { name: 'Solar calendar' });
  const lunarCalendar = page.getByRole('radio', { name: 'Lunar calendar' });
  const solarCalendarOption = page
    .locator('label.admin-calendar-option')
    .filter({ hasText: 'Solar calendar' });
  const lunarCalendarOption = page
    .locator('label.admin-calendar-option')
    .filter({ hasText: 'Lunar calendar' });
  await expect(solarCalendar).toBeVisible();
  await expect(lunarCalendar).toBeVisible();
  await expect(solarCalendarOption.locator('svg')).toBeVisible();
  await expect(lunarCalendarOption.locator('svg')).toBeVisible();
  await expect(solarCalendar).toBeChecked();
  await lunarCalendarOption.click();
  await expect(lunarCalendar).toBeChecked();
  await expect(solarCalendar).not.toBeChecked();
  await page.getByLabel('Title *').fill('Ngày họp mặt mới');
  await page.getByLabel('Day *').fill('14');
  await page.getByLabel('Month *').fill('9');
  await page.getByLabel('Verified solar dates').fill('2026=2026-10-23');
  await page.getByRole('button', { name: 'Add event' }).click();
  await expect.poll(() => createdCalendar).toBe('lunar');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(
    page.getByRole('row', { name: /Ngày họp mặt mới/ }),
  ).toBeVisible();

  await sections.getByRole('button', { name: 'Địa điểm' }).click();
  await page.getByRole('button', { name: 'Thêm địa điểm' }).click();
  await page.getByLabel('Name *').fill('Sân nhà mới');
  await page.getByLabel('Address').fill('456 Đường Gia đình');
  await page.getByRole('button', { name: 'Add location' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByRole('row', { name: /Sân nhà mới/ })).toBeVisible();
});

test('root drags sibling order in the clan editor and saves it', async ({
  page,
}) => {
  const soloParent = {
    id: 'solo-parent',
    fullName: 'Solo Parent',
    gender: 'female' as const,
    clanRelation: 'lineage' as const,
    generation: 1,
    parentIds: [],
    spouseIds: [],
  };
  const soloChildren = [
    {
      id: 'solo-child-a',
      fullName: 'Solo Child A',
      gender: 'male' as const,
      clanRelation: 'lineage' as const,
      generation: 2,
      parentIds: ['solo-parent'],
      spouseIds: [],
      siblingOrder: 1,
    },
    {
      id: 'solo-child-b',
      fullName: 'Solo Child B',
      gender: 'female' as const,
      clanRelation: 'lineage' as const,
      generation: 2,
      parentIds: ['solo-parent'],
      spouseIds: [],
      siblingOrder: 2,
    },
  ];
  let data: AdminData = {
    members: [...members, soloParent, ...soloChildren],
    events: clanEvents,
    locations: [],
  };
  let lastOrder: string[] = [];

  await serveRootSpace(page);
  await page.route('**/api/clan*', async (route) => {
    await route.fulfill({ json: data });
  });
  await page.route('**/api/admin/session', async (route) => {
    await route.fulfill({ json: { authenticated: true } });
  });
  await page.route('**/api/admin/data*', async (route) => {
    await route.fulfill({ json: data });
  });
  await page.route('**/api/admin/siblings/reorder*', async (route) => {
    const body = route.request().postDataJSON() as { memberIds: string[] };
    lastOrder = body.memberIds;
    data = {
      ...data,
      members: data.members.map((member) => {
        const index = body.memberIds.indexOf(member.id);
        return index === -1 ? member : { ...member, siblingOrder: index + 1 };
      }),
    };
    await route.fulfill({
      json: data.members.filter((member) => body.memberIds.includes(member.id)),
    });
  });

  await page.goto('/root/clan/clan-1/edit');
  await page
    .getByRole('navigation', { name: 'Mục chỉnh sửa' })
    .getByRole('button', { name: 'Thứ tự anh chị em' })
    .click();
  await expect(
    page
      .locator('.admin-sibling-order-title')
      .filter({ hasText: 'Con của Nguyễn Văn An & Trần Thị Mai' }),
  ).toBeVisible();
  await expect(
    page
      .locator('.admin-sibling-order-title')
      .filter({ hasText: 'Con của Solo Parent' }),
  ).toBeVisible();
  const editor = page
    .locator('.root-sibling-groups .admin-sibling-order')
    .first();
  await expect(editor).toBeVisible();
  const namesBefore = await editor
    .locator('.admin-sibling-order-name')
    .allTextContents();
  const handles = editor.getByRole('button', { name: /Reorder/ });
  await handles.last().dragTo(editor.locator('li').first());
  const namesAfter = await editor
    .locator('.admin-sibling-order-name')
    .allTextContents();
  expect(namesAfter).toEqual([namesBefore.at(-1), ...namesBefore.slice(0, -1)]);
  await editor.getByRole('button', { name: 'Save order' }).click();
  await expect.poll(() => lastOrder.length).toBe(namesBefore.length);
  const memberIdByName = new Map(
    members.map((member) => [member.fullName, member.id]),
  );
  expect(lastOrder[0]).toBe(memberIdByName.get(namesBefore.at(-1)!));
});

test('stacks each word of a tree name on its own line without clipping', async ({
  page,
}) => {
  const longName = 'Đỗ Văn Tiền Nguyễn Thị Minh Khánh';
  await page.route('**/api/clan', async (route) => {
    await route.fulfill({
      json: {
        members: [
          {
            id: 'founder',
            fullName: 'Đỗ Văn Tiền',
            gender: 'male',
            clanRelation: 'lineage',
            generation: 0,
            parentIds: [],
            spouseIds: [],
          },
          {
            id: 'descendant',
            fullName: longName,
            gender: 'female',
            clanRelation: 'lineage',
            generation: 1,
            parentIds: ['founder'],
            spouseIds: [],
          },
        ],
        events: [],
      },
    });
  });

  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-app-ready', 'true');
  await page.getByRole('tab', { name: 'Gia phả' }).click();

  const longNamePill = page
    .locator('.person-pill')
    .filter({ hasText: longName });
  await expect(longNamePill).toBeVisible();
  await expect(longNamePill.locator('strong')).toHaveText(longName);
  const words = longName.split(' ');
  const layout = await longNamePill.evaluate((element) => {
    const name = element.querySelector('strong');
    if (!name) throw new Error('Missing member name');
    const tops = [...name.querySelectorAll('.member-name__word')].map((word) =>
      Math.round(word.getBoundingClientRect().top),
    );
    return {
      lineCount: new Set(tops).size,
      pillWidth: element.getBoundingClientRect().width,
      nameClientWidth: name.getBoundingClientRect().width,
      nameScrollWidth: name.scrollWidth,
    };
  });
  expect(layout.lineCount).toBe(words.length);
  expect(layout.pillWidth).toBeLessThan(185);
  expect(layout.nameScrollWidth).toBeLessThanOrEqual(layout.nameClientWidth);
});

test('pans the family tree viewport with mouse and touch drags', async ({
  page,
}, testInfo) => {
  const treeMembers = [
    {
      id: 'founder',
      fullName: 'Đỗ Văn Tiền',
      gender: 'male',
      clanRelation: 'lineage',
      generation: 0,
      parentIds: [],
      spouseIds: [],
    },
    ...Array.from({ length: 10 }, (_, index) => ({
      id: `child-${index}`,
      fullName: `Đỗ Văn Thành viên ${index + 1}`,
      gender: index % 2 === 0 ? 'male' : 'female',
      clanRelation: 'lineage',
      generation: 1,
      parentIds: ['founder'],
      spouseIds: [],
    })),
    ...Array.from({ length: 10 }, (_, index) => ({
      id: `descendant-${index}`,
      fullName: `Đỗ Văn Hậu duệ ${index + 1}`,
      gender: 'male',
      clanRelation: 'lineage',
      generation: index + 2,
      parentIds: [index === 0 ? 'child-0' : `descendant-${index - 1}`],
      spouseIds: [],
    })),
  ];
  await page.route('**/api/clan', async (route) => {
    await route.fulfill({ json: { members: treeMembers, events: [] } });
  });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-app-ready', 'true');
  await page.getByRole('tab', { name: 'Gia phả' }).click();

  const viewport = page.locator('.tree-scroll');
  await expect(viewport).toBeVisible();
  await viewport.locator('.person-pill').first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();

  const metricsBefore = await viewport.evaluate((element) => ({
    clientWidth: element.clientWidth,
    clientHeight: element.clientHeight,
    scrollLeft: element.scrollLeft,
    scrollTop: element.scrollTop,
    scrollWidth: element.scrollWidth,
    scrollHeight: element.scrollHeight,
  }));
  expect(metricsBefore.scrollWidth).toBeGreaterThan(metricsBefore.clientWidth);
  expect(metricsBefore.scrollHeight).toBeGreaterThan(
    metricsBefore.clientHeight,
  );

  await viewport.scrollIntoViewIfNeeded();
  const box = await viewport.boundingBox();
  if (!box) throw new Error('Tree viewport is missing a bounding box');
  const start = {
    x: box.x + box.width * 0.75,
    y: box.y + box.height * 0.75,
  };
  const end = {
    x: box.x + box.width * 0.25,
    y: box.y + box.height * 0.25,
  };
  if (testInfo.project.name === 'mobile') {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ ...start, id: 1 }],
    });
    for (let step = 1; step <= 5; step += 1) {
      const progress = step / 5;
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [
          {
            id: 1,
            x: start.x + (end.x - start.x) * progress,
            y: start.y + (end.y - start.y) * progress,
          },
        ],
      });
    }
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
  } else {
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 5 });
    await page.mouse.up();
  }

  const metricsAfter = await viewport.evaluate((element) => ({
    scrollLeft: element.scrollLeft,
    scrollTop: element.scrollTop,
    touchAction: getComputedStyle(element).touchAction,
  }));
  expect(metricsAfter.scrollLeft).toBeGreaterThan(metricsBefore.scrollLeft);
  expect(metricsAfter.scrollTop).toBeGreaterThan(metricsBefore.scrollTop);
  expect(metricsAfter.touchAction).toBe('none');
});

test('language switching works and the reading size persists locally', async ({
  page,
}, testInfo) => {
  await serveSampleData(page);
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-app-ready', 'true');
  await expect(page.locator('html')).toHaveAttribute('lang', 'vi');

  const language = page.getByLabel('Ngôn ngữ');
  const readingSize = page.getByLabel('Cỡ chữ');
  await expect(language).toHaveCount(1);
  await expect(language.locator('option')).toHaveCount(3);
  await expect(readingSize.locator('option')).toHaveCount(3);
  // One line: both pickers sit side by side.
  const [languageBox, sizeBox] = await Promise.all([
    page.locator('.preference-picker').nth(0).boundingBox(),
    page.locator('.preference-picker').nth(1).boundingBox(),
  ]);
  expect(Math.abs((languageBox?.y ?? 0) - (sizeBox?.y ?? 99))).toBeLessThan(4);

  await language.selectOption('en');
  await expect(page.getByLabel('Language')).toHaveValue('en');
  await page.getByLabel('Text size').selectOption('extra-large');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('tab', { name: 'Family tree' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute(
    'data-reading-size',
    'extra-large',
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath('extra-large-text.png'),
    fullPage: true,
  });

  await page.getByLabel('Language').selectOption('fr');
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  await expect(page.getByRole('tab', { name: 'Calendrier' })).toBeVisible();

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-app-ready', 'true');
  await expect(page.locator('html')).toHaveAttribute('lang', 'vi');
  await expect(page.locator('html')).toHaveAttribute(
    'data-reading-size',
    'extra-large',
  );
});

test('uses API records without rendering the bundled sample first', async ({
  page,
}) => {
  await page.route('**/api/clan', async (route) => {
    await route.fulfill({
      json: {
        members: [
          {
            id: '00000000-0000-4000-8000-000000000001',
            fullName: 'Database Member',
            gender: 'other',
            clanRelation: 'lineage',
            generation: 0,
            avatarStyle: 'style-2',
            parentIds: [],
            spouseIds: [],
          },
        ],
        events: [],
      },
    });
  });

  await page.goto('/');
  await page.getByRole('tab', { name: 'Thành viên' }).click();
  await expect(
    page.getByRole('heading', { name: '1 thành viên · 1 thế hệ' }),
  ).toBeVisible();
  await expect(page.locator('.member-card')).toHaveCount(1);
  await expect(page.getByText('Database Member')).toBeVisible();
  await expect(page.locator('.member-avatar img')).toHaveAttribute(
    'src',
    /unknown-style-2\.png/,
  );
  await expect(page.getByText('Nguyễn Văn An')).toHaveCount(0);
  // Reminders belong to the calendar tab only.
  await expect(page.getByText('Nhắc lịch gia đình')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Lịch họ' }).click();
  await expect(page.getByText('Nhắc lịch gia đình')).toBeVisible();
});

test('calculates age for API members without an explicit life status', async ({
  page,
}) => {
  const currentYear = new Date().getFullYear();
  await page.route('**/api/clan', async (route) => {
    await route.fulfill({
      json: {
        members: [
          {
            id: 'founder',
            fullName: 'Member With Birth Year',
            gender: 'male',
            clanRelation: 'lineage',
            generation: 0,
            birthYear: currentYear - 40,
            parentIds: [],
            spouseIds: ['spouse'],
          },
          {
            id: 'spouse',
            fullName: 'Member Spouse',
            gender: 'female',
            clanRelation: 'marriage',
            generation: 0,
            birthDate: `${currentYear - 39}-01-01`,
            parentIds: [],
            spouseIds: ['founder'],
          },
          {
            id: 'child',
            fullName: 'Member Child',
            gender: 'male',
            clanRelation: 'lineage',
            generation: 1,
            birthYear: currentYear - 10,
            parentIds: ['founder', 'spouse'],
            spouseIds: [],
          },
        ],
        events: [],
      },
    });
  });

  await page.goto('/');
  await page.getByRole('tab', { name: 'Thành viên' }).click();
  await expect(
    page.getByRole('button', { name: /Member With Birth Year/ }),
  ).toContainText('Tuổi: 40');

  await page.getByRole('tab', { name: 'Gia phả' }).click();
  await expect(
    page.locator('.person-pill').filter({ hasText: 'Member With Birth Year' }),
  ).toContainText('Tuổi: 40');
});

test('shows a retryable error instead of mock members when the API fails', async ({
  page,
}) => {
  let requestCount = 0;
  await page.route('**/api/clan', async (route) => {
    requestCount += 1;
    if (requestCount === 1) {
      await route.fulfill({ status: 503, body: 'Unavailable' });
      return;
    }
    await route.fulfill({ json: { members, events: clanEvents } });
  });

  await page.goto('/');
  await expect(
    page.getByRole('alert').getByText('Chưa tải được danh sách'),
  ).toBeVisible();
  await expect(page.locator('.member-card')).toHaveCount(0);

  await page.getByRole('button', { name: 'Thử lại' }).click();
  await page.getByRole('tab', { name: 'Thành viên' }).click();
  await expect(
    page.getByRole('heading', { name: '10 thành viên · 3 thế hệ' }),
  ).toBeVisible();
});

test('does not display cached private data after an API error', async ({
  page,
}) => {
  await serveSampleData(page);
  await page.goto('/');
  await page.getByRole('tab', { name: 'Thành viên' }).click();
  await expect(page.locator('.member-card').first()).toBeVisible();

  await page.route('**/api/clan', async (route) => {
    await route.fulfill({ status: 503, body: 'Unavailable' });
  });
  await page.reload();

  await expect(
    page.getByRole('alert').getByText('Chưa tải được danh sách'),
  ).toBeVisible();
  await expect(page.locator('.member-card')).toHaveCount(0);
});

test('uses cached data when the network is unavailable', async ({ page }) => {
  await serveSampleData(page);
  await page.goto('/');
  await page.getByRole('tab', { name: 'Thành viên' }).click();
  await expect(page.locator('.member-card').first()).toBeVisible();

  await page.route('**/api/clan', async (route) => {
    await route.abort('internetdisconnected');
  });
  await page.reload();
  await page.getByRole('tab', { name: 'Thành viên' }).click();
  await expect(page.locator('.member-card').first()).toBeVisible();
});

test('the browser tab shows the open clan name and picture', async ({
  page,
}) => {
  const picture = 'data:image/png;base64,iVBORw0KGgo=';
  const clans = [
    { id: 'clan-a', name: 'Đỗ Văn' },
    { id: 'clan-b', name: 'Nguyễn Hữu', avatarImageUrl: picture },
  ];
  await page.route('**/api/admin/session', async (route) => {
    await route.fulfill({ json: { authenticated: false } });
  });
  await page.route('**/api/clan*', async (route) => {
    const id = new URL(route.request().url()).searchParams.get('clan');
    const clan = clans.find((item) => item.id === id) ?? clans[0];
    await route.fulfill({
      json: { members, events: clanEvents, clan, clans },
    });
  });

  await page.goto('/clan/clan-b');
  await expect(page).toHaveTitle('Họ Nguyễn Hữu');
  await expect(page.locator('link[rel="icon"]').first()).toHaveAttribute(
    'href',
    picture,
  );

  await page.goto('/');
  await expect(page).toHaveTitle('Gia phả dòng họ');

  await page.goto('/clan/clan-a');
  await expect(page).toHaveTitle('Họ Đỗ Văn');
  await expect(page.locator('link[rel="icon"]').first()).toHaveAttribute(
    'href',
    /\/icons\/icon-192\.png$/,
  );
});

test('signing out clears the offline copy even when the request fails', async ({
  page,
}) => {
  await page.route('**/api/clan*', async (route) => {
    await route.fulfill({
      json: {
        members,
        events: clanEvents,
        viewer: { role: 'account', name: 'Chi' },
      },
    });
  });
  await page.route('**/api/admin/session', async (route) => {
    await route.fulfill({ json: { authenticated: false } });
  });
  // No network for the sign-out request.
  await page.route('**/api/guest/logout', (route) => route.abort());

  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-app-ready', 'true');
  await expect
    .poll(() =>
      page.evaluate(() => localStorage.getItem('clan-data-cache-v1') !== null),
    )
    .toBe(true);

  await page.getByRole('button', { name: 'Đăng xuất' }).click();

  await expect(page.locator('#guest-title')).toBeVisible();
  expect(
    await page.evaluate(() => localStorage.getItem('clan-data-cache-v1')),
  ).toBeNull();
});

test('root with no clans still sees the empty clan list offline', async ({
  page,
}) => {
  await page.route('**/api/clan*', async (route) => {
    await route.fulfill({
      json: {
        members: [],
        events: [],
        clans: [],
        viewer: { role: 'root', name: null },
      },
    });
  });
  await page.route('**/api/admin/session', async (route) => {
    await route.fulfill({ json: { authenticated: true } });
  });
  await page.goto('/');
  await expect(page.getByText('Chưa có dòng họ nào.')).toBeVisible();

  await page.unroute('**/api/clan*');
  await page.route('**/api/clan*', (route) =>
    route.abort('internetdisconnected'),
  );
  await page.reload();
  await expect(page.getByText('Chưa có dòng họ nào.')).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Không gian root' }),
  ).toBeVisible();
});
