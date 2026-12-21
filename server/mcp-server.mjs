import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';

import {
  assertClanExists,
  createClan,
  deleteClan,
  httpError,
  listClansWithCounts,
  updateClan,
} from './access.mjs';
import {
  createEvent,
  createMember,
  deleteEvent,
  deleteMember,
  getClanData,
  shareMember,
  updateEvent,
  updateMember,
} from './api.mjs';
import { searchMembers } from './member-search.mjs';
import { SCOPE_READ, SCOPE_WRITE } from './mcp-access.mjs';

const text = (value) => ({
  content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
});

/** API errors become tool errors with the same `{ error: { code, message, details } }` body as HTTP. */
function toolError(error) {
  const status = error?.status ?? 500;
  if (status >= 500) console.error('Clan MCP tool failed', error);
  return {
    isError: true,
    ...text({
      error: {
        code:
          error?.code ??
          (status === 422 ? 'VALIDATION_ERROR' : 'SERVICE_UNAVAILABLE'),
        message:
          status >= 500
            ? 'The clan service is temporarily unavailable'
            : error.message,
        ...(error?.details ? { details: error.details } : {}),
      },
    }),
  };
}

const nullable = (schema) => schema.nullable().optional();
const id = (what) => z.string().describe(`${what} ID (a UUID).`);
const clanId = id('Clan').describe(
  'Clan ID (a UUID) from list_clans. Every member and event tool works inside one clan.',
);

const memberFields = {
  fullName: z.string().max(240).describe('Full name.'),
  gender: z.enum(['male', 'female', 'other']),
  clanRelation: z
    .enum(['lineage', 'marriage'])
    .describe(
      'lineage: born into this clan. marriage: married into it. Set per clan.',
    ),
  parentIds: z
    .array(z.string())
    .describe(
      'Member IDs of the parents, from this clan. Replaces the parent links to people in this clan.',
    ),
  spouseIds: z
    .array(z.string())
    .describe(
      'Member IDs of the spouses, from this clan. Replaces the spouse links to people in this clan.',
    ),
  familiarName: nullable(z.string().max(240)).describe('Everyday name.'),
  birthYear: nullable(z.number().int()),
  birthDate: nullable(z.string()).describe('YYYY-MM-DD.'),
  deathYear: nullable(z.number().int()),
  deathDate: nullable(z.string()).describe('YYYY-MM-DD.'),
  siblingOrder: nullable(z.number().int()).describe(
    'Position among siblings, oldest first, from 1.',
  ),
  status: nullable(z.enum(['living', 'deceased', 'unknown'])).describe(
    'Leave out when not recorded. unknown means the family has no news of them.',
  ),
  ageAtDeath: nullable(z.number().int().min(0).max(150)).describe(
    'Send with ageAtDeathQualifier, or neither.',
  ),
  ageAtDeathQualifier: nullable(z.enum(['exact', 'approximately', 'under'])),
  deathAnniversaryLunarDay: nullable(z.number().int().min(1).max(30)).describe(
    'Send with deathAnniversaryLunarMonth, or neither. Adds a yearly lunar death anniversary.',
  ),
  deathAnniversaryLunarMonth: nullable(z.number().int().min(1).max(12)),
  ageGroup: nullable(z.enum(['senior'])),
  avatarStyle: nullable(z.enum(['default', 'style-1', 'style-2', 'style-3'])),
  avatarImageUrl: nullable(z.string()).describe(
    'HTTP(S) URL, or a JPEG/PNG/WebP data URL under 24 KB.',
  ),
  isClanHead: nullable(z.boolean()).describe(
    'Current clan head. Only in the member’s home clan.',
  ),
  isPreviousClanHead: nullable(z.boolean()),
  confirmClanHeadChange: z
    .boolean()
    .optional()
    .describe(
      'Send true to replace the current clan head after a CLAN_HEAD_CONFLICT error.',
    ),
  hometown: nullable(z.string()),
  residence: nullable(z.string()),
  biography: nullable(z.string().max(20000)),
};

const eventFields = {
  title: z.string().max(240),
  type: z.enum(['death-anniversary', 'clan-ceremony', 'gathering']),
  calendar: z
    .enum(['solar', 'lunar'])
    .describe('Lunar dates use the Vietnamese calendar.'),
  day: z.number().int().min(1).max(31).describe('1–31, or 1–30 for lunar.'),
  month: z.number().int().min(1).max(12),
  recurrence: z.enum(['annual', 'once']),
  year: nullable(z.number().int()).describe(
    'Required when recurrence is once.',
  ),
  relatedMemberIds: z
    .array(z.string())
    .optional()
    .describe('Member IDs from this clan that the event is about.'),
  description: nullable(z.string().max(20000)),
  locationId: nullable(z.string()).describe(
    'A saved location ID from list_locations. Or give locationName instead.',
  ),
  locationName: nullable(z.string().max(240)),
  locationAddress: nullable(z.string().max(500)),
  locationGoogleMapUrl: nullable(z.string()),
  saveLocation: z
    .boolean()
    .optional()
    .describe('Also save locationName as a reusable location.'),
  solarDates: z
    .record(z.string(), z.string())
    .optional()
    .describe(
      'For lunar events: checked solar dates by year, such as {"2027": "2027-04-18"}.',
    ),
};

const partial = (fields) =>
  Object.fromEntries(
    Object.entries(fields).map(([key, schema]) => [key, schema.optional()]),
  );

const READ = { readOnlyHint: true, openWorldHint: false };
const WRITE = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
};
const DELETE = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: false,
};

/**
 * One MCP server per request, for one person. Readers (accounts) get the read
 * tools for their clans; root with the clan:write scope also gets the write
 * tools. Every tool goes through the same functions and checks as the web API.
 */
export function createClanMcpServer({ database, principal, scopes }) {
  const canWrite = principal.role === 'root' && scopes.includes(SCOPE_WRITE);
  const server = new McpServer(
    { name: 'clan-archive', version: '1.0.0' },
    {
      instructions: [
        'Clan Archive: a family archive with several clans. Each clan has members (people), events and saved locations.',
        'Start with list_clans to get a clan ID. Search before you create, so the clan does not get duplicate people.',
        'Link relatives by the member IDs that search_members returns. Parents and spouses must be in the same clan.',
        canWrite
          ? 'You may add, edit and delete records. Deleting a clan deletes all of its members, events and locations and cannot be undone.'
          : 'This connection can only read.',
      ].join(' '),
    },
  );

  /** Checks that this person may open the clan, the same way the web app does. */
  async function openClan(id) {
    if (principal.role === 'root') {
      await assertClanExists(database, id);
      return;
    }
    if (!principal.clans.some((clan) => clan.id === id)) {
      throw httpError(
        403,
        'CLAN_ACCESS_DENIED',
        'This account cannot open that clan',
      );
    }
  }

  const tool = (name, config, handler) =>
    server.registerTool(name, config, async (args) => {
      try {
        return text(await handler(args));
      } catch (error) {
        return toolError(error);
      }
    });

  tool(
    'whoami',
    {
      description:
        'Shows who this connection acts for and whether it may change records.',
      annotations: READ,
    },
    async () => ({
      role: principal.role,
      name: principal.name,
      via: principal.via,
      canWrite,
      scopes: canWrite ? [SCOPE_READ, SCOPE_WRITE] : [SCOPE_READ],
    }),
  );

  tool(
    'list_clans',
    {
      description:
        'Lists the clans this connection can open, oldest first, with their IDs.',
      annotations: READ,
    },
    async () =>
      principal.role === 'root'
        ? listClansWithCounts(database)
        : principal.clans.map(({ id: clan, name }) => ({ id: clan, name })),
  );

  tool(
    'search_members',
    {
      description:
        'Finds members of a clan by name. Ignores accents, case and đ/d, and checks full and familiar names. With no query it lists members.',
      inputSchema: z.object({
        clanId,
        query: z.string().optional().describe('Name or part of a name.'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe('Default 20, at most 500.'),
      }),
      annotations: READ,
    },
    async ({ clanId: clan, query, limit }) => {
      await openClan(clan);
      const { members } = await getClanData(database, clan);
      return {
        total: members.length,
        members: searchMembers(members, query ?? '', limit ?? 20),
      };
    },
  );

  tool(
    'get_member',
    {
      description: 'Returns one member of a clan, with parent and spouse IDs.',
      inputSchema: z.object({ clanId, memberId: id('Member') }),
      annotations: READ,
    },
    async ({ clanId: clan, memberId }) => {
      await openClan(clan);
      const { members } = await getClanData(database, clan);
      const member = members.find((item) => item.id === memberId);
      if (!member) throw httpError(404, 'NOT_FOUND', 'Member not found');
      return member;
    },
  );

  tool(
    'list_events',
    {
      description:
        'Lists a clan’s events: death anniversaries, ceremonies and gatherings, by month and day. Automatic death anniversaries from members are not listed; they come from each member’s deathAnniversaryLunar.',
      inputSchema: z.object({ clanId }),
      annotations: READ,
    },
    async ({ clanId: clan }) => {
      await openClan(clan);
      return (await getClanData(database, clan)).events;
    },
  );

  tool(
    'get_event',
    {
      description: 'Returns one event of a clan.',
      inputSchema: z.object({ clanId, eventId: id('Event') }),
      annotations: READ,
    },
    async ({ clanId: clan, eventId }) => {
      await openClan(clan);
      const event = (await getClanData(database, clan)).events.find(
        (item) => item.id === eventId,
      );
      if (!event) throw httpError(404, 'NOT_FOUND', 'Event not found');
      return event;
    },
  );

  tool(
    'list_locations',
    {
      description:
        'Lists a clan’s saved locations, for the locationId of an event.',
      inputSchema: z.object({ clanId }),
      annotations: READ,
    },
    async ({ clanId: clan }) => {
      await openClan(clan);
      return (await getClanData(database, clan)).locations ?? [];
    },
  );

  if (!canWrite) return server;

  tool(
    'create_clan',
    {
      description:
        'Creates an empty clan. Name it by its family name, such as "Đỗ Văn". Readers see a clan only once it has two members.',
      inputSchema: z.object({ name: z.string().max(120) }),
      annotations: WRITE,
    },
    async ({ name }) => createClan(database, { name }),
  );

  tool(
    'update_clan',
    {
      description: 'Renames a clan or changes its picture.',
      inputSchema: z.object({
        clanId,
        name: z.string().max(120).optional(),
        avatarImageUrl: nullable(z.string()).describe(
          'HTTP(S) URL or small image data URL; null removes it.',
        ),
      }),
      annotations: { ...WRITE, idempotentHint: true },
    },
    async ({ clanId: clan, ...changes }) => updateClan(database, clan, changes),
  );

  tool(
    'delete_clan',
    {
      description:
        'Deletes a clan with all of its members, events and locations. Its own members also leave the clans they were shared into. Cannot be undone: confirm with the person first.',
      inputSchema: z.object({ clanId }),
      annotations: DELETE,
    },
    async ({ clanId: clan }) => {
      await deleteClan(database, clan);
      return { deleted: true };
    },
  );

  tool(
    'create_member',
    {
      description:
        'Adds a person to a clan. fullName, gender, clanRelation, parentIds and spouseIds are required. Search first to avoid duplicates.',
      inputSchema: z.object({ clanId, ...memberFields }),
      annotations: WRITE,
    },
    async ({ clanId: clan, ...member }) => {
      await openClan(clan);
      return createMember(database, clan, member);
    },
  );

  tool(
    'update_member',
    {
      description:
        'Changes the fields you send; the rest keep their values. Send null or "" to clear an optional field.',
      inputSchema: z.object({
        clanId,
        memberId: id('Member'),
        ...partial(memberFields),
      }),
      annotations: { ...WRITE, idempotentHint: true },
    },
    async ({ clanId: clan, memberId, ...changes }) => {
      await openClan(clan);
      return updateMember(database, clan, memberId, changes);
    },
  );

  tool(
    'delete_member',
    {
      description:
        'Removes a person. In their home clan this deletes them from every clan; in a clan they were shared into it only removes them from that clan.',
      inputSchema: z.object({ clanId, memberId: id('Member') }),
      annotations: DELETE,
    },
    async ({ clanId: clan, memberId }) => {
      await openClan(clan);
      await deleteMember(database, clan, memberId);
      return { deleted: true };
    },
  );

  tool(
    'share_member',
    {
      description:
        'Adds an existing person from another clan to this clan as the same shared record, for example a daughter who married into this clan.',
      inputSchema: z.object({
        clanId,
        memberId: id('Member'),
        clanRelation: memberFields.clanRelation,
      }),
      annotations: WRITE,
    },
    async ({ clanId: clan, memberId, clanRelation }) => {
      await openClan(clan);
      return shareMember(database, clan, { memberId, clanRelation });
    },
  );

  tool(
    'create_event',
    {
      description: 'Adds an event to a clan.',
      inputSchema: z.object({ clanId, ...eventFields }),
      annotations: WRITE,
    },
    async ({ clanId: clan, ...event }) => {
      await openClan(clan);
      return createEvent(database, clan, event);
    },
  );

  tool(
    'update_event',
    {
      description:
        'Changes the fields you send; the rest keep their values. relatedMemberIds and solarDates replace the whole list.',
      inputSchema: z.object({
        clanId,
        eventId: id('Event'),
        ...partial(eventFields),
      }),
      annotations: { ...WRITE, idempotentHint: true },
    },
    async ({ clanId: clan, eventId, ...changes }) => {
      await openClan(clan);
      return updateEvent(database, clan, eventId, changes);
    },
  );

  tool(
    'delete_event',
    {
      description: 'Deletes an event from a clan.',
      inputSchema: z.object({ clanId, eventId: id('Event') }),
      annotations: DELETE,
    },
    async ({ clanId: clan, eventId }) => {
      await openClan(clan);
      await deleteEvent(database, clan, eventId);
      return { deleted: true };
    },
  );

  return server;
}
