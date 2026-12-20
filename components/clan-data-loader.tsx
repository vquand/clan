'use client';

import { AlertTriangle, LoaderCircle, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { ClanArchive } from '@/components/clan-archive';
import { ClanList } from '@/components/clan-list';
import { GuestAccessGate } from '@/components/guest-access-gate';
import { Button } from '@/components/ui/button';
import { RootSpace } from '@/components/admin/root-space';
import { getAdminSession, loginAdmin, logoutAdmin } from '@/lib/admin-api';
import {
  ClanApiError,
  type AppRoute,
  type RootView,
  fetchClanData,
  getClanApiEndpoint,
  loginGuest,
  logoutGuest,
  clanPath,
  parseAppRoute,
  rootPath,
} from '@/lib/clan-api';
import {
  clanDisplayNameFor,
  type ClanData,
  type ClanSummary,
  type ClanViewer,
} from '@/lib/clan-contract';
import { DEFAULT_LOCALE, type Locale, translate } from '@/lib/i18n';
import {
  clearCachedClanData,
  readCachedClanData,
  writeCachedClanData,
} from '@/lib/offline-clan-cache';

type LoadState =
  | { status: 'loading'; clanName?: string }
  | { status: 'locked'; notice?: 'noClanAccess' }
  | { status: 'root'; view: RootView }
  | { status: 'list'; clans: ClanSummary[]; viewer?: ClanViewer }
  | { status: 'ready'; data: ClanData; isSample: boolean }
  | { status: 'error' };

function DataLoadState({
  status,
  clanName,
  fallbackName,
  onRetry,
}: {
  status: 'loading' | 'error';
  clanName?: string;
  /** The build-time family name, shown for the untouched default clan. */
  fallbackName?: string;
  onRetry: () => void;
}) {
  const isLoading = status === 'loading';
  // Null while prerendering, so hydration matches; the real view after that.
  const [view, setView] = useState<{
    routeKind: AppRoute['kind'];
    cachedClanName?: string;
  } | null>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const route = parseAppRoute(window.location.pathname);
      // A one-clan viewer's `/` opens that clan; the offline copy names it early.
      const cached = readCachedClanData();
      const cachedClan =
        cached?.clan &&
        (route.kind === 'clan'
          ? cached.clan.id === route.clanId
          : (cached.clans?.length ?? 0) <= 1)
          ? cached.clan
          : null;
      setView({
        routeKind: route.kind,
        cachedClanName: cachedClan
          ? clanDisplayNameFor(cachedClan, fallbackName)
          : undefined,
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [fallbackName]);
  const routeKind = view?.routeKind ?? null;
  const name = clanName ?? view?.cachedClanName;
  return (
    <main className="archive-shell data-load-shell">
      <section
        className="data-load-state"
        role={isLoading ? 'status' : 'alert'}
        aria-live="polite"
      >
        {isLoading ? (
          <LoaderCircle className="data-load-state__spinner" aria-hidden />
        ) : (
          <AlertTriangle aria-hidden />
        )}
        <h1>
          {isLoading
            ? name
              ? translate(DEFAULT_LOCALE, 'clanTitle', { name })
              : routeKind === 'root'
                ? translate(DEFAULT_LOCALE, 'rootSpaceTitle')
                : 'Gia phả dòng họ'
            : routeKind === 'home'
              ? 'Chưa tải được danh sách'
              : 'Chưa tải được gia phả'}
        </h1>
        <p>
          {isLoading
            ? name || routeKind === 'clan'
              ? 'Đang mở gia phả'
              : routeKind === 'home'
                ? 'Đang mở danh sách'
                : 'Đang mở'
            : 'Chưa kết nối được. Vui lòng thử lại.'}
        </p>
        {!isLoading && (
          <Button type="button" onClick={onRetry}>
            <RefreshCw aria-hidden />
            Thử lại
          </Button>
        )}
      </section>
    </main>
  );
}

/** Drops the offline copy first, so signing out offline still clears this device. */
async function signOut(logout: () => Promise<unknown>) {
  clearCachedClanData();
  try {
    await logout();
  } catch (error) {
    // Offline: the server session ends when it expires; the local records are already gone.
    console.warn('Sign-out request failed', error);
  }
}

export function ClanDataLoader({
  clanDisplayName,
  sampleData,
  remoteDataEnabled,
}: {
  clanDisplayName?: string;
  sampleData: ClanData | null;
  remoteDataEnabled: boolean;
}) {
  const endpoint = getClanApiEndpoint(remoteDataEnabled);

  // Keeps the archive on screen while it refetches, so language and tab survive a clan switch.
  function reload() {
    setAttempt((value) => value + 1);
  }
  const [attempt, setAttempt] = useState(0);
  // One language for every view, so moving between root, the list and an archive keeps it.
  const [locale, setLocale] = useState<Locale>(DEFAULT_LOCALE);
  const [state, setState] = useState<LoadState>(() =>
    endpoint
      ? { status: 'loading' }
      : sampleData
        ? { status: 'ready', data: sampleData, isSample: true }
        : { status: 'error' },
  );

  // The URL is the view: `/` lists the viewer's clans, `/clan/<id>` is one archive,
  // `/root[/<tab>]` the root space and `/root/clan/<id>/edit` root's clan editor.
  function navigate(path: string, clanName?: string) {
    if (window.location.pathname !== path)
      window.history.pushState(null, '', path);
    setState({ status: 'loading', clanName });
    setAttempt((value) => value + 1);
  }
  function openRootSpace() {
    navigate(rootPath());
  }
  // Path of the view on screen, so hash-only history moves (archive tabs) keep it.
  const viewPath = useRef('');
  const rootReturnPath = useRef<string | null>(null);
  useEffect(() => {
    const onPopState = () => {
      if (window.location.pathname === viewPath.current) return;
      setState({ status: 'loading' });
      setAttempt((value) => value + 1);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (!endpoint) return;

    const controller = new AbortController();
    viewPath.current = window.location.pathname;
    const route = parseAppRoute(viewPath.current);
    const clanId = route.kind === 'clan' ? route.clanId : null;
    const rootSession =
      route.kind === 'root'
        ? getAdminSession().catch(() => ({ authenticated: false }))
        : Promise.resolve({ authenticated: false });
    rootSession
      .then((session) => {
        if (controller.signal.aborted) return null;
        if (route.kind === 'root' && session.authenticated) {
          const { kind: _kind, ...view } = route;
          setState({ status: 'root', view });
          return null;
        }
        if (route.kind === 'root') {
          // Signed out: sign in on `/`, then return to the requested root view.
          rootReturnPath.current = rootPath(route);
          window.history.replaceState(null, '', '/');
          viewPath.current = '/';
        }
        // shortcut: the list reuses /api/clan, which also sends the first clan's records; add a list-only endpoint if that gets slow.
        return fetchClanData(
          getClanApiEndpoint(remoteDataEnabled, clanId) ?? endpoint,
          fetch,
          controller.signal,
        );
      })
      .then((data) => {
        if (!data) return;
        // Several clans, or none yet for root: list them. One (the API sent its records already): open it.
        if (!clanId && data.clans && data.clans.length !== 1) {
          // Keep the last opened clan's records offline while the viewer may still open it.
          const cached = readCachedClanData();
          const keep = data.clans.some((clan) => clan.id === cached?.clan?.id);
          writeCachedClanData(
            cached && keep
              ? { ...cached, clans: data.clans, viewer: data.viewer }
              : data,
          );
          setState({
            status: 'list',
            clans: data.clans ?? [],
            viewer: data.viewer,
          });
          return;
        }
        if (data.clan?.id && !clanId) {
          const path = clanPath(data.clan.id);
          window.history.replaceState(null, '', path + window.location.hash);
          viewPath.current = path;
        }
        writeCachedClanData(data);
        setState({ status: 'ready', data, isSample: false });
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError')
          return;
        // Signed out or access removed: the offline copy goes too.
        if (error instanceof ClanApiError && error.status === 401) {
          clearCachedClanData();
          setState({ status: 'locked' });
          return;
        }
        if (error instanceof ClanApiError && error.status === 403) {
          clearCachedClanData();
          // A clan this viewer can no longer open: back to the list of allowed clans.
          if (clanId) {
            window.history.replaceState(null, '', '/');
            setAttempt((value) => value + 1);
            return;
          }
          setState({ status: 'locked', notice: 'noClanAccess' });
          return;
        }

        // Only transport failures permit the offline copy; HTTP and data errors
        // must not silently show private records after a server-side failure.
        const cachedData =
          error instanceof TypeError ? readCachedClanData() : null;
        if (
          cachedData &&
          !clanId &&
          cachedData.clans &&
          cachedData.clans.length !== 1
        ) {
          setState({
            status: 'list',
            clans: cachedData.clans,
            viewer: cachedData.viewer,
          });
          return;
        }
        // The one cached clan stands in only for its own URL.
        if (cachedData && (!clanId || cachedData.clan?.id === clanId)) {
          setState({ status: 'ready', data: cachedData, isSample: false });
          return;
        }

        console.error('Unable to load the clan archive from the API', error);
        setState({ status: 'error' });
      });

    return () => controller.abort();
  }, [attempt, endpoint, remoteDataEnabled]);

  if (state.status === 'locked') {
    return (
      <GuestAccessGate
        clanDisplayName={clanDisplayName}
        notice={state.notice}
        onUnlock={async (password) => {
          await loginGuest(password);
          setState({ status: 'loading' });
          setAttempt((value) => value + 1);
        }}
        onAdminUnlock={async (username, password) => {
          await loginAdmin(username, password);
          navigate(rootReturnPath.current ?? rootPath());
          rootReturnPath.current = null;
        }}
      />
    );
  }

  if (state.status === 'root') {
    return (
      <RootSpace
        view={state.view}
        locale={locale}
        onLocaleChange={setLocale}
        onNavigate={(path) => navigate(path)}
        onSignOut={async () => {
          await signOut(logoutAdmin);
          navigate('/');
        }}
      />
    );
  }

  if (state.status === 'list') {
    const isRoot = state.viewer?.role === 'root';
    return (
      <ClanList
        clans={state.clans}
        locale={locale}
        fallbackName={clanDisplayName}
        onOpenClan={(id) =>
          navigate(
            clanPath(id),
            clanDisplayNameFor(
              state.clans.find((clan) => clan.id === id),
              clanDisplayName,
            ),
          )
        }
        onOpenRootSpace={isRoot ? openRootSpace : undefined}
        onSignOut={async () => {
          await signOut(isRoot ? logoutAdmin : logoutGuest);
          setState({ status: 'locked' });
        }}
      />
    );
  }

  if (state.status !== 'ready') {
    return (
      <DataLoadState
        clanName={state.status === 'loading' ? state.clanName : undefined}
        fallbackName={clanDisplayName}
        status={state.status}
        onRetry={() => {
          setState({ status: 'loading' });
          setAttempt((value) => value + 1);
        }}
      />
    );
  }

  return (
    <ClanArchive
      locale={locale}
      onLocaleChange={setLocale}
      clanDisplayName={clanDisplayNameFor(state.data.clan, clanDisplayName)}
      clanId={state.data.clan?.id ?? null}
      clans={state.data.clans ?? []}
      viewer={state.data.viewer}
      members={state.data.members}
      events={state.data.events}
      isSampleData={state.isSample}
      onSelectClan={(clanId) => {
        window.history.pushState(
          null,
          '',
          clanPath(clanId) + window.location.hash,
        );
        reload();
      }}
      onSignOut={async () => {
        await signOut(logoutGuest);
        window.history.replaceState(null, '', '/');
        setState({ status: 'locked' });
      }}
      onOpenRootSpace={openRootSpace}
    />
  );
}
