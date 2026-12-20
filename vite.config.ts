import tailwindcss from '@tailwindcss/postcss';
import vinext from 'vinext';
import { defineConfig, type Plugin } from 'vite';

import { parseAppRoute } from './lib/clan-api';

// Client-routed views (`/root/...`, `/clan/<id>`) share the one page, as the Worker serves them.
const clientRoutes: Plugin = {
  name: 'clan-client-routes',
  enforce: 'pre',
  configureServer(server) {
    server.middlewares.use((request, _response, next) => {
      const url = new URL(request.url ?? '/', 'http://localhost');
      // vinext reads originalUrl, so rewrite both.
      if (parseAppRoute(url.pathname).kind !== 'home')
        request.url = request.originalUrl = '/' + url.search;
      next();
    });
  },
};

export default defineConfig(() => {
  const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === 'seatbelt';

  return {
    css: { postcss: { plugins: [tailwindcss()] } },
    server: {
      ...(isCodexSeatbeltSandbox
        ? { watch: { useFsEvents: false, usePolling: true } }
        : {}),
      proxy: {
        '/api': { target: 'http://127.0.0.1:8787' },
      },
    },
    plugins: [clientRoutes, vinext()],
  };
});
