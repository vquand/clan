import { OAuthProvider } from '@cloudflare/workers-oauth-provider';
import { createMcpHandler } from 'agents/mcp/server';

import { createApiHandler } from './api.mjs';
import { createD1Database, createD1LoginLimiter } from './d1.mjs';
import {
  MCP_SCOPES,
  resolveApiKeyToken,
  resolveMcpPrincipal,
  SCOPE_READ,
} from './mcp-access.mjs';
import { handleAuthorize } from './mcp-authorize.mjs';
import { createClanMcpServer } from './mcp-server.mjs';

const MCP_PATHS = /^\/(mcp|authorize|oauth\/|\.well-known\/oauth-)/;

function jsonError(status, code, message, headers = {}) {
  return Response.json(
    { error: { code, message } },
    { status, headers: { 'cache-control': 'no-store', ...headers } },
  );
}

/** `/mcp` after the OAuth provider (or the API key) has let the request in. */
const mcpApiHandler = {
  async fetch(request, env, ctx) {
    if (!env.DB) {
      return jsonError(503, 'SERVICE_UNAVAILABLE', 'D1 is not configured');
    }
    const database = createD1Database(env.DB);
    const principal = await resolveMcpPrincipal(database, env, ctx.props);
    if (!principal) {
      return jsonError(
        401,
        'UNAUTHENTICATED',
        'This connection is no longer allowed; connect again',
        { 'www-authenticate': 'Bearer error="invalid_token"' },
      );
    }
    // The API key acts as root, as it does on /api/agent; OAuth grants carry their scopes.
    const scopes =
      principal.via === 'api-key' ? MCP_SCOPES : (ctx.auth?.scope ?? []);
    if (!scopes.includes(SCOPE_READ)) {
      return jsonError(
        403,
        'INSUFFICIENT_SCOPE',
        'The clan:read scope is required',
      );
    }
    return createMcpHandler(
      () => createClanMcpServer({ database, principal, scopes }),
      { route: '/mcp', allowedHostnames: [new URL(env.MCP_RESOURCE).hostname] },
    )(request, env, ctx);
  },
};

/** One provider per MCP_RESOURCE value: every token is bound to that URL. */
const providers = new Map();
function oauthProvider(resource) {
  let provider = providers.get(resource);
  if (!provider) {
    provider = new OAuthProvider({
      apiRoute: '/mcp',
      apiHandler: mcpApiHandler,
      defaultHandler: {
        fetch(request, env) {
          return new URL(request.url).pathname === '/authorize'
            ? handleAuthorize(request, env)
            : app.fetch(request, env);
        },
      },
      authorizeEndpoint: '/authorize',
      tokenEndpoint: '/oauth/token',
      clientRegistrationEndpoint: '/oauth/register',
      scopesSupported: MCP_SCOPES,
      requiredScopes: [SCOPE_READ],
      resourceMetadata: { resource, resource_name: 'Clan Archive' },
      clientIdMetadataDocumentEnabled: true,
      resolveExternalToken: resolveApiKeyToken,
    });
    providers.set(resource, provider);
  }
  return provider;
}

/** MCP is on once MCP_RESOURCE (the URL clients connect to) and the OAUTH_KV binding are set. */
function mcpEnabled(env) {
  return Boolean(env.MCP_RESOURCE && env.OAUTH_KV);
}

const worker = {
  async fetch(request, env, ctx) {
    if (mcpEnabled(env)) {
      return oauthProvider(env.MCP_RESOURCE).fetch(request, env, ctx);
    }
    if (MCP_PATHS.test(new URL(request.url).pathname)) {
      return jsonError(
        404,
        'MCP_NOT_CONFIGURED',
        'MCP is not set up on this site',
      );
    }
    return app.fetch(request, env);
  },
};

/** The archive: static frontend and the JSON API. */
const app = {
  async fetch(request, env) {
    const url = new URL(request.url);
    // Client-routed views share the one static page; other /root paths get the 404 page.
    // Keep the tab names in step with ROOT_TABS in lib/clan-api.ts.
    if (
      /^\/(root(\/(clans|accounts|keys|agents)|\/clan\/[^/]+\/edit)?|clan\/[^/]+)\/?$/.test(
        url.pathname,
      )
    ) {
      return env.ASSETS.fetch(new Request(new URL('/', url), request));
    }
    if (!url.pathname.startsWith('/api/') && url.pathname !== '/health') {
      return env.ASSETS.fetch(request);
    }
    if (!env.DB) {
      return Response.json(
        {
          error: {
            code: 'SERVICE_UNAVAILABLE',
            message: 'D1 is not configured',
          },
        },
        { status: 503, headers: { 'cache-control': 'no-store' } },
      );
    }
    if (
      !['GET', 'HEAD', 'OPTIONS'].includes(request.method) &&
      request.headers.has('origin') &&
      request.headers.get('origin') !== url.origin
    ) {
      return Response.json(
        {
          error: {
            code: 'INVALID_ORIGIN',
            message: 'Same-origin requests required',
          },
        },
        { status: 403, headers: { 'cache-control': 'no-store' } },
      );
    }

    // Reuse the tested Node-style handler while streaming Fetch bodies through its size limit.
    const incoming = {
      url: request.url,
      method: request.method,
      headers: {
        ...Object.fromEntries(request.headers),
        'x-forwarded-proto': url.protocol.slice(0, -1),
      },
      socket: {
        remoteAddress: request.headers.get('cf-connecting-ip') ?? 'local',
      },
      async *[Symbol.asyncIterator]() {
        if (request.body) yield* request.body;
      },
    };
    let response;
    let status;
    let headers;
    await createApiHandler({
      database: createD1Database(env.DB),
      env,
      loginLimiter: createD1LoginLimiter(env.DB),
    })(incoming, {
      writeHead(code, value) {
        status = code;
        headers = value;
      },
      end(body) {
        // Set-Cookie may be a list; each value needs its own header line.
        const out = new Headers();
        for (const [name, value] of Object.entries(headers ?? {}))
          for (const item of [value].flat()) out.append(name, String(item));
        response = new Response(body ?? null, { status, headers: out });
      },
    });
    return response;
  },
};

export default worker;
