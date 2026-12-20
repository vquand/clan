'use client';

import { CalendarPlus, Check, Link2 } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { type Locale, translate } from '@/lib/i18n';

type FeedState =
  | { status: 'loading' }
  | { status: 'error' }
  | {
      status: 'ready';
      /** The clan the link belongs to. */
      clanId: string | null;
      httpsUrl: string;
      webcalUrl: string;
    };

export function CalendarSubscribe({
  locale,
  clanId,
  calendarName,
}: {
  locale: Locale;
  clanId?: string | null;
  calendarName?: string;
}) {
  const [loadedFeed, setFeed] = useState<FeedState>({ status: 'loading' });
  // After a clan switch the previous clan's link stays in state until the new one loads.
  const feed: FeedState =
    loadedFeed.status === 'ready' && loadedFeed.clanId !== (clanId ?? null)
      ? { status: 'loading' }
      : loadedFeed;
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const linkPath = clanId
      ? `/api/calendar/link?clan=${encodeURIComponent(clanId)}`
      : '/api/calendar/link';
    fetch(linkPath, {
      credentials: 'include',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error('Calendar link unavailable');
        const body: unknown = await response.json();
        const path =
          typeof body === 'object' && body !== null && 'path' in body
            ? (body as { path: unknown }).path
            : null;
        if (typeof path !== 'string' || !path.startsWith('/api/calendar/')) {
          throw new Error('Calendar link invalid');
        }
        const query = new URLSearchParams({ lang: locale });
        if (calendarName) query.set('name', calendarName);
        const rest = `${window.location.host}${path}?${query.toString()}`;
        setFeed({
          status: 'ready',
          clanId: clanId ?? null,
          httpsUrl: `${window.location.protocol}//${rest}`,
          // iOS and macOS open webcal:// links in the Calendar subscription sheet.
          webcalUrl: `webcal://${rest}`,
        });
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError')
          return;
        setFeed({ status: 'error' });
      });
    return () => controller.abort();
  }, [locale, calendarName, clanId]);

  async function copyLink() {
    if (feed.status !== 'ready') return;
    try {
      await navigator.clipboard.writeText(feed.httpsUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      window.prompt(translate(locale, 'calendarSubscribeCopy'), feed.httpsUrl);
    }
  }

  const ready = feed.status === 'ready';
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={translate(locale, 'calendarSubscribeMenu')}
          />
        }
      >
        <CalendarPlus aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          disabled={!ready}
          render={(props) => (
            <a {...props} href={ready ? feed.webcalUrl : undefined}>
              {props.children}
            </a>
          )}
        >
          <CalendarPlus aria-hidden="true" />
          {translate(locale, 'calendarSubscribe')}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={!ready}
          closeOnClick={false}
          onClick={() => void copyLink()}
        >
          {copied ? <Check aria-hidden="true" /> : <Link2 aria-hidden="true" />}
          {translate(
            locale,
            copied ? 'calendarSubscribeCopied' : 'calendarSubscribeCopy',
          )}
        </DropdownMenuItem>
        {feed.status === 'error' && (
          <output className="calendar-subscribe__error">
            {translate(locale, 'calendarSubscribeError')}
          </output>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
