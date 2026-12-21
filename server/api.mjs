import { randomUUID } from 'node:crypto';

import {
  ADMIN_SESSION_COOKIE,
  ADMIN_SESSION_TTL_SECONDS,
  GUEST_SESSION_COOKIE,
  GUEST_SESSION_TTL_SECONDS,
  credentialsMatch,
  createSessionToken,
  getAdminConfig,
  getGuestConfig,
  guestPasswordMatches,
  verifySessionToken,
} from './admin-auth.mjs';
import {
  accountSessionSubject,
  assertClanExists,
  createAccount,
  createApiKey,
  createClan,
  deleteAccount,
  deleteApiKey,
  deleteClan,
  findAccountByPassword,
  LEGACY_GUEST_ACCOUNT_ID,
  legacyGuestAccount,
  hasRootSession,
  httpError,
  listAccounts,
  getApiKeyStatus,
  requestApiKey,
  listClans,
  listClansWithCounts,
  resolveViewer,
  selectClan,
  updateAccount,
  updateClan,
} from './access.mjs';
import {
  normalizeEventInput,
  normalizeLocationInput,
  normalizeMemberInput,
  normalizeSiblingOrderInput,
  reindexSiblingOrders,
  validateParentGraph,
} from './admin-validation.mjs';
import { assembleClanData } from './clan-data.mjs';
import { listConnectedAgents, ROOT_GRANT_USER } from './mcp-access.mjs';
import { searchMembers } from './member-search.mjs';
import {
  createClanHeadChangeEvent,
  resolveClanHeadChange,
} from './clan-head.mjs';

const CALENDAR_TOKEN_SUBJECT = 'calendar';
const CALENDAR_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 365 * 10;

function sendJson(response, status, payload, requestOrigin, extraHeaders = {}) {
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    vary: 'Origin',
    ...extraHeaders,
  };
  response.writeHead(status, headers);
  if (status === 204) {
    response.end();
    return;
  }
  response.end(JSON.stringify(payload));
}

function errorPayload(code, message, details) {
  return { error: { code, message, ...(details ? { details } : {}) } };
}

function isClanData(value) {
  return (
    value &&
    typeof value === 'object' &&
    Array.isArray(value.members) &&
    Array.isArray(value.events)
  );
}

export async function getClanData(database, clanId) {
  if (!database || !clanId) return null;

  const [
    memberRows,
    parentRows,
    spouseRows,
    eventRows,
    eventMemberRows,
    eventSolarDateRows,
    locationRows,
  ] = await Promise.all([
    database`
        SELECT
          id, full_name, familiar_name, gender,
          COALESCE(shared.clan_relation, members.clan_relation) AS clan_relation,
          birth_year, birth_date, sibling_order,
          life_status, death_year, death_date, age_at_death, age_at_death_qualifier,
          age_group, avatar_style, avatar_image_url,
          -- Clan head flags belong to the home clan only.
          shared.member_id IS NULL AND is_clan_head AS is_clan_head,
          shared.member_id IS NULL AND is_previous_clan_head AS is_previous_clan_head,
          CASE WHEN shared.member_id IS NULL THEN NULL ELSE members.clan_id END
            AS home_clan_id,
          death_anniversary_lunar_day,
          death_anniversary_lunar_month, hometown, residence, biography
        FROM members
        LEFT JOIN member_clans AS shared
          ON shared.member_id = members.id AND shared.clan_id = ${clanId}
        WHERE members.clan_id = ${clanId} OR shared.member_id IS NOT NULL
        ORDER BY full_name, id
      `,
    database`
        SELECT child_id, parent_id
        FROM member_parents
        WHERE child_id IN (SELECT id FROM members WHERE clan_id = ${clanId} UNION SELECT member_id FROM member_clans WHERE clan_id = ${clanId})
          AND parent_id IN (SELECT id FROM members WHERE clan_id = ${clanId} UNION SELECT member_id FROM member_clans WHERE clan_id = ${clanId})
        ORDER BY child_id, parent_order, parent_id
      `,
    database`
        SELECT member_a_id, member_b_id
        FROM member_spouses
        WHERE member_a_id IN (SELECT id FROM members WHERE clan_id = ${clanId} UNION SELECT member_id FROM member_clans WHERE clan_id = ${clanId})
          AND member_b_id IN (SELECT id FROM members WHERE clan_id = ${clanId} UNION SELECT member_id FROM member_clans WHERE clan_id = ${clanId})
        ORDER BY member_a_id, member_b_id
      `,
    database`
        SELECT
          id, title, type, calendar, day, month, recurrence,
          event_year, location, location_id, location_address,
          location_google_map_url, description
        FROM events
        WHERE clan_id = ${clanId}
        ORDER BY month, day, title, id
      `,
    database`
        SELECT event_id, member_id
        FROM event_members
        JOIN events ON events.id = event_members.event_id
        WHERE events.clan_id = ${clanId}
          -- A person removed from a shared clan drops off its events.
          AND member_id IN (SELECT id FROM members WHERE clan_id = ${clanId} UNION SELECT member_id FROM member_clans WHERE clan_id = ${clanId})
        ORDER BY event_id, member_id
      `,
    database`
        SELECT event_id, year, solar_date
        FROM event_solar_dates
        JOIN events ON events.id = event_solar_dates.event_id
        WHERE events.clan_id = ${clanId}
        ORDER BY event_id, year
      `,
    database`
        SELECT id, name, address, google_map_url
        FROM clan_locations
        WHERE clan_id = ${clanId}
        ORDER BY name, id
      `,
  ]);

  const data = assembleClanData({
    memberRows,
    parentRows,
    spouseRows,
    eventRows,
    eventMemberRows,
    eventSolarDateRows,
    locationRows,
  });
  return isClanData(data) ? data : null;
}

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1_000_000) {
      throw Object.assign(new Error('Request body is too large'), {
        status: 413,
      });
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Request body must be an object');
    }
    return value;
  } catch (error) {
    if (error?.status) throw error;
    throw Object.assign(new Error('Request body must be valid JSON'), {
      status: 400,
    });
  }
}

function hasAdminSession(request, env) {
  return hasRootSession(request, env);
}

function requestAdmin(request, env) {
  if (!getAdminConfig(env)) {
    throw Object.assign(new Error('Admin credentials are not configured'), {
      status: 503,
      code: 'ADMIN_NOT_CONFIGURED',
    });
  }
  if (!hasAdminSession(request, env)) {
    throw Object.assign(new Error('Admin authentication is required'), {
      status: 401,
      code: 'UNAUTHENTICATED',
    });
  }
}

function accountsAvailable(env, database) {
  return Boolean(database && getAdminConfig(env));
}

async function requestClanReader(request, env, database) {
  if (!getGuestConfig(env) && !accountsAvailable(env, database)) {
    throw Object.assign(new Error('Guest access is not configured'), {
      status: 503,
      code: 'GUEST_ACCESS_NOT_CONFIGURED',
    });
  }
  const viewer = await resolveViewer(request, env, database);
  if (!viewer) {
    throw Object.assign(new Error('Guest authentication is required'), {
      status: 401,
      code: 'GUEST_AUTHENTICATION_REQUIRED',
    });
  }
  return viewer;
}

function uuid(value, field) {
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  ) {
    throw Object.assign(new Error(`${field} must be a UUID`), {
      status: 422,
      code: 'VALIDATION_ERROR',
    });
  }
  return value;
}

async function assertMemberIds(database, clanId, memberIds) {
  const ids = memberIds.map((id) => uuid(id, 'Relationship ID'));
  const rows = await Promise.all(
    ids.map(
      (id) =>
        database`SELECT id FROM members WHERE id = ${id} AND id IN (SELECT id FROM members WHERE clan_id = ${clanId} UNION SELECT member_id FROM member_clans WHERE clan_id = ${clanId})`,
    ),
  );
  const missing = ids.filter((_, index) => rows[index].length === 0);
  if (missing.length > 0) {
    throw Object.assign(new Error('One or more related members do not exist'), {
      status: 422,
      code: 'INVALID_RELATIONSHIP',
      details: { missingMemberIds: missing },
    });
  }
}

function normalizeAdminInput(normalizer, body, options) {
  try {
    return normalizer(body, options);
  } catch (error) {
    throw Object.assign(new Error(error.message), {
      status: 422,
      code: 'VALIDATION_ERROR',
    });
  }
}

function memberAsInput(member) {
  return {
    ...member,
    deathAnniversaryLunarDay: member.deathAnniversaryLunar?.day,
    deathAnniversaryLunarMonth: member.deathAnniversaryLunar?.month,
  };
}

function siblingGroup(members, memberId, parentIds) {
  const parentIdSet = new Set(parentIds);
  return members.filter(
    (member) =>
      member.id === memberId ||
      member.parentIds.some((parentId) => parentIdSet.has(parentId)),
  );
}

function eventAsInput(event) {
  return { ...event, year: event.year };
}

function todayInClanTimeZone() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .formatToParts(new Date())
    .reduce((result, part) => {
      if (part.type !== 'literal') result[part.type] = part.value;
      return result;
    }, {});
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
  };
}

function clanHeadChangeEventQueries(database, clanId, { oldHead, newHead }) {
  const date = todayInClanTimeZone();
  const eventId = randomUUID();
  const event = createClanHeadChangeEvent({ oldHead, newHead, date });
  return [
    database`
      INSERT INTO events (
        id, clan_id, title, type, calendar, day, month, recurrence, event_year,
        location, description
      ) VALUES (
        ${eventId}, ${clanId}, ${event.title}, ${event.type}, ${event.calendar},
        ${event.day}, ${event.month}, ${event.recurrence}, ${event.event_year},
        ${event.location}, ${event.description}
      )
    `,
    ...event.relatedMemberIds.map(
      (memberId) => database`
        INSERT INTO event_members (event_id, member_id)
        VALUES (${eventId}, ${memberId})
      `,
    ),
  ];
}

async function assertMemberRelationships(
  database,
  clanId,
  data,
  memberId,
  parentIds,
) {
  await assertMemberIds(database, clanId, parentIds);
  // shortcut: checks loops among this clan's people only; a loop through two clans' links is not caught. Upgrade if people get shared widely.
  const nextMembers = data.members.filter((member) => member.id !== memberId);
  nextMembers.push({ id: memberId, parentIds });
  try {
    validateParentGraph(nextMembers);
  } catch (error) {
    throw Object.assign(new Error(error.message), {
      status: 422,
      code: 'INVALID_RELATIONSHIP',
    });
  }
}

function memberQueries(database, clanId, id, input) {
  return [
    database`
      INSERT INTO members (
        id, clan_id, full_name, familiar_name, gender, clan_relation, birth_year, birth_date,
        sibling_order,
        life_status, death_year, death_date, age_at_death, age_at_death_qualifier,
        age_group, avatar_style, avatar_image_url,
        is_clan_head, is_previous_clan_head,
        death_anniversary_lunar_day, death_anniversary_lunar_month,
        hometown, residence, biography
      ) VALUES (
        ${id}, ${clanId}, ${input.full_name}, ${input.familiar_name}, ${input.gender},
        ${input.clan_relation}, ${input.birth_year}, ${input.birth_date},
        ${input.sibling_order},
        ${input.life_status}, ${input.death_year}, ${input.death_date},
        ${input.age_at_death}, ${input.age_at_death_qualifier}, ${input.age_group},
        ${input.avatar_style}, ${input.avatar_image_url},
        ${input.is_clan_head}, ${input.is_previous_clan_head},
        ${input.death_anniversary_lunar_day}, ${input.death_anniversary_lunar_month},
        ${input.hometown}, ${input.residence}, ${input.biography}
      )
    `,
    ...input.parentIds.map(
      (parentId, index) => database`
        INSERT INTO member_parents (child_id, parent_id, parent_order)
        VALUES (${id}, ${parentId}, ${index + 1})
      `,
    ),
    ...input.spouseIds.map(
      (spouseId) => database`
        INSERT INTO member_spouses (member_a_id, member_b_id)
        VALUES (MIN(${id}, ${spouseId}), MAX(${id}, ${spouseId}))
        ON CONFLICT DO NOTHING
      `,
    ),
  ];
}

export async function createMember(database, clanId, body) {
  const input = normalizeAdminInput(normalizeMemberInput, body);
  const data = await getClanData(database, clanId);
  const id = randomUUID();
  const currentHead = data.members.find((member) => member.isClanHead);
  const headChange = resolveClanHeadChange({
    currentMember: null,
    currentHead,
    requestedMember: {
      id,
      fullName: input.full_name,
      status: input.life_status,
      isClanHead: input.is_clan_head,
      isPreviousClanHead: input.is_previous_clan_head,
    },
    confirmHeadChange: body.confirmClanHeadChange === true,
  });
  const nextInput = {
    ...input,
    is_clan_head: headChange.isClanHead,
    is_previous_clan_head: headChange.isPreviousClanHead,
  };
  await assertMemberRelationships(
    database,
    clanId,
    data,
    'new-member',
    nextInput.parentIds,
  );
  await assertMemberIds(database, clanId, nextInput.spouseIds);
  const queries = [
    ...(headChange.previousHeadId
      ? [
          database`
            UPDATE members
            SET is_clan_head = FALSE, is_previous_clan_head = TRUE, updated_at = CURRENT_TIMESTAMP
            WHERE id = ${headChange.previousHeadId}
          `,
        ]
      : []),
    ...memberQueries(database, clanId, id, nextInput),
    ...(headChange.headChanged
      ? clanHeadChangeEventQueries(database, clanId, {
          oldHead: currentHead,
          newHead: headChange.newHeadId
            ? { id, fullName: input.full_name }
            : null,
        })
      : []),
  ];
  await database.transaction(queries);
  return (await getClanData(database, clanId)).members.find(
    (member) => member.id === id,
  );
}

export async function updateMember(database, clanId, id, body) {
  uuid(id, 'Member ID');
  const data = await getClanData(database, clanId);
  const current = data.members.find((member) => member.id === id);
  if (!current) {
    throw Object.assign(new Error('Member not found'), {
      status: 404,
      code: 'NOT_FOUND',
    });
  }
  const input = normalizeAdminInput(
    normalizeMemberInput,
    { ...memberAsInput(current), ...body },
    { memberId: id },
  );
  // A member shared in from another clan keeps that clan's head flags and relation.
  const shared = Boolean(current.homeClanId);
  if (shared && (input.is_clan_head || input.is_previous_clan_head)) {
    throw httpError(
      422,
      'VALIDATION_ERROR',
      'A shared member can be clan head only in their home clan',
    );
  }
  const [home] = shared
    ? await database`
        SELECT clan_relation, is_clan_head, is_previous_clan_head
        FROM members WHERE id = ${id}
      `
    : [];
  const currentHead = data.members.find((member) => member.isClanHead);
  const headChange = resolveClanHeadChange({
    currentMember: current,
    currentHead,
    requestedMember: {
      id,
      fullName: input.full_name,
      status: input.life_status,
      isClanHead: input.is_clan_head,
      isPreviousClanHead: input.is_previous_clan_head,
    },
    confirmHeadChange: body.confirmClanHeadChange === true,
  });
  const nextInput = {
    ...input,
    clan_relation: home ? home.clan_relation : input.clan_relation,
    is_clan_head: home ? Boolean(home.is_clan_head) : headChange.isClanHead,
    is_previous_clan_head: home
      ? Boolean(home.is_previous_clan_head)
      : headChange.isPreviousClanHead,
  };
  await assertMemberRelationships(
    database,
    clanId,
    data,
    id,
    nextInput.parentIds,
  );
  await assertMemberIds(database, clanId, nextInput.spouseIds);

  let siblingOrderUpdates = [];
  if (
    Object.prototype.hasOwnProperty.call(body, 'siblingOrder') &&
    nextInput.sibling_order !== null &&
    nextInput.parentIds.length > 0
  ) {
    const membersWithNextParents = data.members.map((member) =>
      member.id === id ? { ...member, parentIds: nextInput.parentIds } : member,
    );
    const siblings = siblingGroup(
      membersWithNextParents,
      id,
      nextInput.parentIds,
    );
    if (siblings.length > 1) {
      let reindexedSiblings;
      try {
        reindexedSiblings = reindexSiblingOrders(
          siblings,
          id,
          nextInput.sibling_order,
        );
      } catch (error) {
        throw Object.assign(new Error(error.message), {
          status: 422,
          code: 'VALIDATION_ERROR',
        });
      }
      siblingOrderUpdates = reindexedSiblings.map(
        ({ id: siblingId, siblingOrder }) => database`
          UPDATE members
          SET sibling_order = ${siblingOrder}, updated_at = CURRENT_TIMESTAMP
          WHERE id = ${siblingId}
        `,
      );
    }
  }

  const queries = [
    ...(headChange.previousHeadId && headChange.previousHeadId !== id
      ? [
          database`
            UPDATE members
            SET is_clan_head = FALSE, is_previous_clan_head = TRUE, updated_at = CURRENT_TIMESTAMP
            WHERE id = ${headChange.previousHeadId}
          `,
        ]
      : []),
    database`
      UPDATE members
      SET full_name = ${input.full_name}, familiar_name = ${input.familiar_name},
          gender = ${input.gender}, clan_relation = ${nextInput.clan_relation},
          birth_year = ${input.birth_year}, birth_date = ${input.birth_date},
          sibling_order = ${input.sibling_order},
          life_status = ${input.life_status}, death_year = ${input.death_year},
          death_date = ${input.death_date}, age_at_death = ${input.age_at_death},
          age_at_death_qualifier = ${input.age_at_death_qualifier},
          age_group = ${input.age_group}, avatar_style = ${input.avatar_style},
          avatar_image_url = ${input.avatar_image_url},
          is_clan_head = ${nextInput.is_clan_head},
          is_previous_clan_head = ${nextInput.is_previous_clan_head},
          death_anniversary_lunar_day = ${input.death_anniversary_lunar_day},
          death_anniversary_lunar_month = ${input.death_anniversary_lunar_month},
          hometown = ${input.hometown}, residence = ${input.residence},
          biography = ${input.biography}, updated_at = CURRENT_TIMESTAMP
      WHERE id = ${id}
    `,
    ...(shared
      ? [
          database`
            UPDATE member_clans SET clan_relation = ${input.clan_relation}
            WHERE member_id = ${id} AND clan_id = ${clanId}
          `,
        ]
      : []),
    // Only links to people in this clan are replaced; links in other clans stay.
    database`
      DELETE FROM member_parents
      WHERE child_id = ${id} AND parent_id IN (SELECT id FROM members WHERE clan_id = ${clanId} UNION SELECT member_id FROM member_clans WHERE clan_id = ${clanId})
    `,
    database`
      DELETE FROM member_spouses
      WHERE (member_a_id = ${id} AND member_b_id IN (SELECT id FROM members WHERE clan_id = ${clanId} UNION SELECT member_id FROM member_clans WHERE clan_id = ${clanId}))
         OR (member_b_id = ${id} AND member_a_id IN (SELECT id FROM members WHERE clan_id = ${clanId} UNION SELECT member_id FROM member_clans WHERE clan_id = ${clanId}))
    `,
    ...siblingOrderUpdates,
    ...nextInput.parentIds.map(
      (parentId) => database`
        INSERT INTO member_parents (child_id, parent_id, parent_order)
        VALUES (
          ${id}, ${parentId},
          (SELECT COALESCE(MAX(parent_order), 0) + 1 FROM member_parents WHERE child_id = ${id})
        )
      `,
    ),
    ...nextInput.spouseIds.map(
      (spouseId) => database`
        INSERT INTO member_spouses (member_a_id, member_b_id)
        VALUES (MIN(${id}, ${spouseId}), MAX(${id}, ${spouseId}))
        ON CONFLICT DO NOTHING
      `,
    ),
    ...(headChange.headChanged
      ? clanHeadChangeEventQueries(database, clanId, {
          oldHead: currentHead,
          newHead: headChange.newHeadId
            ? { id, fullName: input.full_name }
            : null,
        })
      : []),
  ];
  await database.transaction(queries);
  return (await getClanData(database, clanId)).members.find(
    (member) => member.id === id,
  );
}

async function reorderSiblings(database, clanId, body) {
  const input = normalizeAdminInput(normalizeSiblingOrderInput, body);
  const memberIds = input.memberIds.map((memberId) =>
    uuid(memberId, 'Member ID'),
  );
  const data = await getClanData(database, clanId);
  const membersById = new Map(
    data.members.map((member) => [member.id, member]),
  );
  const anchor = membersById.get(memberIds[0]);

  if (!anchor || anchor.parentIds.length === 0) {
    throw Object.assign(
      new Error('Sibling order requires members with a shared parent'),
      {
        status: 422,
        code: 'INVALID_RELATIONSHIP',
      },
    );
  }

  const expectedSiblingIds = siblingGroup(
    data.members,
    anchor.id,
    anchor.parentIds,
  ).map((member) => member.id);
  const requestedIds = new Set(memberIds);
  if (
    expectedSiblingIds.length !== memberIds.length ||
    expectedSiblingIds.some((memberId) => !requestedIds.has(memberId))
  ) {
    throw Object.assign(
      new Error('The sibling order must include every sibling in the group'),
      {
        status: 422,
        code: 'INVALID_RELATIONSHIP',
      },
    );
  }

  await database.transaction(
    memberIds.map(
      (memberId, index) => database`
        UPDATE members
        SET sibling_order = ${index + 1}, updated_at = CURRENT_TIMESTAMP
        WHERE id = ${memberId}
      `,
    ),
  );

  return (await getClanData(database, clanId)).members.filter((member) =>
    requestedIds.has(member.id),
  );
}

/** In the home clan this deletes the person everywhere; in a shared clan it only removes them from it. */
export async function deleteMember(database, clanId, id) {
  uuid(id, 'Member ID');
  const unshared = await database`
    DELETE FROM member_clans WHERE member_id = ${id} AND clan_id = ${clanId}
    RETURNING member_id
  `;
  if (unshared.length > 0) return;
  const home = await database`
    DELETE FROM members WHERE id = ${id} AND clan_id = ${clanId} RETURNING id
  `;
  if (home.length === 0) {
    throw Object.assign(new Error('Member not found'), {
      status: 404,
      code: 'NOT_FOUND',
    });
  }
}

/** Adds a member from another clan to this one; the record stays shared. */
export async function shareMember(database, clanId, body) {
  const memberId = uuid(body?.memberId, 'memberId');
  const clanRelation = body?.clanRelation;
  if (!['lineage', 'marriage'].includes(clanRelation)) {
    throw httpError(
      422,
      'VALIDATION_ERROR',
      'clanRelation must be lineage or marriage',
    );
  }
  const [member] =
    await database`SELECT clan_id FROM members WHERE id = ${memberId}`;
  if (!member) throw httpError(404, 'NOT_FOUND', 'Member not found');
  if (String(member.clan_id) === clanId) {
    throw httpError(
      409,
      'ALREADY_IN_CLAN',
      'The member is already in this clan',
    );
  }
  try {
    await database.transaction([
      database`
        INSERT INTO member_clans (member_id, clan_id, clan_relation)
        VALUES (${memberId}, ${clanId}, ${clanRelation})
      `,
    ]);
  } catch (error) {
    if (/UNIQUE|PRIMARY KEY/i.test(String(error?.message))) {
      throw httpError(
        409,
        'ALREADY_IN_CLAN',
        'The member is already in this clan',
      );
    }
    throw error;
  }
  return (await getClanData(database, clanId)).members.find(
    (item) => item.id === memberId,
  );
}

async function resolveEventLocation(database, clanId, input) {
  if (input.location_id) {
    const locationId = uuid(input.location_id, 'Location ID');
    const rows = await database`
      SELECT id, name, address, google_map_url
      FROM clan_locations
      WHERE id = ${locationId} AND clan_id = ${clanId}
    `;
    if (rows.length === 0) {
      throw Object.assign(new Error('Location not found'), {
        status: 422,
        code: 'INVALID_LOCATION',
      });
    }
    const row = rows[0];
    return {
      id: String(row.id),
      name: row.name,
      address: row.address ?? '',
      googleMapUrl: row.google_map_url ?? null,
      save: false,
    };
  }

  const location = {
    id: null,
    name: input.location_name ?? input.location ?? '',
    address: input.location_address ?? '',
    googleMapUrl: input.location_google_map_url ?? null,
    save: input.save_location,
  };
  if (location.save) {
    const rows = await database`
      INSERT INTO clan_locations (id, clan_id, name, address, google_map_url)
      VALUES (${randomUUID()}, ${clanId}, ${location.name}, ${location.address}, ${location.googleMapUrl})
      ON CONFLICT (clan_id, name) DO UPDATE
      SET address = EXCLUDED.address,
          google_map_url = EXCLUDED.google_map_url,
          updated_at = CURRENT_TIMESTAMP
      RETURNING id
    `;
    location.id = String(rows[0].id);
    location.save = false;
  }
  return location;
}

function insertEventQuery(database, clanId, id, input, location) {
  return database`
    INSERT INTO events (
      id, clan_id, title, type, calendar, day, month, recurrence, event_year,
      location, location_id, location_address, location_google_map_url,
      description
    ) VALUES (
      ${id}, ${clanId}, ${input.title}, ${input.type}, ${input.calendar}, ${input.day},
      ${input.month}, ${input.recurrence}, ${input.event_year},
      ${location.name}, ${location.id},
      ${location.address}, ${location.googleMapUrl}, ${input.description}
    )
  `;
}

function eventQueries(database, clanId, id, input, location) {
  return [
    insertEventQuery(database, clanId, id, input, location),
    ...input.relatedMemberIds.map(
      (memberId) => database`
        INSERT INTO event_members (event_id, member_id)
        VALUES (${id}, ${memberId})
      `,
    ),
    ...Object.entries(input.solarDates).map(
      ([year, solarDate]) => database`
        INSERT INTO event_solar_dates (event_id, year, solar_date)
        VALUES (${id}, ${Number(year)}, ${solarDate})
      `,
    ),
  ];
}

async function createLocation(database, clanId, body) {
  const input = normalizeAdminInput(normalizeLocationInput, body);
  const id = randomUUID();
  await database.transaction([
    database`
      INSERT INTO clan_locations (id, clan_id, name, address, google_map_url)
      VALUES (${id}, ${clanId}, ${input.name}, ${input.address}, ${input.google_map_url})
    `,
  ]);
  return (await getClanData(database, clanId)).locations?.find(
    (location) => location.id === id,
  );
}

async function updateLocation(database, clanId, id, body) {
  uuid(id, 'Location ID');
  const input = normalizeAdminInput(normalizeLocationInput, body);
  const result = await database`
    UPDATE clan_locations
    SET name = ${input.name}, address = ${input.address},
        google_map_url = ${input.google_map_url}, updated_at = CURRENT_TIMESTAMP
    WHERE id = ${id} AND clan_id = ${clanId}
    RETURNING id
  `;
  if (result.length === 0) {
    throw Object.assign(new Error('Location not found'), {
      status: 404,
      code: 'NOT_FOUND',
    });
  }
  return (await getClanData(database, clanId)).locations?.find(
    (location) => location.id === id,
  );
}

async function deleteLocation(database, clanId, id) {
  uuid(id, 'Location ID');
  const result = await database`
    DELETE FROM clan_locations
    WHERE id = ${id} AND clan_id = ${clanId}
    RETURNING id
  `;
  if (result.length === 0) {
    throw Object.assign(new Error('Location not found'), {
      status: 404,
      code: 'NOT_FOUND',
    });
  }
}

export async function createEvent(database, clanId, body) {
  const input = normalizeAdminInput(normalizeEventInput, body);
  const id = randomUUID();
  await assertMemberIds(database, clanId, input.relatedMemberIds);
  const location = await resolveEventLocation(database, clanId, input);
  await database.transaction(
    eventQueries(database, clanId, id, input, location),
  );
  return (await getClanData(database, clanId)).events.find(
    (event) => event.id === id,
  );
}

export async function updateEvent(database, clanId, id, body) {
  uuid(id, 'Event ID');
  const data = await getClanData(database, clanId);
  const current = data.events.find((event) => event.id === id);
  if (!current) {
    throw Object.assign(new Error('Event not found'), {
      status: 404,
      code: 'NOT_FOUND',
    });
  }
  const input = normalizeAdminInput(normalizeEventInput, {
    ...eventAsInput(current),
    ...body,
  });
  await assertMemberIds(database, clanId, input.relatedMemberIds);
  const location = await resolveEventLocation(database, clanId, input);
  const queries = [
    database`
      UPDATE events
      SET title = ${input.title}, type = ${input.type}, calendar = ${input.calendar},
          day = ${input.day}, month = ${input.month}, recurrence = ${input.recurrence},
          event_year = ${input.event_year}, location = ${location.name},
          location_id = ${location.id ? location.id : null},
          location_address = ${location.address},
          location_google_map_url = ${location.googleMapUrl},
          description = ${input.description}, updated_at = CURRENT_TIMESTAMP
      WHERE id = ${id}
    `,
    database`DELETE FROM event_members WHERE event_id = ${id}`,
    database`DELETE FROM event_solar_dates WHERE event_id = ${id}`,
    ...input.relatedMemberIds.map(
      (memberId) => database`
        INSERT INTO event_members (event_id, member_id)
        VALUES (${id}, ${memberId})
      `,
    ),
    ...Object.entries(input.solarDates).map(
      ([year, solarDate]) => database`
        INSERT INTO event_solar_dates (event_id, year, solar_date)
        VALUES (${id}, ${Number(year)}, ${solarDate})
      `,
    ),
  ];
  await database.transaction(queries);
  return (await getClanData(database, clanId)).events.find(
    (event) => event.id === id,
  );
}

export async function deleteEvent(database, clanId, id) {
  uuid(id, 'Event ID');
  const result = await database`
    DELETE FROM events WHERE id = ${id} AND clan_id = ${clanId} RETURNING id
  `;
  if (result.length === 0) {
    throw Object.assign(new Error('Event not found'), {
      status: 404,
      code: 'NOT_FOUND',
    });
  }
}

const LOGIN_ATTEMPT_LIMIT = 10;
const LOGIN_ATTEMPT_WINDOW_MS = 15 * 60 * 1_000;

function createLoginLimiter(now = Date.now) {
  const failures = new Map();

  function getKey(request, scope) {
    return `${scope}:${request.socket.remoteAddress ?? 'unknown'}`;
  }

  return {
    retryAfter(request, scope) {
      const key = getKey(request, scope);
      const entry = failures.get(key);
      if (!entry) return 0;
      const remainingMs = entry.expiresAt - now();
      if (remainingMs <= 0) {
        failures.delete(key);
        return 0;
      }
      return entry.count >= LOGIN_ATTEMPT_LIMIT
        ? Math.ceil(remainingMs / 1_000)
        : 0;
    },
    recordFailure(request, scope) {
      const key = getKey(request, scope);
      const current = failures.get(key);
      if (!current || current.expiresAt <= now()) {
        failures.set(key, {
          count: 1,
          expiresAt: now() + LOGIN_ATTEMPT_WINDOW_MS,
        });
        return;
      }
      current.count += 1;
    },
    clear(request, scope) {
      failures.delete(getKey(request, scope));
    },
  };
}

function secureRequest(request, env) {
  const forwardedProtocol = Array.isArray(request.headers['x-forwarded-proto'])
    ? request.headers['x-forwarded-proto'][0]
    : request.headers['x-forwarded-proto']?.split(',')[0]?.trim();
  return env.NODE_ENV === 'production' || forwardedProtocol === 'https';
}

function cookieHeader(name, token, maxAge, secure) {
  return [
    `${name}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
    ...(secure ? ['Secure'] : []),
  ].join('; ');
}

function sendLoginRateLimit(response, requestOrigin, retryAfter) {
  sendJson(
    response,
    429,
    errorPayload(
      'TOO_MANY_LOGIN_ATTEMPTS',
      'Too many login attempts; try again later',
    ),
    requestOrigin,
    { 'retry-after': String(retryAfter) },
  );
}

async function handleGuestRequest(
  request,
  response,
  url,
  env,
  database,
  loginLimiter,
) {
  if (url.pathname === '/api/guest/login' && request.method === 'POST') {
    const guestConfig = getGuestConfig(env);
    if (!guestConfig && !accountsAvailable(env, database)) {
      sendJson(
        response,
        503,
        errorPayload(
          'GUEST_ACCESS_NOT_CONFIGURED',
          'Guest access is not configured',
        ),
        request.headers.origin,
      );
      return true;
    }
    const retryAfter = await loginLimiter.retryAfter(request, 'guest');
    if (retryAfter > 0) {
      sendLoginRateLimit(response, request.headers.origin, retryAfter);
      return true;
    }
    const body = await readJsonBody(request);
    // The old shared password signs in as the Khách account made from it.
    if (database && guestPasswordMatches(body.password, guestConfig)) {
      await legacyGuestAccount(database, env);
    }
    const account = await findAccountByPassword(database, body.password, env);
    let token = null;
    if (account) {
      token = createSessionToken(
        accountSessionSubject(account.id, account.sessionVersion),
        getAdminConfig(env).sessionSecret,
        { ttlSeconds: GUEST_SESSION_TTL_SECONDS },
      );
    } else if (!database && guestPasswordMatches(body.password, guestConfig)) {
      token = createSessionToken('guest', guestConfig.sessionSecret, {
        ttlSeconds: GUEST_SESSION_TTL_SECONDS,
      });
    }
    if (!token) {
      await loginLimiter.recordFailure(request, 'guest');
      sendJson(
        response,
        401,
        errorPayload('INVALID_GUEST_PASSWORD', 'Invalid guest password'),
        request.headers.origin,
      );
      return true;
    }
    await loginLimiter.clear(request, 'guest');
    sendJson(response, 200, { authenticated: true }, request.headers.origin, {
      'set-cookie': [
        cookieHeader(
          GUEST_SESSION_COOKIE,
          token,
          GUEST_SESSION_TTL_SECONDS,
          secureRequest(request, env),
        ),
        // One identity per browser: a reader sign-in ends any root session.
        cookieHeader(ADMIN_SESSION_COOKIE, '', 0, secureRequest(request, env)),
      ],
    });
    return true;
  }

  if (url.pathname === '/api/guest/logout' && request.method === 'POST') {
    sendJson(response, 200, { authenticated: false }, request.headers.origin, {
      'set-cookie': [
        cookieHeader(GUEST_SESSION_COOKIE, '', 0, secureRequest(request, env)),
        cookieHeader(ADMIN_SESSION_COOKIE, '', 0, secureRequest(request, env)),
      ],
    });
    return true;
  }

  return false;
}

/** The clan an admin request edits: ?clan=<id>, else the oldest clan. */
async function adminClanId(url, database) {
  const requested = url.searchParams.get('clan');
  if (requested) {
    await assertClanExists(database, requested);
    return requested;
  }
  return (await listClans(database))[0]?.id ?? null;
}

function requireClanId(clanId) {
  if (!clanId) {
    throw httpError(404, 'NO_CLAN', 'Create a clan before adding records');
  }
  return clanId;
}

async function handleRootRequest(request, response, url, env, database) {
  const origin = request.headers.origin;
  const clanMatch = url.pathname.match(/^\/api\/admin\/clans(?:\/([^/]+))?$/);
  if (clanMatch) {
    const id = clanMatch[1] ? decodeURIComponent(clanMatch[1]) : null;
    if (request.method === 'GET' && !id) {
      sendJson(response, 200, await listClansWithCounts(database), origin);
      return true;
    }
    if (request.method === 'POST' && !id) {
      const clan = await createClan(database, await readJsonBody(request));
      sendJson(response, 201, clan, origin);
      return true;
    }
    if (request.method === 'PATCH' && id) {
      const clan = await updateClan(database, id, await readJsonBody(request));
      sendJson(response, 200, clan, origin);
      return true;
    }
    if (request.method === 'DELETE' && id) {
      await deleteClan(database, id);
      sendJson(response, 200, { deleted: true }, origin);
      return true;
    }
  }

  const accountMatch = url.pathname.match(
    /^\/api\/admin\/accounts(?:\/([^/]+))?$/,
  );
  if (accountMatch) {
    const id = accountMatch[1] ? decodeURIComponent(accountMatch[1]) : null;
    if (request.method === 'GET' && !id) {
      sendJson(response, 200, await listAccounts(database), origin);
      return true;
    }
    if (request.method === 'POST' && !id) {
      const account = await createAccount(
        database,
        await readJsonBody(request),
        env,
      );
      sendJson(response, 201, account, origin);
      return true;
    }
    if (request.method === 'PATCH' && id) {
      const account = await updateAccount(
        database,
        id,
        await readJsonBody(request),
        env,
      );
      sendJson(response, 200, account, origin);
      return true;
    }
    if (request.method === 'DELETE' && id) {
      await deleteAccount(database, id);
      sendJson(response, 200, { deleted: true }, origin);
      return true;
    }
  }

  // MCP clients that root or an account connected through OAuth.
  const agentMatch = url.pathname.match(/^\/api\/admin\/agents(?:\/([^/]+))?$/);
  if (agentMatch) {
    const id = agentMatch[1] ? decodeURIComponent(agentMatch[1]) : null;
    if (request.method === 'GET' && !id) {
      sendJson(
        response,
        200,
        await listConnectedAgents(
          database,
          env.OAUTH_PROVIDER,
          env.MCP_RESOURCE,
        ),
        origin,
      );
      return true;
    }
    if (request.method === 'DELETE' && id) {
      const userId = url.searchParams.get('user') ?? '';
      if (
        !env.OAUTH_PROVIDER ||
        !/^[A-Za-z0-9_-]+$/.test(id) ||
        (userId !== ROOT_GRANT_USER &&
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            userId,
          ))
      ) {
        throw httpError(404, 'NOT_FOUND', 'Agent not found');
      }
      await env.OAUTH_PROVIDER.revokeGrant(id, userId);
      sendJson(response, 200, { deleted: true }, origin);
      return true;
    }
  }

  if (url.pathname === '/api/admin/api-key') {
    if (request.method === 'GET') {
      sendJson(response, 200, await getApiKeyStatus(database), origin);
      return true;
    }
    if (request.method === 'POST') {
      sendJson(response, 201, await createApiKey(database), origin);
      return true;
    }
    if (request.method === 'DELETE') {
      await deleteApiKey(database);
      sendJson(response, 200, { deleted: true }, origin);
      return true;
    }
  }
  return false;
}

/** `/api/agent/*`: clans and member CRUD for agents holding the root API key. */
async function handleAgentRequest(request, response, url, database) {
  if (!url.pathname.startsWith('/api/agent/')) return false;
  const origin = request.headers.origin;
  await requestApiKey(request, database);
  if (url.pathname === '/api/agent/clans' && request.method === 'GET') {
    sendJson(response, 200, await listClansWithCounts(database), origin);
    return true;
  }
  const shareMatch = url.pathname.match(
    /^\/api\/agent\/clans\/([^/]+)\/shared-members$/,
  );
  if (shareMatch && request.method === 'POST') {
    const clanId = decodeURIComponent(shareMatch[1]);
    await assertClanExists(database, clanId);
    const member = await shareMember(
      database,
      clanId,
      await readJsonBody(request),
    );
    sendJson(response, 201, member, origin);
    return true;
  }
  const match = url.pathname.match(
    /^\/api\/agent\/clans\/([^/]+)\/members(?:\/([^/]+))?$/,
  );
  if (!match) throw httpError(404, 'NOT_FOUND', 'Not found');
  const clanId = decodeURIComponent(match[1]);
  await assertClanExists(database, clanId);
  const id = match[2] ? decodeURIComponent(match[2]) : null;
  if (request.method === 'GET' && !id) {
    const { members } = await getClanData(database, clanId);
    const limit = Number(url.searchParams.get('limit') ?? 20);
    const found = searchMembers(
      members,
      url.searchParams.get('q') ?? '',
      Number.isInteger(limit) && limit > 0 ? Math.min(limit, 500) : 20,
    );
    sendJson(response, 200, { total: members.length, members: found }, origin);
    return true;
  }
  if (request.method === 'GET' && id) {
    const { members } = await getClanData(database, clanId);
    const member = members.find((item) => item.id === id);
    if (!member) throw httpError(404, 'NOT_FOUND', 'Member not found');
    sendJson(response, 200, member, origin);
    return true;
  }
  if (request.method === 'POST' && !id) {
    const member = await createMember(
      database,
      clanId,
      await readJsonBody(request),
    );
    sendJson(response, 201, member, origin);
    return true;
  }
  if (request.method === 'PATCH' && id) {
    const member = await updateMember(
      database,
      clanId,
      id,
      await readJsonBody(request),
    );
    sendJson(response, 200, member, origin);
    return true;
  }
  if (request.method === 'DELETE' && id) {
    await deleteMember(database, clanId, id);
    sendJson(response, 200, { deleted: true }, origin);
    return true;
  }
  throw httpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
}

async function handleAdminRequest(
  request,
  response,
  url,
  env,
  database,
  loginLimiter,
  demoData,
) {
  if (url.pathname === '/api/admin/session' && request.method === 'GET') {
    sendJson(
      response,
      200,
      { authenticated: hasAdminSession(request, env) },
      request.headers.origin,
    );
    return true;
  }

  if (url.pathname === '/api/admin/login' && request.method === 'POST') {
    const config = getAdminConfig(env);
    if (!config) {
      sendJson(
        response,
        503,
        errorPayload(
          'ADMIN_NOT_CONFIGURED',
          'Admin credentials are not configured',
        ),
        request.headers.origin,
      );
      return true;
    }
    const retryAfter = await loginLimiter.retryAfter(request, 'admin');
    if (retryAfter > 0) {
      sendLoginRateLimit(response, request.headers.origin, retryAfter);
      return true;
    }
    const body = await readJsonBody(request);
    if (!credentialsMatch(body.username, body.password, config)) {
      await loginLimiter.recordFailure(request, 'admin');
      sendJson(
        response,
        401,
        errorPayload(
          'INVALID_CREDENTIALS',
          'Invalid admin username or password',
        ),
        request.headers.origin,
      );
      return true;
    }
    await loginLimiter.clear(request, 'admin');
    const token = createSessionToken(config.username, config.sessionSecret);
    sendJson(response, 200, { authenticated: true }, request.headers.origin, {
      'set-cookie': [
        cookieHeader(
          ADMIN_SESSION_COOKIE,
          token,
          ADMIN_SESSION_TTL_SECONDS,
          secureRequest(request, env),
        ),
        // One identity per browser: a root sign-in ends any reader session.
        cookieHeader(GUEST_SESSION_COOKIE, '', 0, secureRequest(request, env)),
      ],
    });
    return true;
  }

  if (url.pathname === '/api/admin/logout' && request.method === 'POST') {
    sendJson(response, 200, { authenticated: false }, request.headers.origin, {
      'set-cookie': [
        cookieHeader(ADMIN_SESSION_COOKIE, '', 0, secureRequest(request, env)),
        cookieHeader(GUEST_SESSION_COOKIE, '', 0, secureRequest(request, env)),
      ],
    });
    return true;
  }

  if (!url.pathname.startsWith('/api/admin/')) return false;
  requestAdmin(request, env);

  if (url.pathname === '/api/admin/data' && request.method === 'GET') {
    if (!database) {
      sendJson(
        response,
        demoData ? 200 : 404,
        demoData ?? errorPayload('NOT_FOUND', 'Clan data has not been seeded'),
        request.headers.origin,
      );
      return true;
    }
    const clanId = await adminClanId(url, database);
    const data = clanId
      ? await getClanData(database, clanId)
      : { members: [], events: [], locations: [] };
    sendJson(
      response,
      data ? 200 : 404,
      data ?? errorPayload('NOT_FOUND', 'Clan data has not been seeded'),
      request.headers.origin,
    );
    return true;
  }

  if (!database) {
    throw Object.assign(
      new Error(
        'The demo database is read-only; configure D1 to enable admin writes',
      ),
      { status: 503, code: 'DEMO_DATABASE_READ_ONLY' },
    );
  }

  if (await handleRootRequest(request, response, url, env, database))
    return true;

  if (
    url.pathname === '/api/admin/siblings/reorder' &&
    request.method === 'POST'
  ) {
    const clanId = requireClanId(await adminClanId(url, database));
    const members = await reorderSiblings(
      database,
      clanId,
      await readJsonBody(request),
    );
    sendJson(response, 200, members, request.headers.origin);
    return true;
  }

  const locationMatch = url.pathname.match(
    /^\/api\/admin\/locations(?:\/([^/]+))?$/,
  );
  if (locationMatch) {
    const clanId = requireClanId(await adminClanId(url, database));
    const id = locationMatch[1] ? decodeURIComponent(locationMatch[1]) : null;
    if (request.method === 'POST' && !id) {
      const location = await createLocation(
        database,
        clanId,
        await readJsonBody(request),
      );
      sendJson(response, 201, location, request.headers.origin);
      return true;
    }
    if (request.method === 'PATCH' && id) {
      const location = await updateLocation(
        database,
        clanId,
        id,
        await readJsonBody(request),
      );
      sendJson(response, 200, location, request.headers.origin);
      return true;
    }
    if (request.method === 'DELETE' && id) {
      await deleteLocation(database, clanId, id);
      sendJson(response, 200, { deleted: true }, request.headers.origin);
      return true;
    }
  }

  if (
    url.pathname === '/api/admin/shared-members' &&
    request.method === 'POST'
  ) {
    const clanId = requireClanId(await adminClanId(url, database));
    const member = await shareMember(
      database,
      clanId,
      await readJsonBody(request),
    );
    sendJson(response, 201, member, request.headers.origin);
    return true;
  }

  const memberMatch = url.pathname.match(
    /^\/api\/admin\/members(?:\/([^/]+))?$/,
  );
  if (memberMatch) {
    const clanId = requireClanId(await adminClanId(url, database));
    const id = memberMatch[1] ? decodeURIComponent(memberMatch[1]) : null;
    if (request.method === 'POST' && !id) {
      const member = await createMember(
        database,
        clanId,
        await readJsonBody(request),
      );
      sendJson(response, 201, member, request.headers.origin);
      return true;
    }
    if (request.method === 'PATCH' && id) {
      const member = await updateMember(
        database,
        clanId,
        id,
        await readJsonBody(request),
      );
      sendJson(response, 200, member, request.headers.origin);
      return true;
    }
    if (request.method === 'DELETE' && id) {
      await deleteMember(database, clanId, id);
      sendJson(response, 200, { deleted: true }, request.headers.origin);
      return true;
    }
  }

  const eventMatch = url.pathname.match(/^\/api\/admin\/events(?:\/([^/]+))?$/);
  if (eventMatch) {
    const clanId = requireClanId(await adminClanId(url, database));
    const id = eventMatch[1] ? decodeURIComponent(eventMatch[1]) : null;
    if (request.method === 'POST' && !id) {
      const event = await createEvent(
        database,
        clanId,
        await readJsonBody(request),
      );
      sendJson(response, 201, event, request.headers.origin);
      return true;
    }
    if (request.method === 'PATCH' && id) {
      const event = await updateEvent(
        database,
        clanId,
        id,
        await readJsonBody(request),
      );
      sendJson(response, 200, event, request.headers.origin);
      return true;
    }
    if (request.method === 'DELETE' && id) {
      await deleteEvent(database, clanId, id);
      sendJson(response, 200, { deleted: true }, request.headers.origin);
      return true;
    }
  }

  sendJson(
    response,
    404,
    errorPayload('NOT_FOUND', 'Admin resource not found'),
    request.headers.origin,
  );
  return true;
}

function viewerSummary(viewer) {
  return { role: viewer.role, name: viewer.name ?? null };
}

/**
 * Calendar apps cannot send cookies, so the feed URL carries a signed grant.
 * Root and account grants name the clan and grantee, and are checked again on
 * every fetch so removing access also stops the feed. The legacy shared guest
 * password keeps its original single-clan token.
 */
function createCalendarToken(env, viewer, clanId) {
  if (viewer.role === 'guest') {
    return createSessionToken(
      CALENDAR_TOKEN_SUBJECT,
      getGuestConfig(env).sessionSecret,
      { ttlSeconds: CALENDAR_TOKEN_TTL_SECONDS },
    );
  }
  const grantee = viewer.role === 'root' ? 'root' : viewer.accountId;
  return createSessionToken(
    `${CALENDAR_TOKEN_SUBJECT}:${clanId}:${grantee}`,
    getAdminConfig(env).sessionSecret,
    { ttlSeconds: CALENDAR_TOKEN_TTL_SECONDS },
  );
}

async function resolveCalendarClan(env, database, token) {
  const rootConfig = getAdminConfig(env);
  const subject = rootConfig
    ? verifySessionToken(token, rootConfig.sessionSecret)
    : null;
  const grant = /^calendar:([^:]+):([^:]+)$/.exec(subject ?? '');
  if (grant && database) {
    const [, clanId, grantee] = grant;
    const clans = await listClans(database);
    const clan = clans.find((item) => item.id === clanId);
    if (!clan) return null;
    if (grantee === 'root') return clan;
    const rows = await database`
      SELECT clan_id FROM account_clans
      WHERE account_id = ${grantee} AND clan_id = ${clanId}
    `;
    return rows.length > 0 ? clan : null;
  }
  const guestConfig = getGuestConfig(env);
  if (
    guestConfig &&
    verifySessionToken(token, guestConfig.sessionSecret) ===
      CALENDAR_TOKEN_SUBJECT
  ) {
    if (!database) return { id: null, name: null };
    // An old shared-password feed now follows the Khách account's first clan.
    await legacyGuestAccount(database, env);
    const rows = await database`
      SELECT clan_id FROM account_clans
      WHERE account_id = ${LEGACY_GUEST_ACCOUNT_ID}
      ORDER BY clan_id
    `;
    const clans = await listClans(database);
    return clans.find((clan) => clan.id === String(rows[0]?.clan_id)) ?? null;
  }
  return null;
}

export function createApiHandler({
  database = null,
  env = process.env,
  loginLimiter = createLoginLimiter(),
  demoData,
} = {}) {
  return async (request, response) => {
    const requestOrigin = request.headers.origin;
    const url = new URL(
      request.url ?? '/',
      `http://${request.headers.host ?? 'localhost'}`,
    );

    if (request.method === 'OPTIONS') {
      sendJson(response, 204, {}, requestOrigin);
      return;
    }

    try {
      if (
        await handleGuestRequest(
          request,
          response,
          url,
          env,
          database,
          loginLimiter,
        )
      )
        return;
      if (
        await handleAdminRequest(
          request,
          response,
          url,
          env,
          database,
          loginLimiter,
          demoData,
        )
      )
        return;
      if (await handleAgentRequest(request, response, url, database)) return;

      if (request.method === 'GET' && url.pathname === '/health') {
        sendJson(response, 200, { status: 'ok' }, requestOrigin);
        return;
      }

      if (request.method === 'GET' && url.pathname === '/api/calendar/link') {
        const viewer = await requestClanReader(request, env, database);
        const clan = database
          ? selectClan(viewer, url.searchParams.get('clan'))
          : null;
        if (database && !clan) {
          throw httpError(403, 'NO_CLAN_ACCESS', 'No clan is available');
        }
        if (viewer.role === 'guest' && !getGuestConfig(env)) {
          throw httpError(403, 'NO_CLAN_ACCESS', 'No clan is available');
        }
        const token = createCalendarToken(
          env,
          database ? viewer : { ...viewer, role: 'guest' },
          clan?.id,
        );
        sendJson(
          response,
          200,
          { path: `/api/calendar/${token}.ics` },
          requestOrigin,
        );
        return;
      }

      const calendarMatch = url.pathname.match(
        /^\/api\/calendar\/([A-Za-z0-9_.-]+)\.ics$/,
      );
      if (calendarMatch && request.method === 'GET') {
        const clan = await resolveCalendarClan(env, database, calendarMatch[1]);
        const data = !clan
          ? null
          : database
            ? await getClanData(database, clan.id)
            : demoData;
        if (!data) {
          sendJson(
            response,
            404,
            errorPayload('NOT_FOUND', 'Not found'),
            requestOrigin,
          );
          return;
        }
        const lang = url.searchParams.get('lang');
        const locale = ['vi', 'en', 'fr'].includes(lang) ? lang : 'vi';
        // Loaded on demand: the feed code is TypeScript, which older Node 22.x cannot import
        // without a flag, and that must not stop the rest of the API from starting.
        const { buildIcsCalendar } = await import('../lib/calendar-feed.ts');
        const body = buildIcsCalendar({
          members: data.members,
          events: data.events,
          locale,
          calendarName:
            url.searchParams.get('name')?.trim().slice(0, 80) ||
            (env.CLAN_DISPLAY_NAME?.trim()
              ? `Họ ${env.CLAN_DISPLAY_NAME.trim()}`
              : 'Gia phả dòng họ'),
        });
        response.writeHead(200, {
          'content-type': 'text/calendar; charset=utf-8',
          'content-disposition': 'inline; filename="clan-calendar.ics"',
          'cache-control': 'private, max-age=3600',
        });
        response.end(body);
        return;
      }

      if (request.method === 'GET' && url.pathname === '/api/clan') {
        const viewer = await requestClanReader(request, env, database);
        if (!database) {
          if (!demoData) {
            sendJson(
              response,
              404,
              { error: 'Clan data has not been seeded' },
              requestOrigin,
            );
            return;
          }
          sendJson(
            response,
            200,
            { ...demoData, viewer: viewerSummary(viewer) },
            requestOrigin,
          );
          return;
        }
        const clan = selectClan(viewer, url.searchParams.get('clan'));
        if (!clan) {
          if (viewer.role !== 'root') {
            throw httpError(
              403,
              'NO_CLAN_ACCESS',
              'This account has no clan access yet',
            );
          }
          sendJson(
            response,
            200,
            {
              members: [],
              events: [],
              locations: [],
              clan: null,
              clans: [],
              viewer: viewerSummary(viewer),
            },
            requestOrigin,
          );
          return;
        }
        const data = await getClanData(database, clan.id);
        sendJson(
          response,
          200,
          {
            ...data,
            clan,
            clans: viewer.clans,
            viewer: viewerSummary(viewer),
          },
          requestOrigin,
        );
        return;
      }

      sendJson(
        response,
        404,
        errorPayload('NOT_FOUND', 'Not found'),
        requestOrigin,
      );
    } catch (error) {
      const status = error?.status ?? 503;
      const code =
        error?.code ??
        (status === 422 ? 'VALIDATION_ERROR' : 'SERVICE_UNAVAILABLE');
      const message =
        status >= 500
          ? 'The clan service is temporarily unavailable'
          : error.message;
      if (status >= 500) console.error('Clan API request failed', error);
      sendJson(
        response,
        status,
        errorPayload(code, message, error?.details),
        requestOrigin,
      );
    }
  };
}
