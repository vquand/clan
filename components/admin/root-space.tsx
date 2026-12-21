'use client';

import Image from 'next/image';
import {
  BookOpen,
  Bot,
  Copy,
  ImageUp,
  KeyRound,
  Landmark,
  LogOut,
  Pencil,
  PlugZap,
  Plus,
  Trash2,
  UsersRound,
} from 'lucide-react';
import type { SubmitEvent } from 'react';
import { useEffect, useState } from 'react';

import { RootClanEditor } from '@/components/admin/root-clan-editor';
import { ThemeToggle } from '@/components/theme-toggle';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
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
import {
  adminErrorMessage,
  createRootAccount,
  createRootApiKey,
  createRootClan,
  deleteRootAccount,
  deleteRootApiKey,
  deleteRootClan,
  disconnectRootAgent,
  listRootAccounts,
  getRootApiKey,
  listRootAgents,
  listRootClans,
  updateRootClan,
  updateRootAccount,
} from '@/lib/admin-api';
import type {
  RootAccount,
  RootAgent,
  RootAgentList,
  RootApiKeyStatus,
  RootClan,
} from '@/lib/admin-contract';
import {
  clanPath,
  rootPath,
  type RootTab,
  type RootView,
} from '@/lib/clan-api';
import { useDocumentHead } from '@/hooks/use-document-head';
import { compressAvatarImage } from '@/lib/avatar-image';
import { fuzzyMatch } from '@/lib/utils';
import { LANGUAGE_NAMES, LOCALES, type Locale, translate } from '@/lib/i18n';

const NO_AGENTS: RootAgentList = { enabled: false, endpoint: null, agents: [] };

/** The agents list fails alone, so a KV outage does not lock root out of the other tabs. */
function loadAgents() {
  return listRootAgents().then(
    (list) => ({ list, error: null as unknown }),
    (error: unknown) => ({ list: NO_AGENTS, error }),
  );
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
 * Root-only desktop workspace: clans and accounts as tables, and one clan's
 * editor at `/root/clan/<id>/edit`. The public archive stays read-only.
 */
export function RootSpace({
  view,
  locale,
  onLocaleChange: setLocale,
  onNavigate,
  onSignOut,
}: {
  view: RootView;
  locale: Locale;
  onLocaleChange: (locale: Locale) => void;
  /** Pushes a new path and loads its view. */
  onNavigate: (path: string) => void;
  onSignOut: () => Promise<void>;
}) {
  const [tab, setTabState] = useState<RootTab | 'clan'>(view.tab);
  const editClanId = view.tab === 'clan' ? view.clanId : null;
  function setTab(value: RootTab) {
    if (editClanId) {
      onNavigate(rootPath({ tab: value }));
      return;
    }
    setTabState(value);
    window.history.replaceState(null, '', rootPath({ tab: value }));
  }
  const [clans, setClans] = useState<RootClan[]>([]);
  const [accounts, setAccounts] = useState<RootAccount[]>([]);
  const [apiKey, setApiKey] = useState<RootApiKeyStatus>({ createdAt: null });
  const [agentsError, setAgentsError] = useState<unknown>(null);
  const [agents, setAgents] = useState<RootAgentList>(NO_AGENTS);
  /** A key just made: shown once in a dialog. */
  const [newKey, setNewKey] = useState<{ key: string; copied: boolean } | null>(
    null,
  );
  const [loaded, setLoaded] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [newClanName, setNewClanName] = useState<string | null>(null);
  const [clanQuery, setClanQuery] = useState('');
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(
    null,
  );
  const [accountDialog, setAccountDialog] = useState<{
    account: RootAccount | null;
  } | null>(null);

  useEffect(() => {
    document.documentElement.dataset.appReady = 'true';
    return () => {
      delete document.documentElement.dataset.appReady;
    };
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      listRootClans(),
      listRootAccounts(),
      getRootApiKey(),
      loadAgents(),
    ])
      .then(([nextClans, nextAccounts, nextKey, nextAgents]) => {
        if (!active) return;
        setClans(nextClans);
        setAccounts(nextAccounts);
        setApiKey(nextKey);
        setAgents(nextAgents.list);
        setAgentsError(nextAgents.error);
        setLoaded(true);
      })
      .catch((caught: unknown) => {
        if (active) setError(caught);
      });
    return () => {
      active = false;
    };
  }, []);

  async function refresh() {
    const [nextClans, nextAccounts, nextKey, nextAgents] = await Promise.all([
      listRootClans(),
      listRootAccounts(),
      getRootApiKey(),
      loadAgents(),
    ]);
    setClans(nextClans);
    setAccounts(nextAccounts);
    setApiKey(nextKey);
    setAgents(nextAgents.list);
    setAgentsError(nextAgents.error);
  }

  async function run(action: () => Promise<unknown>) {
    setPending(true);
    setError(null);
    try {
      await action();
      await refresh();
      return true;
    } catch (caught) {
      setError(caught);
      return false;
    } finally {
      setPending(false);
    }
  }

  async function addClan(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (newClanName === null) return;
    if (await run(() => createRootClan(newClanName))) setNewClanName(null);
  }

  async function saveRename(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!renaming) return;
    const { id, name } = renaming;
    if (await run(() => updateRootClan(id, { name }))) setRenaming(null);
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

  async function makeKey() {
    if (
      apiKey.createdAt &&
      !window.confirm(translate(locale, 'rootRegenerateKeyConfirm'))
    )
      return;
    let key = '';
    if (
      await run(async () => {
        key = (await createRootApiKey()).key ?? '';
      })
    )
      setNewKey({ key, copied: false });
  }

  function revokeKey() {
    if (!window.confirm(translate(locale, 'rootDeleteKeyConfirm'))) return;
    void run(() => deleteRootApiKey());
  }

  function disconnectAgent(agent: RootAgent) {
    if (
      !window.confirm(
        translate(locale, 'rootDisconnectAgentConfirm', {
          name: agent.clientName,
        }),
      )
    )
      return;
    void run(() => disconnectRootAgent(agent.id, agent.userId));
  }

  const clanName = (id: string) =>
    clans.find((clan) => clan.id === id)?.name ?? id;
  const visibleClans = clans.filter((clan) => fuzzyMatch(clan.name, clanQuery));

  const tabs: { value: RootTab; label: string; icon: typeof UsersRound }[] = [
    { value: 'clans', label: translate(locale, 'rootClans'), icon: Landmark },
    {
      value: 'accounts',
      label: translate(locale, 'rootAccounts'),
      icon: KeyRound,
    },
    { value: 'keys', label: translate(locale, 'rootKeys'), icon: Bot },
    { value: 'agents', label: translate(locale, 'rootAgents'), icon: PlugZap },
  ];

  useDocumentHead(translate(locale, 'rootSpaceTitle'));

  return (
    <main className="archive-shell root-space">
      <header className="root-space__header">
        <div>
          <h1>{translate(locale, 'rootSpaceTitle')}</h1>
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
            onClick={() => onNavigate('/')}
          >
            <BookOpen aria-hidden="true" />
            {translate(locale, 'rootOpenArchives')}
          </Button>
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

      {error !== null && (
        <p className="admin-error admin-error--banner" role="alert">
          {adminErrorMessage(error, locale)}
        </p>
      )}

      {tab === 'clans' && (
        <section className="root-panel" aria-labelledby="root-clans-heading">
          <div className="root-panel__bar">
            <h2 id="root-clans-heading">{translate(locale, 'rootClans')}</h2>
            <label className="sr-only" htmlFor="root-clan-search">
              {translate(locale, 'rootSearchClans')}
            </label>
            <Input
              id="root-clan-search"
              type="search"
              className="root-clan-search"
              placeholder={translate(locale, 'rootSearchClans')}
              value={clanQuery}
              onChange={(event) => setClanQuery(event.target.value)}
            />
            <Button
              type="button"
              disabled={pending}
              onClick={() => {
                setError(null);
                setNewClanName('');
              }}
            >
              <Plus aria-hidden="true" />
              {translate(locale, 'rootAddClan')}
            </Button>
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
              {loaded && clans.length > 0 && visibleClans.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5}>
                    {translate(locale, 'rootNoClanMatch')}
                  </TableCell>
                </TableRow>
              )}
              {visibleClans.map((clan) => (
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
                      <div className="root-grid__name root-grid__name--clan">
                        <Image
                          className="root-clan-avatar"
                          width={64}
                          height={64}
                          unoptimized
                          src={clan.avatarImageUrl ?? '/clan-emblem.png'}
                          alt=""
                        />
                        <strong>{clan.name}</strong>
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
                      {/* the title sits on a wrapper: a disabled Button ignores hover */}
                      <span
                        title={
                          clan.memberCount < 2
                            ? translate(locale, 'rootViewArchiveNeedsMembers')
                            : undefined
                        }
                      >
                        <Button
                          type="button"
                          size="sm"
                          // Readers see a clan only from two members on (readableClans).
                          disabled={pending || clan.memberCount < 2}
                          onClick={() => onNavigate(clanPath(clan.id))}
                        >
                          <BookOpen aria-hidden="true" />
                          {translate(locale, 'rootViewArchive')}
                        </Button>
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={() =>
                          onNavigate(rootPath({ tab: 'clan', clanId: clan.id }))
                        }
                      >
                        <Pencil aria-hidden="true" />
                        {translate(locale, 'rootEditClan')}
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
                      <label
                        className={buttonVariants({
                          variant: 'outline',
                          size: 'sm',
                        })}
                        aria-disabled={pending || undefined}
                      >
                        <ImageUp aria-hidden="true" />
                        {translate(locale, 'rootClanAvatar')}
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          className="sr-only"
                          disabled={pending}
                          aria-label={`${translate(locale, 'rootClanAvatar')}: ${clan.name}`}
                          onChange={(event) => {
                            const file = event.target.files?.[0];
                            event.target.value = '';
                            if (!file) return;
                            void run(async () =>
                              updateRootClan(clan.id, {
                                avatarImageUrl: await compressAvatarImage(file),
                              }),
                            );
                          }}
                        />
                      </label>
                      {clan.avatarImageUrl && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={pending}
                          onClick={() =>
                            void run(() =>
                              updateRootClan(clan.id, { avatarImageUrl: null }),
                            )
                          }
                        >
                          {translate(locale, 'rootRemoveAvatar')}
                        </Button>
                      )}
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

      {editClanId && (
        <RootClanEditor
          clanId={editClanId}
          clanName={loaded ? clanName(editClanId) : ''}
          locale={locale}
        />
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

      {tab === 'keys' && (
        <section className="root-panel" aria-labelledby="root-keys-heading">
          <div className="root-panel__bar">
            <h2 id="root-keys-heading">{translate(locale, 'rootKeys')}</h2>
            <div className="root-list__actions">
              <Button
                type="button"
                disabled={pending || !loaded}
                onClick={() => void makeKey()}
              >
                <Plus aria-hidden="true" />
                {translate(
                  locale,
                  apiKey.createdAt ? 'rootRegenerateKey' : 'rootAddKey',
                )}
              </Button>
              {apiKey.createdAt && (
                <Button
                  type="button"
                  variant="destructive"
                  disabled={pending}
                  onClick={revokeKey}
                >
                  <Trash2 aria-hidden="true" />
                  {translate(locale, 'rootRevokeKey')}
                </Button>
              )}
            </div>
          </div>
          {loaded && (
            <p>
              {apiKey.createdAt
                ? translate(locale, 'rootKeyCreatedOn', {
                    date: apiKey.createdAt.slice(0, 10),
                  })
                : translate(locale, 'rootNoKeys')}
            </p>
          )}
        </section>
      )}

      {tab === 'agents' && (
        <section className="root-panel" aria-labelledby="root-agents-heading">
          <div className="root-panel__bar">
            <h2 id="root-agents-heading">{translate(locale, 'rootAgents')}</h2>
          </div>
          {agentsError !== null && (
            <p className="admin-error" role="alert">
              {adminErrorMessage(agentsError, locale)}
            </p>
          )}
          {loaded && agentsError === null && (
            <p>
              {agents.enabled
                ? translate(locale, 'rootAgentsIntro', {
                    endpoint: agents.endpoint ?? '',
                  })
                : translate(locale, 'rootAgentsOff')}
            </p>
          )}
          {agents.enabled && (
            <Table className="root-grid">
              <TableHeader>
                <TableRow>
                  <TableHead>{translate(locale, 'rootAgentName')}</TableHead>
                  <TableHead>{translate(locale, 'rootAgentUser')}</TableHead>
                  <TableHead>{translate(locale, 'rootAgentAccess')}</TableHead>
                  <TableHead>
                    {translate(locale, 'rootAgentConnected')}
                  </TableHead>
                  <TableHead className="root-grid__actions">
                    {translate(locale, 'colActions')}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {agents.agents.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={5}>
                      {translate(locale, 'rootNoAgents')}
                    </TableCell>
                  </TableRow>
                )}
                {agents.agents.map((agent) => (
                  <TableRow key={`${agent.userId}:${agent.id}`}>
                    <TableCell>
                      <strong>{agent.clientName}</strong>
                      {(agent.clientDomain ?? agent.redirectHost) && (
                        <>
                          <br />
                          <small>
                            {agent.clientDomain ??
                              translate(locale, 'rootAgentSentTo', {
                                host: agent.redirectHost ?? '',
                              })}
                          </small>
                        </>
                      )}
                    </TableCell>
                    <TableCell>
                      {agent.userRole === 'root' ? 'root' : agent.userName}
                    </TableCell>
                    <TableCell>
                      {translate(
                        locale,
                        agent.scope.includes('clan:write')
                          ? 'rootAgentWrite'
                          : 'rootAgentRead',
                      )}
                    </TableCell>
                    <TableCell>{agent.createdAt.slice(0, 10)}</TableCell>
                    <TableCell className="root-grid__actions">
                      <div className="root-list__actions">
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          disabled={pending}
                          onClick={() => disconnectAgent(agent)}
                        >
                          {translate(locale, 'rootDisconnectAgent')}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </section>
      )}

      <Dialog
        open={newKey !== null}
        onOpenChange={(open) => {
          if (!open) setNewKey(null);
        }}
      >
        <DialogContent className="admin-dialog admin-dialog--compact">
          <DialogHeader>
            <DialogTitle>{translate(locale, 'rootKeys')}</DialogTitle>
          </DialogHeader>
          {newKey && (
            <div className="admin-form">
              <p>{translate(locale, 'rootKeyOnce')}</p>
              <Input
                readOnly
                aria-label={translate(locale, 'rootKeys')}
                value={newKey.key}
                onFocus={(event) => event.target.select()}
              />
              <div className="admin-form-actions">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    void navigator.clipboard
                      ?.writeText(newKey.key)
                      .then(() => setNewKey({ ...newKey, copied: true }))
                  }
                >
                  <Copy aria-hidden="true" />
                  {translate(
                    locale,
                    newKey.copied ? 'rootKeyCopied' : 'rootKeyCopy',
                  )}
                </Button>
                <Button type="button" onClick={() => setNewKey(null)}>
                  {translate(locale, 'rootDone')}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={newClanName !== null}
        onOpenChange={(open) => {
          if (!open) setNewClanName(null);
        }}
      >
        <DialogContent className="admin-dialog admin-dialog--compact">
          <DialogHeader>
            <DialogTitle>{translate(locale, 'rootAddClan')}</DialogTitle>
          </DialogHeader>
          <form className="admin-form" onSubmit={addClan}>
            {error !== null && (
              <p className="admin-error" role="alert">
                {adminErrorMessage(error, locale)}
              </p>
            )}
            <div className="admin-field">
              <label htmlFor="root-new-clan">
                {translate(locale, 'rootClanName')} *
              </label>
              <Input
                id="root-new-clan"
                required
                maxLength={120}
                value={newClanName ?? ''}
                disabled={pending}
                onChange={(event) => setNewClanName(event.target.value)}
              />
            </div>
            <div className="admin-form-actions">
              <Button
                type="button"
                variant="outline"
                onClick={() => setNewClanName(null)}
                disabled={pending}
              >
                {translate(locale, 'rootCancel')}
              </Button>
              <Button type="submit" disabled={pending}>
                <Plus aria-hidden="true" />
                {translate(locale, 'rootAddClan')}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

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
    </main>
  );
}
