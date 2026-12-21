import {
  eventTimeOf,
  platformZoneName,
  readerZones,
  wallInstants,
  type CalendarEventRecord,
} from "@ohmail/app-logic/calendar";
import type { CalendarTime } from "@ohmail/wire";
import { normalizedRule } from "../calendar/repeat.js";
import type { InvitationLetterProps } from "./InvitationLetterCard.js";

const zones = readerZones();
export const sameTime = (a: CalendarTime | null | undefined, b: CalendarTime | null | undefined) =>
  !!a &&
  !!b &&
  a.kind === b.kind &&
  a.value === b.value &&
  (a.zone === b.zone ||
    (!!a.zone && !!b.zone && (platformZoneName(a.zone) ?? a.zone) === (platformZoneName(b.zone) ?? b.zone)));

// A calendar can store the same appointment in UTC that the letter gives in a named zone.
function matchesTime(saved: CalendarTime | null, proposed: CalendarTime | null) {
  if (!proposed || sameTime(saved, proposed)) return true;
  if (!saved) return false;
  const a = eventTimeOf(saved);
  const b = eventTimeOf(proposed);
  const epoch = a?.kind === "instant" ? a.epochMs : b?.kind === "instant" ? b.epochMs : null;
  const zoned = a?.kind === "zoned" ? a : b?.kind === "zoned" ? b : null;
  return epoch !== null && !!zoned && wallInstants(zoned.wall, zoned.tzid, zones).includes(epoch);
}

function scheduleChanged(props: InvitationLetterProps, copy: CalendarEventRecord) {
  const { start, end, repeat, copyable } = props;
  if (!matchesTime(copy.start, start) || !matchesTime(copy.end, end)) return true;
  // Until the calendar part arrives, a missing rule does not mean the series ended.
  return !!(copyable || repeat) && normalizedRule(repeat) !== normalizedRule(copy.repeat?.rules[0] ?? null);
}

export function unansweredChange(props: InvitationLetterProps, copy?: CalendarEventRecord) {
  const { invitation } = props;
  if (!copy || invitation.method !== "REQUEST" || invitation.answer !== null) return false;
  if (copy.sequence !== invitation.sequence) return copy.sequence < invitation.sequence;
  return scheduleChanged(props, copy);
}

export function invitationChanged(props: InvitationLetterProps, record?: CalendarEventRecord) {
  if (!record || record.sequence >= props.invitation.sequence) return false;
  return (
    scheduleChanged(props, record) ||
    ((props.copyable || props.place !== null) && (record.place ?? "").trim() !== (props.place ?? "").trim())
  );
}
