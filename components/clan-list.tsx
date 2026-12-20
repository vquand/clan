'use client';

import Image from 'next/image';
import { BookOpen, LogOut, ShieldCheck } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { useDocumentHead } from '@/hooks/use-document-head';
import { clanPath } from '@/lib/clan-api';
import { clanDisplayNameFor, type ClanSummary } from '@/lib/clan-contract';
import { type Locale, translate } from '@/lib/i18n';

/** Landing page: one card per clan the signed-in viewer may open. */
export function ClanList({
  clans,
  locale,
  fallbackName,
  onOpenClan,
  onOpenRootSpace,
  onSignOut,
}: {
  clans: ClanSummary[];
  locale: Locale;
  fallbackName?: string;
  onOpenClan: (clanId: string) => void;
  onOpenRootSpace?: () => void;
  onSignOut: () => Promise<void>;
}) {
  useDocumentHead(translate(locale, 'clanListTitle'));
  return (
    <main className="archive-shell root-space">
      <header className="root-space__header">
        <div>
          <h1>{translate(locale, 'clanListTitle')}</h1>
        </div>
        <div className="root-space__tools">
          {onOpenRootSpace && (
            <Button type="button" variant="outline" onClick={onOpenRootSpace}>
              <ShieldCheck aria-hidden="true" />
              {translate(locale, 'rootSpaceTitle')}
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            onClick={() => void onSignOut()}
          >
            <LogOut aria-hidden="true" />
            {translate(locale, 'adminSignOut')}
          </Button>
        </div>
      </header>
      {clans.length === 0 ? (
        <p>{translate(locale, 'rootNoClans')}</p>
      ) : (
        <ul className="clan-list__grid">
          {clans.map((clan) => {
            const name = clanDisplayNameFor(clan, fallbackName) ?? clan.name;
            return (
              <li key={clan.id}>
                <a
                  className="clan-list__link"
                  href={clanPath(clan.id)}
                  aria-label={translate(locale, 'clanTitle', { name })}
                  onClick={(event) => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey)
                      return;
                    event.preventDefault();
                    onOpenClan(clan.id);
                  }}
                >
                  <Card>
                    <CardHeader className="clan-list__head">
                      <Image
                        className="clan-list__avatar"
                        width={64}
                        height={64}
                        unoptimized
                        src={clan.avatarImageUrl ?? '/clan-emblem.png'}
                        alt=""
                      />
                      <CardTitle>
                        {translate(locale, 'clanTitle', { name })}
                      </CardTitle>
                    </CardHeader>
                    <span className="clan-list__open">
                      <BookOpen aria-hidden="true" />
                      {translate(locale, 'rootViewArchive')}
                    </span>
                  </Card>
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
