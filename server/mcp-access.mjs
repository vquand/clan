import { createHmac } from 'node:crypto';

import { getAdminConfig } from './admin-auth.mjs';
import {
  accountClans,
  listAccounts,
  listClans,
  readableClans,
  verifyApiKey,
} from './access.mjs';
import { createD1Database } from './d1.mjs';

export const SCOPE_READ = 'clan:read';
export const SCOPE_WRITE = 'clan:write';
export const MCP_SCOPES = [SCOPE_READ, SCOPE_WRITE];
export const ROOT_GRANT_USER = 'root';

/**
 * Root grants carry this marker. It is keyed by the root session secret and
 * username, so rotating either one cuts off every root MCP grant, as it does
 * root's browser sessions.
 */
export function rootGrantMarker(env) {
  const config = getAdminConfig(env);
  if (!config) return null;
  return createHmac('sha256', config.sessionSecret)
    .update(`clan-mcp-root:${config.username}`)
    .digest('base64url');
}

/**
 * Who an MCP request acts for, checked against the database on every request
 * so that a new account password, a deleted account, a removed clan, a new
 * root secret or a revoked API key takes effect at once.
 * Returns null when the grant no longer stands.
 */
export async function resolveMcpPrincipal(database, env, props) {
  if (props?.role === 'root') {
    const allowed =
      props.via === 'api-key'
        ? true
        : Boolean(props.marker) && props.marker === rootGrantMarker(env);
    if (!allowed) return null;
    return {
      role: 'root',
      name: null,
      via: props.via === 'api-key' ? 'api-key' : 'oauth',
      clans: await listClans(database),
    };
  }
  if (props?.role === 'account' && typeof props.accountId === 'string') {
    const [account] = await database`
      SELECT id, name, session_version FROM accounts WHERE id = ${props.accountId}
    `;
    if (!account || Number(account.session_version) !== props.sessionVersion)
      return null;
    return {
      role: 'account',
      accountId: String(account.id),
      name: account.name,
      via: 'oauth',
      clans: await readableClans(
        database,
        await accountClans(database, String(account.id)),
      ),
    };
  }
  return null;
}

/** `resolveExternalToken` for the OAuth provider: the root API key also opens `/mcp`. */
export async function resolveApiKeyToken({ token, env }) {
  if (!env.DB || !(await verifyApiKey(createD1Database(env.DB), token)))
    return null;
  return {
    props: { role: 'root', via: 'api-key' },
    audience: env.MCP_RESOURCE,
  };
}

// Connected agents, for root's "AI agents" tab.

/**
 * Every OAuth grant held by root and by each account, newest first. Grants of
 * a deleted account are not listed; they stop working with the account.
 */
export async function listConnectedAgents(database, oauth, endpoint) {
  if (!oauth || !endpoint)
    return { enabled: false, endpoint: null, agents: [] };
  const accounts = await listAccounts(database);
  const users = [
    { id: ROOT_GRANT_USER, name: null, role: 'root' },
    ...accounts.map((account) => ({
      id: account.id,
      name: account.name,
      role: 'account',
    })),
  ];
  const agents = [];
  for (const user of users) {
    let cursor;
    do {
      const page = await oauth.listUserGrants(user.id, { cursor });
      for (const grant of page.items) {
        agents.push({
          id: grant.id,
          userId: user.id,
          userRole: user.role,
          userName: user.name,
          clientId: grant.clientId,
          clientName:
            grant.metadata?.clientName ??
            (await oauth.lookupClient(grant.clientId))?.clientName ??
            grant.clientId,
          clientDomain: grant.metadata?.clientDomain ?? null,
          redirectHost: grant.metadata?.redirectHost ?? null,
          scope: grant.scope,
          createdAt: new Date(grant.createdAt * 1000).toISOString(),
          expiresAt: grant.expiresAt
            ? new Date(grant.expiresAt * 1000).toISOString()
            : null,
        });
      }
      cursor = page.cursor;
    } while (cursor);
  }
  agents.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  return { enabled: true, endpoint, agents };
}
