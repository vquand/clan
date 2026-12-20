import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';
import worker from '../server/worker.mjs';
import { createD1Database, createD1LoginLimiter } from '../server/d1.mjs';
import { createSessionToken } from '../server/admin-auth.mjs';
import {
  assertSameTable,
  buildD1Import,
  CLAN_TABLES,
  seedSnapshot,
} from '../scripts/d1-data.mjs';

function database() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  const migrations = new URL('../db/d1-migrations/', import.meta.url);
  for (const file of readdirSync(migrations)
    .filter((name) => name.endsWith('.sql'))
    .sort()) {
    sqlite.exec(readFileSync(new URL(file, migrations), 'utf8'));
  }
  const binding = {
    prepare(sql: string) {
      let values: SQLInputValue[] = [];
      return {
        bind(...input: SQLInputValue[]) {
          values = input;
          return this;
        },
        async all() {
          return { results: sqlite.prepare(sql).all(...values) };
        },
        async first() {
          return sqlite.prepare(sql).get(...values) ?? null;
        },
        async run() {
          return sqlite.prepare(sql).run(...values);
        },
      };
    },
    async batch(statements: Array<{ all: () => Promise<unknown> }>) {
      sqlite.exec('BEGIN');
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.all());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return { sqlite, binding };
}

void test('D1 queries stay lazy and a failed batch rolls back all writes', async (t) => {
  const { sqlite, binding } = database();
  t.after(() => sqlite.close());
  const sql = createD1Database(binding);
  const insert = sql`INSERT INTO clan_locations (id, name) VALUES (${'home'}, ${'Home'})`;
  assert.equal(
    sqlite.prepare('SELECT count(*) AS count FROM clan_locations').get()?.count,
    0,
  );
  await assert.rejects(
    () =>
      sql.transaction([
        insert,
        sql`INSERT INTO clan_locations (id, name) VALUES (${'other'}, ${'Home'})`,
      ]),
    /UNIQUE/,
  );
  assert.equal(
    sqlite.prepare('SELECT count(*) AS count FROM clan_locations').get()?.count,
    0,
  );
});

void test('Worker protects data, keeps cookie security, and supports relational admin CRUD', async (t) => {
  const { sqlite, binding } = database();
  t.after(() => sqlite.close());
  const env = {
    DB: binding,
    GUEST_PASSWORD: 'family-password',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'admin-password',
    ADMIN_SESSION_SECRET: 'test-secret',
    ASSETS: { fetch: async () => new Response('static shell') },
  };
  const request = (path: string, method = 'GET', body?: unknown, cookie = '') =>
    worker.fetch(
      new Request(`https://clan.example${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          cookie,
          'cf-connecting-ip': '192.0.2.1',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      env,
    );
  assert.equal(await (await request('/')).text(), 'static shell');
  assert.equal((await request('/api/clan')).status, 401);
  const login = await request('/api/admin/login', 'POST', {
    username: 'admin',
    password: 'admin-password',
  });
  assert.equal(login.status, 200);
  assert.match(
    login.headers.get('set-cookie') ?? '',
    /HttpOnly; SameSite=Lax; Max-Age=28800; Secure/,
  );
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const createMember = async (fullName: string, extra = {}) => {
    const response = await request(
      '/api/admin/members',
      'POST',
      {
        fullName,
        gender: 'male',
        clanRelation: 'lineage',
        parentIds: [],
        spouseIds: [],
        ...extra,
      },
      cookie,
    );
    assert.equal(response.status, 201, await response.clone().text());
    return response.json();
  };
  const father = await createMember('Founder', {
    isClanHead: true,
    status: 'living',
    avatarImageUrl: 'data:image/png;base64,YQ==',
  });
  assert.equal(father.isClanHead, true);
  const child = await createMember('Child', { parentIds: [father.id] });
  const sibling = await createMember('Sibling', {
    parentIds: [father.id],
    spouseIds: [child.id],
  });
  const reorder = await request(
    '/api/admin/siblings/reorder',
    'POST',
    { memberIds: [sibling.id, child.id] },
    cookie,
  );
  assert.equal(reorder.status, 200);
  const promotion = await request(
    `/api/admin/members/${child.id}`,
    'PATCH',
    {
      isClanHead: true,
      confirmClanHeadChange: true,
      status: 'living',
    },
    cookie,
  );
  assert.equal(promotion.status, 200);
  assert.equal((await promotion.json()).isClanHead, true);
  const location = await request(
    '/api/admin/locations',
    'POST',
    { name: 'Home', address: 'Family address' },
    cookie,
  );
  assert.equal(location.status, 201);
  const locationId = (await location.json()).id;
  assert.equal(
    (
      await request(
        `/api/admin/locations/${locationId}`,
        'PATCH',
        { name: 'Family home' },
        cookie,
      )
    ).status,
    200,
  );
  const event = await request(
    '/api/admin/events',
    'POST',
    {
      title: 'Anniversary',
      type: 'death-anniversary',
      calendar: 'lunar',
      day: 15,
      month: 8,
      recurrence: 'annual',
      relatedMemberIds: [child.id],
      locationId,
      solarDates: { 2026: '2026-09-25' },
    },
    cookie,
  );
  assert.equal(event.status, 201, await event.clone().text());
  const eventId = (await event.json()).id;
  assert.equal(
    (
      await request(
        `/api/admin/events/${eventId}`,
        'PATCH',
        { title: 'Updated anniversary' },
        cookie,
      )
    ).status,
    200,
  );
  const data = await (
    await request('/api/clan', 'GET', undefined, cookie)
  ).json();
  assert.equal(
    data.members.find((member: { id: string }) => member.id === father.id)
      .isPreviousClanHead,
    true,
  );
  assert.equal(
    data.members.find((member: { id: string }) => member.id === child.id)
      .siblingOrder,
    2,
  );
  assert.deepEqual(
    data.members.find((member: { id: string }) => member.id === child.id)
      .spouseIds,
    [sibling.id],
  );
  assert.equal(
    data.events.find((item: { id: string }) => item.id === eventId)
      .solarDates[2026],
    '2026-09-25',
  );
  assert.equal(
    (await request(`/api/admin/events/${eventId}`, 'DELETE', undefined, cookie))
      .status,
    200,
  );
  assert.equal(
    (
      await request(
        `/api/admin/locations/${locationId}`,
        'DELETE',
        undefined,
        cookie,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await request(
        `/api/admin/members/${sibling.id}`,
        'DELETE',
        undefined,
        cookie,
      )
    ).status,
    200,
  );
  assert.equal(
    sqlite.prepare('SELECT count(*) AS count FROM member_spouses').get()?.count,
    0,
  );
  const guest = await request('/api/guest/login', 'POST', {
    password: 'family-password',
  });
  assert.equal(guest.status, 200);
  assert.equal(
    (
      await request(
        '/api/clan',
        'GET',
        undefined,
        guest.headers.get('set-cookie')!.split(';')[0],
      )
    ).status,
    200,
  );
  assert.equal(
    (await request('/api/admin/logout', 'POST', {}, cookie)).status,
    200,
  );
  const tooLarge = await request(
    '/api/admin/members',
    'POST',
    { biography: 'a'.repeat(1_000_001) },
    cookie,
  );
  assert.equal(tooLarge.status, 413);
  const crossOrigin = await worker.fetch(
    new Request('https://clan.example/api/guest/login', {
      method: 'POST',
      headers: { origin: 'https://other.example' },
      body: '{}',
    }),
    env,
  );
  assert.equal(crossOrigin.status, 403);
});

void test('D1 login limits survive new limiter instances, expire, and separate IPs and scopes', async (t) => {
  const { sqlite, binding } = database();
  t.after(() => sqlite.close());
  let now = 1000;
  const request = { socket: { remoteAddress: '192.0.2.1' } };
  for (let i = 0; i < 10; i++)
    await createD1LoginLimiter(binding, () => now).recordFailure(
      request,
      'guest',
    );
  const limiter = createD1LoginLimiter(binding, () => now);
  assert.equal(await limiter.retryAfter(request, 'guest'), 900);
  assert.equal(await limiter.retryAfter(request, 'admin'), 0);
  assert.equal(
    await limiter.retryAfter(
      { socket: { remoteAddress: '192.0.2.2' } },
      'guest',
    ),
    0,
  );
  now += 900_001;
  assert.equal(await limiter.retryAfter(request, 'guest'), 0);
  await limiter.recordFailure(request, 'guest');
  assert.equal(
    sqlite.prepare('SELECT count FROM login_attempts').get()?.count,
    1,
  );
  await limiter.clear(request, 'guest');
  assert.equal(
    sqlite.prepare('SELECT count(*) AS count FROM login_attempts').get()?.count,
    0,
  );
});

void test('Neon snapshot import preserves every column, tolerates retries, and detects mismatches', (t) => {
  const { sqlite } = database();
  t.after(() => sqlite.close());
  const seed = JSON.parse(
    readFileSync(
      new URL('../examples/clan-data.example.json', import.meta.url),
      'utf8',
    ),
  );
  const snapshot = seedSnapshot(seed);
  snapshot.tables.members[0].is_clan_head = true;
  snapshot.tables.members[0].full_name = "Đỗ O'Brien; -- family";
  sqlite.exec(buildD1Import(snapshot));
  const tables = Object.fromEntries(
    Object.keys(CLAN_TABLES).map((table) => [
      table,
      sqlite.prepare(`SELECT * FROM ${table}`).all(),
    ]),
  );
  const exported = { format: 1, tables };
  sqlite.exec(buildD1Import(exported));
  for (const [table, rows] of Object.entries(tables)) {
    assertSameTable(
      table,
      rows,
      sqlite.prepare(`SELECT * FROM ${table}`).all(),
    );
  }
  assert.equal(sqlite.prepare('PRAGMA foreign_key_check').all().length, 0);
  assert.throws(
    () => assertSameTable('members', tables.members, []),
    /Verification failed/,
  );
  assert.throws(
    () => buildD1Import({ format: 1, tables: {} }),
    /missing table/,
  );
});

void test('Root manages clans and password accounts, and each account reads only its clans', async (t) => {
  const { sqlite, binding } = database();
  t.after(() => sqlite.close());
  const env = {
    DB: binding,
    GUEST_PASSWORD: 'family-password',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'admin-password',
    ADMIN_SESSION_SECRET: 'test-secret',
    ASSETS: { fetch: async () => new Response('static shell') },
  };
  let ip = 10;
  const request = (path: string, method = 'GET', body?: unknown, cookie = '') =>
    worker.fetch(
      new Request(`https://clan.example${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          cookie,
          'cf-connecting-ip': `192.0.2.${ip}`,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      env,
    );
  const cookieOf = (response: Response) =>
    response.headers.get('set-cookie')!.split(';')[0];
  const json = async (response: Response, status = 200) => {
    assert.equal(response.status, status, await response.clone().text());
    return response.json();
  };
  const root = cookieOf(
    await request('/api/admin/login', 'POST', {
      username: 'admin',
      password: 'admin-password',
    }),
  );

  // The migration keeps existing data in one default clan.
  const initial = await json(
    await request('/api/admin/clans', 'GET', undefined, root),
  );
  assert.deepEqual(
    initial.map((clan: { name: string }) => clan.name),
    ['Default clan'],
  );
  const defaultClan = initial[0].id;
  const other = await json(
    await request('/api/admin/clans', 'POST', { name: 'Trần' }, root),
    201,
  );
  assert.equal(
    (await request('/api/admin/clans', 'POST', { name: 'Trần' }, root)).status,
    409,
  );
  await json(
    await request(
      `/api/admin/clans/${defaultClan}`,
      'PATCH',
      { name: 'Đỗ Văn' },
      root,
    ),
  );
  const avatar = 'data:image/png;base64,iVBORw0KGgo=';
  const withAvatar = await json(
    await request(
      `/api/admin/clans/${defaultClan}`,
      'PATCH',
      { avatarImageUrl: avatar },
      root,
    ),
  );
  assert.equal(withAvatar.name, 'Đỗ Văn');
  assert.equal(withAvatar.avatarImageUrl, avatar);
  assert.equal(
    (
      await request(
        `/api/admin/clans/${defaultClan}`,
        'PATCH',
        { avatarImageUrl: 'javascript:alert(1)' },
        root,
      )
    ).status,
    422,
  );
  assert.equal(
    (await request('/api/admin/clans', 'POST', { name: 'Lê' })).status,
    401,
  );

  const addMember = async (clanId: string, fullName: string, extra = {}) =>
    json(
      await request(
        `/api/admin/members?clan=${clanId}`,
        'POST',
        {
          fullName,
          gender: 'male',
          clanRelation: 'lineage',
          parentIds: [],
          spouseIds: [],
          ...extra,
        },
        root,
      ),
      201,
    );
  const doHead = await addMember(defaultClan, 'Đỗ Head', {
    isClanHead: true,
    status: 'living',
  });
  const tranHead = await addMember(other.id, 'Trần Head', {
    isClanHead: true,
    status: 'living',
  });
  assert.equal(tranHead.isClanHead, true);
  // Readers see a clan only once it has two members; root still edits it.
  const readable = async () =>
    (await json(await request('/api/clan', 'GET', undefined, root))).clans.map(
      (clan: { id: string }) => clan.id,
    );
  assert.deepEqual(await readable(), []);
  const doSecond = await addMember(defaultClan, 'Đỗ Second');
  assert.deepEqual(await readable(), [defaultClan]);
  const tranSecond = await addMember(other.id, 'Trần Second');
  assert.deepEqual(await readable(), [defaultClan, other.id]);
  const viewerClan = (
    await json(await request('/api/clan', 'GET', undefined, root))
  ).clans[0];
  assert.equal(viewerClan.avatarImageUrl, avatar);
  await json(
    await request(
      `/api/admin/clans/${defaultClan}`,
      'PATCH',
      { avatarImageUrl: null },
      root,
    ),
  );
  // Relationships cannot cross clans.
  assert.equal(
    (
      await request(
        `/api/admin/members?clan=${other.id}`,
        'POST',
        {
          fullName: 'Cross',
          gender: 'male',
          clanRelation: 'lineage',
          parentIds: [doHead.id],
          spouseIds: [],
        },
        root,
      )
    ).status,
    422,
  );
  // Editing through the wrong clan cannot reach another clan's member.
  assert.equal(
    (
      await request(
        `/api/admin/members/${doHead.id}?clan=${other.id}`,
        'DELETE',
        undefined,
        root,
      )
    ).status,
    404,
  );
  // Location names are unique per clan, not overall.
  for (const clanId of [defaultClan, other.id]) {
    await json(
      await request(
        `/api/admin/locations?clan=${clanId}`,
        'POST',
        { name: 'Nhà thờ họ' },
        root,
      ),
      201,
    );
  }

  const account = await json(
    await request(
      '/api/admin/accounts',
      'POST',
      { name: 'Cousin', password: 'cousin-pass', clanIds: [other.id] },
      root,
    ),
    201,
  );
  assert.deepEqual(account.clanIds, [other.id]);
  assert.equal(
    (
      await request(
        '/api/admin/accounts',
        'POST',
        { name: 'Copy', password: 'cousin-pass', clanIds: [] },
        root,
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await request(
        '/api/admin/accounts',
        'POST',
        { name: 'Short', password: 'short', clanIds: [] },
        root,
      )
    ).status,
    422,
  );
  const stored = sqlite.prepare('SELECT password_lookup FROM accounts').get();
  assert.notEqual(stored?.password_lookup, 'cousin-pass');

  const cousin = cookieOf(
    await request('/api/guest/login', 'POST', { password: 'cousin-pass' }),
  );
  const cousinView = await json(
    await request('/api/clan', 'GET', undefined, cousin),
  );
  assert.equal(cousinView.clan.id, other.id);
  assert.deepEqual(
    new Set(cousinView.members.map((member: { id: string }) => member.id)),
    new Set([tranHead.id, tranSecond.id]),
  );
  assert.deepEqual(cousinView.viewer, { role: 'account', name: 'Cousin' });
  assert.equal(
    (await request(`/api/clan?clan=${defaultClan}`, 'GET', undefined, cousin))
      .status,
    403,
  );
  assert.equal(
    (await request('/api/admin/members', 'GET', undefined, cousin)).status,
    401,
  );

  const link = await json(
    await request(
      `/api/calendar/link?clan=${other.id}`,
      'GET',
      undefined,
      cousin,
    ),
  );
  assert.equal((await request(link.path)).status, 200);

  // Root grants a second clan; the next read sees both.
  await json(
    await request(
      `/api/admin/accounts/${account.id}`,
      'PATCH',
      { clanIds: [other.id, defaultClan] },
      root,
    ),
  );
  const both = await json(
    await request(`/api/clan?clan=${defaultClan}`, 'GET', undefined, cousin),
  );
  assert.equal(both.clans.length, 2);
  assert.deepEqual(
    new Set(both.members.map((member: { id: string }) => member.id)),
    new Set([doHead.id, doSecond.id]),
  );

  // Removing access stops the calendar feed too.
  await json(
    await request(
      `/api/admin/accounts/${account.id}`,
      'PATCH',
      { clanIds: [defaultClan] },
      root,
    ),
  );
  assert.equal((await request(link.path)).status, 404);

  // A new password signs the old session out.
  await json(
    await request(
      `/api/admin/accounts/${account.id}`,
      'PATCH',
      { password: 'cousin-pass-2' },
      root,
    ),
  );
  assert.equal(
    (await request('/api/clan', 'GET', undefined, cousin)).status,
    401,
  );
  ip += 1;
  assert.equal(
    (await request('/api/guest/login', 'POST', { password: 'cousin-pass' }))
      .status,
    401,
  );
  const renewed = cookieOf(
    await request('/api/guest/login', 'POST', { password: 'cousin-pass-2' }),
  );
  assert.equal(
    (await request('/api/clan', 'GET', undefined, renewed)).status,
    200,
  );

  // The old shared password is now the Khách account, which opens the original clan.
  const guest = cookieOf(
    await request('/api/guest/login', 'POST', { password: 'family-password' }),
  );
  const guestView = await json(
    await request('/api/clan', 'GET', undefined, guest),
  );
  assert.equal(guestView.clan.id, defaultClan);
  assert.deepEqual(guestView.viewer, { role: 'account', name: 'Khách' });
  assert.equal(
    (await request(`/api/clan?clan=${other.id}`, 'GET', undefined, guest))
      .status,
    403,
  );

  // Deleting a clan removes its records and every account's access to it.
  await json(
    await request(`/api/admin/clans/${defaultClan}`, 'DELETE', undefined, root),
  );
  assert.equal(
    sqlite
      .prepare('SELECT count(*) AS count FROM members WHERE clan_id = ?')
      .get(defaultClan)?.count,
    0,
  );
  assert.equal(
    sqlite
      .prepare('SELECT count(*) AS count FROM clan_locations WHERE clan_id = ?')
      .get(defaultClan)?.count,
    0,
  );
  assert.equal(
    (await request('/api/clan', 'GET', undefined, renewed)).status,
    403,
  );
  // Khách never moves on to the next clan.
  assert.equal(
    (await request('/api/clan', 'GET', undefined, guest)).status,
    403,
  );
  assert.equal(
    (await request('/api/calendar/link', 'GET', undefined, guest)).status,
    403,
  );
  await json(
    await request(
      `/api/admin/accounts/${account.id}`,
      'DELETE',
      undefined,
      root,
    ),
  );
  assert.equal(
    (await request('/api/clan', 'GET', undefined, renewed)).status,
    401,
  );
});

void test('Root makes one API key that lists clans and manages members of any clan', async (t) => {
  const { sqlite, binding } = database();
  t.after(() => sqlite.close());
  const env = {
    DB: binding,
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'admin-password',
    ADMIN_SESSION_SECRET: 'test-secret',
    ASSETS: { fetch: async () => new Response('static shell') },
  };
  const request = (
    path: string,
    method = 'GET',
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    worker.fetch(
      new Request(`https://clan.example${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '192.0.2.30',
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      env,
    );
  const json = async (response: Response, status = 200) => {
    assert.equal(response.status, status, await response.clone().text());
    return response.json();
  };
  const login = await request('/api/admin/login', 'POST', {
    username: 'admin',
    password: 'admin-password',
  });
  const root = { cookie: login.headers.get('set-cookie')!.split(';')[0] };

  // Only root manages the key; it comes back once and only its hash is stored.
  assert.equal((await request('/api/admin/api-key')).status, 401);
  assert.deepEqual(
    await json(await request('/api/admin/api-key', 'GET', undefined, root)),
    { createdAt: null },
  );
  const first = await json(
    await request('/api/admin/api-key', 'POST', undefined, root),
    201,
  );
  assert.match(first.key, /^clan_[A-Za-z0-9_-]{43}$/);
  assert.equal(
    JSON.stringify(sqlite.prepare('SELECT * FROM root_api_key').all()).includes(
      first.key,
    ),
    false,
  );
  // A new key replaces the old one.
  const created = await json(
    await request('/api/admin/api-key', 'POST', undefined, root),
    201,
  );
  assert.notEqual(created.key, first.key);
  assert.deepEqual(
    await json(await request('/api/admin/api-key', 'GET', undefined, root)),
    { createdAt: created.createdAt },
  );
  const agent = { authorization: `Bearer ${created.key}` };
  assert.equal(
    (
      await request('/api/agent/clans', 'GET', undefined, {
        authorization: `Bearer ${first.key}`,
      })
    ).status,
    401,
  );
  assert.equal((await request('/api/agent/clans')).status, 401);
  // A root session is not an API key.
  assert.equal(
    (await request('/api/agent/clans', 'GET', undefined, root)).status,
    401,
  );

  const other = await json(
    await request('/api/admin/clans', 'POST', { name: 'Other' }, root),
    201,
  );
  const clans = await json(
    await request('/api/agent/clans', 'GET', undefined, agent),
  );
  assert.deepEqual(
    clans.map((clan: { name: string; memberCount: number }) => [
      clan.name,
      clan.memberCount,
    ]),
    [
      ['Default clan', 0],
      ['Other', 0],
    ],
  );
  const [defaultClan] = clans;
  const members = (clanId: string) => `/api/agent/clans/${clanId}/members`;

  const add = async (clanId: string, fullName: string) =>
    json(
      await request(
        members(clanId),
        'POST',
        {
          fullName,
          gender: 'male',
          clanRelation: 'lineage',
          parentIds: [],
          spouseIds: [],
        },
        agent,
      ),
      201,
    );
  const father = await add(defaultClan.id, 'Đỗ Văn Tiến');
  await add(defaultClan.id, 'Nguyễn Thị Lan');
  const stranger = await add(other.id, 'Đỗ Văn Khác');

  const search = await json(
    await request(
      `${members(defaultClan.id)}?q=do%20van%20tien`,
      'GET',
      undefined,
      agent,
    ),
  );
  assert.equal(search.total, 2);
  assert.deepEqual(
    search.members.map((member: { fullName: string }) => member.fullName),
    ['Đỗ Văn Tiến'],
  );

  const updated = await json(
    await request(
      `${members(defaultClan.id)}/${father.id}`,
      'PATCH',
      { familiarName: 'Ông Tiến' },
      agent,
    ),
  );
  assert.equal(updated.familiarName, 'Ông Tiến');
  assert.equal(updated.fullName, 'Đỗ Văn Tiến');
  assert.equal(
    (
      await json(
        await request(
          `${members(defaultClan.id)}/${father.id}`,
          'GET',
          undefined,
          agent,
        ),
      )
    ).familiarName,
    'Ông Tiến',
  );

  // A member is only reachable through its own clan's path.
  assert.equal(
    (
      await request(
        `${members(defaultClan.id)}/${stranger.id}`,
        'DELETE',
        undefined,
        agent,
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await request(
        members('00000000-0000-4000-8000-00000000dead'),
        'GET',
        undefined,
        agent,
      )
    ).status,
    404,
  );

  await json(
    await request(
      `${members(defaultClan.id)}/${father.id}`,
      'DELETE',
      undefined,
      agent,
    ),
  );
  assert.equal(
    (
      await request(
        `${members(defaultClan.id)}/${father.id}`,
        'GET',
        undefined,
        agent,
      )
    ).status,
    404,
  );

  // Revoking the key locks the agent out.
  await json(await request('/api/admin/api-key', 'DELETE', undefined, root));
  assert.equal(
    (await request('/api/agent/clans', 'GET', undefined, agent)).status,
    401,
  );
});

void test('A member shared into another clan is one record: edits show in both, links stay per clan', async (t) => {
  const { sqlite, binding } = database();
  t.after(() => sqlite.close());
  const env = {
    DB: binding,
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'admin-password',
    ADMIN_SESSION_SECRET: 'test-secret',
    ASSETS: { fetch: async () => new Response('static shell') },
  };
  const request = (
    path: string,
    method = 'GET',
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    worker.fetch(
      new Request(`https://clan.example${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '192.0.2.50',
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      env,
    );
  const json = async (response: Response, status = 200) => {
    assert.equal(response.status, status, await response.clone().text());
    return response.json();
  };
  const login = await request('/api/admin/login', 'POST', {
    username: 'admin',
    password: 'admin-password',
  });
  const root = { cookie: login.headers.get('set-cookie')!.split(';')[0] };
  const key = (
    await json(
      await request('/api/admin/api-key', 'POST', undefined, root),
      201,
    )
  ).key;
  const agent = { authorization: `Bearer ${key}` };
  const doVan = '00000000-0000-4000-8000-000000000001';
  const leDinh = (
    await json(
      await request('/api/admin/clans', 'POST', { name: 'Lê Đình' }, root),
      201,
    )
  ).id;
  const members = (clanId: string) => `/api/agent/clans/${clanId}/members`;
  type Person = {
    id: string;
    fullName: string;
    clanRelation: string;
    generation: number;
    homeClanId?: string;
    birthYear?: number;
    familiarName?: string;
    parentIds: string[];
    spouseIds: string[];
  };
  const add = async (
    clanId: string,
    fullName: string,
    gender: string,
    clanRelation: string,
    extra: Record<string, unknown> = {},
  ): Promise<Person> =>
    json(
      await request(
        members(clanId),
        'POST',
        {
          fullName,
          gender,
          clanRelation,
          parentIds: [],
          spouseIds: [],
          ...extra,
        },
        agent,
      ),
      201,
    );
  const view = async (clanId: string) => {
    const list: Person[] = (
      await json(
        await request(`${members(clanId)}?limit=500`, 'GET', undefined, agent),
      )
    ).members;
    return Object.fromEntries(list.map((person) => [person.fullName, person]));
  };
  const share = (clanId: string, memberId: string, clanRelation: string) =>
    request(
      `/api/agent/clans/${clanId}/shared-members`,
      'POST',
      { memberId, clanRelation },
      agent,
    );

  // Đỗ Văn: Hậu's father, Hậu and Nguyệt, their son Giang with his wife and daughter.
  const tien = await add(doVan, 'Đỗ Văn Tiền', 'male', 'lineage');
  const hau = await add(doVan, 'Đỗ Minh Hậu', 'male', 'lineage', {
    parentIds: [tien.id],
  });
  const nguyet = await add(doVan, 'Lê Thị Nguyệt', 'female', 'marriage', {
    spouseIds: [hau.id],
  });
  const giang = await add(doVan, 'Đỗ Hoài Giang', 'male', 'lineage', {
    parentIds: [nguyet.id, hau.id],
  });
  const van = await add(doVan, 'Trương Hồng Vân', 'female', 'marriage', {
    spouseIds: [giang.id],
  });
  const han = await add(doVan, 'Đỗ Bảo Hân', 'female', 'lineage', {
    parentIds: [giang.id, van.id],
  });
  // Lê Đình: Nguyệt's parents.
  const duong = await add(leDinh, 'Lê Đình Dương', 'male', 'lineage');
  const canh = await add(leDinh, 'Nguyễn Thị Cảnh', 'female', 'marriage', {
    spouseIds: [duong.id],
  });

  // Nguyệt and below join Lê Đình; she was born into it, Hậu married in.
  for (const [person, relation] of [
    [nguyet, 'lineage'],
    [hau, 'marriage'],
    [giang, 'lineage'],
    [van, 'marriage'],
    [han, 'lineage'],
  ] as const)
    await json(await share(leDinh, person.id, relation), 201);
  assert.equal((await share(leDinh, hau.id, 'marriage')).status, 409);
  assert.equal((await share(doVan, hau.id, 'lineage')).status, 409);
  assert.equal((await share(leDinh, hau.id, 'cousin')).status, 422);

  // Her Lê Đình parents are linked from the Lê Đình side.
  await json(
    await request(
      `${members(leDinh)}/${nguyet.id}`,
      'PATCH',
      { parentIds: [duong.id, canh.id] },
      agent,
    ),
  );
  let le = await view(leDinh);
  assert.equal(Object.keys(le).length, 7);
  assert.equal(le['Lê Thị Nguyệt'].clanRelation, 'lineage');
  assert.equal(le['Lê Thị Nguyệt'].homeClanId, doVan);
  assert.deepEqual(le['Lê Thị Nguyệt'].parentIds, [duong.id, canh.id]);
  assert.deepEqual(le['Lê Thị Nguyệt'].spouseIds, [hau.id]);
  assert.equal(le['Lê Thị Nguyệt'].generation, 1);
  assert.equal(le['Đỗ Bảo Hân'].generation, 3);
  // Hậu's father is not in Lê Đình, so that link only shows in Đỗ Văn.
  assert.deepEqual(le['Đỗ Minh Hậu'].parentIds, []);
  assert.equal(le['Lê Đình Dương'].homeClanId, undefined);

  let dv = await view(doVan);
  assert.equal(dv['Lê Thị Nguyệt'].clanRelation, 'marriage');
  assert.equal(dv['Lê Thị Nguyệt'].homeClanId, undefined);
  assert.deepEqual(dv['Lê Thị Nguyệt'].parentIds, []);
  assert.deepEqual(dv['Đỗ Minh Hậu'].parentIds, [tien.id]);
  assert.equal(dv['Lê Đình Dương'], undefined);

  // One edit, both clans.
  await json(
    await request(
      `${members(leDinh)}/${giang.id}`,
      'PATCH',
      { birthYear: 1987 },
      agent,
    ),
  );
  // Editing Nguyệt in Đỗ Văn keeps her Lê Đình parents.
  await json(
    await request(
      `${members(doVan)}/${nguyet.id}`,
      'PATCH',
      { familiarName: 'Bà Nguyệt', spouseIds: [hau.id] },
      agent,
    ),
  );
  dv = await view(doVan);
  le = await view(leDinh);
  assert.equal(dv['Đỗ Hoài Giang'].birthYear, 1987);
  assert.equal(le['Lê Thị Nguyệt'].familiarName, 'Bà Nguyệt');
  assert.deepEqual(le['Lê Thị Nguyệt'].parentIds, [duong.id, canh.id]);
  assert.equal(le['Lê Thị Nguyệt'].clanRelation, 'lineage');
  assert.equal(dv['Lê Thị Nguyệt'].clanRelation, 'marriage');

  // A shared member is clan head only at home.
  assert.equal(
    (
      await request(
        `${members(leDinh)}/${hau.id}`,
        'PATCH',
        { isClanHead: true, status: 'living' },
        agent,
      )
    ).status,
    422,
  );

  const counts = Object.fromEntries(
    (
      await json(await request('/api/agent/clans', 'GET', undefined, agent))
    ).map((clan: { id: string; memberCount: number }) => [
      clan.id,
      clan.memberCount,
    ]),
  );
  assert.deepEqual(counts, { [doVan]: 6, [leDinh]: 7 });

  const event = await json(
    await request(
      `/api/admin/events?clan=${leDinh}`,
      'POST',
      {
        title: 'Thôi nôi',
        type: 'gathering',
        calendar: 'solar',
        day: 24,
        month: 8,
        recurrence: 'annual',
        relatedMemberIds: [han.id, giang.id],
      },
      root,
    ),
    201,
  );
  // Deleting in a shared clan only removes the person from that clan.
  await json(
    await request(`${members(leDinh)}/${han.id}`, 'DELETE', undefined, agent),
  );
  // Her link to a Lê Đình event goes too, so the event can still be edited.
  const edited = await json(
    await request(
      `/api/admin/events/${event.id}?clan=${leDinh}`,
      'PATCH',
      { title: 'Sinh nhật' },
      root,
    ),
  );
  assert.deepEqual(edited.relatedMemberIds, [giang.id]);
  assert.equal((await view(leDinh))['Đỗ Bảo Hân'], undefined);
  assert.ok((await view(doVan))['Đỗ Bảo Hân']);

  // Deleting Lê Đình keeps the Đỗ Văn records and their Đỗ Văn links.
  await json(
    await request(`/api/admin/clans/${leDinh}`, 'DELETE', undefined, root),
  );
  dv = await view(doVan);
  assert.equal(Object.keys(dv).length, 6);
  assert.deepEqual(dv['Đỗ Hoài Giang'].parentIds, [nguyet.id, hau.id]);
});

void test('The old shared password becomes the Khách account, and old cookies keep working', async (t) => {
  const { sqlite, binding } = database();
  t.after(() => sqlite.close());
  const env = {
    DB: binding,
    GUEST_PASSWORD: 'family-password',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'admin-password',
    ADMIN_SESSION_SECRET: 'test-secret',
    ASSETS: { fetch: async () => new Response('static shell') },
  };
  const request = (path: string, method = 'GET', body?: unknown, cookie = '') =>
    worker.fetch(
      new Request(`https://clan.example${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '192.0.2.60',
          cookie,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      env,
    );
  const json = async (response: Response, status = 200) => {
    assert.equal(response.status, status, await response.clone().text());
    return response.json();
  };
  const root = (
    await request('/api/admin/login', 'POST', {
      username: 'admin',
      password: 'admin-password',
    })
  ).headers
    .get('set-cookie')!
    .split(';')[0];
  for (const name of ['Một', 'Hai'])
    await json(
      await request(
        '/api/admin/members',
        'POST',
        {
          fullName: name,
          gender: 'male',
          clanRelation: 'lineage',
          parentIds: [],
          spouseIds: [],
        },
        root,
      ),
      201,
    );

  // An old calendar link works before anyone signs in, which creates Khách.
  const feed = await request(
    `/api/calendar/${createSessionToken('calendar', 'clan-guest:family-password', { ttlSeconds: 3600 })}.ics`,
  );
  assert.equal(feed.status, 200, await feed.clone().text());
  assert.match(await feed.text(), /BEGIN:VCALENDAR/);
  // A cookie from before the change, signed with the shared password's secret.
  const legacy = `clan_guest_session=${createSessionToken('guest', 'clan-guest:family-password', { ttlSeconds: 3600 })}`;
  const view = await json(await request('/api/clan', 'GET', undefined, legacy));
  assert.deepEqual(view.viewer, { role: 'account', name: 'Khách' });
  assert.equal(view.clan.id, '00000000-0000-4000-8000-000000000001');
  const accounts = await json(
    await request('/api/admin/accounts', 'GET', undefined, root),
  );
  assert.deepEqual(accounts, [
    {
      id: '00000000-0000-4000-8000-000000000002',
      name: 'Khách',
      clanIds: ['00000000-0000-4000-8000-000000000001'],
    },
  ]);
  // The same password signs in as Khách, and makes no second account.
  const login = await request('/api/guest/login', 'POST', {
    password: 'family-password',
  });
  assert.equal(login.status, 200);
  const signedIn = login.headers.get('set-cookie')!.split(';')[0];
  assert.deepEqual(
    (await json(await request('/api/clan', 'GET', undefined, signedIn))).viewer,
    { role: 'account', name: 'Khách' },
  );
  assert.equal(
    (await json(await request('/api/admin/accounts', 'GET', undefined, root)))
      .length,
    1,
  );

  // Root manages Khách like any account: a new password retires the old one.
  await json(
    await request(
      '/api/admin/accounts/00000000-0000-4000-8000-000000000002',
      'PATCH',
      { password: 'new-guest-password' },
      root,
    ),
  );
  assert.equal(
    (
      await request('/api/guest/login', 'POST', {
        password: 'family-password',
      })
    ).status,
    401,
  );
  for (const cookie of [signedIn, legacy])
    assert.equal(
      (await request('/api/clan', 'GET', undefined, cookie)).status,
      401,
    );
  assert.equal(
    (
      await request('/api/guest/login', 'POST', {
        password: 'new-guest-password',
      })
    ).status,
    200,
  );
});

void test('Each sign-in and sign-out ends the other session, so a browser is one identity', async (t) => {
  const { sqlite, binding } = database();
  t.after(() => sqlite.close());
  const env = {
    DB: binding,
    GUEST_PASSWORD: 'family-password',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'admin-password',
    ADMIN_SESSION_SECRET: 'test-secret',
    ASSETS: { fetch: async () => new Response('static shell') },
  };
  const post = (path: string, body?: unknown) =>
    worker.fetch(
      new Request(`https://clan.example${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '192.0.2.40',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      env,
    );
  const cookies = (response: Response) =>
    response.headers.getSetCookie().map((cookie) => cookie.split(';')[0]);
  const cleared = (response: Response, name: string) =>
    response.headers
      .getSetCookie()
      .some(
        (cookie) => cookie.startsWith(`${name}=;`) && /Max-Age=0/.test(cookie),
      );

  const reader = await post('/api/guest/login', {
    password: 'family-password',
  });
  assert.equal(reader.status, 200);
  assert.match(cookies(reader)[0], /^clan_guest_session=.+/);
  assert.ok(cleared(reader, 'clan_admin_session'));

  const root = await post('/api/admin/login', {
    username: 'admin',
    password: 'admin-password',
  });
  assert.equal(root.status, 200);
  assert.match(cookies(root)[0], /^clan_admin_session=.+/);
  assert.ok(cleared(root, 'clan_guest_session'));

  for (const path of ['/api/guest/logout', '/api/admin/logout']) {
    const out = await post(path);
    assert.ok(cleared(out, 'clan_guest_session'), path);
    assert.ok(cleared(out, 'clan_admin_session'), path);
  }
});

void test('Worker serves the app page for client-routed paths', async () => {
  const seen: string[] = [];
  const env = {
    ASSETS: {
      fetch: async (request: Request) => {
        seen.push(new URL(request.url).pathname);
        return new Response('static shell');
      },
    },
  };
  for (const path of [
    '/root',
    '/root/accounts',
    '/root/keys',
    '/root/clan/abc/edit',
    '/clan/abc',
    '/missing',
    '/root/nope',
    '/root/clan/abc',
  ])
    await worker.fetch(new Request(`https://clan.example${path}`), env);
  assert.deepEqual(seen, [
    '/',
    '/',
    '/',
    '/',
    '/',
    '/missing',
    '/root/nope',
    '/root/clan/abc',
  ]);
});
