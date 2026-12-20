'use client';

import { ExternalLink, Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';

import { AdminAvatarPicker } from '@/components/admin/admin-avatar-picker';
import { AdminEventForm } from '@/components/admin/admin-event-form';
import { AdminLocationForm } from '@/components/admin/admin-location-form';
import { AdminMemberForm } from '@/components/admin/admin-member-form';
import { AdminSiblingOrder } from '@/components/admin/admin-sibling-order';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { ClanEvent, ClanLocation, Member } from '@/data/types';
import {
  AdminApiError,
  createEvent,
  createLocation,
  createMember,
  deleteEvent,
  deleteLocation,
  deleteMember,
  fetchAdminData,
  reorderSiblings,
  updateEvent,
  updateLocation,
  updateMember,
} from '@/lib/admin-api';
import type {
  AdminData,
  AdminEventInput,
  AdminLocationInput,
  AdminMemberInput,
} from '@/lib/admin-contract';
import { getChildren, orderCoupleMembers } from '@/lib/clan';
import { translate, type Locale } from '@/lib/i18n';
import { fuzzyMatch } from '@/lib/utils';

type Section = 'members' | 'siblings' | 'events' | 'locations';

function errorMessage(error: unknown) {
  if (error instanceof AdminApiError || error instanceof Error)
    return error.message;
  return 'The request failed.';
}

function genderLabel(member: Member, locale: Locale) {
  return translate(
    locale,
    member.gender === 'male'
      ? 'genderMale'
      : member.gender === 'female'
        ? 'genderFemale'
        : 'genderOther',
  );
}

function statusLabel(member: Member, locale: Locale) {
  if (member.status === 'living') return translate(locale, 'living');
  if (member.status === 'deceased') return translate(locale, 'deceased');
  return '—';
}

function eventTypeLabel(event: ClanEvent, locale: Locale) {
  if (event.type === 'death-anniversary')
    return translate(locale, 'deathAnniversary');
  if (event.type === 'clan-ceremony') return translate(locale, 'clanCeremony');
  return translate(locale, 'gathering');
}

type SiblingGroup = { parents: Member[]; children: Member[] };

function getSiblingGroups(members: Member[]): SiblingGroup[] {
  const seen = new Set<string>();
  const groups: SiblingGroup[] = [];
  for (const parent of members) {
    const children = getChildren(parent.id, members);
    if (children.length < 2) continue;
    const key = children.map((child) => child.id).join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    const parentIds = new Set(children.flatMap((child) => child.parentIds));
    const parents = members.filter((member) => parentIds.has(member.id));
    groups.push({
      parents:
        parents.length === 2
          ? orderCoupleMembers(parents[0], parents[1])
          : parents.length > 0
            ? parents
            : [parent],
      children,
    });
  }
  return groups;
}

function SiblingOrderEditor({
  group,
  locale,
  pending,
  onSave,
}: {
  group: SiblingGroup;
  locale: Locale;
  pending: boolean;
  onSave: (memberIds: string[]) => Promise<unknown>;
}) {
  const sourceKey = group.children.map((child) => child.id).join('|');
  const [memberIds, setMemberIds] = useState(() => sourceKey.split('|'));

  return (
    <AdminSiblingOrder
      members={group.children}
      memberIds={memberIds}
      onChange={setMemberIds}
      onSave={() => void onSave(memberIds)}
      pending={pending}
      headingId={`tree-sibling-order-${group.children[0]?.id ?? 'group'}`}
      title={translate(locale, 'rootChildrenOf', {
        names: group.parents.map((parent) => parent.fullName).join(' & '),
      })}
      description={translate(locale, 'adminTreeOrderIntro')}
    />
  );
}

/**
 * Root's desktop editor for one clan: members, sibling order, events and
 * locations as dense tables. The public archive stays read-only.
 */
export function RootClanEditor({
  clanId,
  clanName,
  locale,
}: {
  clanId: string;
  clanName: string;
  locale: Locale;
}) {
  const [section, setSection] = useState<Section>('members');
  const [data, setData] = useState<AdminData | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [memberQuery, setMemberQuery] = useState('');
  const [memberDialog, setMemberDialog] = useState<{
    member: Member | null;
  } | null>(null);
  const [eventDialog, setEventDialog] = useState<{
    event: ClanEvent | null;
  } | null>(null);
  const [locationDialog, setLocationDialog] = useState<{
    location: ClanLocation | null;
  } | null>(null);

  useEffect(() => {
    let active = true;
    fetchAdminData(clanId)
      .then((next) => {
        if (active) setData(next);
      })
      .catch((caught: unknown) => {
        if (active) setError(errorMessage(caught));
      });
    return () => {
      active = false;
    };
  }, [clanId]);

  async function run(action: () => Promise<unknown>) {
    setPending(true);
    setError('');
    try {
      await action();
      setData(await fetchAdminData(clanId));
      return true;
    } catch (caught) {
      setError(errorMessage(caught));
      return false;
    } finally {
      setPending(false);
    }
  }

  function confirmDelete(name: string) {
    return window.confirm(
      translate(locale, 'rootDeleteMemberConfirm', { name }),
    );
  }

  const members = data?.members ?? [];
  const events = data?.events ?? [];
  const locations = data?.locations ?? [];
  const memberName = (id: string) =>
    members.find((member) => member.id === id)?.fullName ?? '—';
  const visibleMembers = members
    .filter(
      (member) =>
        fuzzyMatch(member.fullName, memberQuery) ||
        fuzzyMatch(member.familiarName ?? '', memberQuery),
    )
    .sort(
      (left, right) =>
        left.generation - right.generation ||
        (left.birthYear ?? 9999) - (right.birthYear ?? 9999) ||
        left.fullName.localeCompare(right.fullName),
    );
  const siblingGroups = getSiblingGroups(members);

  const sections: { value: Section; label: string }[] = [
    { value: 'members', label: translate(locale, 'rootMembers') },
    { value: 'siblings', label: translate(locale, 'rootSiblingOrder') },
    { value: 'events', label: translate(locale, 'colEvents') },
    { value: 'locations', label: translate(locale, 'tabLocations') },
  ];

  async function saveMember(
    input: AdminMemberInput,
    siblingOrderIds?: string[],
  ) {
    const editing = memberDialog?.member;
    const saved = await run(async () => {
      if (editing) await updateMember(editing.id, input, clanId);
      else await createMember(input, clanId);
      if (siblingOrderIds?.length)
        await reorderSiblings(siblingOrderIds, clanId);
    });
    if (saved) setMemberDialog(null);
  }

  async function saveEvent(input: AdminEventInput) {
    const editing = eventDialog?.event;
    const saved = await run(() =>
      editing
        ? updateEvent(editing.id, input, clanId)
        : createEvent(input, clanId),
    );
    if (saved) setEventDialog(null);
  }

  async function saveLocation(input: AdminLocationInput) {
    const editing = locationDialog?.location;
    const saved = await run(() =>
      editing
        ? updateLocation(editing.id, input, clanId)
        : createLocation(input, clanId),
    );
    if (saved) setLocationDialog(null);
  }

  return (
    <section className="root-panel" aria-labelledby="root-clan-heading">
      <div className="root-panel__bar">
        <h2 id="root-clan-heading">{clanName}</h2>
        <nav
          className="root-clan-editor__sections"
          aria-label={translate(locale, 'rootEditorSections')}
        >
          {sections.map(({ value, label }) => (
            <Button
              key={value}
              type="button"
              size="sm"
              variant={section === value ? 'default' : 'ghost'}
              aria-pressed={section === value}
              onClick={() => setSection(value)}
            >
              {label}
            </Button>
          ))}
        </nav>
      </div>

      {error && (
        <p className="admin-error" role="alert">
          {error}
        </p>
      )}

      {section === 'members' && (
        <>
          <div className="root-panel__filters">
            <label className="root-panel__field">
              <span>{translate(locale, 'rootSearchMembers')}</span>
              <Input
                type="search"
                value={memberQuery}
                onChange={(event) => setMemberQuery(event.target.value)}
              />
            </label>
            <Button
              type="button"
              disabled={pending || !data}
              onClick={() => setMemberDialog({ member: null })}
            >
              <Plus aria-hidden="true" />
              {translate(locale, 'adminAddMember')}
            </Button>
          </div>
          <p className="root-panel__count">
            {translate(locale, 'rootMemberCountLabel', {
              count: visibleMembers.length,
            })}
          </p>
          <Table className="root-grid">
            <TableHeader>
              <TableRow>
                <TableHead>{translate(locale, 'colName')}</TableHead>
                <TableHead>{translate(locale, 'colGender')}</TableHead>
                <TableHead className="root-grid__num">
                  {translate(locale, 'colGeneration')}
                </TableHead>
                <TableHead className="root-grid__num">
                  {translate(locale, 'colBirth')}
                </TableHead>
                <TableHead>{translate(locale, 'colStatus')}</TableHead>
                <TableHead>{translate(locale, 'colParents')}</TableHead>
                <TableHead>{translate(locale, 'colSpouses')}</TableHead>
                <TableHead className="root-grid__actions">
                  {translate(locale, 'colActions')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data && visibleMembers.length === 0 && (
                <TableRow>
                  <TableCell colSpan={8}>
                    {translate(locale, 'rootNoMembers')}
                  </TableCell>
                </TableRow>
              )}
              {visibleMembers.map((member) => (
                <TableRow key={member.id}>
                  <TableCell>
                    <div className="root-grid__member">
                      <AdminAvatarPicker
                        member={member}
                        pending={pending}
                        onSave={(input) =>
                          run(() => updateMember(member.id, input, clanId))
                        }
                      />
                      <div className="root-grid__name">
                        <strong>{member.fullName}</strong>
                        {member.familiarName && (
                          <small>{member.familiarName}</small>
                        )}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>{genderLabel(member, locale)}</TableCell>
                  <TableCell className="root-grid__num">
                    {member.generation}
                  </TableCell>
                  <TableCell className="root-grid__num">
                    {member.birthYear ?? '—'}
                  </TableCell>
                  <TableCell>{statusLabel(member, locale)}</TableCell>
                  <TableCell>
                    {member.parentIds.map(memberName).join(', ') || '—'}
                  </TableCell>
                  <TableCell>
                    {member.spouseIds.map(memberName).join(', ') || '—'}
                  </TableCell>
                  <TableCell className="root-grid__actions">
                    <div className="root-list__actions">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        aria-label={`${translate(locale, 'adminEditMember')} ${member.fullName}`}
                        onClick={() => setMemberDialog({ member })}
                      >
                        <Pencil aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        disabled={pending}
                        aria-label={`${translate(locale, 'adminDeleteMember')} ${member.fullName}`}
                        onClick={() => {
                          if (confirmDelete(member.fullName))
                            void run(() => deleteMember(member.id, clanId));
                        }}
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </>
      )}

      {section === 'siblings' && (
        <div className="root-sibling-groups">
          {data && siblingGroups.length === 0 && (
            <p>{translate(locale, 'rootNoSiblingGroups')}</p>
          )}
          {siblingGroups.map((group) => (
            <SiblingOrderEditor
              key={group.children.map((child) => child.id).join('|')}
              group={group}
              locale={locale}
              pending={pending}
              onSave={(memberIds) =>
                run(() => reorderSiblings(memberIds, clanId))
              }
            />
          ))}
        </div>
      )}

      {section === 'events' && (
        <>
          <div className="root-panel__filters">
            <Button
              type="button"
              disabled={pending || !data}
              onClick={() => setEventDialog({ event: null })}
            >
              <Plus aria-hidden="true" />
              {translate(locale, 'adminAddEvent')}
            </Button>
          </div>
          <Table className="root-grid">
            <TableHeader>
              <TableRow>
                <TableHead>{translate(locale, 'colEventTitle')}</TableHead>
                <TableHead>{translate(locale, 'colEventType')}</TableHead>
                <TableHead>{translate(locale, 'colEventDate')}</TableHead>
                <TableHead>{translate(locale, 'tabLocations')}</TableHead>
                <TableHead className="root-grid__actions">
                  {translate(locale, 'colActions')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data && events.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5}>
                    {translate(locale, 'rootNoEvents')}
                  </TableCell>
                </TableRow>
              )}
              {events.map((event) => (
                <TableRow key={event.id}>
                  <TableCell>
                    <strong>{event.title}</strong>
                  </TableCell>
                  <TableCell>{eventTypeLabel(event, locale)}</TableCell>
                  <TableCell>
                    {event.day}/{event.month}
                    {event.recurrence === 'once' && event.year
                      ? `/${event.year}`
                      : ''}{' '}
                    ·{' '}
                    {translate(
                      locale,
                      event.calendar === 'lunar'
                        ? 'lunarDateLabel'
                        : 'solarDate',
                    )}
                  </TableCell>
                  <TableCell>{event.location || '—'}</TableCell>
                  <TableCell className="root-grid__actions">
                    <div className="root-list__actions">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        aria-label={`${translate(locale, 'adminEditEvent')} ${event.title}`}
                        onClick={() => setEventDialog({ event })}
                      >
                        <Pencil aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        disabled={pending}
                        aria-label={`${translate(locale, 'adminDeleteEvent')} ${event.title}`}
                        onClick={() => {
                          if (confirmDelete(event.title))
                            void run(() => deleteEvent(event.id, clanId));
                        }}
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </>
      )}

      {section === 'locations' && (
        <>
          <div className="root-panel__filters">
            <Button
              type="button"
              disabled={pending || !data}
              onClick={() => setLocationDialog({ location: null })}
            >
              <Plus aria-hidden="true" />
              {translate(locale, 'adminAddLocation')}
            </Button>
          </div>
          <Table className="root-grid">
            <TableHeader>
              <TableRow>
                <TableHead>{translate(locale, 'colName')}</TableHead>
                <TableHead>{translate(locale, 'colAddress')}</TableHead>
                <TableHead>Google Maps</TableHead>
                <TableHead className="root-grid__actions">
                  {translate(locale, 'colActions')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data && locations.length === 0 && (
                <TableRow>
                  <TableCell colSpan={4}>
                    {translate(locale, 'noLocation')}
                  </TableCell>
                </TableRow>
              )}
              {locations.map((location) => (
                <TableRow key={location.id}>
                  <TableCell>
                    <strong>{location.name}</strong>
                  </TableCell>
                  <TableCell>{location.address || '—'}</TableCell>
                  <TableCell>
                    {location.googleMapUrl ? (
                      <a
                        href={location.googleMapUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {translate(locale, 'openMap')}
                        <ExternalLink aria-hidden="true" />
                      </a>
                    ) : (
                      '—'
                    )}
                  </TableCell>
                  <TableCell className="root-grid__actions">
                    <div className="root-list__actions">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        aria-label={`${translate(locale, 'adminEditLocation')} ${location.name}`}
                        onClick={() => setLocationDialog({ location })}
                      >
                        <Pencil aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        disabled={pending}
                        aria-label={`${translate(locale, 'adminDeleteLocation')} ${location.name}`}
                        onClick={() => {
                          if (confirmDelete(location.name))
                            void run(() => deleteLocation(location.id, clanId));
                        }}
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </>
      )}

      <Dialog
        open={Boolean(memberDialog)}
        onOpenChange={(open) => {
          if (!open) setMemberDialog(null);
        }}
      >
        <DialogContent className="admin-dialog">
          <DialogHeader>
            <DialogTitle>
              {memberDialog?.member
                ? memberDialog.member.fullName
                : translate(locale, 'adminAddMember')}
            </DialogTitle>
            <DialogDescription>{clanName}</DialogDescription>
          </DialogHeader>
          {memberDialog && (
            <AdminMemberForm
              key={memberDialog.member?.id ?? 'new-member'}
              member={memberDialog.member}
              members={members}
              pending={pending}
              onCancel={() => setMemberDialog(null)}
              onSubmit={saveMember}
            />
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(eventDialog)}
        onOpenChange={(open) => {
          if (!open) setEventDialog(null);
        }}
      >
        <DialogContent className="admin-dialog">
          <DialogHeader>
            <DialogTitle>
              {translate(
                locale,
                eventDialog?.event ? 'adminEditEvent' : 'adminAddEvent',
              )}
            </DialogTitle>
            <DialogDescription>{clanName}</DialogDescription>
          </DialogHeader>
          {eventDialog && (
            <AdminEventForm
              key={eventDialog.event?.id ?? 'new-event'}
              event={eventDialog.event}
              members={members}
              locations={locations}
              pending={pending}
              onCancel={() => setEventDialog(null)}
              onSubmit={saveEvent}
            />
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(locationDialog)}
        onOpenChange={(open) => {
          if (!open) setLocationDialog(null);
        }}
      >
        <DialogContent className="admin-dialog admin-dialog--compact">
          <DialogHeader>
            <DialogTitle>
              {translate(
                locale,
                locationDialog?.location
                  ? 'adminEditLocation'
                  : 'adminAddLocation',
              )}
            </DialogTitle>
            <DialogDescription>{clanName}</DialogDescription>
          </DialogHeader>
          {locationDialog && (
            <AdminLocationForm
              key={locationDialog.location?.id ?? 'new-location'}
              location={locationDialog.location}
              pending={pending}
              onCancel={() => setLocationDialog(null)}
              onSubmit={saveLocation}
            />
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
