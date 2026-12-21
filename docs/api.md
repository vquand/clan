# Clan API reference

This page lists every HTTP endpoint, so agents do not need to read the server code first. `server/api.mjs` routes all requests. `server/worker.mjs` runs it on Cloudflare with D1 as the database.

- Base URL: the site origin, for example `https://<your-domain>`. Locally it is `http://localhost:8787` (`npm run dev:worker`).
- Bodies and responses are JSON. Every response has `Cache-Control: no-store`.
- Errors look like `{ "error": { "code": "NOT_FOUND", "message": "Member not found", "details": { … } } }`. `details` is optional. 5xx errors hide the real message.
- On the Worker, a write request that sends an `Origin` header must be same-origin. Otherwise it gets `403 INVALID_ORIGIN`. Scripts such as curl send no `Origin` header, so this check does not affect them.

## Agent API (root API key)

Use this API to let an AI agent see every clan and create, read, update and delete their members.

### Get the key

1. Sign in as root, then open **Root space → API keys** (`/root/keys`).
2. Click **Create key**. Copy the key: it is shown only once. It looks like `clan_<43 characters>`.

There is one key for the whole site, and it acts as root for clans and members. **New key** replaces it, and the old key stops working at once. **Revoke** removes it. The server stores only a SHA-256 hash of the key.

Send the key in every request:

```
Authorization: Bearer clan_…
```

A missing, wrong or replaced key gets `401 UNAUTHENTICATED`.

### Clans

`GET /api/agent/clans` lists every clan, oldest first:

```json
[{ "id": "<uuid>", "name": "Đỗ Văn", "avatarImageUrl": "…", "memberCount": 42, "eventCount": 7, "accountCount": 2 }]
```

- `avatarImageUrl` appears only when the clan has one.
- `accountCount` is the number of reader accounts that can open the clan.

### Members of one clan

The clan ID from `/api/agent/clans` goes in the path. An unknown clan returns `404`. A clan ID that is not a UUID returns `422`.

| Method | Path | Does |
|---|---|---|
| GET | `/api/agent/clans/<clanId>/members?q=<name>&limit=<n>` | Searches members by name (fuzzy). With no `q`, it lists members. |
| GET | `/api/agent/clans/<clanId>/members/<id>` | Returns one member. |
| POST | `/api/agent/clans/<clanId>/members` | Creates a member and returns `201` with the member. |
| PATCH | `/api/agent/clans/<clanId>/members/<id>` | Updates the fields you send. Fields you leave out keep their values. |
| DELETE | `/api/agent/clans/<clanId>/members/<id>` | Deletes the member and returns `{ "deleted": true }`. |

Search response: `{ "total": <members in clan>, "members": [Member, …] }`.

- `limit` defaults to 20. The maximum is 500.
- Search ignores accents, case and `đ`/`d`, and it checks both `fullName` and `familiarName`. Best matches come first, in this order:
  1. The exact name.
  2. A name that contains the query.
  3. A name in which every query word starts a name word (`do tien` finds `Đỗ Văn Tiến`).
  4. A name that contains the query's letters in order (`dvt` finds `Đỗ Văn Tiến`).
- A member that belongs to another clan returns `404` on that clan's path, the same as an unknown ID.

### People in more than one clan

A person can belong to several clans as one shared record. This is useful for a daughter who married into another clan and appears in both her birth clan and her husband's. Editing her in either clan updates her everywhere.

`POST /api/agent/clans/<clanId>/shared-members` with `{ "memberId": "<id>", "clanRelation": "lineage" | "marriage" }` adds an existing person from another clan. It returns `201` with the member as this clan sees them.
- `409 ALREADY_IN_CLAN`: the person is already in this clan.
- `404`: the member ID is unknown.

How shared people behave:
- **Home clan.** Each person has one home clan, where they were first created. In any other clan, responses include `homeClanId`.
- **`clanRelation` is per clan.** The same woman can be `marriage` in her husband's clan and `lineage` in her birth clan. `PATCH` changes it only for the clan in the path.
- **Clan head.** A person can be clan head only in their home clan. Setting `isClanHead` or `isPreviousClanHead` from another clan returns `422`.
- **Parents and spouses show per clan.** A clan only shows links where both people are in that clan. A `PATCH` from one clan replaces only the links to people in that clan. Links to people in other clans stay.
  - Example: in Lê Đình, link Nguyệt to her parents. In Đỗ Văn, editing her spouse list leaves those parents in place.
- **Delete.** `DELETE` in a clan the person was shared into removes them from that clan only. `DELETE` in the home clan deletes the person from every clan. Deleting a clan also deletes its home members from the other clans they were shared into.
- **Member counts.** `memberCount` and the two-member reading rule count shared people too.

To share a family, do it in this order:
1. Share each person, top down.
2. `PATCH` the top person in the new clan to link the parents they have there.

Parent and spouse links among the shared people show automatically.

### Typical agent flow

```sh
KEY=clan_…; BASE=https://<your-domain>
AUTH="Authorization: Bearer $KEY"
# 1. Find the clan ID
curl -s "$BASE/api/agent/clans" -H "$AUTH"
CLAN=<clan id>
# 2. Find someone
curl -s "$BASE/api/agent/clans/$CLAN/members?q=nguyen%20van%20an" -H "$AUTH"
# 3. Add a child of the member found above
curl -s -X POST "$BASE/api/agent/clans/$CLAN/members" -H "$AUTH" \
  -H 'content-type: application/json' \
  -d '{"fullName":"Nguyễn Văn Bình","gender":"male","clanRelation":"lineage","parentIds":["<parent id>"],"spouseIds":[]}'
# 4. Fix one field
curl -s -X PATCH "$BASE/api/agent/clans/$CLAN/members/<id>" -H "$AUTH" \
  -H 'content-type: application/json' -d '{"birthYear":1950}'
```

Search before you create, so the clan does not get duplicate people. Link relatives by the IDs that search returns. Parents and spouses must be in the clan, either created there or shared in.

### Member fields

These fields are the same for agent and admin writes. `server/admin-validation.mjs` (`normalizeMemberInput`) checks them.

| Field | Type | Notes |
|---|---|---|
| `fullName` | string ≤ 240 | **Required on create.** |
| `gender` | `male` \| `female` \| `other` | **Required on create.** |
| `clanRelation` | `lineage` \| `marriage` | **Required on create.** `lineage` means born into the clan. `marriage` means married into it. |
| `parentIds` | string[] | Member IDs from the same clan. A member cannot be its own parent or spouse, and the parent links cannot form a loop. Sending this field replaces the whole list. |
| `spouseIds` | string[] | Member IDs from the same clan. Sending this field replaces the whole list. |
| `familiarName` | string ≤ 240 | Everyday name. |
| `birthYear`, `deathYear` | integer | |
| `birthDate`, `deathDate` | `YYYY-MM-DD` | |
| `siblingOrder` | integer | Position from oldest to youngest among siblings. |
| `status` | `living` \| `deceased` \| `unknown` | |
| `ageAtDeath` + `ageAtDeathQualifier` | integer 0–150 + `exact` \| `approximately` \| `under` | Send both or neither. |
| `deathAnniversaryLunarDay` + `deathAnniversaryLunarMonth` | 1–30 + 1–12 | Send both or neither. Responses return them as `deathAnniversaryLunar: { day, month }`. |
| `ageGroup` | `senior` | |
| `avatarStyle` | `default` \| `style-1` \| `style-2` \| `style-3` | |
| `avatarImageUrl` | string | An HTTP(S) or local path URL, or a JPEG/PNG/WebP data URL under 24 KB. |
| `isClanHead`, `isPreviousClanHead` | boolean | A member cannot be both. |
| `confirmClanHeadChange` | boolean | Write-only. See below. |
| `hometown`, `residence` | string | |
| `biography` | string ≤ 20000 | |

To clear an optional field, send `null` or `""`.

Responses also contain fields that the server works out, so do not send them. They are `id`, `generation` (derived from parent links), `branch` and `homeClanId`.

Clan head: each clan has one current head. If you set `isClanHead: true` while another member is head, you get `409 CLAN_HEAD_CONFLICT` with `details.currentHeadId` and `details.currentHeadName`. To go ahead, send the request again with `confirmClanHeadChange: true`. The old head then becomes a previous head, and the server records a clan event.

Errors you may get on writes:
- `422 VALIDATION_ERROR`: a field is wrong, and the message names it.
- `422 INVALID_RELATIONSHIP`: an unknown ID, or a parent loop.
- `404 NOT_FOUND`.
- `409 CLAN_HEAD_CONFLICT`.

## MCP server

With `MCP_RESOURCE` and `OAUTH_KV` set, `/mcp` is a Streamable HTTP MCP endpoint with OAuth sign-in. The [README](../README.md#ai-agents-mcp) lists the tools, the OAuth flow and how to turn it on. Tool arguments use the member and event fields on this page, with `clanId`, `memberId` and `eventId` alongside. A tool error returns the same `{ "error": { "code", "message", "details" } }` body as HTTP, as the tool's text result with `isError: true`.

| Path | Does |
|---|---|
| `/mcp` | The MCP endpoint. Needs `Authorization: Bearer` with an OAuth access token or the root API key. |
| `/.well-known/oauth-protected-resource/mcp` | RFC 9728 resource metadata. |
| `/.well-known/oauth-authorization-server` | RFC 8414 authorization server metadata. |
| `/oauth/register` | Dynamic client registration. |
| `/authorize` | The sign-in and consent page. |
| `/oauth/token` | Token and refresh endpoint (PKCE required). |

Without MCP set up, these paths return `404 MCP_NOT_CONFIGURED`.

## Browser and admin API (cookies)

The web app uses these endpoints with HttpOnly cookies. Agents should use the agent API above.

### Sessions

| Method | Path | Body | Notes |
|---|---|---|---|
| POST | `/api/guest/login` | `{ password }` | Accepts an account password. The old shared `GUEST_PASSWORD` signs in as the account Khách, which is created on first use. Sets the reader cookie, valid for 30 days. Failed tries are rate-limited per IP. |
| POST | `/api/guest/logout` | | Signs out. |
| GET | `/api/admin/session` | | `{ authenticated }` for the root session. |
| POST | `/api/admin/login` | `{ username, password }` | Checks `ADMIN_USERNAME`/`ADMIN_PASSWORD`. Sets an 8-hour root cookie. Rate-limited. |
| POST | `/api/admin/logout` | | Signs out. |

A browser holds one identity at a time. Each login clears the other identity's cookie: a reader login ends a root session, and a root login ends a reader session. Both logouts clear both cookies.

### Reading (guest, account or root)

| Method | Path | Notes |
|---|---|---|
| GET | `/api/clan?clan=<id>` | `{ members, events, locations, clan, clans, viewer }` for a clan the viewer may open. Without `clan`, it returns the first one. |
| GET | `/api/calendar/link?clan=<id>` | `{ path }` to a signed `.ics` feed. |
| GET | `/api/calendar/<token>.ics?lang=vi\|en\|fr&name=<title>` | The iCalendar feed. Needs no cookie: the token is the credential. |
| GET | `/health` | `{ status: "ok" }`. |

### Root only (root cookie)

Clan-scoped routes take `?clan=<id>`. Without it, they use the first clan.

| Method | Path | Notes |
|---|---|---|
| GET | `/api/admin/data?clan=<id>` | `{ members, events, locations }`. |
| GET / POST | `/api/admin/clans` | Lists clans with counts, or creates one with `{ name }`. |
| PATCH / DELETE | `/api/admin/clans/<id>` | `PATCH` takes `{ name?, avatarImageUrl? }`. `DELETE` removes the clan and all of its records. |
| GET / POST | `/api/admin/accounts` | Password-only reader accounts: `{ name, password, clanIds }`. |
| PATCH / DELETE | `/api/admin/accounts/<id>` | A new password signs the account out on every device. |
| GET / POST / DELETE | `/api/admin/api-key` | The root API key. `GET` returns `{ createdAt }`, which is `null` when there is no key. `POST` makes a new key, replacing the old one, and returns it once in `key`. `DELETE` revokes it. |
| GET | `/api/admin/agents` | AI agents connected through MCP: `{ enabled, endpoint, agents }`. Each agent has `id`, `userId` (`root` or an account ID), `userRole`, `userName`, `clientId`, `clientName`, `clientDomain`, `redirectHost`, `scope`, `createdAt` and `expiresAt`. `enabled` is `false` until MCP is set up. |
| DELETE | `/api/admin/agents/<id>?user=<userId>` | Disconnects one agent. Its tokens are deleted from KV and stop working within about a minute. |
| POST / PATCH / DELETE | `/api/admin/members[/<id>]?clan=<id>` | Same member fields as the agent API. |
| POST | `/api/admin/shared-members?clan=<id>` | `{ memberId, clanRelation }`. Adds a person from another clan; see *People in more than one clan*. |
| POST | `/api/admin/siblings/reorder?clan=<id>` | `{ memberIds }`, oldest first. The IDs must be one complete sibling group. |
| POST / PATCH / DELETE | `/api/admin/events[/<id>]?clan=<id>` | Fields: `title`, `type` (`death-anniversary` \| `clan-ceremony` \| `gathering`), `calendar` (`solar` \| `lunar`), `day`, `month`, `recurrence` (`annual` \| `once`, and `once` needs `year`), `relatedMemberIds`, `description`, and a location given either as `locationId` or as `locationName`/`locationAddress`/`locationGoogleMapUrl`. Add `saveLocation: true` to also save that new place as a reusable location. |
| POST / PATCH / DELETE | `/api/admin/locations[/<id>]?clan=<id>` | `{ name, address, googleMapUrl }`. |

## Changing the API

- When you add or change an endpoint, update this page in the same change.
- Schema changes go in `db/d1-migrations/` as the next numbered file. Apply them locally with `npm run db:migrate` and in production with `npm run db:migrate:remote`.
- `tests/cloudflare.test.ts` runs the Worker against an in-memory SQLite database built from those migrations. Add endpoint tests there.
