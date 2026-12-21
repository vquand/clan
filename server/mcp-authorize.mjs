import {
  AuthorizationError,
  CimdFetchError,
} from '@cloudflare/workers-oauth-provider';

import {
  credentialsMatch,
  getAdminConfig,
  getGuestConfig,
  guestPasswordMatches,
} from './admin-auth.mjs';
import { findAccountByPassword, legacyGuestAccount } from './access.mjs';
import { createD1Database, createD1LoginLimiter } from './d1.mjs';
import {
  ROOT_GRANT_USER,
  rootGrantMarker,
  SCOPE_READ,
  SCOPE_WRITE,
} from './mcp-access.mjs';

// The sign-in and consent page at /authorize.

const TEXT = {
  vi: {
    title: 'Cho phép ứng dụng AI truy cập gia phả?',
    allowApp: 'Cho phép <strong>{name}</strong> truy cập gia phả?',
    unverified: 'Ứng dụng này tự đăng ký; tên của nó chưa được xác minh.',
    published: 'Do <strong>{domain}</strong> phát hành.',
    sendsTo: 'Quyền truy cập sẽ được gửi tới <strong>{host}</strong>.',
    loopback:
      'Quyền truy cập sẽ được gửi tới một ứng dụng trên máy tính này. Chỉ tiếp tục nếu bạn vừa bắt đầu đăng nhập từ ứng dụng đó.',
    scopes: 'Quyền',
    read: 'Xem các dòng họ, thành viên và sự kiện bạn được mở',
    write: 'Thêm, sửa và xoá dòng họ, thành viên và sự kiện (chỉ root)',
    signIn: 'Đăng nhập',
    username: 'Tên đăng nhập root',
    usernameHint: 'Để trống nếu bạn dùng mật khẩu tài khoản.',
    password: 'Mật khẩu',
    allow: 'Cho phép',
    deny: 'Từ chối',
    wrong: 'Sai tên đăng nhập hoặc mật khẩu.',
    limited: 'Quá nhiều lần thử. Hãy thử lại sau {minutes} phút.',
    notConfigured: 'Đăng nhập chưa được cấu hình trên máy chủ này.',
    expired:
      'Trang này đã hết hạn hoặc đã được dùng. Hãy bắt đầu kết nối lại từ ứng dụng AI.',
    invalid: 'Yêu cầu kết nối không hợp lệ.',
  },
  en: {
    title: 'Allow an AI app to open the clan archive?',
    allowApp: 'Allow <strong>{name}</strong> to open the clan archive?',
    unverified: 'This app registered itself; its name is not verified.',
    published: 'Published by <strong>{domain}</strong>.',
    sendsTo: 'Access will be sent to <strong>{host}</strong>.',
    loopback:
      'This sends access to an app on this computer. Continue only if you just started signing in from it.',
    scopes: 'Permissions',
    read: 'Read the clans, members and events you can open',
    write: 'Add, edit and delete clans, members and events (root only)',
    signIn: 'Sign in',
    username: 'Root username',
    usernameHint: 'Leave empty if you use an account password.',
    password: 'Password',
    allow: 'Allow',
    deny: 'Deny',
    wrong: 'Wrong username or password.',
    limited: 'Too many tries. Try again in {minutes} minutes.',
    notConfigured: 'Sign-in is not configured on this server.',
    expired:
      'This page has expired or was already used. Start connecting again from the AI app.',
    invalid: 'The connection request is not valid.',
  },
  fr: {
    title: 'Autoriser une application d’IA à ouvrir les archives du clan ?',
    allowApp:
      'Autoriser <strong>{name}</strong> à ouvrir les archives du clan ?',
    unverified:
      'Cette application s’est enregistrée elle-même ; son nom n’est pas vérifié.',
    published: 'Publiée par <strong>{domain}</strong>.',
    sendsTo: 'L’accès sera envoyé à <strong>{host}</strong>.',
    loopback:
      'L’accès sera envoyé à une application sur cet ordinateur. Continuez seulement si vous venez de lancer la connexion depuis celle-ci.',
    scopes: 'Autorisations',
    read: 'Lire les clans, membres et événements que vous pouvez ouvrir',
    write:
      'Ajouter, modifier et supprimer des clans, membres et événements (root uniquement)',
    signIn: 'Connexion',
    username: 'Identifiant root',
    usernameHint: 'Laissez vide si vous utilisez le mot de passe d’un compte.',
    password: 'Mot de passe',
    allow: 'Autoriser',
    deny: 'Refuser',
    wrong: 'Identifiant ou mot de passe incorrect.',
    limited: 'Trop d’essais. Réessayez dans {minutes} minutes.',
    notConfigured: 'La connexion n’est pas configurée sur ce serveur.',
    expired:
      'Cette page a expiré ou a déjà servi. Relancez la connexion depuis l’application d’IA.',
    invalid: 'La demande de connexion n’est pas valide.',
  },
};

function pickLocale(request) {
  const header = request.headers.get('accept-language') ?? '';
  const first = header.split(',')[0]?.trim().slice(0, 2).toLowerCase();
  return first === 'en' || first === 'fr' ? first : 'vi';
}

export function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (char) => `&#${char.charCodeAt(0)};`,
  );
}

function fill(template, values) {
  return template.replace(/\{(\w+)\}/g, (_, key) => escapeHtml(values[key]));
}

function page(locale, title, body) {
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; margin: 0 auto; max-width: 30rem; padding: 1.5rem; color: #1f1a17; background: #faf7f2; }
  h1 { font-size: 1.35rem; line-height: 1.3; }
  fieldset { border: 1px solid #d8cfc4; border-radius: .5rem; margin: 1rem 0; padding: .75rem 1rem; }
  label { display: block; margin: .5rem 0 .25rem; }
  input[type=text], input[type=password] { box-sizing: border-box; font: inherit; min-height: 44px; padding: .5rem; width: 100%; }
  .check { display: flex; gap: .5rem; align-items: flex-start; }
  .check input { margin-top: .35rem; }
  small { color: #6b5f55; }
  .warn { background: #fff3cd; border-radius: .5rem; padding: .5rem .75rem; }
  .error { color: #a1261b; font-weight: 600; }
  .actions { display: flex; gap: .75rem; margin-top: 1rem; }
  button { font: inherit; min-height: 44px; padding: 0 1.25rem; border-radius: .5rem; border: 1px solid #8a5a2b; cursor: pointer; }
  button[value=approve] { background: #8a5a2b; color: #fff; }
  button[value=deny] { background: transparent; }
</style>
</head>
<body>
${body}
</body>
</html>`;
}

function consentPage(locale, details, handle, error) {
  const t = TEXT[locale];
  const scopes = new Set(details.scope);
  // Read is always granted; edit is offered to every client and kept only for root.
  const writeChecked = scopes.size === 0 || scopes.has(SCOPE_WRITE);
  return page(
    locale,
    t.title,
    `<h1>${fill(t.allowApp, { name: details.clientName })}</h1>
<p>${details.clientDomain ? fill(t.published, { domain: details.clientDomain }) : t.unverified}
${fill(t.sendsTo, { host: details.redirectHost })}</p>
${details.redirectIsLoopback ? `<p class="warn">${t.loopback}</p>` : ''}
${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
<form method="post">
  <input type="hidden" name="handle" value="${escapeHtml(handle)}">
  <fieldset>
    <legend>${t.scopes}</legend>
    <div class="check"><input type="checkbox" id="scope-read" checked disabled><label for="scope-read">${t.read}</label></div>
    <div class="check"><input type="checkbox" id="scope-write" name="scope" value="${SCOPE_WRITE}"${writeChecked ? ' checked' : ''}><label for="scope-write">${t.write}</label></div>
  </fieldset>
  <fieldset>
    <legend>${t.signIn}</legend>
    <label for="username">${t.username}</label>
    <input type="text" id="username" name="username" autocomplete="username" autocapitalize="none" spellcheck="false">
    <small>${t.usernameHint}</small>
    <label for="password">${t.password}</label>
    <input type="password" id="password" name="password" autocomplete="current-password" required>
  </fieldset>
  <div class="actions">
    <button type="submit" name="decision" value="approve">${t.allow}</button>
    <button type="submit" name="decision" value="deny" formnovalidate>${t.deny}</button>
  </div>
</form>`,
  );
}

function messagePage(locale, message, status) {
  return new Response(
    page(
      locale,
      TEXT[locale].title,
      `<p class="error">${escapeHtml(message)}</p>`,
    ),
    {
      status,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-frame-options': 'DENY',
        'content-security-policy': "frame-ancestors 'none'",
      },
    },
  );
}

async function showConsent(oauth, request, locale, error, status = 200) {
  const authRequest = await oauth.parseAuthRequest(request);
  const details = await oauth.describeConsent(authRequest);
  const consent = await oauth.beginConsent(authRequest);
  consent.headers.set('content-type', 'text/html; charset=utf-8');
  consent.headers.set('cache-control', 'no-store');
  return new Response(consentPage(locale, details, consent.handle, error), {
    status,
    headers: consent.headers,
  });
}

/** The person who signed in on the page, or null when the credentials are wrong. */
async function signIn(database, env, username, password) {
  if (username) {
    return credentialsMatch(username, password, getAdminConfig(env))
      ? {
          userId: ROOT_GRANT_USER,
          label: 'root',
          props: { role: 'root', marker: rootGrantMarker(env) },
        }
      : null;
  }
  // The old shared password signs in as the Khách account, as on the web.
  if (guestPasswordMatches(password, getGuestConfig(env))) {
    await legacyGuestAccount(database, env);
  }
  const account = await findAccountByPassword(database, password, env);
  if (!account) return null;
  const [row] =
    await database`SELECT name FROM accounts WHERE id = ${account.id}`;
  return {
    userId: account.id,
    label: row?.name ?? account.id,
    props: {
      role: 'account',
      accountId: account.id,
      sessionVersion: account.sessionVersion,
    },
  };
}

/**
 * GET shows the consent page with a sign-in form; POST signs the person in and
 * completes the authorization. Accounts get read access only, as on the web.
 */
export async function handleAuthorize(request, env) {
  const locale = pickLocale(request);
  const t = TEXT[locale];
  const oauth = env.OAUTH_PROVIDER;
  try {
    if (request.method === 'GET')
      return await showConsent(oauth, request, locale);
    if (request.method !== 'POST')
      return new Response(null, {
        status: 405,
        headers: { allow: 'GET, POST' },
      });

    if (!getAdminConfig(env) || !env.DB) {
      return messagePage(locale, t.notConfigured, 503);
    }
    const form = await request.formData();
    const handle = String(form.get('handle') ?? '');
    if (form.get('decision') !== 'approve') {
      const denied = await oauth.denyConsent(request, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }

    const database = createD1Database(env.DB);
    const limiter = createD1LoginLimiter(env.DB);
    const client = {
      socket: {
        remoteAddress: request.headers.get('cf-connecting-ip') ?? 'local',
      },
    };
    const retryAfter = await limiter.retryAfter(client, 'mcp');
    if (retryAfter > 0) {
      return await showConsent(
        oauth,
        request,
        locale,
        fill(t.limited, { minutes: Math.ceil(retryAfter / 60) }),
        429,
      );
    }
    const username = String(form.get('username') ?? '').trim();
    const password = String(form.get('password') ?? '');
    const person = password
      ? await signIn(database, env, username, password)
      : null;
    if (!person) {
      await limiter.recordFailure(client, 'mcp');
      return await showConsent(oauth, request, locale, t.wrong, 401);
    }
    await limiter.clear(client, 'mcp');

    const wantsWrite = form.getAll('scope').map(String).includes(SCOPE_WRITE);
    const scope =
      person.props.role === 'root' && wantsWrite
        ? [SCOPE_READ, SCOPE_WRITE]
        : [SCOPE_READ];
    const approved = await oauth.approveConsent(request, handle, { scope });
    const details = await oauth.describeConsent(approved.request);
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request,
      userId: person.userId,
      metadata: {
        clientName: details.clientName,
        clientDomain: details.clientDomain ?? null,
        redirectHost: details.redirectHost,
      },
      scope: approved.request.scope,
      props: person.props,
    });
    approved.headers.set('location', redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo) {
      return Response.redirect(error.redirectTo, 302);
    }
    if (error instanceof AuthorizationError) {
      return messagePage(
        locale,
        request.method === 'POST' ? t.expired : t.invalid,
        400,
      );
    }
    if (error instanceof CimdFetchError) {
      return messagePage(locale, t.invalid, 400);
    }
    throw error;
  }
}
