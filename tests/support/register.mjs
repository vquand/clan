// Loaded with `node --import` before the tests: maps `cloudflare:workers` to the stand-in.
import { register } from 'node:module';

// The OAuth provider reads the Workers compatibility flags at import time.
globalThis.Cloudflare ??= {
  compatibilityFlags: { global_fetch_strictly_public: true },
};

register(
  'data:text/javascript,' +
    encodeURIComponent(`
      export async function resolve(specifier, context, next) {
        if (specifier === 'cloudflare:workers') {
          return { url: ${JSON.stringify(new URL('./cloudflare-workers.mjs', import.meta.url).href)}, shortCircuit: true };
        }
        return next(specifier, context);
      }
    `),
);
