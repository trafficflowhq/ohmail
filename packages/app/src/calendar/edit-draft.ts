import {
  addDays,
  dayNumberOf,
  eventTimeOf,
  movedDateFilters,
  movedDateEnd,
  masterDateShift,
  includesRuleDate,
  readerZones,
  parseRRule,
  storedTimeOf,
  type CalendarEventRecord,
  type CalendarRecord,
} from "@ohmail/app-logic/calendar";
import type { CalendarChangeScope, CalendarEventFields, CalendarTime } from "@ohmail/wire";
import {
  draftCallLink,
  draftClockOf,
  draftDayOf,
  draftTimes,
  exactDraftEnd,
  timedEndAfter,
  type EventDraft,
} from "./event-draft.js";
import type { CalendarEventFace } from "./faces.js";

export function editCopy(record: CalendarEventRecord, face: CalendarEventFace): CalendarEventRecord {
  return record.repeat && face.ref.occurrence
    ? { ...record, start: storedTimeOf(face.start), end: storedTimeOf(face.end) }
    : record;
}

/** Move explicit date filters with a date change, preserving every other part as supplied. */
function onNewDate(patch: Partial<CalendarEventFields>, master: CalendarEventRecord, anchor = master.start) {
  const text = master.repeat?.rules[0];
  if (
    !patch.start ||
    patch.repeat !== undefined ||
    !text ||
    master.repeat?.rules.length !== 1 ||
    master.repeat.added.length
  )
    return patch;
  const rule = parseRRule(text);
  const from = eventTimeOf(anchor);
  const to = eventTimeOf(patch.start);
  if (!rule || !from || !to) return patch;
  const moved = movedDateFilters(rule, from, to);
  const adjusted = movedDateEnd(rule, from, to, readerZones());
  if (!adjusted) return null;
  if (moved === rule && adjusted === rule) return patch;
  // A rule read with spaces around its equals signs, as parseRRule allows, still gets a compact part back.
  const repeat = text
    .replace(/\bBYMONTHDAY\s*=\s*\+?\d+/i, "BYMONTHDAY=" + moved.byMonthDay[0])
    .replace(/\bBYMONTH\s*=\s*\+?\d+/i, "BYMONTH=" + moved.byMonth[0]);
  const updated = adjusted.until
    ? repeat.replace(/\bUNTIL\s*=\s*[^;]+/i, "UNTIL=" + storedTimeOf(adjusted.until).value)
    : repeat;
  return updated === text ? patch : { ...patch, repeat: updated };
}

/** The form shows the occurrence. Apply its edit to the master using calendar periods for date rules. */
export function patchOnScope(
  patch: Partial<CalendarEventFields>,
  scope: CalendarChangeScope | undefined,
  master: CalendarEventRecord,
  shown: CalendarEventRecord,
): Partial<CalendarEventFields> | null {
  if (scope?.kind === "following") return onNewDate(patch, master, shown.start);
  if (scope?.kind !== "record" || !master.repeat || !patch.start || !patch.end || !shown.end) return patch;
  const first = eventTimeOf(master.start);
  const selected = eventTimeOf(shown.start);
  const requested = eventTimeOf(patch.start);
  const rule =
    !shown.recurrenceId && master.repeat.rules.length === 1 && !master.repeat.added.length
      ? parseRRule(master.repeat.rules[0]!)
      : null;
  const offset =
    rule && first && selected && requested ? masterDateShift(rule, first, selected, requested) : undefined;
  if (offset === null) return null;
  const shift = (time: CalendarTime, first: CalendarTime, occurrence: CalendarTime): CalendarTime => {
    const days = offset ?? dayNumberOf(draftDayOf(first))! - dayNumberOf(draftDayOf(occurrence))!;
    const date = addDays(draftDayOf(time), days);
    if (
      shown.recurrenceId &&
      time.kind !== "date" &&
      time.kind === first.kind &&
      time.kind === occurrence.kind &&
      time.zone === first.zone &&
      time.zone === occurrence.zone
    ) {
      const clock = (value: CalendarTime) =>
        Number(value.value.slice(9, 11)) * 60 + Number(value.value.slice(11, 13));
      const shifted = new Date(Date.parse(date) + (clock(first) + clock(time) - clock(occurrence)) * 60_000);
      const wall = shifted.toISOString().slice(0, 16).replaceAll("-", "").replaceAll(":", "");
      return { ...time, value: wall + time.value.slice(13) };
    }
    return { ...time, value: date.replaceAll("-", "") + time.value.slice(8) };
  };
  const start = shift(patch.start, master.start, shown.start);
  const result = (end: CalendarTime) => {
    const edit = onNewDate({ ...patch, start, end }, master);
    if (!edit || offset === undefined || !requested || patch.repeat !== undefined) return edit;
    const next = edit.repeat ? parseRRule(edit.repeat) : rule;
    const anchor = eventTimeOf(start);
    return next && anchor && includesRuleDate(next, anchor, requested, readerZones()) ? edit : null;
  };
  const zone = patch.start.zone;
  if (patch.start.kind === "zoned" && zone) {
    const { draft, timeEditable } = draftOfRecord({ ...shown, start: patch.start, end: patch.end }, zone);
    if (timeEditable) {
      const { minutes } = draftTimes(draft, zone);
      const end = minutes === undefined ? null : timedEndAfter(start, minutes, zone);
      return end === null ? null : result(end);
    }
  }
  const end = master.end
    ? shift(patch.end, master.end, shown.end)
    : shift(patch.end, master.start, shown.start);
  return result(end);
}

/** A locally created record has no provider UID. A queued creation is still waiting for its invitation. */
export function sentInvitees(confirmed: CalendarEventRecord | undefined) {
  return !confirmed?.uid ||
    confirmed.uid.startsWith("pending:") ||
    confirmed.writes.some(({ act }) => act?.kind === "calendar_event_create")
    ? []
    : confirmed.invitees;
}

export function draftOfRecord(record: CalendarEventRecord, viewerZone?: string) {
  const { start, end } = record;
  // In a zone nobody knows the event is shown on the reader's clock, and a new time is written on it too.
  const known = !start.zone || readerZones().offsetAt(start.zone, 0) !== null;
  const day = draftDayOf(start);
  const allDay = start.kind === "date";
  const from = allDay ? "09:00" : draftClockOf(start);
  const projectedEnd = end && start.kind === "zoned" && start.zone ? exactDraftEnd(end, start.zone) : null;
  const exactEnd = record.repeat || projectedEnd?.laterEnd ? projectedEnd : null;
  const to = exactEnd?.to ?? (end && end.kind !== "date" ? draftClockOf(end) : "10:00");
  const last = exactEnd?.day ?? (end ? (allDay ? addDays(draftDayOf(end), -1) : draftDayOf(end)) : day);
  // A provider can retain an exact end in UTC when later occurrences land outside the repeated hour.
  const timeEditable = Boolean(
    end &&
    (exactEnd || (end.kind === start.kind && end.zone === start.zone)) &&
    last >= day &&
    (allDay || exactEnd?.laterEnd || last > day || to > from) &&
    (allDay || (start.value.slice(13, 15) === "00" && end.value.slice(13, 15) === "00")),
  );
  const draft: EventDraft = {
    day,
    endDay: last === day ? null : last,
    from,
    to,
    allDay,
    laterEnd: exactEnd?.laterEnd,
    zone:
      start.kind === "instant"
        ? "UTC"
        : known && start.zone
          ? start.zone
          : start.kind === "floating" || !known
            ? viewerZone
            : undefined,
    repeat: record.repeat?.rules[0] ?? null,
    invitees: record.invitees.filter(
      (person) => person.address.toLowerCase() !== record.organizer?.address.toLowerCase(),
    ),
    alarms: [...new Set(record.alarms.map((alarm) => alarm.minutesBefore))],
    title: record.title,
    place: record.place,
    notes: record.notes,
    callLink: record.callLink,
    busy: record.busy,
    private: record.private,
  };
  return { draft, timeEditable };
}

/** Keep guests for review, never their old replies or the original conference. */
export function draftForDuplicate(
  record: CalendarEventRecord,
  occurrence: CalendarEventFace,
  zone: string,
  fields?: CalendarEventFields,
): EventDraft {
  const { draft } = draftOfRecord(
    {
      ...record,
      start: fields?.start ?? storedTimeOf(occurrence.start),
      end: fields?.end ?? storedTimeOf(occurrence.end),
    },
    zone,
  );
  return {
    ...draft,
    copied: true,
    repeat: fields?.repeat ?? null,
    callLink: null,
    invitees: draft.invitees
      ?.filter(({ role }) => role === "required" || role === "optional")
      .map((guest) => ({ ...guest, answer: "none" })),
  };
}

function timeLike(value: CalendarTime, original: CalendarTime, epochMs: number | undefined): CalendarTime {
  if (value.kind !== "zoned") return value;
  if (original.kind === "instant" && epochMs !== undefined) return storedTimeOf({ kind: "instant", epochMs });
  return original.kind === "floating" ? { kind: "floating", value: value.value } : value;
}

export function draftTimeChanged(draft: EventDraft, first: EventDraft) {
  return (["day", "endDay", "from", "to", "allDay", "zone", "moveLength", "laterEnd"] as const).some(
    (key) => draft[key] !== first[key],
  );
}

/** Only the fields changed in this editor travel. Provider-only fields and time shapes stay exact. */
export function eventChanges(
  record: CalendarEventRecord,
  draft: EventDraft,
  _calendar: CalendarRecord,
  viewerZone: string,
  canWriteCall = false,
): Partial<CalendarEventFields> | null {
  const baseline = draftOfRecord(record, viewerZone);
  const first = baseline.draft;
  const title = draft.title.trim();
  if (!title) return null;
  const patch: Partial<CalendarEventFields> = {};
  if (draft.title !== first.title && title !== first.title) patch.title = title;
  for (const k of ["notes", "place"] as const) {
    if (draft[k] !== first[k] && (draft[k]?.trim() || null) !== first[k]) patch[k] = draft[k]?.trim() || null;
  }
  if (draft.callLink !== undefined && draft.callLink !== first.callLink) {
    const link = draftCallLink(draft.callLink);
    if (!canWriteCall || link === undefined) return null;
    if (link !== first.callLink) patch.callLink = link;
  }
  if (draft.repeat !== undefined && draft.repeat !== first.repeat) patch.repeat = draft.repeat;
  if (draft.busy !== first.busy) patch.busy = draft.busy;
  if (draft.private !== first.private) patch.private = draft.private;
  if (JSON.stringify(draft.alarms) !== JSON.stringify(first.alarms)) patch.alarms = [...(draft.alarms ?? [])];
  if (JSON.stringify(draft.invitees) !== JSON.stringify(first.invitees)) {
    // A room or a resource goes back as the booking it is; whoever was there for information alone is not written anew.
    patch.invitees = writeInvitees(draft.invitees);
  }
  if (draftTimeChanged(draft, first)) {
    if (!baseline.timeEditable || !record.end) return null;
    const { times, instants } = draftTimes(draft, draft.zone ?? viewerZone);
    if (!times) return null;
    const converted = draft.zone !== first.zone && draft.zone !== undefined;
    const start = converted ? times.start : timeLike(times.start, record.start, instants?.start);
    const end = converted || first.laterEnd ? times.end : timeLike(times.end, record.end, instants?.end);
    if (
      JSON.stringify(start) !== JSON.stringify(record.start) ||
      JSON.stringify(end) !== JSON.stringify(record.end)
    ) {
      patch.start = start;
      patch.end = end;
    }
  }
  return patch;
}

function writeInvitees(invitees: EventDraft["invitees"]): CalendarEventFields["invitees"] {
  return (invitees ?? []).flatMap<CalendarEventFields["invitees"][number]>(
    ({ address, name, role, resource }) =>
      resource === true
        ? [{ address, name, role: "required", resource: true }]
        : role === "required" || role === "optional"
          ? [{ address, name, role }]
          : [],
  );
}

/** Check only the intended fields against the confirmed event. */
export function editAlreadyApplied(
  change: Partial<CalendarEventFields>,
  shown: CalendarEventRecord,
): boolean {
  const { draft } = draftOfRecord(shown);
  const current = {
    ...shown,
    repeat: draft.repeat,
    alarms: draft.alarms,
    invitees: writeInvitees(draft.invitees),
  };
  return (Object.keys(change) as (keyof CalendarEventFields)[]).every(
    (field) => JSON.stringify(change[field]) === JSON.stringify(current[field]),
  );
}

export function draftDiffers(draft: EventDraft, baseline: EventDraft): boolean {
  return (Object.keys(draft) as (keyof EventDraft)[]).some(
    (key) => JSON.stringify(draft[key]) !== JSON.stringify(baseline[key]),
  );
}
