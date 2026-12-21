import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import worker from '../server/worker.mjs';
import { database } from './support/d1.ts';

const ORIGIN = 'https://clan.example';
const RESOURCE = `${ORIGIN}/mcp`;
const REDIRECT = 'https://agent.example/callback';

type Json = Record<string, unknown>;
type Env = Record<string, unknown>;

/** Workers KV in memory, enough for the OAuth provider. */
function memoryKv() {
  const store = new Map<
    string,
    { value: string; expiresAt?: number; metadata?: unknown }
  >();
  const live = (key: string) => {
    const entry = store.get(key);
    if (entry?.expiresAt && entry.expiresAt <= Date.now()) {
      store.delete(key);
      return undefined;
    }
    return entry;
  };
  return {
    store,
    async get(key: string, options?: string | { type?: string }) {
      const entry = live(key);
      if (!entry) return null;
      const type = typeof options === 'string' ? options : options?.type;
      return type === 'json' ? JSON.parse(entry.value) : entry.value;
    },
    async put(
      key: string,
      value: string,
      options?: {
        expirationTtl?: number;
        expiration?: number;
        metadata?: unknown;
      },
    ) {
      store.set(key, {
        value: String(value),
        expiresAt: options?.expirationTtl
          ? Date.now() + options.expirationTtl * 1000
          : options?.expiration
            ? options.expiration * 1000
            : undefined,
        metadata: options?.metadata,
      });
    },
    async delete(key: string) {
      store.delete(key);
    },
    async list({
      prefix = '',
      limit = 1000,
      cursor,
    }: { prefix?: string; limit?: number; cursor?: string } = {}) {
      const names = [...store.keys()]
        .filter((name) => name.startsWith(prefix) && live(name))
        .sort();
      const start = cursor ? Number(cursor) : 0;
      const end = start + limit;
      const complete = end >= names.length;
      return {
        keys: names
          .slice(start, end)
          .map((name) => ({ name, metadata: store.get(name)?.metadata })),
        list_complete: complete,
        ...(complete ? {} : { cursor: String(end) }),
      };
    },
  };
}

function setup(t: test.TestContext, extra: Env = {}) {
  const { sqlite, binding } = database();
  t.after(() => sqlite.close());
  const env: Env = {
    DB: binding,
    GUEST_PASSWORD: 'family-password',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'admin-password',
    ADMIN_SESSION_SECRET: 'test-secret',
    ASSETS: { fetch: async () => new Response('static shell') },
    MCP_RESOURCE: RESOURCE,
    OAUTH_KV: memoryKv(),
    ...extra,
  };
  const call = (input: string | Request, init?: RequestInit) => {
    const request =
      input instanceof Request
        ? input
        : new Request(new URL(input, ORIGIN), init);
    request.headers.set('cf-connecting-ip', '192.0.2.7');
    // Workers always pass Host; Node's Request leaves it out.
    request.headers.set('host', new URL(request.url).host);
    return worker.fetch(request, env, {
      waitUntil() {},
      passThroughOnException() {},
    });
  };
  const fetchLike = (input: string | URL | Request, init?: RequestInit) =>
    call(new Request(input, init));
  return { env, call, fetchLike, sqlite };
}

async function rootCookie(call: ReturnType<typeof setup>['call']) {
  const response = await call('/api/admin/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin-password' }),
  });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie')!.split(';')[0];
}

async function adminJson(
  call: ReturnType<typeof setup>['call'],
  cookie: string,
  path: string,
  method = 'GET',
  body?: unknown,
) {
  const response = await call(path, {
    method,
    headers: { 'content-type': 'application/json', cookie },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  assert.ok(response.ok, `${method} ${path}: ${await response.clone().text()}`);
  return response.json();
}

const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ');

async function registerClient(call: ReturnType<typeof setup>['call']) {
  const response = await call('/oauth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Test <Agent>',
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: 'none',
    }),
  });
  assert.equal(response.status, 201, await response.clone().text());
  return String(((await response.json()) as Json).client_id);
}

/** Opens the consent page for a new PKCE authorization request. */
async function openConsent(
  call: ReturnType<typeof setup>['call'],
  clientId: string,
  scope = 'clan:read clan:write',
) {
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    scope,
    state: 'state-1',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    resource: RESOURCE,
  });
  const url = `/authorize?${query}`;
  const page = await call(url);
  assert.equal(page.status, 200, await page.clone().text());
  const html = await page.text();
  const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1];
  assert.ok(handle);
  return { url, html, handle, cookie: cookiesOf(page), verifier };
}

async function submitConsent(
  call: ReturnType<typeof setup>['call'],
  consent: Awaited<ReturnType<typeof openConsent>>,
  fields: Record<string, string | string[]>,
) {
  const form = new URLSearchParams();
  form.set('handle', consent.handle);
  for (const [key, value] of Object.entries(fields))
    for (const item of [value].flat()) form.append(key, item);
  return call(consent.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: consent.cookie,
      origin: ORIGIN,
    },
    body: form,
    redirect: 'manual',
  });
}

/** Signs in on the consent page and trades the code for an access token. */
async function connect(
  call: ReturnType<typeof setup>['call'],
  clientId: string,
  credentials: Record<string, string>,
  scope: string[] = ['clan:write'],
) {
  const consent = await openConsent(call, clientId);
  const approved = await submitConsent(call, consent, {
    decision: 'approve',
    scope,
    ...credentials,
  });
  assert.equal(approved.status, 302, await approved.clone().text());
  const location = new URL(approved.headers.get('location')!);
  assert.equal(`${location.origin}${location.pathname}`, REDIRECT);
  assert.equal(location.searchParams.get('state'), 'state-1');
  const token = await call('/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: location.searchParams.get('code')!,
      redirect_uri: REDIRECT,
      client_id: clientId,
      code_verifier: consent.verifier,
      resource: RESOURCE,
    }),
  });
  assert.equal(token.status, 200, await token.clone().text());
  return (await token.json()) as { access_token: string; scope: string };
}

async function mcpClient(
  fetchLike: ReturnType<typeof setup>['fetchLike'],
  bearer: string,
) {
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(RESOURCE), {
      fetch: fetchLike,
      requestInit: { headers: { authorization: `Bearer ${bearer}` } },
    }),
  );
  const call = async (name: string, args: Json = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as Array<{ type: string; text: string }>;
    return {
      isError: Boolean(result.isError),
      value: JSON.parse(content[0].text),
    };
  };
  const ok = async (name: string, args: Json = {}) => {
    const result = await call(name, args);
    assert.equal(result.isError, false, JSON.stringify(result.value));
    return result.value;
  };
  const tools = async () =>
    (await client.listTools()).tools.map((tool) => tool.name).sort();
  return { client, call, ok, tools };
}

const READ_TOOLS = [
  'get_event',
  'get_member',
  'list_clans',
  'list_events',
  'list_locations',
  'search_members',
  'whoami',
];
const WRITE_TOOLS = [
  'create_clan',
  'create_event',
  'create_member',
  'delete_clan',
  'delete_event',
  'delete_member',
  'share_member',
  'update_clan',
  'update_event',
  'update_member',
];

void test('MCP and OAuth routes stay off until MCP_RESOURCE and OAUTH_KV are set', async (t) => {
  const { call } = setup(t, { MCP_RESOURCE: undefined });
  for (const path of [
    '/mcp',
    '/authorize',
    '/oauth/token',
    '/.well-known/oauth-protected-resource/mcp',
  ]) {
    const response = await call(path);
    assert.equal(response.status, 404, path);
    assert.equal(
      ((await response.json()) as { error: Json }).error.code,
      'MCP_NOT_CONFIGURED',
    );
  }
  assert.equal(await (await call('/')).text(), 'static shell');
  assert.equal((await call('/health')).status, 200);
});

void test('MCP advertises OAuth discovery and refuses requests without a token', async (t) => {
  const { call } = setup(t);
  const unauthenticated = await call('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(unauthenticated.status, 401);
  assert.match(
    unauthenticated.headers.get('www-authenticate') ?? '',
    /resource_metadata="https:\/\/clan\.example\/\.well-known\/oauth-protected-resource\/mcp"/,
  );
  const resource = (await (
    await call('/.well-known/oauth-protected-resource/mcp')
  ).json()) as Json;
  assert.equal(resource.resource, RESOURCE);
  assert.deepEqual(resource.scopes_supported, ['clan:read']);
  const server = (await (
    await call('/.well-known/oauth-authorization-server')
  ).json()) as Json;
  assert.equal(server.authorization_endpoint, `${ORIGIN}/authorize`);
  assert.equal(server.registration_endpoint, `${ORIGIN}/oauth/register`);
  assert.deepEqual(server.scopes_supported, ['clan:read', 'clan:write']);
  // The archive itself is unchanged behind the provider.
  assert.equal(await (await call('/')).text(), 'static shell');
  assert.equal((await call('/api/clan')).status, 401);
});

void test('the consent page escapes client names, refuses wrong passwords and can be declined', async (t) => {
  const { call } = setup(t);
  const clientId = await registerClient(call);
  const consent = await openConsent(call, clientId);
  assert.match(consent.html, /Test &#60;Agent&#62;/);
  assert.doesNotMatch(consent.html, /Test <Agent>/);
  assert.match(consent.html, /agent\.example/);

  const wrong = await submitConsent(call, consent, {
    decision: 'approve',
    username: 'admin',
    password: 'not-the-password',
  });
  assert.equal(wrong.status, 401);
  assert.match(await wrong.text(), /role="alert"/);

  // The first page's handle was never used, so it can still decline.
  const denied = await submitConsent(call, consent, { decision: 'deny' });
  assert.equal(denied.status, 302);
  const location = new URL(denied.headers.get('location')!);
  assert.equal(location.searchParams.get('error'), 'access_denied');
  assert.equal(location.searchParams.get('state'), 'state-1');

  // Ten wrong passwords lock the page for this address.
  for (let index = 0; index < 9; index += 1) {
    const next = await openConsent(call, clientId);
    await submitConsent(call, next, {
      decision: 'approve',
      password: `wrong-${index}`,
    });
  }
  const locked = await submitConsent(call, await openConsent(call, clientId), {
    decision: 'approve',
    username: 'admin',
    password: 'admin-password',
  });
  assert.equal(locked.status, 429);
});

void test('root connects with OAuth and gets CRUD for clans, members and events', async (t) => {
  const { call, fetchLike } = setup(t);
  const clientId = await registerClient(call);
  const token = await connect(call, clientId, {
    username: 'admin',
    password: 'admin-password',
  });
  assert.equal(token.scope, 'clan:read clan:write');
  const mcp = await mcpClient(fetchLike, token.access_token);
  assert.deepEqual(await mcp.tools(), [...READ_TOOLS, ...WRITE_TOOLS].sort());
  assert.deepEqual(await mcp.ok('whoami'), {
    role: 'root',
    name: null,
    via: 'oauth',
    canWrite: true,
    scopes: ['clan:read', 'clan:write'],
  });

  const clan = await mcp.ok('create_clan', { name: 'Đỗ Văn' });
  assert.equal(clan.name, 'Đỗ Văn');
  const duplicate = await mcp.call('create_clan', { name: 'Đỗ Văn' });
  assert.equal(duplicate.isError, true);
  assert.equal(duplicate.value.error.code, 'CLAN_NAME_TAKEN');
  assert.equal(
    (await mcp.ok('update_clan', { clanId: clan.id, name: 'Đỗ Văn Tộc' })).name,
    'Đỗ Văn Tộc',
  );

  const father = await mcp.ok('create_member', {
    clanId: clan.id,
    fullName: 'Đỗ Văn An',
    gender: 'male',
    clanRelation: 'lineage',
    parentIds: [],
    spouseIds: [],
    birthYear: 1940,
  });
  const son = await mcp.ok('create_member', {
    clanId: clan.id,
    fullName: 'Đỗ Văn Bình',
    gender: 'male',
    clanRelation: 'lineage',
    parentIds: [father.id],
    spouseIds: [],
  });
  assert.deepEqual(son.parentIds, [father.id]);
  assert.equal(son.generation, father.generation + 1);

  const found = await mcp.ok('search_members', {
    clanId: clan.id,
    query: 'do van binh',
  });
  assert.equal(found.total, 2);
  assert.equal(found.members[0].id, son.id);
  const updated = await mcp.ok('update_member', {
    clanId: clan.id,
    memberId: son.id,
    birthYear: 1965,
    familiarName: 'Bé Bình',
  });
  assert.equal(updated.birthYear, 1965);
  assert.deepEqual(
    updated.parentIds,
    [father.id],
    'other fields keep their values',
  );
  assert.equal(
    (await mcp.ok('get_member', { clanId: clan.id, memberId: son.id }))
      .familiarName,
    'Bé Bình',
  );

  // Server-side validation comes back as a tool error, not a crash.
  const invalid = await mcp.call('create_member', {
    clanId: clan.id,
    fullName: 'Loop',
    gender: 'male',
    clanRelation: 'lineage',
    parentIds: ['00000000-0000-4000-8000-0000000000ff'],
    spouseIds: [],
  });
  assert.equal(invalid.isError, true);
  assert.equal(invalid.value.error.code, 'INVALID_RELATIONSHIP');

  const event = await mcp.ok('create_event', {
    clanId: clan.id,
    title: 'Giỗ tổ',
    type: 'clan-ceremony',
    calendar: 'lunar',
    day: 10,
    month: 3,
    recurrence: 'annual',
    relatedMemberIds: [father.id],
    locationName: 'Nhà thờ họ',
    saveLocation: true,
  });
  assert.equal(event.title, 'Giỗ tổ');
  const [location] = await mcp.ok('list_locations', { clanId: clan.id });
  assert.equal(location.name, 'Nhà thờ họ');
  assert.equal(
    (
      await mcp.ok('update_event', {
        clanId: clan.id,
        eventId: event.id,
        title: 'Giỗ tổ họ Đỗ',
      })
    ).calendar,
    'lunar',
  );
  assert.equal(
    (await mcp.ok('get_event', { clanId: clan.id, eventId: event.id })).title,
    'Giỗ tổ họ Đỗ',
  );
  assert.equal((await mcp.ok('list_events', { clanId: clan.id })).length, 1);
  assert.deepEqual(
    await mcp.ok('delete_event', { clanId: clan.id, eventId: event.id }),
    { deleted: true },
  );
  const gone = await mcp.call('get_event', {
    clanId: clan.id,
    eventId: event.id,
  });
  assert.equal(gone.value.error.code, 'NOT_FOUND');

  // A daughter-in-law from another clan is shared in as one record.
  const other = await mcp.ok('create_clan', { name: 'Lê Đình' });
  const daughter = await mcp.ok('create_member', {
    clanId: other.id,
    fullName: 'Lê Thị Nguyệt',
    gender: 'female',
    clanRelation: 'lineage',
    parentIds: [],
    spouseIds: [],
  });
  const shared = await mcp.ok('share_member', {
    clanId: clan.id,
    memberId: daughter.id,
    clanRelation: 'marriage',
  });
  assert.equal(shared.homeClanId, other.id);
  await mcp.ok('update_member', {
    clanId: clan.id,
    memberId: son.id,
    spouseIds: [daughter.id],
  });
  assert.deepEqual(
    await mcp.ok('delete_member', { clanId: clan.id, memberId: daughter.id }),
    { deleted: true },
  );
  assert.equal(
    (await mcp.ok('search_members', { clanId: other.id })).total,
    1,
    'removing a shared person leaves their home clan alone',
  );

  const clans = await mcp.ok('list_clans');
  assert.deepEqual(
    clans
      .map((item: Json) => [item.name, item.memberCount])
      .sort(([left]: string[], [right]: string[]) => left.localeCompare(right)),
    [
      ['Default clan', 0],
      ['Đỗ Văn Tộc', 2],
      ['Lê Đình', 1],
    ],
  );
  assert.deepEqual(await mcp.ok('delete_clan', { clanId: other.id }), {
    deleted: true,
  });
  const missing = await mcp.call('search_members', { clanId: other.id });
  assert.equal(missing.value.error.code, 'NOT_FOUND');
  await mcp.client.close();
});

void test('accounts connect read-only to their own clans, and a new password cuts them off', async (t) => {
  const { call, fetchLike } = setup(t);
  const root = await rootCookie(call);
  const make = async (name: string) => {
    const clan = await adminJson(call, root, '/api/admin/clans', 'POST', {
      name,
    });
    for (const fullName of ['Một', 'Hai'])
      await adminJson(
        call,
        root,
        `/api/admin/members?clan=${clan.id}`,
        'POST',
        {
          fullName,
          gender: 'male',
          clanRelation: 'lineage',
          parentIds: [],
          spouseIds: [],
        },
      );
    return clan;
  };
  const mine = await make('Nguyễn');
  const theirs = await make('Trần');
  const account = await adminJson(call, root, '/api/admin/accounts', 'POST', {
    name: 'Cô Ba',
    password: 'account-password',
    clanIds: [mine.id],
  });

  const clientId = await registerClient(call);
  // The page offers edit access, but an account only ever gets read.
  const token = await connect(call, clientId, { password: 'account-password' });
  assert.equal(token.scope, 'clan:read');
  const mcp = await mcpClient(fetchLike, token.access_token);
  assert.deepEqual(await mcp.tools(), READ_TOOLS);
  assert.deepEqual(await mcp.ok('whoami'), {
    role: 'account',
    name: 'Cô Ba',
    via: 'oauth',
    canWrite: false,
    scopes: ['clan:read'],
  });
  assert.deepEqual(await mcp.ok('list_clans'), [
    { id: mine.id, name: 'Nguyễn' },
  ]);
  assert.equal((await mcp.ok('search_members', { clanId: mine.id })).total, 2);
  const denied = await mcp.call('search_members', { clanId: theirs.id });
  assert.equal(denied.value.error.code, 'CLAN_ACCESS_DENIED');
  await assert.rejects(
    () => mcp.call('create_clan', { name: 'Hacked' }),
    /create_clan not found/,
    'write tools are not there for accounts',
  );

  // Removing the clan from the account takes effect on the next call.
  await adminJson(call, root, `/api/admin/accounts/${account.id}`, 'PATCH', {
    clanIds: [],
  });
  assert.deepEqual(await mcp.ok('list_clans'), []);
  // A new password signs the account out of MCP too.
  await adminJson(call, root, `/api/admin/accounts/${account.id}`, 'PATCH', {
    password: 'another-password',
  });
  await assert.rejects(() => mcp.ok('list_clans'));
  const raw = await call('/mcp', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token.access_token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(raw.status, 401);
});

void test('the old shared family password connects as the Khách account', async (t) => {
  const { call, fetchLike } = setup(t);
  const clientId = await registerClient(call);
  const token = await connect(call, clientId, { password: 'family-password' });
  assert.equal(token.scope, 'clan:read');
  const mcp = await mcpClient(fetchLike, token.access_token);
  const me = await mcp.ok('whoami');
  assert.equal(me.role, 'account');
  assert.equal(me.name, 'Khách');
  assert.deepEqual(await mcp.tools(), READ_TOOLS);
});

void test('root can connect read-only, and a new root secret ends root grants', async (t) => {
  const { env, call, fetchLike } = setup(t);
  const clientId = await registerClient(call);
  const token = await connect(
    call,
    clientId,
    { username: 'admin', password: 'admin-password' },
    [],
  );
  assert.equal(token.scope, 'clan:read');
  const mcp = await mcpClient(fetchLike, token.access_token);
  assert.deepEqual(await mcp.tools(), READ_TOOLS);
  env.ADMIN_SESSION_SECRET = 'rotated-secret';
  await assert.rejects(() => mcp.ok('list_clans'));
});

void test('the root API key still works as a bearer token on /mcp', async (t) => {
  const { call, fetchLike } = setup(t);
  const root = await rootCookie(call);
  const { key } = await adminJson(call, root, '/api/admin/api-key', 'POST');
  const mcp = await mcpClient(fetchLike, key);
  assert.deepEqual(await mcp.tools(), [...READ_TOOLS, ...WRITE_TOOLS].sort());
  assert.equal((await mcp.ok('whoami')).via, 'api-key');
  const clan = await mcp.ok('create_clan', { name: 'Phạm' });
  assert.equal(clan.name, 'Phạm');
  // The HTTP agent API keeps working with the same key.
  const agents = await call('/api/agent/clans', {
    headers: { authorization: `Bearer ${key}` },
  });
  assert.equal(agents.status, 200);
  await adminJson(call, root, '/api/admin/api-key', 'DELETE');
  await assert.rejects(() => mcp.ok('list_clans'));
  const wrong = await mcpClient(fetchLike, key).catch(
    (error: unknown) => error,
  );
  assert.ok(wrong instanceof Error);
});

void test('root sees every connected AI agent and can disconnect one', async (t) => {
  const { call, fetchLike } = setup(t);
  const root = await rootCookie(call);
  const clan = await adminJson(call, root, '/api/admin/clans', 'POST', {
    name: 'Võ',
  });
  await adminJson(call, root, '/api/admin/accounts', 'POST', {
    name: 'Chú Tư',
    password: 'account-password',
    clanIds: [clan.id],
  });
  assert.equal((await call('/api/admin/agents')).status, 401);
  assert.deepEqual(await adminJson(call, root, '/api/admin/agents'), {
    enabled: true,
    endpoint: RESOURCE,
    agents: [],
  });

  const clientId = await registerClient(call);
  const rootToken = await connect(call, clientId, {
    username: 'admin',
    password: 'admin-password',
  });
  const accountToken = await connect(call, clientId, {
    password: 'account-password',
  });
  const { agents } = await adminJson(call, root, '/api/admin/agents');
  assert.equal(agents.length, 2);
  const byUser = Object.fromEntries(
    agents.map((agent: Json) => [agent.userRole, agent]),
  );
  assert.equal(byUser.root.clientName, 'Test <Agent>');
  assert.equal(byUser.root.redirectHost, 'agent.example');
  assert.deepEqual(byUser.root.scope, ['clan:read', 'clan:write']);
  assert.equal(byUser.account.userName, 'Chú Tư');
  assert.deepEqual(byUser.account.scope, ['clan:read']);
  assert.match(byUser.account.createdAt, /^\d{4}-\d{2}-\d{2}T/);

  const accountMcp = await mcpClient(fetchLike, accountToken.access_token);
  await accountMcp.ok('whoami');
  const removed = await adminJson(
    call,
    root,
    `/api/admin/agents/${byUser.account.id}?user=${byUser.account.userId}`,
    'DELETE',
  );
  assert.deepEqual(removed, { deleted: true });
  await assert.rejects(() => accountMcp.ok('whoami'));
  const rootMcp = await mcpClient(fetchLike, rootToken.access_token);
  assert.equal((await rootMcp.ok('whoami')).role, 'root');
  assert.equal(
    (await adminJson(call, root, '/api/admin/agents')).agents.length,
    1,
  );

  const bad = await call(`/api/admin/agents/${byUser.root.id}?user=a:b`, {
    method: 'DELETE',
    headers: { cookie: root },
  });
  assert.equal(bad.status, 404);
});

void test('the agents list says when MCP is not set up', async (t) => {
  const { call } = setup(t, { MCP_RESOURCE: undefined, OAUTH_KV: undefined });
  const root = await rootCookie(call);
  assert.deepEqual(await adminJson(call, root, '/api/admin/agents'), {
    enabled: false,
    endpoint: null,
    agents: [],
  });
});
