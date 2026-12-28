import type { CalendarEventFace } from "./faces.js";
import {
  addDays,
  clockOf,
  dayOfIso,
  dayNumberOf,
  isoOfDay,
  nowIn,
  eventTimeOf,
  readerZones,
  storedTimeOf,
  viewOnlyOf,
  wallInstants,
  type CalendarConnectionRecord,
  type CalendarRecord,
} from "@ohmail/app-logic/calendar";
import type { CalendarEventFields, CalendarInvitee, CalendarTime } from "@ohmail/wire";
import { verifiedCallLink } from "./event-call.js";

export interface EventDraft {
  readonly copied?: true;
  readonly title: string;
  readonly day: string;
  readonly endDay: string | null;
  readonly from: string;
  readonly to: string;
  readonly allDay: boolean;
  readonly moveLength?: number;
  readonly laterEnd?: true;
  readonly timedEnd?: { readonly inferred: boolean; readonly midnight: boolean };
  readonly zone?: string;
  readonly busy: boolean;
  readonly private: boolean;
  readonly place: string | null;
  readonly notes: string | null;
  readonly callLink?: string | null;
  readonly repeat?: string | null;
  readonly invitees?: readonly CalendarInvitee[];
  readonly alarms?: readonly number[];
}

export function draftCalendars(
  calendars: readonly CalendarRecord[],
  connections: ReadonlyMap<string, CalendarConnectionRecord>,
): readonly CalendarRecord[] {
  return calendars.filter((c) => c.shown && !viewOnlyOf(c, connections.get(c.connectionId)));
}

export function draftCalendarIsReadOnly(
  calendars: readonly CalendarRecord[],
  connections: ReadonlyMap<string, CalendarConnectionRecord>,
  choice: string | null | undefined,
  noChoices: boolean,
): boolean {
  return calendars.some(
    (calendar) =>
      calendar.shown &&
      (calendar.id === choice || noChoices) &&
      viewOnlyOf(calendar, connections.get(calendar.connectionId)),
  );
}

/** A link typed without its scheme starts with a host: dotted labels whose last is a name (`meet.example.com`). */
function startsWithHost(entered: string): boolean {
  const host = entered.split(/[/?#]/, 1)[0]!.replace(/:\d+$/, "");
  const labels = host.split(".");
  const label = (l: string) => /^[a-z\d-]+$/i.test(l) && !l.startsWith("-") && !l.endsWith("-");
  const last = labels.at(-1)!;
  return (
    labels.length >= 2 &&
    labels.every(label) &&
    last.length >= 2 &&
    /^[a-z]/i.test(last) &&
    !/^\d+$/.test(last)
  );
}

/**
 * The call link a draft carries: none, a verified https:// link, or `undefined` where it cannot be taken. A link typed
 * without its scheme takes https:// only where it starts with a host (`meet.example.com/room`); a bare word never does.
 */
export function draftCallLink(value: EventDraft["callLink"]): string | null | undefined {
  const entered = value?.trim();
  if (!entered) return null;
  if (/^[a-z][a-z\d+.-]*:/i.test(entered)) return verifiedCallLink(entered) ?? undefined;
  return startsWithHost(entered) ? (verifiedCallLink(`https://${entered}`) ?? undefined) : undefined;
}

const hour = (h: number) => `${String(h % 24).padStart(2, "0")}:00`;

export function startDraft(anchor: string, minute: number, slot?: string): EventDraft {
  const last = slot?.startsWith("date-") ? slot.slice(5) : null;
  const allDay =
    last !== null && last >= anchor && dayOfIso(last) !== null && dayOfIso(addDays(last, 1)) !== null;
  const [start, end] = slot?.split("-").map(Number) ?? [];
  const endDay = end >= 1440 ? addDays(anchor, Math.floor(end / 1440)) : null;
  const hasSlot = start >= 0 && start < 1440 && start < end && (endDay === null || dayOfIso(endDay) !== null);
  // Midnight starts a different civil day. Keep the last start hour on the chosen date.
  const next = Math.min(23, Math.floor(minute / 60) + 1);
  return {
    title: "",
    day: anchor,
    endDay: allDay ? last : hasSlot ? endDay : null,
    from: hasSlot ? clockOf(start) : hour(next),
    to: hasSlot ? clockOf(end % 1440) : hour(next + 1),
    allDay,
    busy: true,
    private: false,
    place: null,
    notes: null,
  };
}

export function draftClock(value: string): string | null {
  const parts = /^(\d{1,2}):([0-5]\d)$/.exec(value.trim());
  if (!parts || Number(parts[1]) > 23) return null;
  return parts[1]!.padStart(2, "0") + parts[2];
}

export function endDayOf(draft: EventDraft): string {
  if (draft.endDay !== null) return draft.endDay;
  // A later instant in the repeated hour can have an earlier clock reading.
  if (draft.allDay || draft.laterEnd) return draft.day;
  const from = draftClock(draft.from);
  const to = draftClock(draft.to);
  return from !== null && to !== null && to < from ? addDays(draft.day, 1) : draft.day;
}

type TimedFields = Pick<CalendarEventFields, "start" | "end">;
type DraftTimes =
  | {
      times: TimedFields;
      issue: "fold" | "laterEnd" | null;
      minutes?: number;
      instants?: { start: number; end: number };
    }
  | { times: null; issue: "gap" | null; minutes?: never; instants?: never };

export function draftTimes(draft: EventDraft, zone: string): DraftTimes {
  const last = endDayOf(draft);
  if (!dayOfIso(draft.day) || !dayOfIso(last) || last < draft.day) return { times: null, issue: null };
  const stamp = (day: string) => day.replaceAll("-", "");
  if (draft.allDay)
    return {
      times: {
        start: { kind: "date", value: stamp(draft.day) },
        end: { kind: "date", value: stamp(addDays(last, 1)) },
      },
      issue: null,
    };
  const from = draftClock(draft.from);
  const to = draftClock(draft.to);
  if (from === null || to === null) return { times: null, issue: null };
  const times = { start: zonedTime(draft.day, from, zone), end: zonedTime(last, to, zone) };
  const starts = draftInstants(times.start, zone);
  const [start] = starts;
  if (start === undefined) return { times: null, issue: "gap" };
  const length = draft.moveLength;
  const ends = length === undefined ? draftInstants(times.end, zone) : [];
  const laterEnd = draft.laterEnd && (length !== undefined || ends.length > 1);
  const end = length === undefined ? (laterEnd ? ends.at(-1) : ends[0]) : start + length * 60_000;
  if (end === undefined) return { times: null, issue: "gap" };
  if (end <= start) return { times: null, issue: null };
  return {
    times: laterEnd ? { ...times, end: storedTimeOf({ kind: "instant", epochMs: end }) } : times,
    minutes: (end - start) / 60_000,
    instants: { start, end },
    issue: laterEnd ? "laterEnd" : starts.length > 1 || ends.length > 1 ? "fold" : null,
  };
}

function zonedTime(day: string, time: string, zone: string): CalendarTime {
  return { kind: "zoned", value: day.replaceAll("-", "") + "T" + time + "00", zone };
}

function draftInstants(time: CalendarTime, zone: string) {
  const read = eventTimeOf(time);
  return read?.kind === "zoned" ? wallInstants(read.wall, zone, readerZones()) : [];
}

export function clockAt(epoch: number, zone: string) {
  const finish = nowIn(epoch, zone, readerZones());
  if (!finish) return null;
  const day = isoOfDay(finish.day);
  const to = clockOf(finish.minutes);
  const [first] = draftInstants(zonedTime(day, draftClock(to)!, zone), zone);
  return { day, to, laterEnd: first !== undefined && first < epoch ? (true as const) : undefined };
}

export function exactDraftEnd(end: CalendarTime, zone: string) {
  const time = eventTimeOf(end);
  if (time?.kind !== "instant" && (time?.kind !== "zoned" || time.tzid !== "UTC")) return null;
  const epoch = time.kind === "instant" ? time.epochMs : draftInstants(end, "UTC")[0];
  if (epoch === undefined || epoch % 60_000 !== 0) return null;
  return clockAt(epoch, zone);
}

export function timedEndAfter(start: CalendarTime, minutes: number, zone: string): CalendarTime | null {
  const [at] = draftInstants(start, zone);
  if (at === undefined) return null;
  const epochMs = at + minutes * 60_000;
  const end = clockAt(epochMs, zone);
  if (!end) return null;
  return end.laterEnd
    ? storedTimeOf({ kind: "instant", epochMs })
    : zonedTime(end.day, draftClock(end.to)!, zone);
}

export function moveDraftStart(
  draft: EventDraft,
  day: string,
  from: string,
  zone: string,
): Partial<EventDraft> {
  const last = endDayOf(draft);
  const days = dayNumberOf(day)! - dayNumberOf(draft.day)!;
  if (draft.allDay) {
    // Keep the whole span: an implicit end stays implicit, a real end moves by the same days.
    const endDay = draft.endDay === null ? null : addDays(last, days);
    return { day, from, endDay, moveLength: undefined, laterEnd: undefined };
  }
  const endDay = draft.endDay && draft.endDay >= day ? draft.endDay : null;
  if (last === draft.day && draft.moveLength === undefined && !draft.laterEnd) return { day, from, endDay };
  const minutes = draft.moveLength ?? draftTimes(draft, zone).minutes;
  const pending = { day, from, endDay: addDays(last, days), moveLength: minutes };
  const startClock = draftClock(from);
  if (startClock === null || minutes === undefined) return pending;
  const [next] = draftInstants(zonedTime(day, startClock, zone), zone);
  const finish = next === undefined ? null : clockAt(next + minutes * 60_000, zone);
  if (!finish) return pending;
  return {
    day,
    from,
    to: finish.to,
    endDay: finish.day === day ? null : finish.day,
    laterEnd: finish.laterEnd,
    moveLength: minutes,
  };
}

export function pickDraftEnd(draft: EventDraft, day: string, zone: string): Partial<EventDraft> | null {
  if (day === endDayOf(draft)) {
    // Confirm an inferred overnight date without changing an already saved time.
    return draft.endDay === null && day !== draft.day ? { endDay: day } : null;
  }
  const endDay = day < draft.day ? draft.day : day;
  const picked = { endDay, moveLength: undefined, laterEnd: undefined };
  if (draft.allDay || endDay > draft.day || draftTimes({ ...draft, ...picked }, zone).times) return picked;
  const from = draftClock(draft.from);
  if (from === null || draftClock(draft.to) === null) return picked;
  const [start] = draftInstants(zonedTime(draft.day, from, zone), zone);
  const end = start === undefined ? null : clockAt(start + 60 * 60_000, zone);
  return end ? { ...picked, endDay: end.day, to: end.to, laterEnd: end.laterEnd } : picked;
}

export function toggleDraftAllDay(draft: EventDraft, allDay: boolean): Partial<EventDraft> {
  const last = endDayOf(draft);
  if (!allDay) {
    const timedEnd = draft.timedEnd;
    if (!timedEnd) return { allDay, from: "09:00", to: "10:00" };
    const day = timedEnd.midnight ? addDays(last, 1) : last;
    const inferred = timedEnd.inferred && endDayOf({ ...draft, allDay, endDay: null }) === day;
    return { allDay, endDay: inferred ? null : day, timedEnd: undefined };
  }
  // A timed event ending at midnight occupies only the days before that midnight.
  const midnight = last > draft.day && draftClock(draft.to) === "0000";
  const endDay = midnight ? addDays(last, -1) : last;
  return {
    allDay,
    endDay: endDay === draft.day ? null : endDay,
    timedEnd: { inferred: draft.endDay === null, midnight },
  };
}

export const draftDayOf = (time: CalendarTime) =>
  time.value.slice(0, 4) + "-" + time.value.slice(4, 6) + "-" + time.value.slice(6, 8);
export const draftClockOf = (time: CalendarTime) => time.value.slice(9, 11) + ":" + time.value.slice(11, 13);

export function draftDropTimes({ start, end }: TimedFields, zone: string): Partial<EventDraft> {
  const day = draftDayOf(start);
  if (start.kind === "date")
    return { day, endDay: addDays(draftDayOf(end), -1), moveLength: undefined, laterEnd: undefined };
  const exactEnd = exactDraftEnd(end, zone);
  const repeated = exactEnd?.laterEnd ? exactEnd : null;
  const last = repeated?.day ?? draftDayOf(end);
  return {
    day,
    endDay: last === day ? null : last,
    from: draftClockOf(start),
    to: repeated?.to ?? draftClockOf(end),
    laterEnd: repeated?.laterEnd,
    moveLength: undefined,
  };
}

/**
 * The reminders a new event of this calendar starts with, in minutes before its start: where the
 * calendar keeps the two kinds apart, a whole day takes its whole-day ones and an event at a time its
 * timed ones; every event of a calendar with one list takes that list.
 */
export function defaultAlarmsOf(calendar: CalendarRecord, allDay: boolean): number[] {
  const alarms = (allDay ? calendar.defaultDayAlarms : calendar.defaultTimedAlarms) ?? calendar.defaultAlarms;
  return alarms.map((alarm) => alarm.minutesBefore);
}

export function fieldsOfDraft(
  draft: EventDraft,
  calendar: CalendarRecord,
  zone: string,
): CalendarEventFields | null {
  const title = draft.title.trim();
  const { times } = draftTimes(draft, zone);
  const callLink = draftCallLink(draft.callLink);
  if (!title || !times || callLink === undefined) return null;
  return {
    title,
    ...times,
    busy: draft.busy,
    private: draft.private,
    place: draft.place?.trim() || null,
    notes: draft.notes?.trim() || null,
    callLink,
    repeat: draft.repeat ?? null,
    invitees: [],
    alarms: [...new Set(draft.alarms ?? defaultAlarmsOf(calendar, draft.allDay))],
  };
}

export const DRAFT_EVENT = "new-event";

export function previewOfDraft(
  draft: EventDraft,
  calendar: CalendarRecord,
  zone: string,
  untitled: string,
  tone: CalendarEventFace["tone"],
  eventId = DRAFT_EVENT,
): CalendarEventFace | null {
  const fields = fieldsOfDraft(
    { ...draft, title: draft.title.trim() || untitled, callLink: null },
    calendar,
    zone,
  );
  if (!fields) return null;
  const start = eventTimeOf(fields.start);
  const end = eventTimeOf(fields.end);
  if (!start || !end) return null;
  return {
    id: eventId,
    recordId: eventId,
    people: [],
    notes: fields.notes,
    title: fields.title,
    start,
    end,
    ref: { event: DRAFT_EVENT, day: draft.day, occurrence: null },
    tone,
    state: "draft",
    timeEditable: true,
    repeats: null,
    viewOnly: false,
    waits: false,
    status: null,
    second: fields.place,
  };
}
