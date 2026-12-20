import type {
  AdminEventInput,
  AdminLocationInput,
  AdminMemberInput,
  AdminData,
  RootAccount,
  RootAccountInput,
  RootClan,
} from './admin-contract';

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

/** Scopes an admin path to one clan; without a clan the server uses the oldest clan. */
function inClan(path: string, clanId?: string | null) {
  return clanId ? `${path}?clan=${encodeURIComponent(clanId)}` : path;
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

export function fetchAdminData(clanId?: string | null) {
  return request<AdminData>(inClan('/api/admin/data', clanId));
}

export function createMember(input: AdminMemberInput, clanId?: string | null) {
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
  clanId?: string | null,
) {
  return request<AdminData['members'][number]>(
    inClan(`/api/admin/members/${id}`, clanId),
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    },
  );
}

export function reorderSiblings(memberIds: string[], clanId?: string | null) {
  return request<AdminData['members']>(
    inClan('/api/admin/siblings/reorder', clanId),
    {
      method: 'POST',
      body: JSON.stringify({ memberIds }),
    },
  );
}

export function deleteMember(id: string, clanId?: string | null) {
  return request<{ deleted: true }>(
    inClan(`/api/admin/members/${id}`, clanId),
    {
      method: 'DELETE',
    },
  );
}

export function createEvent(input: AdminEventInput, clanId?: string | null) {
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
  clanId?: string | null,
) {
  return request<AdminData['events'][number]>(
    inClan(`/api/admin/events/${id}`, clanId),
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    },
  );
}

export function deleteEvent(id: string, clanId?: string | null) {
  return request<{ deleted: true }>(inClan(`/api/admin/events/${id}`, clanId), {
    method: 'DELETE',
  });
}

export function createLocation(
  input: AdminLocationInput,
  clanId?: string | null,
) {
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
  clanId?: string | null,
) {
  return request<NonNullable<AdminData['locations']>[number]>(
    inClan(`/api/admin/locations/${id}`, clanId),
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    },
  );
}

export function deleteLocation(id: string, clanId?: string | null) {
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
