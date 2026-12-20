'use client';

import {
  BookOpen,
  KeyRound,
  Landmark,
  LogOut,
  Pencil,
  Plus,
  ShieldCheck,
  Trash2,
  UsersRound,
} from 'lucide-react';
import type { SubmitEvent } from 'react';
import { useEffect, useState } from 'react';

import { AdminMemberForm } from '@/components/admin/admin-member-form';
import { ThemeToggle } from '@/components/theme-toggle';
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
import type { Member } from '@/data/types';
import {
  AdminApiError,
  createMember,
  createRootAccount,
  createRootClan,
  deleteMember,
  deleteRootAccount,
  deleteRootClan,
  fetchAdminData,
  listRootAccounts,
  listRootClans,
  renameRootClan,
  reorderSiblings,
  updateMember,
  updateRootAccount,
} from '@/lib/admin-api';
import type {
  AdminMemberInput,
  RootAccount,
  RootClan,
} from '@/lib/admin-contract';
import { DEFAULT_CLAN_PLACEHOLDER_NAME } from '@/lib/clan-contract';
import {
  DEFAULT_LOCALE,
  LANGUAGE_NAMES,
  LOCALES,
  type Locale,
  translate,
} from '@/lib/i18n';

function errorMessage(error: unknown) {
  if (error instanceof AdminApiError || error instanceof Error)
    return error.message;
  return 'The request failed.';
}

function ClanCheckboxes({
  idPrefix,
  clans,
  selected,
  disabled,
  locale,
  onChange,
}: {
  idPrefix: string;
  clans: RootClan[];
  selected: string[];
  disabled: boolean;
  locale: Locale;
  onChange: (clanIds: string[]) => void;
}) {
  return (
    <fieldset className="admin-field admin-field--wide root-clan-checkboxes">
      <legend>{translate(locale, 'rootAccountClans')}</legend>
      {clans.length === 0 && <small>{translate(locale, 'rootNoClans')}</small>}
      {clans.map((clan) => {
        const id = `${idPrefix}-${clan.id}`;
        return (
          <label key={clan.id} htmlFor={id} className="root-clan-checkbox">
            <input
              id={id}
              type="checkbox"
              checked={selected.includes(clan.id)}
              disabled={disabled}
              onChange={(event) =>
                onChange(
                  event.target.checked
                    ? [...selected, clan.id]
                    : selected.filter((item) => item !== clan.id),
                )
              }
            />
            {clan.name}
          </label>
        );
      })}
    </fieldset>
  );
}

function AccountForm({
  account,
  clans,
  pending,
  locale,
  onCancel,
  onSubmit,
}: {
  account: RootAccount | null;
  clans: RootClan[];
  pending: boolean;
  locale: Locale;
  onCancel?: () => void;
  onSubmit: (input: {
    name: string;
    password: string;
    clanIds: string[];
  }) => Promise<boolean>;
}) {
  const [name, setName] = useState(account?.name ?? '');
  const [password, setPassword] = useState('');
  const [clanIds, setClanIds] = useState<string[]>(account?.clanIds ?? []);
  const idPrefix = `root-account-${account?.id ?? 'new'}`;

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const saved = await onSubmit({ name, password, clanIds });
    if (saved && !account) {
      setName('');
      setPassword('');
      setClanIds([]);
    }
  }

  return (
    <form className="admin-form root-account-form" onSubmit={submit}>
      <div className="admin-form-grid">
        <div className="admin-field">
          <label htmlFor={`${idPrefix}-name`}>
            {translate(locale, 'rootAccountName')} *
          </label>
          <Input
            id={`${idPrefix}-name`}
            required
            maxLength={120}
            value={name}
            disabled={pending}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="admin-field">
          <label htmlFor={`${idPrefix}-password`}>
            {translate(
              locale,
              account ? 'rootAccountNewPassword' : 'rootAccountPassword',
            )}
            {account ? '' : ' *'}
          </label>
          <Input
            id={`${idPrefix}-password`}
            type="text"
            autoComplete="off"
            spellCheck={false}
            required={!account}
            minLength={8}
            maxLength={200}
            value={password}
            disabled={pending}
            onChange={(event) => setPassword(event.target.value)}
          />
          <small>{translate(locale, 'rootPasswordHint')}</small>
        </div>
        <ClanCheckboxes
          idPrefix={idPrefix}
          clans={clans}
          selected={clanIds}
          disabled={pending}
          locale={locale}
          onChange={setClanIds}
        />
      </div>
      <div className="admin-form-actions">
        {onCancel && (
          <Button
            type="button"
            variant="outline"
            onClick={onCancel}
            disabled={pending}
          >
            {translate(locale, 'rootCancel')}
          </Button>
        )}
        <Button type="submit" disabled={pending}>
          {account ? (
            translate(locale, 'rootSave')
          ) : (
            <>
              <Plus aria-hidden="true" />
              {translate(locale, 'rootAddAccount')}
            </>
          )}
        </Button>
      </div>
    </form>
  );
}

type RootTab = 'clans' | 'members' | 'accounts';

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

/**
 * Root-only workspace: clans, members and accounts as tables. Root lands here
 * after signing in and opens any clan's archive from it.
 */
export function RootSpace({
  initialClanId,
  onOpenArchive,
  onSignOut,
}: {
  initialClanId?: string | null;
  onOpenArchive: (clanId: string) => void;
  onSignOut: () => Promise<void>;
}) {
  const [locale, setLocale] = useState<Locale>(DEFAULT_LOCALE);
  const [tab, setTab] = useState<RootTab>('clans');
  const [clans, setClans] = useState<RootClan[]>([]);
  const [accounts, setAccounts] = useState<RootAccount[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [newClanName, setNewClanName] = useState('');
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(
    null,
  );
  const [accountDialog, setAccountDialog] = useState<{
    account: RootAccount | null;
  } | null>(null);
  const [memberClanId, setMemberClanId] = useState<string | null>(
    initialClanId ?? null,
  );
  const [members, setMembers] = useState<Member[]>([]);
  const [memberQuery, setMemberQuery] = useState('');
  const [memberDialog, setMemberDialog] = useState<{
    member: Member | null;
  } | null>(null);

  useEffect(() => {
    document.documentElement.dataset.appReady = 'true';
    return () => {
      delete document.documentElement.dataset.appReady;
    };
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([listRootClans(), listRootAccounts()])
      .then(([nextClans, nextAccounts]) => {
        if (!active) return;
        setClans(nextClans);
        setAccounts(nextAccounts);
        setLoaded(true);
      })
      .catch((caught: unknown) => {
        if (active) setError(errorMessage(caught));
      });
    return () => {
      active = false;
    };
  }, []);

  // The members table always shows one existing clan.
  const selectedClanId = clans.some((clan) => clan.id === memberClanId)
    ? memberClanId
    : (clans[0]?.id ?? null);

  useEffect(() => {
    if (!selectedClanId) return;
    let active = true;
    fetchAdminData(selectedClanId)
      .then((data) => {
        if (active) setMembers(data.members);
      })
      .catch((caught: unknown) => {
        if (active) setError(errorMessage(caught));
      });
    return () => {
      active = false;
    };
  }, [selectedClanId]);

  async function refresh() {
    const [nextClans, nextAccounts, data] = await Promise.all([
      listRootClans(),
      listRootAccounts(),
      selectedClanId ? fetchAdminData(selectedClanId) : null,
    ]);
    setClans(nextClans);
    setAccounts(nextAccounts);
    setMembers(data?.members ?? []);
  }

  async function run(action: () => Promise<unknown>) {
    setPending(true);
    setError('');
    try {
      await action();
      await refresh();
      return true;
    } catch (caught) {
      setError(errorMessage(caught));
      return false;
    } finally {
      setPending(false);
    }
  }

  async function addClan(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (await run(() => createRootClan(newClanName))) setNewClanName('');
  }

  async function saveRename(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!renaming) return;
    const { id, name } = renaming;
    if (await run(() => renameRootClan(id, name))) setRenaming(null);
  }

  function removeClan(clan: RootClan) {
    const message = translate(locale, 'rootDeleteClanConfirm', {
      name: clan.name,
      members: clan.memberCount,
      events: clan.eventCount,
    });
    if (!window.confirm(message)) return;
    void run(() => deleteRootClan(clan.id));
  }

  function removeAccount(account: RootAccount) {
    if (
      !window.confirm(
        translate(locale, 'rootDeleteAccountConfirm', { name: account.name }),
      )
    )
      return;
    void run(() => deleteRootAccount(account.id));
  }

  function removeMember(member: Member) {
    if (
      !window.confirm(
        translate(locale, 'rootDeleteMemberConfirm', { name: member.fullName }),
      )
    )
      return;
    void run(() => deleteMember(member.id, selectedClanId));
  }

  async function saveMember(
    input: AdminMemberInput,
    siblingOrderIds?: string[],
  ) {
    const editing = memberDialog?.member;
    const saved = await run(async () => {
      if (editing) await updateMember(editing.id, input, selectedClanId);
      else await createMember(input, selectedClanId);
      if (siblingOrderIds?.length)
        await reorderSiblings(siblingOrderIds, selectedClanId);
    });
    if (saved) setMemberDialog(null);
  }

  const clanName = (id: string) =>
    clans.find((clan) => clan.id === id)?.name ?? id;
  const memberName = (id: string) =>
    members.find((member) => member.id === id)?.fullName ?? '—';
  const query = memberQuery.trim().toLocaleLowerCase();
  const visibleMembers = members
    .filter(
      (member) =>
        !query ||
        member.fullName.toLocaleLowerCase().includes(query) ||
        member.familiarName?.toLocaleLowerCase().includes(query),
    )
    .sort(
      (left, right) =>
        left.generation - right.generation ||
        (left.birthYear ?? 9999) - (right.birthYear ?? 9999) ||
        left.fullName.localeCompare(right.fullName),
    );

  const tabs: { value: RootTab; label: string; icon: typeof UsersRound }[] = [
    { value: 'clans', label: translate(locale, 'rootClans'), icon: Landmark },
    {
      value: 'members',
      label: translate(locale, 'rootMembers'),
      icon: UsersRound,
    },
    {
      value: 'accounts',
      label: translate(locale, 'rootAccounts'),
      icon: KeyRound,
    },
  ];

  return (
    <main className="archive-shell root-space">
      <header className="root-space__header">
        <div>
          <p className="eyebrow">
            <ShieldCheck aria-hidden="true" /> Root
          </p>
          <h1>{translate(locale, 'rootSpaceTitle')}</h1>
          <p>{translate(locale, 'rootSpaceIntro')}</p>
        </div>
        <div className="root-space__tools">
          <label className="root-space__locale">
            <span className="sr-only">
              {translate(locale, 'languageLabel')}
            </span>
            <select
              className="admin-select"
              value={locale}
              onChange={(event) => setLocale(event.target.value as Locale)}
            >
              {LOCALES.map((value) => (
                <option key={value} value={value}>
                  {LANGUAGE_NAMES[value]}
                </option>
              ))}
            </select>
          </label>
          <ThemeToggle locale={locale} />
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

      <nav
        className="root-space__tabs"
        aria-label={translate(locale, 'rootSpaceTitle')}
      >
        {tabs.map(({ value, label, icon: Icon }) => (
          <Button
            key={value}
            type="button"
            variant={tab === value ? 'default' : 'ghost'}
            aria-pressed={tab === value}
            onClick={() => setTab(value)}
          >
            <Icon aria-hidden="true" />
            {label}
          </Button>
        ))}
      </nav>

      {error && (
        <p className="admin-error admin-error--banner" role="alert">
          {error}
        </p>
      )}

      {tab === 'clans' && (
        <section className="root-panel" aria-labelledby="root-clans-heading">
          <div className="root-panel__bar">
            <h2 id="root-clans-heading">{translate(locale, 'rootClans')}</h2>
            <form className="root-inline-form" onSubmit={addClan}>
              <label className="sr-only" htmlFor="root-new-clan">
                {translate(locale, 'rootClanName')}
              </label>
              <Input
                id="root-new-clan"
                required
                maxLength={120}
                placeholder={translate(locale, 'rootClanName')}
                value={newClanName}
                disabled={pending}
                onChange={(event) => setNewClanName(event.target.value)}
              />
              <Button type="submit" disabled={pending}>
                <Plus aria-hidden="true" />
                {translate(locale, 'rootAddClan')}
              </Button>
            </form>
          </div>
          <Table className="root-grid">
            <TableHeader>
              <TableRow>
                <TableHead>{translate(locale, 'rootClanName')}</TableHead>
                <TableHead className="root-grid__num">
                  {translate(locale, 'colMembers')}
                </TableHead>
                <TableHead className="root-grid__num">
                  {translate(locale, 'colEvents')}
                </TableHead>
                <TableHead className="root-grid__num">
                  {translate(locale, 'colAccounts')}
                </TableHead>
                <TableHead className="root-grid__actions">
                  {translate(locale, 'colActions')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loaded && clans.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5}>
                    {translate(locale, 'rootNoClans')}
                  </TableCell>
                </TableRow>
              )}
              {clans.map((clan) => (
                <TableRow key={clan.id}>
                  <TableCell>
                    {renaming?.id === clan.id ? (
                      <form className="root-inline-form" onSubmit={saveRename}>
                        <label
                          className="sr-only"
                          htmlFor={`rename-${clan.id}`}
                        >
                          {translate(locale, 'rootClanName')}
                        </label>
                        <Input
                          id={`rename-${clan.id}`}
                          required
                          maxLength={120}
                          value={renaming.name}
                          disabled={pending}
                          onChange={(event) =>
                            setRenaming({
                              id: clan.id,
                              name: event.target.value,
                            })
                          }
                        />
                        <Button type="submit" size="sm" disabled={pending}>
                          {translate(locale, 'rootSave')}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={pending}
                          onClick={() => setRenaming(null)}
                        >
                          {translate(locale, 'rootCancel')}
                        </Button>
                      </form>
                    ) : (
                      <div className="root-grid__name">
                        <strong>{clan.name}</strong>
                        {clan.name === DEFAULT_CLAN_PLACEHOLDER_NAME && (
                          <small>{translate(locale, 'rootClanNameHint')}</small>
                        )}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="root-grid__num">
                    {clan.memberCount}
                  </TableCell>
                  <TableCell className="root-grid__num">
                    {clan.eventCount}
                  </TableCell>
                  <TableCell className="root-grid__num">
                    {clan.accountCount}
                  </TableCell>
                  <TableCell className="root-grid__actions">
                    <div className="root-list__actions">
                      <Button
                        type="button"
                        size="sm"
                        disabled={pending}
                        onClick={() => onOpenArchive(clan.id)}
                      >
                        <BookOpen aria-hidden="true" />
                        {translate(locale, 'rootViewArchive')}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={() => {
                          setMemberClanId(clan.id);
                          setTab('members');
                        }}
                      >
                        {translate(locale, 'rootMembers')}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={() =>
                          setRenaming({ id: clan.id, name: clan.name })
                        }
                      >
                        {translate(locale, 'rootRename')}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        disabled={pending}
                        aria-label={`${translate(locale, 'rootDelete')} ${clan.name}`}
                        onClick={() => removeClan(clan)}
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      )}

      {tab === 'members' && (
        <section className="root-panel" aria-labelledby="root-members-heading">
          <div className="root-panel__bar">
            <h2 id="root-members-heading">
              {translate(locale, 'rootMembers')}
            </h2>
            <div className="root-panel__filters">
              <label className="root-panel__field">
                <span>{translate(locale, 'rootSelectClan')}</span>
                <select
                  className="admin-select"
                  value={selectedClanId ?? ''}
                  onChange={(event) => setMemberClanId(event.target.value)}
                  disabled={clans.length === 0}
                >
                  {clans.map((clan) => (
                    <option key={clan.id} value={clan.id}>
                      {clan.name}
                    </option>
                  ))}
                </select>
              </label>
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
                disabled={pending || !selectedClanId}
                onClick={() => setMemberDialog({ member: null })}
              >
                <Plus aria-hidden="true" />
                {translate(locale, 'adminAddMember')}
              </Button>
            </div>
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
              {visibleMembers.length === 0 && (
                <TableRow>
                  <TableCell colSpan={8}>
                    {translate(locale, 'rootNoMembers')}
                  </TableCell>
                </TableRow>
              )}
              {visibleMembers.map((member) => (
                <TableRow key={member.id}>
                  <TableCell>
                    <div className="root-grid__name">
                      <strong>{member.fullName}</strong>
                      {member.familiarName && (
                        <small>{member.familiarName}</small>
                      )}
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
                        onClick={() => removeMember(member)}
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      )}

      {tab === 'accounts' && (
        <section className="root-panel" aria-labelledby="root-accounts-heading">
          <div className="root-panel__bar">
            <h2 id="root-accounts-heading">
              {translate(locale, 'rootAccounts')}
            </h2>
            <Button
              type="button"
              disabled={pending}
              onClick={() => setAccountDialog({ account: null })}
            >
              <Plus aria-hidden="true" />
              {translate(locale, 'rootAddAccount')}
            </Button>
          </div>
          <Table className="root-grid">
            <TableHeader>
              <TableRow>
                <TableHead>{translate(locale, 'rootAccountName')}</TableHead>
                <TableHead>{translate(locale, 'colClans')}</TableHead>
                <TableHead className="root-grid__actions">
                  {translate(locale, 'colActions')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loaded && accounts.length === 0 && (
                <TableRow>
                  <TableCell colSpan={3}>
                    {translate(locale, 'rootNoAccounts')}
                  </TableCell>
                </TableRow>
              )}
              {accounts.map((account) => (
                <TableRow key={account.id}>
                  <TableCell>
                    <strong>{account.name}</strong>
                  </TableCell>
                  <TableCell>
                    {account.clanIds.length > 0 ? (
                      <span className="root-chips">
                        {account.clanIds.map((id) => (
                          <span key={id} className="root-chip">
                            {clanName(id)}
                          </span>
                        ))}
                      </span>
                    ) : (
                      <small>{translate(locale, 'rootAccountNoClans')}</small>
                    )}
                  </TableCell>
                  <TableCell className="root-grid__actions">
                    <div className="root-list__actions">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={() => setAccountDialog({ account })}
                      >
                        {translate(locale, 'rootEdit')}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        disabled={pending}
                        aria-label={`${translate(locale, 'rootDelete')} ${account.name}`}
                        onClick={() => removeAccount(account)}
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      )}

      <Dialog
        open={Boolean(accountDialog)}
        onOpenChange={(open) => {
          if (!open) setAccountDialog(null);
        }}
      >
        <DialogContent className="admin-dialog admin-dialog--compact">
          <DialogHeader>
            <DialogTitle>
              {accountDialog?.account
                ? accountDialog.account.name
                : translate(locale, 'rootAddAccount')}
            </DialogTitle>
            <DialogDescription>
              {translate(locale, 'rootPasswordHint')}
            </DialogDescription>
          </DialogHeader>
          {accountDialog && (
            <AccountForm
              key={accountDialog.account?.id ?? 'new'}
              account={accountDialog.account}
              clans={clans}
              pending={pending}
              locale={locale}
              onCancel={() => setAccountDialog(null)}
              onSubmit={async (input) => {
                const current = accountDialog.account;
                const saved = await run(() =>
                  current
                    ? updateRootAccount(current.id, {
                        name: input.name,
                        clanIds: input.clanIds,
                        ...(input.password ? { password: input.password } : {}),
                      })
                    : createRootAccount(input),
                );
                if (saved) setAccountDialog(null);
                return saved;
              }}
            />
          )}
        </DialogContent>
      </Dialog>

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
            <DialogDescription>
              {selectedClanId ? clanName(selectedClanId) : ''}
            </DialogDescription>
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
    </main>
  );
}
