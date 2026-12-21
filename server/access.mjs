import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';

import {
  ADMIN_SESSION_COOKIE,
  GUEST_SESSION_COOKIE,
  getAdminConfig,
  getCookie,
  getGuestConfig,
  parseCookies,
  verifySessionToken,
} from './admin-auth.mjs';
import { imageUrl } from './admin-validation.mjs';

export const DEFAULT_CLAN_ID = '00000000-0000-4000-8000-000000000001';
export const ACCOUNT_PASSWORD_MIN_LENGTH = 8;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function httpError(status, code, message, details) {
  return Object.assign(new Error(message), {
    status,
    code,
    ...(details ? { details } : {}),
  });
}

export function assertUuid(value, field) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw httpError(422, 'VALIDATION_ERROR', `${field} must be a UUID`);
  }
  return value;
}

/**
 * A keyed hash lets password-only login find its account with one indexed
 * lookup. The key is the root session secret, so a database copy alone does
 * not reveal passwords; rotating that secret requires new account passwords.
 */
export function accountPasswordLookup(password, sessionSecret) {
  return createHmac('sha256', `clan-account:${sessionSecret}`)
    .update(password)
    .digest('base64url');
}

export function accountSessionSubject(accountId, sessionVersion) {
  return `account:${accountId}:${sessionVersion}`;
}

function parseAccountSubject(subject) {
  const match = /^account:([^:]+):(\d+)$/.exec(subject ?? '');
  return match ? { id: match[1], version: Number(match[2]) } : null;
}

function clanSummary(row) {
  return {
    id: String(row.id),
    name: row.name,
    ...(row.avatar_image_url ? { avatarImageUrl: row.avatar_image_url } : {}),
  };
}

export async function listClans(database) {
  const rows = await database`
    SELECT id, name, avatar_image_url FROM clans ORDER BY created_at, name, id
  `;
  return rows.map(clanSummary);
}

export async function accountClans(database, accountId) {
  const rows = await database`
    SELECT clans.id, clans.name, clans.avatar_image_url
    FROM account_clans
    JOIN clans ON clans.id = account_clans.clan_id
    WHERE account_clans.account_id = ${accountId}
    ORDER BY clans.created_at, clans.name, clans.id
  `;
  return rows.map(clanSummary);
}

/** The account that replaces the old shared GUEST_PASSWORD; see legacyGuestAccount. */
export const LEGACY_GUEST_ACCOUNT_ID = '00000000-0000-4000-8000-000000000002';

/**
 * The old shared GUEST_PASSWORD is now an ordinary account, "Khách", with that
 * password and the original clan. It is made the first time someone signs in
 * with that password or shows an old shared-password cookie, so nobody signs in
 * again. Root then manages it like any account. To revoke the old password,
 * change Khách's password: while GUEST_PASSWORD is set, any old credential
 * (password, cookie or calendar link) brings a deleted Khách back.
 */
export async function legacyGuestAccount(database, env) {
  const guest = getGuestConfig(env);
  const root = getAdminConfig(env);
  if (!database || !guest || !root) return null;
  const find = () =>
    database`SELECT id, name, session_version FROM accounts WHERE id = ${LEGACY_GUEST_ACCOUNT_ID}`;
  const [existing] = await find();
  if (existing) return existing;
  try {
    await database.transaction([
      database`
        INSERT INTO accounts (id, name, password_lookup)
        VALUES (
          ${LEGACY_GUEST_ACCOUNT_ID}, 'Khách',
          ${accountPasswordLookup(guest.password, root.sessionSecret)}
        )
      `,
      database`
        INSERT INTO account_clans (account_id, clan_id)
        SELECT ${LEGACY_GUEST_ACCOUNT_ID}, id FROM clans WHERE id = ${DEFAULT_CLAN_ID}
      `,
    ]);
  } catch (error) {
    // Another account already has this password; that account is the one it opens.
    if (!/UNIQUE/i.test(String(error?.message))) throw error;
  }
  return (await find())[0] ?? null;
}

async function accountViewer(database, account) {
  return {
    role: 'account',
    accountId: String(account.id),
    name: account.name,
    clans: await readableClans(
      database,
      await accountClans(database, String(account.id)),
    ),
  };
}

export function hasRootSession(request, env) {
  const config = getAdminConfig(env);
  if (!config) return false;
  const token = getCookie(
    parseCookies(request.headers.cookie ?? ''),
    ADMIN_SESSION_COOKIE,
  );
  return verifySessionToken(token, config.sessionSecret) === config.username;
}

/** Clans with fewer than two members are not shown to readers yet; root edits them in the root space. */
export async function readableClans(database, clans) {
  const rows = await database`
    SELECT clan_id FROM (
      SELECT clan_id FROM members UNION ALL SELECT clan_id FROM member_clans
    ) GROUP BY clan_id HAVING count(*) >= 2
  `;
  const ready = new Set(rows.map((row) => String(row.clan_id)));
  return clans.filter((clan) => ready.has(clan.id));
}

/**
 * Who is asking, and which clans they may read. Root reads every clan.
 * An account reads the clans root assigned to it. The legacy shared guest
 * password reads only the original clan (see guestClans).
 */
export async function resolveViewer(request, env, database) {
  if (hasRootSession(request, env)) {
    return {
      role: 'root',
      name: null,
      clans: database
        ? await readableClans(database, await listClans(database))
        : null,
    };
  }
  const token = getCookie(
    parseCookies(request.headers.cookie ?? ''),
    GUEST_SESSION_COOKIE,
  );
  if (!token) return null;

  const rootConfig = getAdminConfig(env);
  if (database && rootConfig) {
    const subject = parseAccountSubject(
      verifySessionToken(token, rootConfig.sessionSecret),
    );
    if (subject) {
      const rows = await database`
        SELECT id, name, session_version FROM accounts WHERE id = ${subject.id}
      `;
      const account = rows[0];
      if (!account || Number(account.session_version) !== subject.version)
        return null;
      return accountViewer(database, account);
    }
  }

  const guestConfig = getGuestConfig(env);
  if (
    guestConfig &&
    verifySessionToken(token, guestConfig.sessionSecret) === 'guest'
  ) {
    // The no-database demo keeps the shared password; with a database it is the Khách account.
    if (!database) return { role: 'guest', name: null, clans: null };
    const account = await legacyGuestAccount(database, env);
    // A new Khách password (session_version 2+) signs these old cookies out too.
    return account && Number(account.session_version) === 1
      ? accountViewer(database, account)
      : null;
  }
  return null;
}

/** Picks the requested clan, or the viewer's first clan when none is named. */
export function selectClan(viewer, requestedClanId) {
  if (!viewer.clans) return null;
  if (requestedClanId) {
    const clan = viewer.clans.find((item) => item.id === requestedClanId);
    if (!clan) {
      throw httpError(
        403,
        'CLAN_ACCESS_DENIED',
        'This account cannot open that clan',
      );
    }
    return clan;
  }
  return viewer.clans[0] ?? null;
}

export async function findAccountByPassword(database, password, env) {
  const config = getAdminConfig(env);
  if (!database || !config || typeof password !== 'string' || !password)
    return null;
  const rows = await database`
    SELECT id, session_version FROM accounts
    WHERE password_lookup = ${accountPasswordLookup(password, config.sessionSecret)}
  `;
  return rows[0]
    ? {
        id: String(rows[0].id),
        sessionVersion: Number(rows[0].session_version),
      }
    : null;
}

function normalizeName(value, field, maxLength = 120) {
  if (typeof value !== 'string' || !value.trim()) {
    throw httpError(422, 'VALIDATION_ERROR', `${field} is required`);
  }
  const name = value.trim();
  if (name.length > maxLength) {
    throw httpError(
      422,
      'VALIDATION_ERROR',
      `${field} must be at most ${maxLength} characters`,
    );
  }
  return name;
}

function normalizePassword(value) {
  if (
    typeof value !== 'string' ||
    value.trim().length < ACCOUNT_PASSWORD_MIN_LENGTH
  ) {
    throw httpError(
      422,
      'VALIDATION_ERROR',
      `Password must be at least ${ACCOUNT_PASSWORD_MIN_LENGTH} characters`,
    );
  }
  if (value.length > 200) {
    throw httpError(422, 'VALIDATION_ERROR', 'Password is too long');
  }
  return value;
}

async function normalizeClanIds(database, value) {
  if (!Array.isArray(value)) {
    throw httpError(422, 'VALIDATION_ERROR', 'clanIds must be a list');
  }
  const ids = [...new Set(value.map((id) => assertUuid(id, 'Clan ID')))];
  const known = new Set((await listClans(database)).map((clan) => clan.id));
  const missing = ids.filter((id) => !known.has(id));
  if (missing.length > 0) {
    throw httpError(422, 'INVALID_CLAN', 'One or more clans do not exist', {
      missingClanIds: missing,
    });
  }
  return ids;
}

function uniqueConflict(error, code, message) {
  if (/UNIQUE/i.test(String(error?.message))) {
    return httpError(409, code, message);
  }
  return error;
}

// Clans

export async function listClansWithCounts(database) {
  const rows = await database`
    SELECT
      clans.id, clans.name, clans.avatar_image_url, clans.created_at,
      (SELECT count(*) FROM members WHERE members.clan_id = clans.id)
        + (SELECT count(*) FROM member_clans WHERE member_clans.clan_id = clans.id)
        AS member_count,
      (SELECT count(*) FROM events WHERE events.clan_id = clans.id) AS event_count,
      (SELECT count(*) FROM account_clans WHERE account_clans.clan_id = clans.id) AS account_count
    FROM clans
    ORDER BY clans.created_at, clans.name, clans.id
  `;
  return rows.map((row) => ({
    ...clanSummary(row),
    memberCount: Number(row.member_count),
    eventCount: Number(row.event_count),
    accountCount: Number(row.account_count),
  }));
}

async function findClan(database, id) {
  assertUuid(id, 'Clan ID');
  return (await listClansWithCounts(database)).find((clan) => clan.id === id);
}

export async function assertClanExists(database, id) {
  const rows =
    await database`SELECT id FROM clans WHERE id = ${assertUuid(id, 'Clan ID')}`;
  if (rows.length === 0) throw httpError(404, 'NOT_FOUND', 'Clan not found');
}

export async function createClan(database, body) {
  const name = normalizeName(body.name, 'Clan name');
  const id = randomUUID();
  try {
    await database.transaction([
      database`INSERT INTO clans (id, name) VALUES (${id}, ${name})`,
    ]);
  } catch (error) {
    throw uniqueConflict(
      error,
      'CLAN_NAME_TAKEN',
      'A clan with that name already exists',
    );
  }
  return findClan(database, id);
}

/** PATCH body: `name`, `avatarImageUrl` (null clears it), or both. */
export async function updateClan(database, id, body) {
  assertUuid(id, 'Clan ID');
  const hasAvatar = Object.hasOwn(body ?? {}, 'avatarImageUrl');
  if (!hasAvatar && !Object.hasOwn(body ?? {}, 'name')) {
    throw httpError(422, 'VALIDATION_ERROR', 'Nothing to update');
  }
  const current =
    await database`SELECT name, avatar_image_url FROM clans WHERE id = ${id}`;
  if (current.length === 0) throw httpError(404, 'NOT_FOUND', 'Clan not found');
  const name = Object.hasOwn(body, 'name')
    ? normalizeName(body.name, 'Clan name')
    : current[0].name;
  let avatar = current[0].avatar_image_url ?? null;
  if (hasAvatar) {
    try {
      avatar = imageUrl(body.avatarImageUrl);
    } catch (error) {
      throw httpError(422, 'VALIDATION_ERROR', error.message);
    }
  }
  let result;
  try {
    result = await database`
      UPDATE clans
      SET name = ${name}, avatar_image_url = ${avatar}, updated_at = CURRENT_TIMESTAMP
      WHERE id = ${id}
      RETURNING id
    `;
  } catch (error) {
    throw uniqueConflict(
      error,
      'CLAN_NAME_TAKEN',
      'A clan with that name already exists',
    );
  }
  if (result.length === 0) throw httpError(404, 'NOT_FOUND', 'Clan not found');
  return findClan(database, id);
}

export async function deleteClan(database, id) {
  await assertClanExists(database, id);
  // Members cascade to parents, spouses and event links; events cascade to their rows.
  await database.transaction([
    database`DELETE FROM events WHERE clan_id = ${id}`,
    database`DELETE FROM member_clans WHERE clan_id = ${id}`,
    // This clan's own members leave every clan they were shared into as well.
    database`DELETE FROM members WHERE clan_id = ${id}`,
    database`DELETE FROM clan_locations WHERE clan_id = ${id}`,
    database`DELETE FROM account_clans WHERE clan_id = ${id}`,
    database`DELETE FROM clans WHERE id = ${id}`,
  ]);
}

// Accounts

export async function listAccounts(database) {
  const [accounts, links] = await Promise.all([
    database`SELECT id, name, created_at FROM accounts ORDER BY name, id`,
    database`SELECT account_id, clan_id FROM account_clans ORDER BY account_id, clan_id`,
  ]);
  return accounts.map((row) => ({
    id: String(row.id),
    name: row.name,
    clanIds: links
      .filter((link) => String(link.account_id) === String(row.id))
      .map((link) => String(link.clan_id)),
  }));
}

async function findAccount(database, id) {
  return (await listAccounts(database)).find((account) => account.id === id);
}

function requireRootSecret(env) {
  const config = getAdminConfig(env);
  if (!config) {
    throw httpError(
      503,
      'ADMIN_NOT_CONFIGURED',
      'Admin credentials are not configured',
    );
  }
  return config.sessionSecret;
}

export async function createAccount(database, body, env) {
  const secret = requireRootSecret(env);
  const name = normalizeName(body.name, 'Account name');
  const password = normalizePassword(body.password);
  const clanIds = await normalizeClanIds(database, body.clanIds ?? []);
  const id = randomUUID();
  try {
    await database.transaction([
      database`
        INSERT INTO accounts (id, name, password_lookup)
        VALUES (${id}, ${name}, ${accountPasswordLookup(password, secret)})
      `,
      ...clanIds.map(
        (clanId) => database`
          INSERT INTO account_clans (account_id, clan_id) VALUES (${id}, ${clanId})
        `,
      ),
    ]);
  } catch (error) {
    throw uniqueConflict(
      error,
      'ACCOUNT_PASSWORD_TAKEN',
      'Another account already uses that password',
    );
  }
  return findAccount(database, id);
}

export async function updateAccount(database, id, body, env) {
  assertUuid(id, 'Account ID');
  const current = await findAccount(database, id);
  if (!current) throw httpError(404, 'NOT_FOUND', 'Account not found');
  const has = (key) => Object.prototype.hasOwnProperty.call(body, key);
  const name = has('name')
    ? normalizeName(body.name, 'Account name')
    : current.name;
  const queries = [
    database`
      UPDATE accounts SET name = ${name}, updated_at = CURRENT_TIMESTAMP
      WHERE id = ${id}
    `,
  ];
  if (has('password') && body.password !== '' && body.password !== null) {
    const password = normalizePassword(body.password);
    // A new password signs the account out everywhere.
    queries.push(database`
      UPDATE accounts
      SET password_lookup = ${accountPasswordLookup(password, requireRootSecret(env))},
          session_version = session_version + 1
      WHERE id = ${id}
    `);
  }
  if (has('clanIds')) {
    const clanIds = await normalizeClanIds(database, body.clanIds);
    queries.push(
      database`DELETE FROM account_clans WHERE account_id = ${id}`,
      ...clanIds.map(
        (clanId) => database`
          INSERT INTO account_clans (account_id, clan_id) VALUES (${id}, ${clanId})
        `,
      ),
    );
  }
  try {
    await database.transaction(queries);
  } catch (error) {
    throw uniqueConflict(
      error,
      'ACCOUNT_PASSWORD_TAKEN',
      'Another account already uses that password',
    );
  }
  return findAccount(database, id);
}

export async function deleteAccount(database, id) {
  assertUuid(id, 'Account ID');
  const result =
    await database`DELETE FROM accounts WHERE id = ${id} RETURNING id`;
  if (result.length === 0)
    throw httpError(404, 'NOT_FOUND', 'Account not found');
}

// The root API key: one for the whole site, for agents acting as root on clans and members.

const API_KEY_PREFIX = 'clan_';

// Keys carry 256 random bits, so a plain SHA-256 is enough to store them.
function apiKeyHash(key) {
  return createHash('sha256').update(key).digest('hex');
}

/** `{ createdAt }` of the current key, or `{ createdAt: null }` when there is none. */
export async function getApiKeyStatus(database) {
  const [row] =
    await database`SELECT created_at FROM root_api_key WHERE id = 1`;
  return { createdAt: row ? String(row.created_at) : null };
}

/** Makes a new key, replacing any old one. Returns it once, in `key`. */
export async function createApiKey(database) {
  const key = API_KEY_PREFIX + randomBytes(32).toString('base64url');
  await database`
    INSERT INTO root_api_key (id, key_hash) VALUES (1, ${apiKeyHash(key)})
    ON CONFLICT (id) DO UPDATE
    SET key_hash = excluded.key_hash, created_at = CURRENT_TIMESTAMP
  `;
  return { ...(await getApiKeyStatus(database)), key };
}

export async function deleteApiKey(database) {
  await database`DELETE FROM root_api_key`;
}

/** Whether `key` is the current root API key. */
export async function verifyApiKey(database, key) {
  if (!database || typeof key !== 'string' || !key.startsWith(API_KEY_PREFIX))
    return false;
  const rows =
    await database`SELECT id FROM root_api_key WHERE key_hash = ${apiKeyHash(key)}`;
  return rows.length > 0;
}

/** Throws 401 unless the request carries the root API key as `Bearer clan_…`. */
export async function requestApiKey(request, database) {
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.authorization ?? '');
  if (!(await verifyApiKey(database, match?.[1]))) {
    throw httpError(401, 'UNAUTHENTICATED', 'A valid API key is required');
  }
}
