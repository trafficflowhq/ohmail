/**
 * DOES THE PROVIDER'S OBJECT ALREADY HOLD A CHANGE? Asked once, when a change was refused for its
 * version (412): an earlier attempt of the same write may have landed and its answer been lost. A
 * change every field of which the object holds is done; anything else is a version the change was
 * not made on, and nothing is sent again. Where a field cannot be told from the object as read, the
 * answer is no: a write is refused before it is ever sent twice over another's change.
 */
import { formatRRule, momentOrUtc, type CalEvent, type EventTime, type ZoneSource } from "@ohmail/cal-core";
import type { EventChange, WriteTarget } from "./port.js";

export function ordinarySharedChange(change: EventChange): boolean {
  return Object.keys(change).every((key) =>
    ["summary", "description", "location", "start", "end"].includes(key),
  );
}

const blank = (v: string | null | undefined): string | null =>
  v === undefined || v === null || v === "" ? null : v;

/** The same time: one day for a day, one moment for a time. */
function sameTime(a: EventTime | null, b: EventTime, zones: ZoneSource): boolean {
  if (a === null) return false;
  if (a.kind === "date" || b.kind === "date") {
    return (
      a.kind === "date" && b.kind === "date" && a.year === b.year && a.month === b.month && a.day === b.day
    );
  }
  return momentOrUtc(a, zones) === momentOrUtc(b, zones);
}

/** The minutes before the start each of the event's reminders rings at, where every one of them says so. */
function alarmMinutes(event: CalEvent): number[] | null {
  const out: number[] = [];
  for (const a of event.alarms) {
    // A silent alarm never rings; its trigger is beside the point.
    if (a.action === "NONE") continue;
    // A reminder by mail is not the device's reminder, whatever minutes it names.
    if (a.action === "EMAIL") return null;
    const t = a.trigger;
    if (t === null || t.kind !== "relative" || t.to !== "START") return null;
    const d = t.duration;
    // Nine hundred seconds are fifteen minutes; fifteen minutes and some seconds are not.
    const minutes =
      (d.weeks ?? 0) * 7 * 24 * 60 +
      (d.days ?? 0) * 24 * 60 +
      (d.hours ?? 0) * 60 +
      (d.minutes ?? 0) +
      (d.seconds ?? 0) / 60;
    if (!Number.isInteger(minutes)) return null;
    out.push(d.negative ? minutes : -minutes);
  }
  return out.sort((x, y) => x - y);
}

/** Every field the change names, as the object holds it. */
export function alreadyHolds(change: EventChange, event: CalEvent, zones: ZoneSource): boolean {
  if (change.summary !== undefined && blank(event.summary) !== blank(change.summary)) return false;
  if (change.description !== undefined && blank(event.description) !== blank(change.description))
    return false;
  if (change.location !== undefined && blank(event.location) !== blank(change.location)) return false;
  if (change.url !== undefined && blank(event.url) !== blank(change.url)) return false;
  if (change.start !== undefined && !sameTime(event.start, change.start, zones)) return false;
  if (change.end !== undefined && !sameTime(event.end, change.end, zones)) return false;
  if (change.busy !== undefined && (event.transparency !== "TRANSPARENT") !== change.busy) return false;
  if (
    change.private !== undefined &&
    (event.classification === "PRIVATE" || event.classification === "CONFIDENTIAL") !== change.private
  )
    return false;
  if (change.rule !== undefined) {
    const held =
      event.rules.length === 0
        ? null
        : event.rules.length === 1 && event.rules[0]!.rule !== null
          ? formatRRule(event.rules[0]!.rule)
          : undefined;
    if (held === undefined || held !== (change.rule === null ? null : formatRRule(change.rule))) return false;
  }
  if (change.attendees !== undefined) {
    const held = new Map(
      event.attendees.flatMap((a) =>
        a.email === null ? [] : [[a.email, a.role === "OPT-PARTICIPANT"] as const],
      ),
    );
    if (held.size !== change.attendees.length) return false;
    for (const p of change.attendees) if (held.get(p.email.toLowerCase()) !== p.optional) return false;
  }
  if (change.alarms !== undefined) {
    const held = alarmMinutes(event);
    if (held === null || JSON.stringify(held) !== JSON.stringify([...change.alarms].sort((x, y) => x - y)))
      return false;
  }
  return true;
}

/** Cloud replies can omit guests or carry identities the calendar reader cannot keep. */
export function incompleteAudience(raw: Readonly<Record<string, unknown>>, event: CalEvent): boolean {
  const attendees = raw.attendees;
  return (
    raw.attendeesOmitted === true ||
    raw["attendees@odata.nextLink"] !== undefined ||
    (raw.organizer != null && !event.organizer?.email) ||
    (attendees !== undefined && (!Array.isArray(attendees) || attendees.length !== event.attendees.length))
  );
}

/** Check the addresses the provider will notify, including any attendee its reader could not represent. */
export function sameAudience(
  expected: NonNullable<WriteTarget["audience"]>,
  event: CalEvent,
  count = event.attendees.length,
): boolean {
  if (
    event.status === "CANCELLED" ||
    event.recurrenceId ||
    event.rules.length ||
    event.added.length ||
    event.excluded.length
  )
    return false;
  if (event.organizer && !event.organizer.email) return false;
  const organizer = event.organizer?.email ?? null;
  if (new Set(expected.guests).size !== expected.guests.length) return false;
  if (organizer !== expected.organizer || event.attendees.length !== count) return false;
  const guests = new Set<string>();
  for (const person of event.attendees) {
    if (person.email === null) return false;
    if (person.email !== organizer) guests.add(person.email);
  }
  return guests.size === expected.guests.length && expected.guests.every((address) => guests.has(address));
}

export function sameCancellationAudience(
  expected: import("./port.js").WriteTarget["audience"],
  items: readonly Extract<import("./port.js").ChangeItem, { kind: "upsert" }>[],
): boolean {
  if (!expected) return false;
  const guests = new Set<string>();
  for (const item of items) {
    const organizer = item.event.organizer?.email?.trim().toLowerCase() ?? null;
    if (item.audienceIncomplete || organizer !== expected.organizer) return false;
    for (const attendee of item.event.attendees) {
      const address = attendee.email?.trim().toLowerCase();
      if (!address) return false;
      if (address !== organizer) guests.add(address);
    }
  }
  return guests.size === expected.guests.length && expected.guests.every((guest) => guests.has(guest));
}
