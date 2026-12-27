import {
  eventTimeOf,
  platformZoneName,
  readerZones,
  storedTimeOf,
  wallInstants,
  type CalendarEventRecord,
} from "@ohmail/app-logic/calendar";
import type { CalendarTime } from "@ohmail/wire";
import { normalizedRule } from "../calendar/repeat.js";
import type { InvitationLetterProps } from "./InvitationLetterCard.js";

const zones = readerZones();

// A floating or zoned clock can be written with or without seconds; the core reads them as one wall.
function sameWall(a: CalendarTime, b: CalendarTime) {
  const first = eventTimeOf(a);
  const second = eventTimeOf(b);
  return !!first && !!second && storedTimeOf(first).value === storedTimeOf(second).value;
}

export const sameTime = (a: CalendarTime | null | undefined, b: CalendarTime | null | undefined) =>
  !!a &&
  !!b &&
  a.kind === b.kind &&
  (a.value === b.value || ((a.kind === "floating" || a.kind === "zoned") && sameWall(a, b))) &&
  (a.zone === b.zone ||
    (!!a.zone && !!b.zone && (platformZoneName(a.zone) ?? a.zone) === (platformZoneName(b.zone) ?? b.zone)));

// A calendar can store the same appointment in UTC that the letter gives in a named zone.
function matchesTime(saved: CalendarTime | null, proposed: CalendarTime | null, single: boolean) {
  if (!proposed || sameTime(saved, proposed)) return true;
  if (!saved) return false;
  const a = eventTimeOf(saved);
  const b = eventTimeOf(proposed);
  if (a?.kind === "instant" && b?.kind === "instant") return a.epochMs === b.epochMs;
  // Two zones can name one appointment; only a single occurrence reads the two walls as equal.
  if (single && a?.kind === "zoned" && b?.kind === "zoned") {
    const first = wallInstants(a.wall, a.tzid, zones);
    const second = wallInstants(b.wall, b.tzid, zones);
    return first.length === 1 && second.length === 1 && first[0] === second[0];
  }
  const epoch = a?.kind === "instant" ? a.epochMs : b?.kind === "instant" ? b.epochMs : null;
  const zoned = a?.kind === "zoned" ? a : b?.kind === "zoned" ? b : null;
  return epoch !== null && !!zoned && wallInstants(zoned.wall, zoned.tzid, zones).includes(epoch);
}

function scheduleChanged(props: InvitationLetterProps, copy: CalendarEventRecord) {
  const { start, end, repeat, copyable } = props;
  const single =
    copyable &&
    !props.listed &&
    !repeat &&
    !copy.repeat &&
    copy.recurrenceId === "" &&
    props.invitation.recurrenceId === "";
  if (!matchesTime(copy.start, start, single) || !matchesTime(copy.end, end, single)) return true;
  // Until the calendar part arrives, a missing rule does not mean the series ended.
  return (
    !!(copyable || repeat) &&
    normalizedRule(repeat, true) !== normalizedRule(copy.repeat?.rules[0] ?? null, true)
  );
}

export function unansweredChange(props: InvitationLetterProps, copy?: CalendarEventRecord) {
  const { invitation } = props;
  if (!copy || invitation.method !== "REQUEST" || invitation.answer !== null) return false;
  if (copy.sequence !== invitation.sequence) return copy.sequence < invitation.sequence;
  return scheduleChanged(props, copy);
}

// The same place may arrive with or without precomposed accents; one shape reads as equal.
function placeText(place: string | null | undefined) {
  return (place ?? "").trim().normalize("NFC");
}

export function invitationChanged(props: InvitationLetterProps, record?: CalendarEventRecord) {
  if (!record || record.sequence >= props.invitation.sequence) return false;
  return (
    scheduleChanged(props, record) ||
    ((props.copyable || props.place !== null) && placeText(record.place) !== placeText(props.place))
  );
}
