# Clan Archive

A mobile-first family archive with member profiles, a family tree, a solar/lunar calendar, Vietnamese, English, and French interfaces, and a protected root space for editing.

Production runs entirely on Cloudflare: Workers Static Assets serves the static Vinext frontend, the same Worker serves `/api/*`, and D1 stores the relational archive. Passwords are Worker secrets; the browser receives HttpOnly session cookies. Private data never belongs in the repository or static build.

See [the Cloudflare migration and setup guide](docs/cloudflare-migration.md) for account resources, the Neon transfer, deployment, verification, and rollback.

The [API reference](docs/api.md) lists every endpoint, including the agent API: a root API key that lets an AI agent list clans and manage their members. AI agents can also connect as an MCP server with OAuth sign-in; see [AI agents (MCP)](#ai-agents-mcp).

## Local development

Use Node.js 22.12 or newer within the 22.x release line.

```bash
npm ci
cp .env.example .env
cp .dev.vars.example .dev.vars
npm run build
npm run db:migrate
mkdir -p work
npm run db:seed -- work/demo.sql
npx wrangler --config wrangler.worker.jsonc d1 execute DB --local --file work/demo.sql
npm run dev:worker
```

Open `http://localhost:8787` for the built frontend and real local D1 backend. Local credentials are in `.dev.vars`. Wrangler keeps the local D1 database separate from the production binding in `wrangler.worker.jsonc`. Local commands never write to remote D1 unless `--remote` is explicit.

For frontend hot reload, also run `npm run dev` and open its printed address. Vite proxies `/api` to the local Worker on port 8787. Rebuild before checking changes on the Worker address. `CLAN_DISPLAY_NAME` in `.env` controls the public family name at build time.

For a standalone, read-only sample frontend, run `CLAN_DEMO=true npm run dev`. `npm run start:api` retains the old Node demo API for compatibility tests; production uses `server/worker.mjs` and D1.

## Calendar subscription (iOS Calendar)

The Calendar tab has an "Add to iPhone Calendar" button. It opens a `webcal://` link that iOS turns into a subscribed calendar, so every death anniversary and clan event appears in the built-in Calendar app with alerts (3 days before at 09:00, the day before at 09:00, and the day itself at 08:00). The feed covers one year back and three years ahead, includes lunar dates converted to solar dates, and refreshes about every 12 hours.

Calendar apps cannot send login cookies, so the link carries a signed token: `GET /api/calendar/link?clan=<id>` (login required) returns `/api/calendar/<token>.ics` for that clan. Anyone holding the link can read the calendar, so share it only with family. Links issued to an account stop working when root removes that clan from the account or deletes it. Changing `ADMIN_SESSION_SECRET` invalidates account and root links; changing `GUEST_PASSWORD` invalidates legacy shared-password links. Pass `?lang=vi|en|fr` to change the feed language.

## Root, clans and accounts

The archive holds several clans. The admin account (`ADMIN_USERNAME` / `ADMIN_PASSWORD`) is **root**: it opens every clan, edits members, events and locations, and manages clans and accounts in the **root space** (**Không gian root**). Root signs in with **Đăng nhập root** on the sign-in screen or at the bottom of an archive; in an archive, **Về không gian root** goes back.

- **Pages.** `/` lists the clans the viewer may open, or opens the clan straight away when there is only one. `/clan/<id>` is one clan's read-only archive. `/root` (same as `/root/clans`), `/root/accounts`, `/root/keys` and `/root/agents` are the root space's tabs, and `/root/clan/<id>/edit` is root's editor for one clan, with sections for members, sibling order, events and locations. Other `/root/...` paths show the 404 page.

- **Clans.** Root creates, renames and deletes clans. Deleting a clan removes its members, events and locations and cannot be undone. Readers, including root in the archive, see a clan only once it has at least two members; root fills a new clan in its editor first. Name a clan by its family name (for example `Đỗ Văn`); the title then reads "Họ Đỗ Văn". Migration `0002_multi_clan.sql` moves all existing records into one clan named `Default clan`, which keeps showing `CLAN_DISPLAY_NAME` until root renames it.
- **Member CRUD is root-only.** Root edits a clan in its editor (**Chỉnh sửa** on the clan's row); the archive itself is read-only for everyone. The clan picker in an archive's header switches clans. A person can be shared into several clans as one record (see *People in more than one clan* in [the API reference](docs/api.md)). A clan shows only the parent and spouse links among its own people. Each clan has its own clan head and location names.
- **Accounts.** Root creates accounts that sign in with a password only, on the normal family-password screen, and chooses which clans each account can open. An account sees only those clans and can switch between them in the header. Passwords need at least eight characters and must differ between accounts, because the password alone identifies the account. A new password or a deleted account signs that account out everywhere; removing a clan from an account takes effect on its next request and also stops that account's calendar feed for the clan.
- Account passwords are stored as an HMAC keyed by `ADMIN_SESSION_SECRET` (or `ADMIN_PASSWORD` when no separate secret is set). Changing that secret invalidates every account password, so root must set new ones.
- There is no shared family password any more. The old `GUEST_PASSWORD` becomes the account **Khách**, with that password and the original `Default clan`. The account is created the first time someone signs in with the old password or opens the site with an old shared-password cookie, so nobody has to sign in again. Root manages Khách like any other account. Changing its password also signs out the old cookies. To shut out the old password, change Khách's password; do not delete Khách. While `GUEST_PASSWORD` is set, a deleted Khách comes back the next time someone signs in with the old password, opens the site with an old cookie or loads an old calendar link. Remove the secret once everyone has moved to their own account. Removing the secret also stops every calendar link made with the old shared password, so ask relatives to copy a new link while signed in as Khách first. Khách needs `ADMIN_USERNAME` and `ADMIN_PASSWORD` to be set; without them, a site with a database no longer accepts the old password. Without a database, the demo still uses `GUEST_PASSWORD` as a shared password.

The Cloudflare deploy workflow applies the migration (`npm run db:migrate:remote`) before it deploys the Worker.

## AI agents (MCP)

The Worker can serve a remote [MCP](https://modelcontextprotocol.io) server at `/mcp`, so AI agents such as Claude, Claude Code, Cursor or ChatGPT can read and edit the archive. It uses Cloudflare's Agents SDK (`createMcpHandler`, stateless, so any number of agents can connect at once) and Cloudflare's [Workers OAuth Provider](https://github.com/cloudflare/workers-oauth-provider) for sign-in. Agents sign in with OAuth; the root API key still works as a fallback.

### Tools

| Tool | Who | Does |
|---|---|---|
| `whoami` | everyone | Who the connection acts for and whether it can edit. |
| `list_clans` | everyone | Clans this connection can open, with IDs. |
| `search_members`, `get_member` | everyone | Find members by name (accent-insensitive) or read one. |
| `list_events`, `get_event`, `list_locations` | everyone | A clan's events and saved locations. |
| `create_clan`, `update_clan`, `delete_clan` | root with edit access | Clan CRUD. |
| `create_member`, `update_member`, `delete_member`, `share_member` | root with edit access | Member CRUD, and sharing a person into another clan. |
| `create_event`, `update_event`, `delete_event` | root with edit access | Event CRUD. |

The tools call the same functions as the web API, so they check the same fields, relationships and clan-head rules; the fields are listed in [the API reference](docs/api.md#member-fields). Permissions follow the web app:

- **Root** reads and edits every clan, if it ticked edit access when it connected.
- **Accounts** only read, and only the clans root gave them that have at least two members. Write tools are not offered to them.
- Every request checks the grant again. Removing a clan from an account, giving the account a new password, deleting it, changing `ADMIN_USERNAME` or `ADMIN_SESSION_SECRET`, or revoking the API key takes effect on the agent's next call. Disconnecting the agent in **Root space → AI agents** removes its tokens from KV, which can take up to a minute to reach every Cloudflare location.

### The OAuth flow

1. The agent calls `/mcp` without a token and gets `401` with a link to `/.well-known/oauth-protected-resource/mcp`, which names this site as the authorization server.
2. The agent registers itself at `/oauth/register` (dynamic client registration), or uses a Client ID Metadata Document URL as its client ID.
3. The agent opens `/authorize` in the person's browser. The page shows the agent's name and where its tokens will go, and asks the person to sign in: root with `ADMIN_USERNAME` and `ADMIN_PASSWORD`, or an account with its password only. The person chooses whether to allow editing (root only) and presses **Cho phép** (Allow) or **Từ chối** (Deny). Failed sign-ins are rate-limited per IP like the web login.
4. The agent trades the code for tokens at `/oauth/token` with PKCE. Access tokens last one hour; refresh tokens last 30 days.
5. The agent calls `/mcp` with `Authorization: Bearer <token>`.

Scopes: `clan:read` and `clan:write`. Tokens are bound to `MCP_RESOURCE` and are stored only as hashes in the `OAUTH_KV` namespace.

Root sees every connected agent in **Root space → AI agents** (`/root/agents`): the agent's name, who signed in, its access and when it connected, with **Ngắt kết nối** (Disconnect) to revoke it. Agents that use the API key are not listed there.

### Turn it on

MCP stays off, and `/mcp`, `/authorize`, `/oauth/*` and `/.well-known/oauth-*` return `404 MCP_NOT_CONFIGURED`, until both of these are set:

1. **`OAUTH_KV`**: `wrangler.worker.jsonc` binds a KV namespace with no ID, and Wrangler creates it on the next deploy. A deploy from your own machine (`npm run deploy`, after `npx wrangler login`) can create it. The GitHub Actions token also needs **Workers KV Storage: Edit** for that. Or create it first with `npx wrangler kv namespace create OAUTH_KV --config wrangler.worker.jsonc` and put the printed `id` into the binding.
2. **`MCP_RESOURCE`**: the exact URL agents connect to, ending in `/mcp`, such as `https://dovan.<your-subdomain>.workers.dev/mcp` or `https://<your-domain>/mcp`. Every token is bound to it, so use the address agents will use. Set it with `npx wrangler secret put MCP_RESOURCE --config wrangler.worker.jsonc`.

For local testing, add `MCP_RESOURCE=http://localhost:8787/mcp` to `.dev.vars`; `npm run dev:worker` simulates KV locally.

### Connect an agent

- **Claude** (claude.ai or the desktop app): **Settings → Connectors → Add custom connector**, paste the `MCP_RESOURCE` URL, then sign in on the page that opens.
- **Claude Code**: `claude mcp add --transport http clan https://<your-domain>/mcp`, then run `/mcp` in Claude Code and choose the server to sign in.
- **Other clients**: any client that supports Streamable HTTP with OAuth. For a quick look, run `npx @modelcontextprotocol/inspector` and connect to the URL.
- **API key fallback**: clients that cannot do OAuth can send the root API key from **Root space → API keys** as a header, for example `claude mcp add --transport http clan https://<your-domain>/mcp --header "Authorization: Bearer clan_…"`. The key acts as root with edit access.

## Privacy and data

The repository contains fictional samples only. Readers sign in with their account password and receive a 30-day HttpOnly cookie. Admins use `ADMIN_USERNAME` and `ADMIN_PASSWORD`, with an eight-hour signed session. Configure a separate random `ADMIN_SESSION_SECRET` in production. Missing guest configuration fails closed.

All browser API calls stay on the same origin. API responses use `Cache-Control: no-store`; the service worker excludes `/api/*`. The existing offline cache stores archive data on a device after a successful authorized load. The [PWA specification](docs/specs/pwa.md) describes that behavior.

New data imports can use `CLAN_DATA_FILE=/private/path/clan.json npm run db:seed -- /private/path/seed.sql`. Import this SQL into a new, empty D1 database. It adds the default lunar observances and generates UUIDs for sample/import keys. It never deletes existing data. Use the raw Neon snapshot path in the migration guide to preserve existing production UUIDs, timestamps, flags, and all other columns.

D1 migrations live in `db/d1-migrations/`. The PostgreSQL migration history and legacy migration/seed scripts remain for source-system audit and rollback. They are not deployed or run against D1.

### Dataset shape

The root JSON object contains `members` and `events` arrays. The complete fictional example is in [`examples/clan-data.example.json`](examples/clan-data.example.json).

Required member fields (birth year and life status are optional when not recorded):

```json
{
  "id": "unique-id",
  "fullName": "Full name",
  "gender": "male | female | other",
  "generation": 1,
  "branch": "Branch name",
  "birthYear": 1950,
  "status": "living | deceased | unknown",
  "parentIds": [],
  "spouseIds": []
}
```

Omit `status` when the life status has not been entered. Use `unknown` only
when an administrator explicitly records that the family has no current
contact or specific information.

Optional member fields include `familiarName`, `birthDate`, `siblingOrder`, `deathYear`, `deathDate`, `ageAtDeath`, `ageAtDeathQualifier`, `deathAnniversaryLunar`, `hometown`, `residence`, and `biography`. `siblingOrder` is an oldest-to-youngest rank used when a sibling group has incomplete birth records; the sibling-order section of the clan editor writes the complete group. Updating one member's rank automatically shifts the affected siblings and keeps the group numbered consecutively. Without a complete manual order, the tree uses exact birth date, then birth year. Use `ageAtDeathQualifier` with `exact`, `approximately`, or `under` when the recorded age is qualified. Spouse references must be declared in both member records.

Saving a member's `deathAnniversaryLunar` automatically adds an annual lunar
death anniversary to the calendar and event reminders. No separate event record
or yearly setup is needed. Editing or clearing the member's anniversary updates
the automatic event; explicitly living members are excluded. Root edits these
dates in the member form of the clan editor. An existing annual lunar death-anniversary
event linked to the same member on the same lunar date is used instead, retaining
its location and any checked solar dates. Other events on that date still appear.

Lunar dates use the Vietnamese calendar (UTC+7) and the existing preference for
the leap-month occurrence when a month repeats. A day-30 death anniversary falls
on day 29 when that lunar month has only 29 days. The calendar and reminders
include late lunar months in the correct Gregorian year, including tháng Chạp
anniversaries in January or February.

Required event fields:

```json
{
  "id": "unique-event-id",
  "title": "Event title",
  "type": "death-anniversary | clan-ceremony | gathering",
  "calendar": "solar | lunar",
  "day": 18,
  "month": 4,
  "recurrence": "annual | once",
  "relatedMemberIds": [],
  "location": "Location"
}
```

Lunar event solar dates are calculated automatically. Optional `solarDates`
override the calculation for a lunar year when the family has checked a date:

```json
{
  "solarDates": {
    "2026": "2026-04-28",
    "2027": "2027-04-18"
  }
}
```

## Internationalization

Vietnamese is the deterministic default on every new page load. Visitors can switch the application interface to English or French from the header. The document language and locale-aware dates update with the selection.

Interface translations live in [`lib/i18n.ts`](lib/i18n.ts). Names, biographies, locations, branch names, and event titles come from the clan dataset and are displayed as authored; translate those values in the dataset if desired.

## Accessibility and mobile support

The base CSS targets mobile screens first. Layouts expand at `581px` and `821px`, while the family tree remains horizontally navigable on narrow screens. Controls use native buttons and selects, visible focus states, accessible names, and touch targets of at least 44 CSS pixels.

Visitors can choose standard, large, or extra-large text. The setting changes the root type scale so rem-based text and controls grow together, and it is saved under `clan-reading-size` in local storage. No user account or server-side preference storage is involved.

### Install as an app

The production frontend is an installable PWA. It must be served over HTTPS
(localhost is also supported for testing). On iPhone or iPad, open the archive
in Safari, tap **Share**, choose **Add to Home Screen**, and enable **Open as
Web App** when that option is shown. On Android, open the archive in Chrome,
then choose **Install app** or **Add to Home screen** from the browser menu.

The installed app caches its static shell and branded icons for faster reopen.
Page loads try the network first, so a new deployment shows at once; the saved
page is the fallback when there is no connection or the network takes longer
than 1.5 seconds. Only an HTML page replaces
the saved page. The first visit still needs the network. Offline, the app shows
the last clan opened and the clan list from the last online visit; signing out, or
losing access to the archive, removes that offline copy from the device. Clan API requests, guest/admin
sessions, and all data mutations remain network-only and are never cached by
the service worker.

## Development commands

```bash
npm test                  # unit and SQLite-backed Worker integration tests
npm run test:browser      # required desktop and mobile Playwright tests
npm run validate:data     # validate sample or CLAN_DATA_FILE records
npm run db:migrate        # migrate local D1
npm run db:migrate:remote # migrate remote D1; requires Cloudflare login
npm run db:seed -- /private/path/new-seed.sql
npm run lint
npx tsc --noEmit
npm run build             # static production export
npm run deploy:check      # bundle Worker and validate bindings without deploying
npm run deploy            # build and deploy Worker + static assets
```

## Contributing

Keep contributions free of real personal data. Add tests for changed behavior, run the checks above, and provide Vietnamese, English, and French translations for interface messages.

## License

[MIT](LICENSE)
