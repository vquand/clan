'use client';

import { KeyRound, Plus, Trash2, UsersRound } from 'lucide-react';
import type { SubmitEvent } from 'react';
import { useCallback, useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  AdminApiError,
  createRootAccount,
  createRootClan,
  deleteRootAccount,
  deleteRootClan,
  listRootAccounts,
  listRootClans,
  renameRootClan,
  updateRootAccount,
} from '@/lib/admin-api';
import type { RootAccount, RootClan } from '@/lib/admin-contract';
import { DEFAULT_CLAN_PLACEHOLDER_NAME } from '@/lib/clan-contract';
import { type Locale, translate } from '@/lib/i18n';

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

/**
 * Root-only space: create and rename clans, and manage password-only accounts
 * together with the clans each account may open.
 */
export function RootConsole({
  locale,
  currentClanId,
  onOpenClan,
  onClansChanged,
}: {
  locale: Locale;
  currentClanId: string | null;
  onOpenClan: (clanId: string) => void;
  onClansChanged: () => void;
}) {
  const [clans, setClans] = useState<RootClan[]>([]);
  const [accounts, setAccounts] = useState<RootAccount[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [newClanName, setNewClanName] = useState('');
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(
    null,
  );
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const [nextClans, nextAccounts] = await Promise.all([
      listRootClans(),
      listRootAccounts(),
    ]);
    setClans(nextClans);
    setAccounts(nextAccounts);
    setLoaded(true);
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

  async function run(action: () => Promise<unknown>, clansChanged = false) {
    setPending(true);
    setError('');
    try {
      await action();
      await refresh();
      if (clansChanged) onClansChanged();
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
    if (await run(() => createRootClan(newClanName), true)) setNewClanName('');
  }

  async function saveRename(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!renaming) return;
    const { id, name } = renaming;
    if (await run(() => renameRootClan(id, name), true)) setRenaming(null);
  }

  function removeClan(clan: RootClan) {
    const message = translate(locale, 'rootDeleteClanConfirm', {
      name: clan.name,
      members: clan.memberCount,
      events: clan.eventCount,
    });
    if (!window.confirm(message)) return;
    void run(() => deleteRootClan(clan.id), true);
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

  const clanName = (id: string) =>
    clans.find((clan) => clan.id === id)?.name ?? id;

  return (
    <div className="root-console">
      {error && (
        <p className="admin-error" role="alert">
          {error}
        </p>
      )}
      <section aria-labelledby="root-clans-heading" className="root-section">
        <h3 id="root-clans-heading">
          <UsersRound aria-hidden="true" />
          {translate(locale, 'rootClans')}
        </h3>
        {loaded && clans.length === 0 && (
          <p>{translate(locale, 'rootNoClans')}</p>
        )}
        <ul className="root-list">
          {clans.map((clan) => (
            <li key={clan.id} className="root-list__item">
              {renaming?.id === clan.id ? (
                <form className="root-inline-form" onSubmit={saveRename}>
                  <label className="sr-only" htmlFor={`rename-${clan.id}`}>
                    {translate(locale, 'rootClanName')}
                  </label>
                  <Input
                    id={`rename-${clan.id}`}
                    required
                    maxLength={120}
                    value={renaming.name}
                    disabled={pending}
                    onChange={(event) =>
                      setRenaming({ id: clan.id, name: event.target.value })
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
                <>
                  <div className="root-list__text">
                    <strong>{clan.name}</strong>
                    <small>
                      {translate(locale, 'rootClanStats', {
                        members: clan.memberCount,
                        accounts: clan.accountCount,
                      })}
                    </small>
                    {clan.name === DEFAULT_CLAN_PLACEHOLDER_NAME && (
                      <small>{translate(locale, 'rootClanNameHint')}</small>
                    )}
                  </div>
                  <div className="root-list__actions">
                    {clan.id === currentClanId ? (
                      <span className="root-list__current">
                        {translate(locale, 'rootCurrentClan')}
                      </span>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        disabled={pending}
                        onClick={() => onOpenClan(clan.id)}
                      >
                        {translate(locale, 'rootOpenClan')}
                      </Button>
                    )}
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
                </>
              )}
            </li>
          ))}
        </ul>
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
      </section>

      <section aria-labelledby="root-accounts-heading" className="root-section">
        <h3 id="root-accounts-heading">
          <KeyRound aria-hidden="true" />
          {translate(locale, 'rootAccounts')}
        </h3>
        {loaded && accounts.length === 0 && (
          <p>{translate(locale, 'rootNoAccounts')}</p>
        )}
        <ul className="root-list">
          {accounts.map((account) =>
            editingAccountId === account.id ? (
              <li
                key={account.id}
                className="root-list__item root-list__item--form"
              >
                <AccountForm
                  account={account}
                  clans={clans}
                  pending={pending}
                  locale={locale}
                  onCancel={() => setEditingAccountId(null)}
                  onSubmit={async (input) => {
                    const saved = await run(() =>
                      updateRootAccount(account.id, {
                        name: input.name,
                        clanIds: input.clanIds,
                        ...(input.password ? { password: input.password } : {}),
                      }),
                    );
                    if (saved) setEditingAccountId(null);
                    return saved;
                  }}
                />
              </li>
            ) : (
              <li key={account.id} className="root-list__item">
                <div className="root-list__text">
                  <strong>{account.name}</strong>
                  <small>
                    {account.clanIds.length > 0
                      ? account.clanIds.map(clanName).join(', ')
                      : translate(locale, 'rootAccountNoClans')}
                  </small>
                </div>
                <div className="root-list__actions">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={() => setEditingAccountId(account.id)}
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
              </li>
            ),
          )}
        </ul>
        <h4>{translate(locale, 'rootAddAccount')}</h4>
        <AccountForm
          key={`new-${accounts.length}`}
          account={null}
          clans={clans}
          pending={pending}
          locale={locale}
          onSubmit={(input) => run(() => createRootAccount(input))}
        />
      </section>
    </div>
  );
}
