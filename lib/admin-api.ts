import type {
  AdminEventInput,
  AdminLocationInput,
  AdminMemberInput,
  AdminData,
  RootAccount,
  RootAccountInput,
  RootAgentList,
  RootApiKeyStatus,
  RootClan,
} from './admin-contract';
import { type Locale, translate } from './i18n';

interface ApiErrorBody {
  error?: { code?: string; message?: string };
}

export class AdminApiError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'AdminApiError';
    this.status = status;
    this.code = code;
  }
}

/** A message for the root screens in the chosen language. */
export function adminErrorMessage(error: unknown, locale: Locale) {
  if (error instanceof AdminApiError) {
    if (error.code === 'CLAN_NAME_TAKEN')
      return translate(locale, 'rootClanNameTaken');
    if (error.code === 'ACCOUNT_PASSWORD_TAKEN')
      return translate(locale, 'rootPasswordTaken');
    // Other request errors (a field check, a family-tree loop) keep the server's words.
    if (error.status < 500 && error.code) return error.message;
  }
  return translate(locale, 'requestFailed');
}

/** Scopes an admin path to one clan; the clan is required, because without it the server edits the oldest clan. */
function inClan(path: string, clanId: string) {
  return `${path}?clan=${encodeURIComponent(clanId)}`;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set('Accept', 'application/json');
  if (init?.body) headers.set('Content-Type', 'application/json');
  const response = await fetch(path, {
    credentials: 'include',
    ...init,
    headers,
  });
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    // The status below is enough when an upstream service returns no JSON.
  }
  if (!response.ok) {
    const error = payload as ApiErrorBody | null;
    throw new AdminApiError(
      response.status,
      error?.error?.message ?? 'The admin request failed',
      error?.error?.code,
    );
  }
  return payload as T;
}

export function getAdminSession() {
  return request<{ authenticated: boolean }>('/api/admin/session');
}

export function loginAdmin(username: string, password: string) {
  return request<{ authenticated: true }>('/api/admin/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  });
}

export function logoutAdmin() {
  return request<{ authenticated: false }>('/api/admin/logout', {
    method: 'POST',
  });
}

export function fetchAdminData(clanId: string) {
  return request<AdminData>(inClan('/api/admin/data', clanId));
}

export function createMember(input: AdminMemberInput, clanId: string) {
  return request<AdminData['members'][number]>(
    inClan('/api/admin/members', clanId),
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
}

export function updateMember(
  id: string,
  input: Partial<AdminMemberInput>,
  clanId: string,
) {
  return request<AdminData['members'][number]>(
    inClan(`/api/admin/members/${id}`, clanId),
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    },
  );
}

export function reorderSiblings(memberIds: string[], clanId: string) {
  return request<AdminData['members']>(
    inClan('/api/admin/siblings/reorder', clanId),
    {
      method: 'POST',
      body: JSON.stringify({ memberIds }),
    },
  );
}

export function deleteMember(id: string, clanId: string) {
  return request<{ deleted: true }>(
    inClan(`/api/admin/members/${id}`, clanId),
    {
      method: 'DELETE',
    },
  );
}

export function createEvent(input: AdminEventInput, clanId: string) {
  return request<AdminData['events'][number]>(
    inClan('/api/admin/events', clanId),
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
}

export function updateEvent(
  id: string,
  input: Partial<AdminEventInput>,
  clanId: string,
) {
  return request<AdminData['events'][number]>(
    inClan(`/api/admin/events/${id}`, clanId),
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    },
  );
}

export function deleteEvent(id: string, clanId: string) {
  return request<{ deleted: true }>(inClan(`/api/admin/events/${id}`, clanId), {
    method: 'DELETE',
  });
}

export function createLocation(input: AdminLocationInput, clanId: string) {
  return request<NonNullable<AdminData['locations']>[number]>(
    inClan('/api/admin/locations', clanId),
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
}

export function updateLocation(
  id: string,
  input: AdminLocationInput,
  clanId: string,
) {
  return request<NonNullable<AdminData['locations']>[number]>(
    inClan(`/api/admin/locations/${id}`, clanId),
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    },
  );
}

export function deleteLocation(id: string, clanId: string) {
  return request<{ deleted: true }>(
    inClan(`/api/admin/locations/${id}`, clanId),
    {
      method: 'DELETE',
    },
  );
}

export function listRootClans() {
  return request<RootClan[]>('/api/admin/clans');
}

export function createRootClan(name: string) {
  return request<RootClan>('/api/admin/clans', {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
}

/** `avatarImageUrl: null` removes the clan's picture. */
export function updateRootClan(
  id: string,
  input: { name?: string; avatarImageUrl?: string | null },
) {
  return request<RootClan>(`/api/admin/clans/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function deleteRootClan(id: string) {
  return request<{ deleted: true }>(`/api/admin/clans/${id}`, {
    method: 'DELETE',
  });
}

export function listRootAccounts() {
  return request<RootAccount[]>('/api/admin/accounts');
}

export function createRootAccount(input: Required<RootAccountInput>) {
  return request<RootAccount>('/api/admin/accounts', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updateRootAccount(id: string, input: RootAccountInput) {
  return request<RootAccount>(`/api/admin/accounts/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function deleteRootAccount(id: string) {
  return request<{ deleted: true }>(`/api/admin/accounts/${id}`, {
    method: 'DELETE',
  });
}

export function getRootApiKey() {
  return request<RootApiKeyStatus>('/api/admin/api-key');
}

/** Makes a new root API key; the old one stops working. */
export function createRootApiKey() {
  return request<RootApiKeyStatus>('/api/admin/api-key', { method: 'POST' });
}

export function deleteRootApiKey() {
  return request<{ deleted: true }>('/api/admin/api-key', {
    method: 'DELETE',
  });
}

export function listRootAgents() {
  return request<RootAgentList>('/api/admin/agents');
}

/** Disconnects one AI agent; KV may take up to a minute to drop its tokens everywhere. */
export function disconnectRootAgent(id: string, userId: string) {
  return request<{ deleted: true }>(
    `/api/admin/agents/${encodeURIComponent(id)}?user=${encodeURIComponent(userId)}`,
    { method: 'DELETE' },
  );
}
