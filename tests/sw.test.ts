import { equal } from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const swPath = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'public/sw.js',
);

type FetchListener = (event: {
  request: Request;
  respondWith: (response: Promise<Response>) => void;
  waitUntil: (promise: Promise<unknown>) => void;
}) => void;

/** Loads the service worker with a cached '/' page (or none) and a fetch that the test controls. */
async function loadWorker(
  fetchPage: () => Promise<Response>,
  cachedPage: Response | null,
) {
  const listeners: Record<string, FetchListener> = {};
  const puts: Array<[string, Response]> = [];
  const pending: Array<Promise<unknown>> = [];
  const cache = {
    put: async (key: string, value: Response) => {
      puts.push([key, value]);
    },
  };
  runInNewContext(await readFile(swPath, 'utf8'), {
    self: {
      location: { origin: 'https://clan.example' },
      addEventListener: (type: string, listener: FetchListener) => {
        listeners[type] = listener;
      },
    },
    caches: {
      match: async (key: string) => (key === '/' ? cachedPage : undefined),
      open: async () => cache,
    },
    fetch: fetchPage,
    Response,
    URL,
    setTimeout,
    clearTimeout,
  });
  const navigate = (path: string) => {
    let response: Promise<Response> | undefined;
    const request = new Request(`https://clan.example${path}`);
    Object.defineProperty(request, 'mode', { value: 'navigate' });
    listeners.fetch({
      request,
      respondWith: (value) => {
        response = value;
      },
      waitUntil: (promise) => {
        pending.push(promise);
      },
    });
    return response!;
  };
  return Object.assign(navigate, { puts, pending });
}

const page = (body: string) =>
  new Response(body, { headers: { 'content-type': 'text/html' } });
const never = () => new Promise<Response>(() => undefined);

void test('a slow page load falls back to the saved page after 1.5 seconds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const navigate = await loadWorker(never, page('saved'));
  let settled = false;
  const response = navigate('/clan/abc').then((value) => {
    settled = true;
    return value;
  });
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(1499);
  await new Promise((resolve) => setImmediate(resolve));
  equal(settled, false);
  t.mock.timers.tick(1);
  equal(await (await response).text(), 'saved');
});

void test('a fast page load or a failed one never waits', async () => {
  const fast = await loadWorker(async () => page('fresh'), page('saved'));
  equal(await (await fast('/')).text(), 'fresh');

  const offline = await loadWorker(async () => {
    throw new TypeError('offline');
  }, page('saved'));
  equal(await (await offline('/root')).text(), 'saved');
});

void test('without a saved page the first visit waits for the network', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let deliver: (response: Response) => void = () => undefined;
  const navigate = await loadWorker(
    () => new Promise((resolve) => (deliver = resolve)),
    null,
  );
  const response = navigate('/');
  t.mock.timers.tick(5000);
  deliver(page('fresh'));
  equal(await (await response).text(), 'fresh');
});

void test('a page that arrives after the fallback still replaces the saved page', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let deliver: (response: Response) => void = () => undefined;
  const navigate = await loadWorker(
    () => new Promise((resolve) => (deliver = resolve)),
    page('saved'),
  );
  const response = navigate('/clan/abc');
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(1500);
  equal(await (await response).text(), 'saved');

  // The worker must be kept alive for the late reply, or the browser may stop it first.
  equal(navigate.pending.length, 1);
  const fresh = page('fresh');
  // Same-origin fetch replies are 'basic'; a constructed Response is not.
  Object.defineProperty(fresh, 'type', { value: 'basic' });
  deliver(fresh);
  await Promise.all(navigate.pending);
  equal(navigate.puts.length, 1);
  equal(navigate.puts[0][0], '/');
  equal(await navigate.puts[0][1].text(), 'fresh');
});
