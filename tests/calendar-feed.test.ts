import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';

import type { ClanEvent, Member } from '../data/types.ts';
import {
  buildIcsCalendar,
  escapeIcsText,
  foldIcsLine,
} from '../lib/calendar-feed.ts';
import { createApiHandler } from '../server/index.mjs';

const members: Member[] = [
  {
    id: 'an',
    fullName: 'Nguyễn Văn An',
    gender: 'male',
    clanRelation: 'lineage',
    generation: 1,
    status: 'deceased',
    deathAnniversaryLunar: { day: 12, month: 3 },
    parentIds: [],
    spouseIds: [],
  },
];

const events: ClanEvent[] = [
  {
    id: 'tet',
    title: 'Họp mặt, đầu năm; "Tết"',
    type: 'gathering',
    calendar: 'solar',
    day: 1,
    month: 2,
    recurrence: 'annual',
    relatedMemberIds: [],
    location: 'Nhà thờ họ',
    locationAddress: 'Hà Nội',
    description: 'Dòng một\nDòng hai',
  },
];

const now = new Date('2026-11-30T00:00:00Z');

void test('builds a valid all-day iCalendar feed with reminders', () => {
  const ics = buildIcsCalendar({
    members,
    events,
    calendarName: 'Họ Đỗ Văn',
    now,
    yearsBack: 0,
    yearsAhead: 1,
  });
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n'));
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
  assert.match(ics, /UID:tet-2027-02-01@clan-archive/);
  assert.match(ics, /DTSTART;VALUE=DATE:20270201\r\n/);
  assert.match(ics, /DTEND;VALUE=DATE:20270202\r\n/);
  assert.match(ics, /SUMMARY:Họp mặt\\, đầu năm\\; "Tết"/);
  assert.match(ics, /DESCRIPTION:Dòng một\\nDòng hai/);
  assert.match(ics, /UID:member-death-anniversary:an-\d{4}-\d{2}-\d{2}@/);
  assert.match(ics, /SUMMARY:Giỗ Nguyễn Văn An/);
  assert.equal((ics.match(/BEGIN:VALARM/g) ?? []).length % 3, 0);
  assert.match(ics, /DESCRIPTION:Giỗ Nguyễn Văn An diễn ra vào ngày mai/);
  assert.ok(ics.includes('TRIGGER:-PT63H'));
  assert.ok(ics.includes('TRIGGER:-PT15H'));
  assert.ok(ics.includes('TRIGGER:PT8H'));
  for (const line of ics.split('\r\n')) {
    assert.ok(new TextEncoder().encode(line).length <= 75, line);
  }
});

void test('escapes text and folds long UTF-8 lines safely', () => {
  assert.equal(escapeIcsText('a,b;c\\d\ne'), 'a\\,b\\;c\\\\d\\ne');
  const folded = foldIcsLine(`SUMMARY:${'Đỗ'.repeat(60)}`);
  const unfolded = folded.replaceAll('\r\n ', '');
  assert.equal(unfolded, `SUMMARY:${'Đỗ'.repeat(60)}`);
  for (const line of folded.split('\r\n')) {
    assert.ok(new TextEncoder().encode(line).length <= 75);
  }
});

async function withServer(callback: (baseUrl: string) => Promise<unknown>) {
  const server = createServer(
    createApiHandler({
      database: null,
      demoData: { members, events },
      env: {
        NODE_ENV: 'test',
        GUEST_PASSWORD: 'family-password',
      },
    }),
  );
  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve()),
  );
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  try {
    return await callback(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

void test('serves the feed only through a signed link from a logged-in guest', async () => {
  await withServer(async (baseUrl) => {
    assert.equal((await fetch(`${baseUrl}/api/calendar/link`)).status, 401);
    assert.equal(
      (await fetch(`${baseUrl}/api/calendar/not-a-token.ics`)).status,
      404,
    );

    const login = await fetch(`${baseUrl}/api/guest/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'family-password' }),
    });
    const cookie = login.headers.get('set-cookie')?.split(';', 1)[0] ?? '';
    const linkResponse = await fetch(`${baseUrl}/api/calendar/link`, {
      headers: { cookie },
    });
    assert.equal(linkResponse.status, 200);
    const { path } = (await linkResponse.json()) as { path: string };

    // A calendar app sends no cookie: the token in the URL is the credential.
    const feed = await fetch(`${baseUrl}${path}?lang=en&name=Test%20Clan`);
    assert.equal(feed.status, 200);
    assert.match(feed.headers.get('content-type') ?? '', /text\/calendar/);
    const body = await feed.text();
    assert.match(body, /X-WR-CALNAME:Test Clan/);
    assert.match(body, /SUMMARY:Death anniversary of Nguyễn Văn An/);

    const tampered = path.replace(/\.[^.]+\.ics$/, '.AAAA.ics');
    assert.equal((await fetch(`${baseUrl}${tampered}`)).status, 404);
  });
});

void test('a guest login session token cannot be used as a calendar token', async () => {
  await withServer(async (baseUrl) => {
    const login = await fetch(`${baseUrl}/api/guest/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'family-password' }),
    });
    const token = decodeURIComponent(
      login.headers.get('set-cookie')?.split(';', 1)[0].split('=')[1] ?? '',
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/calendar/${token}.ics`)).status,
      404,
    );
  });
});
