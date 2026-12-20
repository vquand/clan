const CACHE_NAME = 'clan-archive-shell-v3';
const APP_SHELL = [
  '/',
  '/manifest.webmanifest',
  '/clan-favicon.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-512-maskable.png',
  '/icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('clan-archive-shell-'))
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

async function refreshRequest(request, cacheKey = request) {
  const response = await fetch(request);
  // Only an HTML page may replace the cached app page under '/'.
  const isPage =
    cacheKey !== '/' ||
    (response.headers.get('content-type') || '').includes('text/html');
  if (response.ok && response.type === 'basic' && isPage) {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(cacheKey, response.clone());
  }
  return response;
}

// On a weak signal, show the saved page after this long; the late network reply still refreshes the saved copy for next time.
const NETWORK_TIMEOUT_MS = 1500;

// Every page path (`/`, `/root/...`, `/clan/<id>`) is the same app page: keep one copy under `/`.
// Network first: a cached page names asset files an old deploy had, so it is only the fallback
// when the network fails or takes longer than NETWORK_TIMEOUT_MS.
async function networkFirst(request, event) {
  const network = refreshRequest(request, '/');
  const cached = await caches.match('/');
  if (!cached) return network.catch(() => Response.error());

  event.waitUntil(network.catch(() => undefined));
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(resolve, NETWORK_TIMEOUT_MS);
  });
  try {
    return (await Promise.race([network, timeout])) || cached;
  } catch {
    return cached;
  } finally {
    clearTimeout(timer);
  }
}

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;

  return refreshRequest(request);
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);

  if (
    request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/api/')
  ) {
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request, event));
    return;
  }

  event.respondWith(cacheFirst(request));
});

self.addEventListener('notificationclick', (event) => {
  const targetUrl = event.notification.data?.url || '/#calendar';
  event.notification.close();
  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        const matchingClient = clientList.find((client) =>
          client.url.startsWith(self.location.origin),
        );
        if (matchingClient) {
          return matchingClient.focus();
        }
        return self.clients.openWindow(targetUrl);
      }),
  );
});
