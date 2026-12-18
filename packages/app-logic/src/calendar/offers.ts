import { hasCalendarCapabilities } from "@ohmail/client-engine/calendar-acts";
import {
  reviewedDeleteScopes,
  deleteAudienceOf,
  sameDeleteAudience,
  eventTimeOf,
  parseRRule,
  type ZoneSource,
} from "@ohmail/cal-core";
import type { CalendarCapability } from "@ohmail/cal-core";
import type { CalendarEventRecord } from "@ohmail/wire";
/**
 * WHAT MAY BE PRESSED on an event, by its calendar and the calendar's connection: one table, read by every view and
 * the card, so a calendar that can only be looked at is never offered a change anywhere.
 */
import type { CalendarConnectionRecord, CalendarRecord } from "@ohmail/wire";

export { hasCalendarCapabilities };

export function connectionAllowsCalendarWrites(connection: CalendarConnectionRecord): boolean {
  return (
    connection.status === "active" ||
    ((connection.provider === "caldav" ||
      (hasCalendarCapabilities(connection) &&
        (connection.provider === "google" || connection.provider === "microsoft"))) &&
      connection.status === "failing")
  );
}

/** A calendar that can be looked at here and not changed: shared to look at, busy times only, a subscription, a connection that waits. */
export function viewOnlyOf(
  calendar: CalendarRecord,
  connection: CalendarConnectionRecord | undefined,
): boolean {
  if (calendar.access === "reader" || calendar.access === "busy" || calendar.subscribed) return true;
  if (connection === undefined) return true;
  return connection.provider === "ics" || !connectionAllowsCalendarWrites(connection);
}

/**
 * A calendar's colour as a hue on the ring (0 to 359), `neutral` where it has none or one that is no `#rrggbb`. The
 * kit mixes what is drawn from the tokens; this only says where on the ring the calendar stands.
 */
export function hueOf(color: string | null): number | "neutral" {
  const m = color === null ? null : /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!m) return "neutral";
  const [r, g, b] = [m[1]!, m[2]!, m[3]!].map((h) => parseInt(h, 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min) return "neutral";
  const d = max - min;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return Math.round((((h * 60) % 360) + 360) % 360);
}

/** A saved record from an earlier server keeps the original device rules. */
export function calendarOffers(
  connection: CalendarConnectionRecord | undefined,
  calendar: CalendarRecord | undefined,
  word: CalendarCapability,
): boolean {
  const provider = connection?.provider;
  if (hasCalendarCapabilities(connection)) {
    if (calendar?.capabilities) return calendar.capabilities.includes(word);
    if (word === "guests" && provider === "caldav") return calendar?.autoSchedule === true;
    return connection.capabilities.includes(word);
  }
  switch (word) {
    case "call_link":
      return provider === "caldav";
    case "reminders_many":
      return provider !== "microsoft";
    case "guests":
      return provider !== "caldav" || calendar?.autoSchedule === true;
    case "guests_on_series":
      return false;
    case "cancel_message":
      return provider === "microsoft";
    case "private_on_occurrence":
    case "floating_time":
      return true;
    default:
      return false;
  }
}

/** Only a cached organizer copy needs a fallback. Its reviewed audience travels with the delete. */
export function cachedDeleteScopes(
  record: CalendarEventRecord,
  connection: CalendarConnectionRecord | undefined,
  zones: ZoneSource,
): NonNullable<CalendarEventRecord["deleteScopes"]> {
  const provider = connection?.provider;
  const skipped = (provider === "google" || provider === "microsoft") && !!record.repeat?.excluded.length;
  if (!hasCalendarCapabilities(connection))
    return skipped ? ["occurrence", "record"] : ["occurrence", "following", "record"];
  const first = eventTimeOf(record.start);
  if (!first || !record.repeat) return [];
  const place =
    provider === "caldav" ? "caldav:" + (connection.serverHost ?? "collection") : connection.provider;
  const scopes = reviewedDeleteScopes(place, parseRRule(record.repeat.rules[0]!), first, zones, Date.now());
  return skipped ? scopes.filter((scope) => scope !== "following") : scopes;
}

// Outlook checks both organizer copies under their own tags. A different audience needs a new review.
export function matchingRemovalAudience(record: CalendarEventRecord, key: string) {
  const members = record.deleteMembers ?? [];
  const day = members.find((m) => m.at !== null && String(m.at) === key);
  const master = members.find((m) => m.at === null);
  const audience = (member: typeof master) =>
    member && deleteAudienceOf([{ ...member, at: null }], { kind: "record" })?.audience;
  const a = audience(master),
    b = audience(day);
  return !!a && !!b && sameDeleteAudience(a, b);
}
