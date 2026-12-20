import type { Metadata, Viewport } from 'next';
import { PwaRegister } from '@/components/pwa-register';
import './globals.css';
import { getClanDisplayName } from '@/lib/site-config';

const clanDisplayName = getClanDisplayName();

export const metadata: Metadata = {
  title: clanDisplayName ? `Họ ${clanDisplayName}` : 'Gia phả dòng họ',
  description: clanDisplayName
    ? `Gia phả, thành viên và những ngày sum họp của họ ${clanDisplayName}.`
    : 'Nơi lưu giữ thành viên, phả hệ và những ngày sum họp của gia đình.',
  manifest: '/manifest.webmanifest',
  icons: {
    icon: [
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: {
      url: '/icons/apple-touch-icon.png',
      sizes: '180x180',
      type: 'image/png',
    },
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: clanDisplayName ? `Họ ${clanDisplayName}` : 'Gia phả dòng họ',
  },
  formatDetection: { telephone: false },
  other: {
    'apple-mobile-web-app-capable': 'yes',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#7c2d1e',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="vi" data-reading-size="standard" suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html:
              // iPadOS Safari reports a Mac user agent; touch support tells it apart.
              "if(/iPhone|iPod|iPad/.test(navigator.userAgent)||(/Macintosh/.test(navigator.userAgent)&&navigator.maxTouchPoints>1))document.documentElement.dataset.platform='ios'",
          }}
        />
        <script
          dangerouslySetInnerHTML={{
            // A page from an older build names CSS/JS files that no longer exist: drop the
            // offline cache and reload once instead of hanging on the loading screen.
            __html: `addEventListener('error',function(e){var t=e.target,u=t&&(t.href||t.src);if(navigator.onLine===false||!u||u.indexOf('/_next/static/')<0||sessionStorage.getItem('stale-reload'))return;sessionStorage.setItem('stale-reload','1');Promise.all([navigator.serviceWorker?navigator.serviceWorker.getRegistrations().then(function(r){return Promise.all(r.map(function(x){return x.unregister()}))}):0,self.caches?caches.keys().then(function(k){return Promise.all(k.map(function(n){return caches.delete(n)}))}):0]).finally(function(){location.reload()})},true);addEventListener('load',function(){setTimeout(function(){sessionStorage.removeItem('stale-reload')},10000)})`,
          }}
        />
      </head>
      <body>
        <PwaRegister />
        {children}
      </body>
    </html>
  );
}
