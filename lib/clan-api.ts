import { isClanData, type ClanData } from './clan-contract.ts';

interface ApiErrorBody {
  error?: { code?: string; message?: string };
}

export class ClanApiError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'ClanApiError';
    this.status = status;
    this.code = code;
  }
}

async function apiError(response: Response) {
  let payload: ApiErrorBody | null = null;
  try {
    payload = (await response.json()) as ApiErrorBody;
  } catch {
    // The HTTP status still identifies the failure when no JSON is returned.
  }
  return new ClanApiError(
    response.status,
    payload?.error?.message ?? `Clan API returned ${response.status}`,
    payload?.error?.code,
  );
}

export function getClanApiEndpoint(
  remoteDataEnabled: boolean,
  clanId?: string | null,
) {
  if (!remoteDataEnabled) return null;
  return clanId ? `/api/clan?clan=${encodeURIComponent(clanId)}` : '/api/clan';
}

export async function fetchClanData(
  endpoint: string,
  fetcher: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<ClanData> {
  const response = await fetcher(endpoint, {
    credentials: 'include',
    headers: { Accept: 'application/json' },
    signal,
  });
  if (!response.ok) {
    throw await apiError(response);
  }

  const data: unknown = await response.json();
  if (!isClanData(data)) throw new Error('Clan API returned invalid data');
  return data;
}

export async function loginGuest(
  password: string,
  fetcher: typeof fetch = fetch,
): Promise<{ authenticated: true }> {
  const response = await fetcher('/api/guest/login', {
    method: 'POST',
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ password }),
  });
  if (!response.ok) throw await apiError(response);

  const payload: unknown = await response.json();
  if (
    !payload ||
    typeof payload !== 'object' ||
    !('authenticated' in payload) ||
    payload.authenticated !== true
  ) {
    throw new Error('Guest login returned invalid data');
  }
  return { authenticated: true };
}

export async function logoutGuest(fetcher: typeof fetch = fetch) {
  const response = await fetcher('/api/guest/logout', {
    method: 'POST',
    credentials: 'include',
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw await apiError(response);
}

export const ROOT_TABS = ['clans', 'accounts', 'keys', 'agents'] as const;
export type RootTab = (typeof ROOT_TABS)[number];
/** What the root space shows: a tab, or one clan's editor. */
export type RootView = { tab: RootTab } | { tab: 'clan'; clanId: string };

export type AppRoute =
  | { kind: 'home' }
  | ({ kind: 'root' } & RootView)
  | { kind: 'clan'; clanId: string };

function decodeId(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null; // A broken escape such as `%E0%A4%A`.
  }
}

/**
 * Paths: `/` (clan list), `/clan/<id>` (archive), `/root`, `/root/<tab>`,
 * `/root/clan/<id>/edit` (root's clan editor); anything else is home.
 */
export function parseAppRoute(pathname: string): AppRoute {
  const parts = pathname.split('/').filter(Boolean);
  const [first, second, third, fourth] = parts;
  if (first === 'root' && parts.length <= 2) {
    const tab = ROOT_TABS.find((value) => value === second);
    if (!second || tab) return { kind: 'root', tab: tab ?? 'clans' };
  }
  if (
    first === 'root' &&
    second === 'clan' &&
    fourth === 'edit' &&
    parts.length === 4
  ) {
    const clanId = decodeId(third);
    if (clanId) return { kind: 'root', tab: 'clan', clanId };
  }
  if (first === 'clan' && second && parts.length === 2) {
    const clanId = decodeId(second);
    if (clanId) return { kind: 'clan', clanId };
  }
  return { kind: 'home' };
}

export function rootPath(view?: RootView) {
  if (!view) return '/root';
  return view.tab === 'clan'
    ? `/root/clan/${encodeURIComponent(view.clanId)}/edit`
    : `/root/${view.tab}`;
}
export const clanPath = (clanId: string) =>
  `/clan/${encodeURIComponent(clanId)}`;
