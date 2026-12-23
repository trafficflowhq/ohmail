import { cachedDeleteScopes, cloudRemovalScopes } from "@ohmail/app-logic/calendar/offers";
export { calendarOffers } from "@ohmail/app-logic/calendar/offers";
import {
  deleteAudienceOf,
  parseRRule,
  viewOnlyOf,
  recordAtOccurrence,
  type ZoneSource,
  type CalendarConnectionRecord,
  type CalendarPort,
  type CalendarRecord,
} from "@ohmail/app-logic/calendar";
import type { CalendarChangeScope } from "@ohmail/wire";
import type { HostContract } from "../host/index.js";
import type { CalendarEventFace } from "./faces.js";
import type { CalendarEventRecord } from "@ohmail/app-logic/calendar";

function verifiedEventOrganizer(record: CalendarEventRecord, own: readonly string[] | null) {
  if (record.ownOrganizer !== undefined) return record.ownOrganizer;
  const organizer = record.organizer?.address.trim().toLowerCase();
  return !!organizer && own?.some((address) => address.trim().toLowerCase() === organizer) === true;
}

export function eventOwned(record: CalendarEventRecord, own: readonly string[] | null) {
  if (record.ownOrganizer === false) return false;
  return (
    verifiedEventOrganizer(record, own) ||
    (record.repeat && record.personalSeries) ||
    (record.organizer === null && record.myAnswer === null && record.invitees.length === 0)
  );
}

/**
 * A shared CalDAV calendar the account writes. Its write access decides what may be changed on it, never whom an
 * event names: it holds no invitation, and every event on it is the calendar's to change.
 */
export function sharedCalDav(
  access: CalendarRecord["access"] | undefined,
  connection: Pick<CalendarConnectionRecord, "provider"> | undefined,
) {
  return access === "writer" && connection?.provider === "caldav";
}

/** Whether the event sits on a {@link sharedCalDav} calendar. */
export function onSharedCalDav(host: HostContract, record: CalendarEventRecord | undefined) {
  const calendar = record && calendarRecord<CalendarRecord>(host, "calendar", record.calendarId);
  const connection =
    calendar && calendarRecord<CalendarConnectionRecord>(host, "calendar_connection", calendar.connectionId);
  return sharedCalDav(calendar?.access, connection);
}

/** A new time is proposed to someone else's organizer. `shared`: {@link sharedCalDav}, where the event is changed itself. */
export function canProposeRecord(record: CalendarEventRecord, own: readonly string[] | null, shared = false) {
  return (
    !shared &&
    own !== null &&
    record.organizer !== null &&
    record.myAnswer !== null &&
    record.status !== "cancelled" &&
    !record.heldBack &&
    !record.cut &&
    !record.thisAndFuture &&
    !eventOwned(record, own)
  );
}

export function movePending(record: CalendarEventRecord) {
  return record.writes.some(
    ({ state, act }) =>
      state === "pending" && act?.kind === "calendar_event_move" && act.copyThenRemove === true,
  );
}

/**
 * On a shared CalDAV calendar the account writes, every event is the calendar's to change, whoever organized it and
 * whether or not a line of it names the account. On the account's own calendar, an event someone else organized is
 * their invitation. Google and Microsoft distinguish the shared organizer's meeting from attendee copies.
 */
function writableRecord(
  record: CalendarEventRecord,
  own: readonly string[] | null,
  access: CalendarRecord["access"],
  connection: CalendarConnectionRecord | undefined,
) {
  if (movePending(record) || record.heldBack || record.cut || record.status === "cancelled") return false;
  if (sharedCalDav(access, connection)) return true;
  if (
    access === "writer" &&
    (connection?.provider === "google" || connection?.provider === "microsoft") &&
    hasGuests(record) &&
    !record.sharedOrganizer
  )
    return false;
  return (
    record.ownOrganizer !== false &&
    (eventOwned(record, own) ||
      (record.myAnswer === null &&
        access === "writer" &&
        (record.sharedWithoutOrganizer ||
          ((record.invitees.length === 0 || record.organizer !== null) &&
            (own !== null || record.invitees.length === 0)))))
  );
}

function editableSeries(record: CalendarEventRecord, connection: CalendarConnectionRecord | undefined) {
  return (
    !record.repeat ||
    (connection?.provider === "caldav" && record.repeat.added.length > 0) ||
    (record.repeat.rules.length > 0 &&
      (connection?.provider === "caldav" ||
        connection?.provider === "google" ||
        connection?.provider === "microsoft"))
  );
}

/** The series of a day that still stands though the series was called off: that day alone is changed, in its own copy. */
const forItsDay = (series: CalendarEventRecord, connection: CalendarConnectionRecord | undefined) =>
  series.status === "cancelled" && connection?.provider === "caldav"
    ? { ...series, status: "confirmed" as const }
    : series;

export function canEditRecord(
  record: CalendarEventRecord,
  connection: CalendarConnectionRecord | undefined,
  own: readonly string[] | null,
  access: CalendarRecord["access"],
  series?: CalendarEventRecord | null,
) {
  if (
    access === "writer" &&
    !verifiedEventOrganizer(record, own) &&
    (record.repeat || record.recurrenceId !== "")
  ) {
    // The server verifies the audience again before writing. A personal copy may arrive before its delete options.
    const master = record.repeat ? record : series;
    if (
      !master?.deleteMembers?.length &&
      (master?.organizer ||
        master?.myAnswer ||
        master?.invitees.length ||
        record.organizer ||
        record.myAnswer ||
        record.invitees.length)
    )
      return false;
  }
  if (record.recurrenceId === "")
    return writableRecord(record, own, access, connection) && editableSeries(record, connection);
  return (
    !!series?.repeat &&
    !record.thisAndFuture &&
    record.uid === series.uid &&
    record.calendarId === series.calendarId &&
    writableRecord(record, own, access, connection) &&
    writableRecord(forItsDay(series, connection), own, access, connection) &&
    editableSeries(series, connection)
  );
}

/** A stored event this account can change. A changed day must be written through its series. */
export function writableEvent(
  host: HostContract,
  port: CalendarPort,
  id: string,
  own: readonly string[] | null,
  day = false,
) {
  const record = port.events().find((item) => item.record.id === id)?.record;
  if (!record || record.recurrenceId !== "") return null;
  const calendar = calendarRecord<CalendarRecord>(host, "calendar", record.calendarId);
  if (!calendar?.shown) return null;
  const connection = calendarRecord<CalendarConnectionRecord>(
    host,
    "calendar_connection",
    calendar.connectionId,
  );
  const target = day ? forItsDay(record, connection) : record;
  if (!writableRecord(target, own, calendar.access, connection) || viewOnlyOf(calendar, connection))
    return null;
  const verifiedOrganizer = verifiedEventOrganizer(record, own);
  return {
    record,
    calendar,
    connection,
    verifiedOrganizer,
    sharedCopy: calendar.access === "writer" && !verifiedOrganizer,
  };
}

export function removableEvent(
  host: HostContract,
  port: CalendarPort,
  face: CalendarEventFace,
  own: readonly string[] | null,
  zones: ZoneSource,
) {
  if (face.viewOnly || face.state === "off") return null;
  const current = writableEvent(host, port, face.ref.event, own);
  if (!current) return null;
  const { record } = current;
  if (record.repeat) {
    const key = face.ref.occurrence;
    if (!key) return null;
    const changed = recordAtOccurrence(
      record,
      port.events().map(({ record }) => record),
      key,
      zones,
    );
    if (
      !changed ||
      changed.id !== face.recordId ||
      !writableRecord(changed, own, current.calendar.access, current.connection)
    )
      return null;
    const provider = current.connection?.provider;
    if (
      (provider === "google" || provider === "microsoft") &&
      record.deleteMembers?.length &&
      record.deleteScopes?.includes("record") &&
      (!record.deleteScopes.includes("occurrence") || changed.id !== record.id)
    ) {
      const deleteScopes = cloudRemovalScopes(record, changed, provider, key, zones);
      return {
        ...current,
        removalDay: changed.id === record.id ? undefined : changed,
        record: { ...record, deleteScopes },
      };
    }
    if (!record.deleteMembers || !record.deleteScopes?.length) {
      // Older cached organizer copies lack both optional fields. Only a plain series can
      // use its own guest list. The server rechecks the stored resource before enqueue.
      if (
        record.deleteMembers !== undefined ||
        record.deleteScopes !== undefined ||
        !current.verifiedOrganizer ||
        current.calendar.access !== "owner" ||
        !record.organizer ||
        record.repeat.rules.length !== 1 ||
        !parseRRule(record.repeat.rules[0]!) ||
        record.repeat.added.length ||
        !editableSeries(record, current.connection) ||
        port
          .events()
          .some(
            ({ record: day }) =>
              day.calendarId === record.calendarId && day.uid === record.uid && day.recurrenceId,
          )
      )
        return null;
      const organizer = record.organizer.address.trim().toLowerCase();
      const scopes = cachedDeleteScopes(record, current.connection, zones);
      if (!scopes.length) return null;
      return {
        ...current,
        record: {
          ...record,
          deleteScopes: scopes,
          deleteMembers: [{ at: null, range: false, organizer, guests: record.invitees }],
        },
      };
    }
  } else if (face.recordId !== record.id || face.ref.occurrence !== null) return null;
  return current;
}

export function editableEvent(
  host: HostContract,
  port: CalendarPort,
  face: CalendarEventFace,
  own: readonly string[] | null,
) {
  const current = writableEvent(host, port, face.ref.event, own, face.recordId !== face.ref.event);
  if (!current) return null;
  const { record, connection } = current;
  const exception =
    face.recordId === record.id
      ? null
      : port.events().find(({ record: entry }) => entry.id === face.recordId)?.record;
  if (
    exception === undefined ||
    (exception && exception.recurrenceId !== face.ref.occurrence) ||
    !canEditRecord(exception ?? record, connection, own, current.calendar.access, record)
  )
    return null;
  return { ...current, exception };
}

export type EditableEvent = NonNullable<ReturnType<typeof editableEvent>> & {
  removalDay?: CalendarEventRecord;
};

export function editBase(current: Pick<EditableEvent, "record" | "exception">, scope?: CalendarChangeScope) {
  const { record, exception } = current;
  if (!exception) return record.updatedAt;
  return scope?.kind === "occurrence" ? exception.updatedAt : `${exception.updatedAt}/${record.updatedAt}`;
}

export function editVersions(current: Pick<EditableEvent, "record" | "exception" | "removalDay">) {
  const day = current.exception ?? current.removalDay;
  return JSON.stringify([current.record.updatedAt, day?.id, day?.updatedAt]);
}

export const editSchedule = ({ record, exception }: Pick<EditableEvent, "record" | "exception">) =>
  JSON.stringify([
    record.calendarId,
    record.start,
    record.end,
    record.repeat,
    exception?.start,
    exception?.end,
  ]);

function calendarRecord<T extends { id: string }>(host: HostContract, kind: string, key: string) {
  return (
    host.engine.store.entries<T | null>(kind).find(({ entity }) => entity?.id === key)?.entity ?? undefined
  );
}

export function nativeMoveTo(source: NonNullable<ReturnType<typeof writableEvent>>, target: CalendarRecord) {
  return (
    target.connectionId === source.connection?.id &&
    ((source.connection.provider === "google" &&
      source.verifiedOrganizer &&
      (source.record.googleDefaultEvent === true || source.record.portableCopy === true) &&
      !hasChangedMoveDays(source.record)) ||
      (source.connection.provider === "caldav" &&
        source.calendar.nativeMove === true &&
        target.nativeMove === true))
  );
}

export function hasGuests(record: CalendarEventRecord) {
  const organizer = record.organizer?.address.trim().toLowerCase();
  return (
    record.invitees.some(({ address }) => address.trim().toLowerCase() !== organizer) ||
    record.deleteMembers?.some(({ guests }) => guests.some(({ address }) => address !== organizer)) === true
  );
}

type MoveRestriction = "account" | "event" | "invited";
export type EventMoveOptions = {
  destinations: readonly CalendarRecord[];
  moveRestriction: MoveRestriction | null;
};

export function seriesMoveAudience(record: CalendarEventRecord) {
  return record.deleteMembers ? deleteAudienceOf(record.deleteMembers, { kind: "record" }) : null;
}

function hasChangedMoveDays(record: CalendarEventRecord): boolean {
  return (
    record.repeat !== null &&
    (record.repeat.excluded.length > 0 || record.deleteMembers?.some(({ at }) => at !== null) === true)
  );
}

export function eventMoveOptions(
  host: HostContract,
  source: ReturnType<typeof writableEvent>,
  invited = false,
): EventMoveOptions {
  if (invited) return { destinations: [], moveRestriction: "invited" };
  if (!source) return { destinations: [], moveRestriction: null };
  const { record, connection } = source;
  if (record.status === "cancelled") return { destinations: [], moveRestriction: "event" };
  if (!source.verifiedOrganizer && record.myAnswer !== null)
    return { destinations: [], moveRestriction: "invited" };
  if (
    (source.sharedCopy && (record.organizer || hasGuests(record))) ||
    (record.repeat && (!record.deleteScopes?.includes("record") || !seriesMoveAudience(record)))
  )
    return { destinations: [], moveRestriction: "event" };

  const eligible = host.engine.store
    .entries<CalendarRecord | null>("calendar")
    .flatMap(({ entity: target }) => {
      if (!target || target.id === source.calendar.id) return [];
      const destination = calendarRecord<CalendarConnectionRecord>(
        host,
        "calendar_connection",
        target.connectionId,
      );
      return viewOnlyOf(target, destination) ? [] : [target];
    });
  const canCopy =
    (connection?.provider !== "google" || record.portableCopy === true) && !hasChangedMoveDays(record);
  const destinations = canCopy ? eligible : eligible.filter((target) => nativeMoveTo(source, target));
  return {
    destinations,
    moveRestriction: destinations.length ? null : eligible.length ? "event" : "account",
  };
}

export function moveDestinations(host: HostContract, source: NonNullable<ReturnType<typeof writableEvent>>) {
  return eventMoveOptions(host, source).destinations;
}
