import type { ClanEvent, Member } from '../data/types.ts';
import { getCalendarEvents, getEventDatesForYear } from './clan.ts';
import { type Locale, translate } from './i18n.ts';

/** Reminder offsets, relative to midnight at the start of an all-day event. */
export const CALENDAR_ALARMS = [
  // 3 days before, 09:00
  { trigger: '-PT63H', count: 3 },
  // the day before, 09:00
  { trigger: '-PT15H', count: 1 },
  // the day itself, 08:00
  { trigger: 'PT8H', count: 0 },
] as const;

export interface CalendarFeedOptions {
  members: Member[];
  events: ClanEvent[];
  locale?: Locale;
  /** Display name used for the calendar title. */
  calendarName: string;
  now?: Date;
  yearsBack?: number;
  yearsAhead?: number;
}

export function escapeIcsText(value: string) {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/[;,]/g, (char) => `\\${char}`);
}

/** Fold content lines to 75 octets without splitting a UTF-8 character. */
export function foldIcsLine(line: string) {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) return line;
  const parts: string[] = [];
  let current = '';
  let currentBytes = 0;
  let limit = 75;
  for (const char of line) {
    const bytes = encoder.encode(char).length;
    if (currentBytes + bytes > limit) {
      parts.push(current);
      current = '';
      currentBytes = 0;
      limit = 74; // continuation lines start with a space
    }
    current += char;
    currentBytes += bytes;
  }
  parts.push(current);
  return parts.join('\r\n ');
}

function compactDate(isoDate: string) {
  return isoDate.replaceAll('-', '');
}

function nextDay(isoDate: string) {
  const [year, month, day] = isoDate.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + 1));
  return date.toISOString().slice(0, 10);
}

function utcStamp(date: Date) {
  return date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
}

function describeEvent(
  event: ClanEvent,
  members: Member[],
  locale: Locale,
): string {
  const lines: string[] = [];
  if (event.calendar === 'lunar') {
    lines.push(
      translate(locale, 'lunarDate', {
        day: event.day,
        month: event.month,
      }),
    );
  }
  if (event.description) lines.push(event.description);
  if (event.locationAddress) lines.push(event.locationAddress);
  if (event.locationGoogleMapUrl) lines.push(event.locationGoogleMapUrl);
  const names = event.relatedMemberIds
    .map((id) => members.find((member) => member.id === id)?.fullName)
    .filter((name): name is string => Boolean(name));
  if (names.length > 0 && event.type !== 'death-anniversary') {
    lines.push(names.join(', '));
  }
  return lines.join('\n');
}

export function buildIcsCalendar({
  members,
  events,
  locale = 'vi',
  calendarName,
  now = new Date(),
  yearsBack = 1,
  yearsAhead = 3,
}: CalendarFeedOptions) {
  const stamp = utcStamp(now);
  const startYear = now.getUTCFullYear() - yearsBack;
  const endYear = now.getUTCFullYear() + yearsAhead;
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Clan Archive//Family Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calendarName)}`,
    'X-WR-TIMEZONE:Asia/Ho_Chi_Minh',
    'REFRESH-INTERVAL;VALUE=DURATION:PT12H',
    'X-PUBLISHED-TTL:PT12H',
  ];

  const occurrences = new Map<string, string[]>();
  for (const event of getCalendarEvents(members, events, locale)) {
    for (let year = startYear; year <= endYear; year += 1) {
      for (const date of getEventDatesForYear(event, year)) {
        const uid = `${event.id}-${date}@clan-archive`;
        if (occurrences.has(uid)) continue;
        const summary = escapeIcsText(event.title);
        const location = [event.location, event.locationAddress]
          .filter(Boolean)
          .join(' - ');
        const description = describeEvent(event, members, locale);
        const entry = [
          'BEGIN:VEVENT',
          `UID:${uid}`,
          `DTSTAMP:${stamp}`,
          `DTSTART;VALUE=DATE:${compactDate(date)}`,
          `DTEND;VALUE=DATE:${compactDate(nextDay(date))}`,
          `SUMMARY:${summary}`,
          ...(location ? [`LOCATION:${escapeIcsText(location)}`] : []),
          ...(description ? [`DESCRIPTION:${escapeIcsText(description)}`] : []),
          'TRANSP:TRANSPARENT',
          ...CALENDAR_ALARMS.flatMap((alarm) => [
            'BEGIN:VALARM',
            'ACTION:DISPLAY',
            `TRIGGER:${alarm.trigger}`,
            `DESCRIPTION:${escapeIcsText(
              alarm.count === 0
                ? translate(locale, 'notificationToday', { event: event.title })
                : alarm.count === 1
                  ? translate(locale, 'calendarAlarmTomorrow', {
                      event: event.title,
                    })
                  : translate(locale, 'notificationInDays', {
                      event: event.title,
                      count: alarm.count,
                    }),
            )}`,
            'END:VALARM',
          ]),
          'END:VEVENT',
        ];
        occurrences.set(uid, entry);
      }
    }
  }

  const sorted = [...occurrences.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  );
  for (const [, entry] of sorted) lines.push(...entry);
  lines.push('END:VCALENDAR');
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
}
