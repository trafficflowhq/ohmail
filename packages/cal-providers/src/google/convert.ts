/**
 * One record of Google's event list as the calendar's own event.
 *
 * Google's fields are no calendar text and never passed the calendar reader, so nothing here reads
 * past it: the fields go through the core's own writer of a new event (`newEventComponent`),
 * Google's recurrence lines through the core's scan of one content line, and the result is the
 * core's view of that component. Every string that keys or names something is held to the reader's
 * ceiling at this door; a record that breaks one is left out by the reader's word.
 */
import { portableGoogle, portableGoogleReminders } from "../portable.js";
import {
  eventOf,
  floating,
  instant,
  isValidDate,
  isValidWall,
  MAX_LINE_CHARS,
  MAX_PARAMS_PER_LINE,
  MAX_PARAM_VALUE_CHARS,
  MAX_UID_CHARS,
  MAX_ZONE_NAME_CHARS,
  newEventComponent,
  plainDate,
  resolveWall,
  sameName,
  scanContentLine,
  timeProperty,
  wallIn,
  zoned,
  type CalEvent,
  type Component,
  type EventTime,
  type NewEvent,
  type NewPerson,
  type PartStat,
  type Property,
  type ZoneSource,
} from "@ohmail/cal-core";
import { addressOf, callLinkOf, filled as text, instantOfRfc3339, isRecord, leftOut, MAX_PROVIDER_ID_CHARS, pathSegment, reminderOf, type Json, type Left } from "../json-answers.js";
import type { ChangeItem, LeftReason } from "../port.js";
import { incompleteAudience } from "../write-compare.js";

/** What one record is. A cancelled day of a series names its series by Google's id; the series' UID stands on it only sometimes. */
export type Converted =
  | { readonly kind: "item"; readonly item: ChangeItem }
  | { readonly kind: "cancelled_day"; readonly masterId: string; readonly masterSegment: string; readonly uid: string | null; readonly originalStart: EventTime }
  | { readonly kind: "left"; readonly left: Left };

/* ── times ──────────────────────────────────────────────────────────────────────────────────────── */

function dayOf(value: string): EventTime | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.length === 10 ? value : "");
  if (m === null) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return isValidDate(year, month, day) ? plainDate(year, month, day) : null;
}

const CLOCK_ONLY = /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:[.,]\d{1,9})?)?$/;

/**
 * A clock time Google wrote without an offset, which it takes "if a time zone is explicitly
 * specified in timeZone": that zone's clock time. With no zone of its own, the calendar's zone as the
 * list names it, which is an event's default. A zone nobody knows names no moment for it, and the
 * record is left out. With no zone known at all (an answer about one event), the clock time it is,
 * in no zone (a floating time).
 */
function clockOnly(v: unknown, zone: string | undefined, zones: ZoneSource): EventTime | null {
  const m = typeof v === "string" && v.length <= 29 ? CLOCK_ONLY.exec(v) : null;
  if (m === null) return null;
  const second = Number(m[6] ?? 0);
  if (second > 60) return null;
  const clock = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]), hour: Number(m[4]), minute: Number(m[5]), second: Math.min(second, 59) };
  if (!isValidWall(clock)) return null;
  if (zone === undefined) return floating(clock);
  return resolveWall(clock, zone, zones) === null ? null : zoned(clock, zone);
}

/**
 * Google's `{ date }` or `{ dateTime, timeZone }` in the calendar's kinds of time. Google writes the
 * moment with whatever offset the calendar is shown in, and names the event's own zone beside it:
 * the clock time in that zone is worked out from the moment, never cut out of the text. A zone the
 * platform does not know, and a clock time its zone shows twice, stay the moment they are.
 */
export function googleTimeOf(v: unknown, zones: ZoneSource, calendarZone?: string): EventTime | null | "zone_name_too_long" {
  if (!isRecord(v)) return null;
  // A readable day in the date field wins. A blank, a timestamp or an impossible day is no day event: a timed event beside one keeps its time.
  const day = dayOf(text(v.date)?.trim() ?? "");
  if (day !== null) return day;
  const rawZone = text(v.timeZone);
  if (rawZone !== undefined && rawZone.length > MAX_ZONE_NAME_CHARS) return "zone_name_too_long";
  const zone = rawZone?.trim() || undefined;
  const dateTime = text(v.dateTime)?.trim();
  const at = dateTime ? instantOfRfc3339(dateTime) : null;
  if (at === null) return clockOnly(dateTime, zone ?? calendarZone, zones);
  if (zone === undefined) return instant(at);
  const wall = wallIn(at, zone, zones);
  return wall !== null && resolveWall(wall, zone, zones) === at ? zoned(wall, zone) : instant(at);
}

/* ── people ─────────────────────────────────────────────────────────────────────────────────────── */

function personOf(v: unknown): NewPerson | null {
  if (!isRecord(v)) return null;
  const email = addressOf(v.email);
  if (email === undefined) return null;
  const name = text(v.displayName);
  return name === undefined || name.length > MAX_PARAM_VALUE_CHARS ? { email } : { email, name };
}

const ANSWERS: Readonly<Record<string, PartStat>> = { needsAction: "NEEDS-ACTION", accepted: "ACCEPTED", declined: "DECLINED", tentative: "TENTATIVE" };

function inviteesOf(v: unknown): NonNullable<NewEvent["attendees"]> {
  if (!Array.isArray(v)) return [];
  const out: NonNullable<NewEvent["attendees"]>[number][] = [];
  for (const one of v) {
    const person = personOf(one);
    if (person === null) continue;
    const answer = typeof one.responseStatus === "string" && Object.hasOwn(ANSWERS, one.responseStatus) ? ANSWERS[one.responseStatus] : undefined;
    // A room or a resource Google books is no person: its line says so (CUTYPE), its role as Google keeps it.
    out.push({
      ...person, role: one.optional === true ? "OPT-PARTICIPANT" : "REQ-PARTICIPANT",
      ...(one.resource === true && { kind: "RESOURCE" }), ...(answer === undefined ? {} : { partstat: answer }),
    });
  }
  return out;
}

/** Google's own attendee line, or null when its self flags are ambiguous or unreadable. */
export function googleSelfAttendee(people: unknown): string | null | undefined {
  if (!Array.isArray(people)) return undefined;
  const selves = people.filter((person) => isRecord(person) && person.self === true);
  if (selves.length === 0) return undefined;
  return selves.length === 1 ? addressOf(selves[0].email) ?? null : null;
}

/* ── the repeat ─────────────────────────────────────────────────────────────────────────────────── */

/** The lines Google keeps a repeat in ("RRULE, EXRULE, RDATE and EXDATE lines"). A line of another name is no part of it and is not taken. */
const RECURRENCE_NAMES: readonly string[] = ["RRULE", "EXRULE", "RDATE", "EXDATE"];

/**
 * Google's recurrence lines as properties, each taken apart by the core's own scan of a content
 * line. A line that is none, or that breaks a ceiling the reader holds, spoils the event: a repeat
 * drawn wrong is worse than an event left out and said.
 */
function recurrenceOf(v: unknown): readonly Property[] | LeftReason {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return "unreadable";
  const out: Property[] = [];
  for (const rawLine of v) {
    if (typeof rawLine !== "string") return "unreadable";
    if (rawLine.length > MAX_LINE_CHARS) return "line_too_long";
    // Google may fold a long rule over several lines; a fold is one line's wrap, not a second line.
    const line = rawLine.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").replace(/\n$/, "");
    if (/[\r\n]/.test(line)) return "unreadable";
    const scanned = scanContentLine(line, MAX_PARAMS_PER_LINE);
    if (scanned === "too_many_parameters") return scanned;
    if (scanned === null) return "unreadable";
    // Google may indent a recurrence line; the indent is not part of the name.
    const name = scanned.name.replace(/^[ \t]+/, "");
    if (!RECURRENCE_NAMES.some((allowed) => sameName(name, allowed))) continue;
    for (const param of scanned.params) {
      const tooLong = !param.bare && (param.values.length === 0 || param.values.some((value) => value.length > MAX_ZONE_NAME_CHARS));
      if (tooLong && sameName(param.name.trim(), "TZID")) return "zone_name_too_long";
    }
    out.push({ ...scanned, name });
  }
  return out;
}

/* ── reminders ──────────────────────────────────────────────────────────────────────────────────── */

/** Google's ways of reminding: a notice on the screen or a mail. A way of another name (the old text message) rings nowhere here. */
const REMINDER_WAYS: Readonly<Record<string, boolean>> = { popup: false, email: true };

/** A list of Google's `{ method, minutes }` as reminders, each once; what Google could not have written is not taken. */
function remindersOf(list: unknown): readonly Component[] {
  if (!Array.isArray(list)) return [];
  const out = new Map<string, Component>();
  for (const one of list) {
    if (!isRecord(one) || typeof one.method !== "string" || !Object.hasOwn(REMINDER_WAYS, one.method)) continue;
    const alarm = reminderOf(one.minutes, REMINDER_WAYS[one.method]);
    if (alarm !== null) out.set(`${one.method}|${String(one.minutes)}`, alarm);
  }
  return [...out.values()];
}

export function googleDefaultReminders(list: unknown) {
  return Array.isArray(list)
    ? { alarms: remindersOf(list), portable: portableGoogleReminders(list) }
    : undefined;
}

/**
 * An event's reminders: its own, or where it keeps the calendar's (`useDefault`), the calendar's
 * defaults as the event list names them for the person reading. A record without the field keeps
 * the defaults too, as Google writes an event no reminder was asked for. `null` where the event
 * keeps the defaults and the answer names none (Google's answer about one event names no default).
 */
function eventReminders(v: unknown, defaults: readonly Component[] | undefined): readonly Component[] | null {
  if (v === undefined || (isRecord(v) && v.useDefault === true)) return defaults ?? null;
  return isRecord(v) ? remindersOf(v.overrides) : [];
}

/* ── one record ─────────────────────────────────────────────────────────────────────────────────── */

const STATUS: Readonly<Record<string, NonNullable<NewEvent["status"]>>> = { confirmed: "CONFIRMED", tentative: "TENTATIVE" };
const SHOWN_AS: Readonly<Record<string, NonNullable<NewEvent["transparency"]>>> = { opaque: "OPAQUE", transparent: "TRANSPARENT" };
const CLASS: Readonly<Record<string, string>> = { public: "PUBLIC", private: "PRIVATE", confidential: "CONFIDENTIAL" };
const SEQUENCE_MAX = 2 ** 31 - 1;

/** A call's link: Google's own for its meetings, as it stands on the record. */
function linkOf(e: Json): string | undefined {
  const own = callLinkOf(e.hangoutLink);
  if (own !== undefined) return own;
  const entries = isRecord(e.conferenceData) && Array.isArray(e.conferenceData.entryPoints) ? e.conferenceData.entryPoints : [];
  for (const entry of entries) {
    if (!isRecord(entry) || entry.entryPointType !== "video") continue;
    const link = callLinkOf(entry.uri);
    if (link !== undefined) return link;
  }
  return undefined;
}

/** Google lists only ordinary events as eligible for a native move. */
export function isDefaultGoogleEvent(raw: Readonly<Record<string, unknown>>): boolean {
  return raw.eventType === undefined || raw.eventType === "default";
}

/**
 * One record of an event list. `nowMs` stands in for a stamp the record does not carry.
 *
 * A record that is cancelled is a removal: of the stored object itself, or, where it names a series
 * and the day it stood on, of that one day. Everything else is the object as it now stands.
 */
export function convertEvent(
  raw: unknown,
  zones: ZoneSource,
  nowMs: number,
  defaults?: ReturnType<typeof googleDefaultReminders>,
  calendarZone?: string,
): Converted {
  const left = (id: string, reason: LeftReason): Converted => ({ kind: "left", left: leftOut(id, reason) });
  if (!isRecord(raw)) return left("", "unreadable");
  const id = text(raw.id);
  if (id === undefined) return left("", "unreadable");
  if (id.length > MAX_PROVIDER_ID_CHARS) return left(id, "uid_too_long");
  const master = text(raw.recurringEventId);
  if (master !== undefined && master.length > MAX_PROVIDER_ID_CHARS) return left(id, "uid_too_long");
  // An id is asked for and written by its place in an address. One that can stand in none is no id.
  const masterSegment = master === undefined ? "" : pathSegment(master);
  if (pathSegment(id) === null || masterSegment === null) return left("", "unreadable");
  const written = text(raw.iCalUID);
  if (written !== undefined && written.length > MAX_UID_CHARS) return left(id, "uid_too_long");

  const original = master === undefined ? null : googleTimeOf(raw.originalStartTime, zones, calendarZone);
  if (original === "zone_name_too_long") return left(id, original);
  if (raw.status === "cancelled") {
    if (master === undefined) return { kind: "item", item: { kind: "gone", id } };
    return original === null ? left(id, "unreadable") : { kind: "cancelled_day", masterId: master, masterSegment, uid: written ?? null, originalStart: original };
  }
  // A changed day that does not say which day it changes cannot be put with its series.
  if (master !== undefined && original === null) return left(id, "unreadable");

  const start = googleTimeOf(raw.start, zones, calendarZone);
  // endTimeUnspecified: Google wrote an end that is only a compatibility guess; the event has no stated finish, so it keeps none.
  const end = raw.endTimeUnspecified === true ? null : googleTimeOf(raw.end, zones, calendarZone);
  if (start === "zone_name_too_long" || end === "zone_name_too_long") return left(id, "zone_name_too_long");
  if (start === null) return left(id, "unreadable");
  const [summary, description, location] = [text(raw.summary), text(raw.description), text(raw.location)];
  for (const value of [summary, description, location]) if (value !== undefined && value.length > MAX_LINE_CHARS) return left(id, "line_too_long");
  const repeat = master === undefined ? recurrenceOf(raw.recurrence) : [];
  if (typeof repeat === "string") return left(id, repeat);

  const updated = typeof raw.updated === "string" ? instantOfRfc3339(raw.updated) : null;
  const created = typeof raw.created === "string" ? instantOfRfc3339(raw.created) : null;
  const sequence = typeof raw.sequence === "number" && Number.isInteger(raw.sequence) && raw.sequence >= 0 && raw.sequence <= SEQUENCE_MAX ? raw.sequence : undefined;
  const status = typeof raw.status === "string" && Object.hasOwn(STATUS, raw.status) ? STATUS[raw.status] : undefined;
  const shownAs = typeof raw.transparency === "string" && Object.hasOwn(SHOWN_AS, raw.transparency) ? SHOWN_AS[raw.transparency] : undefined;
  const organizer = personOf(raw.organizer);
  const link = linkOf(raw);
  const made = newEventComponent({
    // A changed day carries its series' UID; where Google wrote none, the series' own id keeps the two together.
    uid: written ?? master ?? id,
    dtstamp: instant(updated ?? created ?? nowMs),
    start,
    ...(end === null ? {} : { end }),
    ...(original === null ? {} : { recurrenceId: original }),
    ...(summary === undefined ? {} : { summary }),
    ...(description === undefined ? {} : { description }),
    ...(location === undefined ? {} : { location }),
    ...(sequence === undefined ? {} : { sequence }),
    ...(status === undefined ? {} : { status }),
    ...(shownAs === undefined ? {} : { transparency: shownAs }),
    ...(link === undefined ? {} : { url: link }),
    ...(organizer === null ? {} : { organizer }),
    attendees: inviteesOf(raw.attendees),
  });
  const more: Property[] = [...repeat];
  if (created !== null) more.push(timeProperty("CREATED", instant(created)));
  if (updated !== null) more.push(timeProperty("LAST-MODIFIED", instant(updated)));
  if (typeof raw.visibility === "string" && Object.hasOwn(CLASS, raw.visibility)) more.push({ name: "CLASS", params: [], value: CLASS[raw.visibility]! });
  const reminders = eventReminders(raw.reminders, defaults?.alarms);
  const event: CalEvent = eventOf({ ...made, properties: [...made.properties, ...more], components: [...(reminders ?? [])] });
  // The entity tag is what a change is made against. A record without one (a recorded exchange keeps none) is told apart by its last change.
  const version = text(raw.etag) ?? text(raw.updated) ?? "";
  const selfAttendee = googleSelfAttendee(raw.attendees);
  const calendarOrganizer = isRecord(raw.organizer) && raw.organizer.self === true && raw.locked !== true;
  return {
    kind: "item",
    item: {
      kind: "upsert", id, version: version.length > MAX_PROVIDER_ID_CHARS ? "" : version, event, text: null,
      ...(isDefaultGoogleEvent(raw) && { googleDefaultEvent: true as const }),
      ...(selfAttendee !== undefined && { selfAttendee }),
      ...(calendarOrganizer && { calendarOrganizer: true as const }),
      ...(portableGoogle(raw, defaults?.portable) && { portableCopy: true as const }),
      ...(incompleteAudience(raw, event) && { audienceIncomplete: true }),
      ...(reminders === null && { remindersUnread: true as const }),
    },
  };
}
