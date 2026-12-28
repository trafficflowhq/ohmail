import { capabilitiesOf, providerEnabled, reviewedRemoval, type CalendarRollout, type CalendarSwitches } from "@ohmail/cal-core";
import { calendarOriginalOf, connectedAttendee, oauthIdentityAmbiguous, organizerPrincipalAddress, verifiedOrganizer } from "@trafficflow/db/calendar";
/**
 * THE CALENDAR'S BUILDERS FOR THE SYNC FEED, one per record kind (`port.ts` hands them to the
 * feed's reader). `BUILDERS` is a mapped type over `CalendarRecordKind`: a kind without its
 * builder does not compile. Every read names the account in the same statement; a record carries
 * no sign-in, token, provider id, version tag or original text, by construction of the selects.
 */
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { calAlarms, calAttendees, calCalendars, calConnections, calEvents, calSettings, calSuggestions } from "@trafficflow/db/mail";
import { readOwnAddresses } from "@trafficflow/db";
import { CALENDAR_DEFAULT_ALARM, asCalendarSyncFault, isCalendarConnectionStatus, zonesRead } from "@trafficflow/db/calendar";
import type {
  CalendarAccess, CalendarAlarm, CalendarAlarmMethod, CalendarAnswer, CalendarConnectionRecord, CalendarEventRecord,
  CalendarEventStatus, CalendarInvitee, CalendarInviteeRole, CalendarProvider, CalendarRecord, CalendarRecordKind,
  CalendarRecords, CalendarSuggestionRecord, CalendarTime,
} from "@ohmail/wire";
import type { Db } from "../context.js";
import { CALENDAR_EVENT_MAX_BYTES } from "../sync-page-byte-budget.js";
import { changedSeriesAudience } from "@trafficflow/db/calendar";
import { proofPlaceOf, PROVEN_REPEATS, repeatDeleteScopes, repeatShapesForDraft, type ProvenRepeats, type RepeatShape } from "@ohmail/cal-providers/repeat-shapes";
import { eventTimeOf, parseRRule } from "@ohmail/cal-core";
import { intlZones } from "@ohmail/cal-core/time/zones";
import { personalSeriesOf, cloudDeleteMembers, seriesDeleteMembers, storedObjectFacts } from "@ohmail/cal-providers/series";
import { availabilityOf, zoneForAvailability } from "./availability.js";
import { hostedSeriesOf } from "./hosted-series.js";
import { writeFactsOf, writeMarksOf, type LastApplied } from "./write-marks.js";

type Builders = {
  [K in CalendarRecordKind]: (db: Db, accountId: string, ids: readonly string[]) => Promise<Map<string, CalendarRecords[K]>>;
};

/** What a request may ask of the builders beyond the records themselves (`CalendarBuildAsk` of the port). */
export interface EventBuildAsk extends CalendarSwitches {
  /** The status facts of each change: the retry clock on a mark, the provider's settlement on the record. Not asked: not read, not sent. */
  readonly facts?: boolean;
}

const ZONES = intlZones();

const iso = (d: Date | null): string | null => (d === null ? null : d.toISOString());

const word = <T extends string>(allowed: readonly T[], fallback: T) => (v: string | null): T =>
  (v !== null && (allowed as readonly string[]).includes(v) ? (v as T) : fallback);

const accessOf = word<CalendarAccess>(["owner", "writer", "reader", "busy"], "reader");
const statusOf = word<CalendarEventStatus>(["confirmed", "tentative", "cancelled"], "confirmed");
const answerOf = word<CalendarAnswer>(["none", "accepted", "declined", "tentative", "delegated"], "none");
const roleOf = word<CalendarInviteeRole>(["chair", "required", "optional", "info"], "required");
const methodOf = word<CalendarAlarmMethod>(["notice", "mail"], "notice");

/** The host of a CalDAV server's address, lower case; nothing of its path. */
function hostOf(url: string | null): string | null {
  if (url === null) return null;
  try {
    return new URL(url).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

function time(kind: string, value: string, zone: string | null): CalendarTime {
  return zone === null ? { kind: kind as CalendarTime["kind"], value } : { kind: kind as CalendarTime["kind"], value, zone };
}

const times = (v: unknown): CalendarTime[] => (Array.isArray(v) ? (v as CalendarTime[]) : []);

const PERSONAL_SERIES_SHAPES: readonly RepeatShape[] = [
  "daily/never", "daily/until", "daily/count", "weekly/never", "weekly/until", "weekly/count",
];

function canEditPersonalSeries(provider: string, serverUrl: string | null, proofs: ProvenRepeats): boolean {
  if (provider !== "caldav") return false;
  const place = proofPlaceOf(provider, serverUrl);
  const proven = place && proofs[place];
  return !!proven && PERSONAL_SERIES_SHAPES.every((shape) => proven.includes(shape));
}

function repeatCapability(provider: CalendarProvider, serverUrl: string | null, sourceHost: string | null) {
  // The managed desktop copy carries the host, while the connection URL stays on its server.
  const place = proofPlaceOf(provider, serverUrl) ?? (sourceHost ? `caldav:${sourceHost}` : null);
  const shapes = repeatShapesForDraft(place);
  return shapes.length ? { repeatShapes: shapes } : {};
}

/** The account's connections: `null` ids read the whole account in snapshot order, an array only the ids named. */
export async function buildConnections(db: Db, accountId: string, ids: readonly string[] | null, capabilities: CalendarRollout = false): Promise<Map<string, CalendarConnectionRecord>> {
  if (ids?.length === 0) return new Map();
  const found = db.select({
    id: calConnections.id, provider: calConnections.provider, label: calConnections.label, status: calConnections.status,
    errorCode: calConnections.errorCode, mailboxId: calConnections.mailboxId, serverUrl: calConnections.serverUrl,
    sourceHost: calConnections.sourceHost, consentedAt: calConnections.consentedAt, lastSyncedAt: calConnections.lastSyncedAt,
    nextPollAt: calConnections.nextPollAt, createdAt: calConnections.createdAt, updatedAt: calConnections.updatedAt,
  }).from(calConnections);
  const rows = ids === null
    ? await found.where(eq(calConnections.accountId, accountId)).orderBy(calConnections.createdAt, calConnections.id)
    : await found.where(and(eq(calConnections.accountId, accountId), inArray(calConnections.id, [...ids])));
  return new Map(rows.map((r) => [r.id, {
    id: r.id,
    provider: r.provider as CalendarProvider,
    label: r.label,
    status: isCalendarConnectionStatus(r.status) ? r.status : "failing",
    errorCode: r.errorCode === null ? null : asCalendarSyncFault(r.errorCode),
    grantMailboxId: r.mailboxId,
    ...(r.provider && providerEnabled(capabilities, r.provider) && { capabilities: [...capabilitiesOf(r.provider === "caldav" ? "caldav:collection" : r.provider, { access: "owner" }, capabilities)] }),
    ...repeatCapability(r.provider as CalendarProvider, r.serverUrl, r.sourceHost),
    // A subscription's host is kept apart from its sealed address; a CalDAV server's is read off its
    // address, or kept beside it where only the host is held (a desktop's copy).
    serverHost: r.provider === "ics" || r.provider === "caldav" ? (r.sourceHost ?? hostOf(r.serverUrl)) : null,
    consentedAt: iso(r.consentedAt),
    lastSyncedAt: iso(r.lastSyncedAt),
    nextPollAt: iso(r.nextPollAt),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  }]));
}

function alarmRows(db: Db, accountId: string, column: "eventId" | "calendarId", ids: readonly string[]) {
  const owner = column === "eventId" ? calAlarms.eventId : calAlarms.calendarId;
  return db.select({ owner, minutesBefore: calAlarms.minutesBefore, method: calAlarms.method })
    .from(calAlarms)
    .where(and(
      eq(calAlarms.accountId, accountId), inArray(owner, [...ids]),
      // A calendar's own reminders name no event.
      ...(column === "calendarId" ? [isNull(calAlarms.eventId)] : []),
    ))
    .orderBy(calAlarms.minutesBefore, calAlarms.id);
}

async function eventAlarmsBy(db: Db, accountId: string, ids: readonly string[]): Promise<Map<string, CalendarAlarm[]>> {
  const out = new Map<string, CalendarAlarm[]>();
  if (ids.length === 0) return out;
  const rows = await alarmRows(db, accountId, "eventId", ids);
  for (const r of rows) {
    if (r.owner === null) continue;
    const list = out.get(r.owner) ?? [];
    list.push({ minutesBefore: r.minutesBefore, method: methodOf(r.method) });
    out.set(r.owner, list);
  }
  return out;
}

/**
 * Each calendar's own reminders. Where a calendar's rows keep the two kinds apart (a row under either
 * word of {@link CALENDAR_DEFAULT_ALARM}), `all` is the list of an event at a time and `day` the list
 * of a whole day, which may be empty; else `day` is absent, and the one list is every new event's, as before.
 */
async function defaultAlarmsBy(db: Db, accountId: string, ids: readonly string[]): Promise<Map<string, { all: CalendarAlarm[]; day?: CalendarAlarm[] }>> {
  const out = new Map<string, { all: CalendarAlarm[]; day?: CalendarAlarm[] }>();
  if (ids.length === 0) return out;
  const rows = await alarmRows(db, accountId, "calendarId", ids);
  for (const r of rows) {
    if (r.owner === null) continue;
    const held = out.get(r.owner) ?? { all: [] };
    if (r.method === CALENDAR_DEFAULT_ALARM.day) (held.day ??= []).push({ minutesBefore: r.minutesBefore, method: "notice" });
    else {
      if (r.method === CALENDAR_DEFAULT_ALARM.timed) held.day ??= [];
      held.all.push({ minutesBefore: r.minutesBefore, method: methodOf(r.method) });
    }
    out.set(r.owner, held);
  }
  return out;
}

/**
 * A calendar's reminders as its record carries them. Two lists kept apart ride under their own names,
 * and `defaultAlarms` (all that a build before them reads, for every new event) holds only what both
 * share: such a build never puts a timed event's reminder on a whole day.
 */
function servedDefaults(own: { all: CalendarAlarm[]; day?: CalendarAlarm[] } | undefined): Pick<CalendarRecord, "defaultAlarms" | "defaultTimedAlarms" | "defaultDayAlarms"> {
  if (own === undefined) return { defaultAlarms: [] };
  const { all, day } = own;
  if (day === undefined) return { defaultAlarms: all };
  const shared = all.filter((a) => day.some((d) => d.minutesBefore === a.minutesBefore && d.method === a.method));
  return { defaultAlarms: shared, defaultTimedAlarms: all, defaultDayAlarms: day };
}

/** The account's calendars: `null` ids read the whole account in snapshot order, an array only the ids named. */
export async function buildCalendars(db: Db, accountId: string, ids: readonly string[] | null, capabilities: CalendarRollout = false): Promise<Map<string, CalendarRecord>> {
  if (ids?.length === 0) return new Map();
  const found = db.select({
    id: calCalendars.id, connectionId: calCalendars.connectionId, name: calCalendars.name, color: calCalendars.color, localColor: calCalendars.localColor,
    access: calCalendars.access, nativeMove: calCalendars.nativeMove, autoSchedule: calCalendars.autoSchedule, shown: calCalendars.shown, timeZone: calCalendars.timeZone, availabilityKey: calCalendars.availabilityKey,
    organizerAddresses: calConnections.organizerAddresses, ...(capabilities && { provider: calConnections.provider }),
    windowStart: calCalendars.windowStart, windowEnd: calCalendars.windowEnd, lastSyncedAt: calCalendars.lastSyncedAt,
    errorCode: calCalendars.errorCode, updatedAt: calCalendars.updatedAt, source: calConnections.provider, readerRevision: calCalendars.readerRevision,
  }).from(calCalendars).innerJoin(calConnections, and(
    eq(calConnections.id, calCalendars.connectionId), eq(calConnections.accountId, calCalendars.accountId),
  ));
  const rows = ids === null
    ? await found.where(eq(calCalendars.accountId, accountId)).orderBy(calCalendars.connectionId, calCalendars.id)
    : await found.where(and(eq(calCalendars.accountId, accountId), inArray(calCalendars.id, [...ids])));
  const alarms = await defaultAlarmsBy(db, accountId, rows.map((r) => r.id));
  return new Map(rows.map((r) => [r.id, {
    id: r.id,
    connectionId: r.connectionId,
    name: r.name,
    color: r.localColor ?? r.color,
    access: accessOf(r.access),
    ...(r.access === "subscribed" && { subscribed: true as const }),
    ...(r.nativeMove && { nativeMove: true as const }),
    ...(r.autoSchedule && r.organizerAddresses?.length && { autoSchedule: true as const }),
    ...(zonesRead(r.source, r.readerRevision) && { zonesRead: true as const }),
    ...(r.provider && providerEnabled(capabilities, r.provider) && { capabilities: [...capabilitiesOf(r.provider === "caldav" ? "caldav:collection" : r.provider, { access: r.access, autoSchedule: !!(r.autoSchedule && r.organizerAddresses?.length) }, capabilities)] }),
    shown: r.shown,
    timeZone: r.access === "busy" && r.timeZone !== null ? zoneForAvailability(r.timeZone, r.availabilityKey) : r.timeZone,
    window: r.windowStart !== null && r.windowEnd !== null ? { from: String(r.windowStart), to: String(r.windowEnd) } : null,
    ...servedDefaults(alarms.get(r.id)),
    lastSyncedAt: iso(r.lastSyncedAt),
    errorCode: r.errorCode === null ? null : asCalendarSyncFault(r.errorCode),
    updatedAt: r.updatedAt.toISOString(),
  }]));
}

/**
 * An event record past {@link CALENDAR_EVENT_MAX_BYTES}: times, repeat and title whole, the
 * stranger's text left out, and each waiting write's act with it (the mark stays: what waits and why).
 */
export function cutToFit(record: CalendarEventRecord): CalendarEventRecord {
  if (Buffer.byteLength(JSON.stringify(record), "utf8") <= CALENDAR_EVENT_MAX_BYTES) return record;
  const details = { ...record };
  delete details.deleteMembers;
  delete details.deleteScopes;
  if (
    (record.deleteMembers !== undefined || record.deleteScopes !== undefined) &&
    Buffer.byteLength(JSON.stringify(details), "utf8") <= CALENDAR_EVENT_MAX_BYTES
  ) return details;
  return { ...details, hideAttendee: undefined, notes: null, invitees: [], writes: details.writes.map((w) => ({ ...w, act: null })), cut: true };
}

const addressKey = (address: string | null) => address?.trim().toLowerCase().replace(/^mailto:/, "") ?? "";

/** Bind a local preference to the attendee the connection actually reads, or one unambiguous account address. */
export function hideIdentityOf(
  row: { access: string; provider: string; organizer: string | null; myAnswer: string | null; heldBack: boolean; partial: boolean; organizerAddresses?: readonly string[] | null },
  principal: string | null,
  own: ReadonlySet<string>,
  invitees: readonly { address: string; role: string | null }[],
): { attendee: string; organizer: string } | null {
  const organizer = addressKey(row.organizer);
  const connected = addressKey(principal);
  const named = connected.includes("@") && !connected.includes("/");
  if (row.access !== "owner" || row.provider === "ics" || row.heldBack || row.partial || row.myAnswer === null ||
      oauthIdentityAmbiguous(row.provider, row.organizerAddresses) ||
      !organizer || own.has(organizer) || row.organizerAddresses?.includes(organizer) || (named && organizer === connected)) return null;
  const attendee = connectedAttendee(invitees
    .filter(({ role }) => role === "required" || role === "optional")
    .map(({ address }) => addressKey(address)), principal, own,
    row.provider === "caldav" ? row.organizerAddresses ?? [] : []);
  return attendee === null ? null : { attendee, organizer };
}

export async function buildEvents(db: Db, accountId: string, ids: readonly string[], proven: ProvenRepeats = PROVEN_REPEATS, ask: EventBuildAsk = {}): Promise<Map<string, CalendarEventRecord>> {
  if (ids.length === 0) return new Map();
  const rows = await db.select({
    providerId: calEvents.providerId,
    access: calCalendars.access, provider: calConnections.provider, versionTag: calEvents.versionTag, principal: calConnections.principal, organizerAddresses: calConnections.organizerAddresses, partial: calEvents.partial, availabilityKey: calCalendars.availabilityKey, id: calEvents.id, calendarId: calEvents.calendarId, uid: calEvents.uid, recurrenceId: calEvents.recurrenceId,
    thisAndFuture: calEvents.thisAndFuture, sequence: calEvents.sequence, status: calEvents.status, title: calEvents.title,
    notes: calEvents.notes, place: calEvents.place, callLink: calEvents.callLink,
    startKind: calEvents.startKind, startLocal: calEvents.startLocal, startZone: calEvents.startZone,
    endKind: calEvents.endKind, endLocal: calEvents.endLocal, endZone: calEvents.endZone, duration: calEvents.duration,
    startsAt: calEvents.startsAt, endsAt: calEvents.endsAt, occurrenceAt: calEvents.occurrenceAt,
    repeatRule: calEvents.repeatRule, excludedDates: calEvents.excludedDates, addedDates: calEvents.addedDates,
    busy: calEvents.busy, private: calEvents.private, organizer: calEvents.organizer, organizerName: calEvents.organizerName,
    myAnswer: calEvents.myAnswer, mailAnswer: calEvents.mailAnswer, portableCopy: calEvents.portableCopy,
    googleDefaultEvent: calEvents.googleDefaultEvent, calendarOrganizer: calEvents.calendarOrganizer, removedOccurrences: calEvents.removedOccurrences, heldBack: calEvents.heldBack, updatedAt: calEvents.updatedAt,
  }).from(calEvents)
    .innerJoin(calCalendars, and(eq(calCalendars.id, calEvents.calendarId), eq(calCalendars.accountId, accountId)))
    .innerJoin(calConnections, and(eq(calConnections.id, calCalendars.connectionId), eq(calConnections.accountId, accountId)))
    .where(and(eq(calEvents.accountId, accountId), inArray(calEvents.id, [...ids])));
  const detailed = rows.filter((r) => r.access !== "busy");
  const candidates = detailed.filter((r) => (r.access === "owner" || r.access === "writer") && !r.heldBack && r.recurrenceId === "" && (r.repeatRule || times(r.addedDates).length > 0)).map((r) => r.id);
  const stored = candidates.length === 0 ? [] : await db.select({
    id: calEvents.id, original: calEvents.original, provider: calConnections.provider, partial: calEvents.partial,
    mirrored: sql<boolean>`${calEvents.versionTag} is null and ${calEvents.providerId} = ${calEvents.id}::text
      and ${calCalendars.providerId} = ${calCalendars.id}::text`,
    hasOverrides: sql<boolean>`exists (
      select 1 from cal_events as changed
      where changed.account_id = ${calEvents.accountId} and changed.calendar_id = ${calEvents.calendarId}
        and changed.uid = ${calEvents.uid} and changed.recurrence_id <> ''
    )`,
    serverUrl: calConnections.serverUrl, principal: calConnections.principal, organizer: calEvents.organizer,
  }).from(calEvents)
    .innerJoin(calCalendars, and(eq(calEvents.calendarId, calCalendars.id), eq(calCalendars.accountId, accountId)))
    .innerJoin(calConnections, and(eq(calCalendars.connectionId, calConnections.id), eq(calConnections.accountId, accountId)))
    .where(and(eq(calEvents.accountId, accountId), inArray(calEvents.id, candidates)));
  // On the desktop the source of a Cloud event is the hosted projection. It has
  // no provider data from which to infer organizer authority or off-screen guests.
  const hosted = new Map(stored.flatMap((row) => {
    const copy = row.mirrored && !row.partial && hostedSeriesOf(row.original, row.organizer);
    return copy ? [[row.id, copy] as const] : [];
  }));
  const sources = stored.filter((row) => !hosted.has(row.id));
  const editable = new Set(sources.filter((r) =>
    !r.partial && canEditPersonalSeries(r.provider, r.serverUrl, proven) && personalSeriesOf(r.original)).map((r) => r.id));
  const organized = new Set(sources.filter((r) =>
    ((r.provider === "caldav" && !r.partial) || r.provider === "google" || r.provider === "microsoft") &&
    r.organizer?.trim() && r.organizer.trim().toLowerCase() === r.principal?.trim().toLowerCase().replace(/^mailto:/, ""),
  ).map((r) => r.id));
  const deletion = new Map(sources.flatMap((source) => {
    if (source.provider !== "caldav" || source.partial) return [];
    const members = seriesDeleteMembers(source.original, ZONES);
    return members
      ? [[source.id, { members, place: proofPlaceOf("caldav", source.serverUrl) }] as const] : [];
  }));
  const found = detailed.map((r) => r.id);
  const alarms = await eventAlarmsBy(db, accountId, found);
  // The status facts ride the marks' own statement, and only for a request that asked for them.
  const { marks, applied } = ask.facts === true
    ? await writeFactsOf(db, accountId, found)
    : { marks: await writeMarksOf(db, accountId, found), applied: new Map<string, LastApplied>() };
  const invitees = new Map<string, CalendarInvitee[]>();
  if (found.length > 0) {
    const people = await db.select({
      eventId: calAttendees.eventId, address: calAttendees.address, name: calAttendees.name,
      role: calAttendees.role, answer: calAttendees.answer,
    }).from(calAttendees)
      .where(and(eq(calAttendees.accountId, accountId), inArray(calAttendees.eventId, found)))
      .orderBy(calAttendees.address);
    for (const p of people) {
      const list = invitees.get(p.eventId) ?? [];
      // A room or a resource is booked, not invited: there for information, and said to be one.
      list.push(p.role === "resource"
        ? { address: p.address, name: p.name, role: "info", answer: answerOf(p.answer), resource: true }
        : { address: p.address, name: p.name, role: roleOf(p.role), answer: answerOf(p.answer) });
      invitees.set(p.eventId, list);
    }
  }
  const dav = detailed.filter((row) => row.provider === "caldav" && !hosted.has(row.id) &&
    (row.organizer !== null || row.myAnswer !== null || invitees.has(row.id)));
  const sourcesById = new Map(sources.map((item) => [item.id, item] as const));
  // A stored master already carries its object text; only rows without a stored source are read.
  const textById = new Map<string, string | null>();
  const missing: string[] = [];
  for (const { id } of dav) {
    const source = sourcesById.get(id);
    if (source === undefined) missing.push(id);
    else textById.set(id, source.original);
  }
  if (missing.length > 0) {
    const originals = await db.select({
      id: calEvents.id, original: calendarOriginalOf(),
    }).from(calEvents)
      .where(and(eq(calEvents.accountId, accountId), inArray(calEvents.id, missing)));
    for (const { id, original } of originals) textById.set(id, original);
  }
  // The same stored object can back many rows (a shared calendar); read it once for the organizer.
  const organizerByText = new Map<string, string | null>();
  const organizerOf = (text: string): string | null => {
    const shown = organizerByText.get(text);
    if (shown !== undefined) return shown;
    const value = storedObjectFacts(text, null).organizer;
    organizerByText.set(text, value);
    return value;
  };
  const records = new Map<string, CalendarEventRecord>();
  const own = detailed.some((r) => r.organizer !== null)
    || dav.length > 0 ? await readOwnAddresses(db, accountId) : new Set<string>();
  const mayDeleteCloudSeries = (row: (typeof rows)[number]) =>
    organized.has(row.id) || verifiedOrganizer(row.organizer, own) ||
    (!!row.organizer && row.organizerAddresses?.includes(addressKey(row.organizer))) ||
    (row.myAnswer === null && (row.access === "writer" || (!row.organizer && !invitees.has(row.id))));
  const changed = new Map<string, Awaited<ReturnType<typeof changedSeriesAudience>>>();
  for (const row of detailed) {
    const source = sourcesById.get(row.id);
    if (source && (source.hasOverrides || times(row.excludedDates).length > 0) && !source.partial && mayDeleteCloudSeries(row) && (source.provider === "google" || source.provider === "microsoft")) {
      changed.set(row.id, await changedSeriesAudience(db, accountId, row));
    }
  }
  for (const r of rows) {
    const rules = r.repeatRule === null ? [] : r.repeatRule.split("\n").map((l) => l.trim()).filter((l) => l !== "");
    const excluded = times(r.excludedDates);
    const added = times(r.addedDates);
    const provider = sourcesById.get(r.id);
    const cloud = provider && (provider.provider === "google" || provider.provider === "microsoft") ? provider.provider : null;
    const copy = hosted.get(r.id);
    const unchangedCloudSeries = cloud && provider && mayDeleteCloudSeries(r) && !provider.partial && !provider.hasOverrides && !excluded.length
      ? cloudDeleteMembers(cloud, {
        organizer: r.organizer, deleteGuests: invitees.get(r.id) ?? [], unchangedSeries: true,
      }, true, { kind: "record" }) : null;
    const changedDays = changed.get(r.id);
    const cloudMaster = cloud && changedDays && cloudDeleteMembers(cloud, {
      organizer: r.organizer, deleteGuests: invitees.get(r.id) ?? [], unchangedSeries: true,
    }, true, { kind: "record" });
    const source = deletion.get(r.id) ?? (unchangedCloudSeries && cloud
      ? { members: unchangedCloudSeries, place: cloud }
      : cloudMaster && changedDays && cloud
        ? { members: [...cloudMaster, ...changedDays.members], place: cloud }
        : null);
    const start = time(r.startKind, r.startLocal, r.startZone);
    const first = eventTimeOf(start);
    const rule = rules.length === 1 && !added.length ? parseRRule(rules[0]!) : null;
    const deleteScopes = source && first
      ? repeatDeleteScopes(source.place, provider && storedObjectFacts(provider.original, null).excludesByRule ? null : rule, first, ZONES, Date.now(), proven, true).filter((scope) => !changedDays || scope === "record" || (scope === "occurrence" && !changedDays.overrides.length)) : [];
    const guests = invitees.get(r.id) ?? [];
    const text = textById.get(r.id);
    const projected = text == null
      ? (r.provider === "caldav" && r.recurrenceId !== "" && r.organizer !== null ? "" : r.organizer)
      : organizerOf(text);
    const organizer = addressKey(projected);
    const connectionAddress = organizerPrincipalAddress(r.principal);
    const ownOrganizer = copy ? copy.ownOrganizer === true : (r.access !== "busy" && !!organizer && !r.partial &&
      (verifiedOrganizer(organizer, own) || connectionAddress === organizer || r.organizerAddresses?.includes(organizer) === true));
    const sharedWithoutOrganizer = r.provider === "caldav" && r.access === "writer" && r.myAnswer === null &&
      !r.partial && !!r.versionTag && text != null && projected === null && !r.repeatRule && !r.recurrenceId;
    const identityAmbiguous = oauthIdentityAmbiguous(r.provider, r.organizerAddresses);
    const identity = ownOrganizer ? null : hideIdentityOf({ ...r, organizer: projected }, r.principal, own, guests);
    const confirmed = identity && guests.find(({ address }) => addressKey(address) === identity.attendee);
    const removedOccurrences = r.removedOccurrences?.filter((value) => typeof value === "string");
    const hiddenOccurrences = identity && r.removedOccurrences?.flatMap((value) =>
      typeof value === "object" && value !== null && value.attendee === identity.attendee &&
        value.organizer === identity.organizer && value.uid === r.uid && value.calendarId === r.calendarId &&
        typeof value.hide === "string" ? [value.hide] : []);
    const record: CalendarEventRecord = {
      id: r.id,
      calendarId: r.calendarId,
      ...(r.provider === "microsoft" && identity && /^[0-9a-zA-Z_-]{16,512}={0,2}$/.test(r.providerId) &&
        { outlookItemId: r.providerId }),
      uid: r.uid,
      recurrenceId: r.recurrenceId,
      thisAndFuture: r.thisAndFuture,
      sequence: r.sequence,
      status: statusOf(r.status),
      title: r.title,
      notes: r.notes,
      place: r.place,
      callLink: r.callLink,
      start,
      end: r.endKind === null || r.endLocal === null ? null : time(r.endKind, r.endLocal, r.endZone),
      duration: r.duration,
      startsAt: r.startsAt.toISOString(),
      endsAt: iso(r.endsAt),
      occurrenceAt: iso(r.occurrenceAt),
      repeat: rules.length > 0 || excluded.length > 0 || added.length > 0 ? { rules, excluded, added } : null,
      ...((copy?.personalSeries || organized.has(r.id) || (editable.has(r.id) && !invitees.has(r.id) && r.myAnswer === null)) &&
        { personalSeries: true as const }),
      // An older device reads only the master's scopes. Permission for a changed day
      // belongs to that child, so it cannot authorize a different occurrence.
      ...(reviewedRemoval(ask, r.provider) && r.recurrenceId && !r.thisAndFuture &&
        r.versionTag && !r.partial && !r.heldBack && r.status !== "cancelled" && { deleteScopes: ["occurrence"] as const }),
      ...(copy ? { deleteMembers: copy.deleteMembers, deleteScopes: copy.deleteScopes }
        : source && { deleteMembers: source.members, ...(deleteScopes.length > 0 && { deleteScopes }) }),
      busy: r.busy,
      private: r.private,
      organizer: organizer ? { address: projected!, name: organizer === addressKey(r.organizer) ? r.organizerName : null } : null,
      ...(ownOrganizer ? { ownOrganizer: true } : copy?.ownOrganizer === false || projected === "" || (r.provider === "caldav" && r.partial) ||
        (identityAmbiguous && !!organizer) ? { ownOrganizer: false } : {}),
      ...(sharedWithoutOrganizer && { sharedWithoutOrganizer: true as const }),
      ...(r.access === "writer" && r.calendarOrganizer && !r.partial &&
        (r.provider === "google" || r.provider === "microsoft") && { sharedOrganizer: true as const }),
      myAnswer: identityAmbiguous || r.myAnswer === null ? null : answerOf(confirmed?.answer ?? r.myAnswer),
      ...((r.myAnswer === null && !organizer && (r.mailAnswer === "accepted" || r.mailAnswer === "tentative" || r.mailAnswer === "declined")) &&
        { mailAnswer: r.mailAnswer }),
      ...(removedOccurrences?.length && { removedOccurrences }),
      ...(hiddenOccurrences?.length && { hiddenOccurrences }),
      ...(identity && { hideAttendee: identity.attendee }),
      heldBack: r.heldBack,
      invitees: guests,
      alarms: alarms.get(r.id) ?? [],
      cut: false,
      ...(r.portableCopy && { portableCopy: true as const }),
      ...(r.googleDefaultEvent && { googleDefaultEvent: true as const }),
      writes: marks.get(r.id) ?? [],
      ...(applied.get(r.id)?.at === r.updatedAt.toISOString() && { lastApplied: applied.get(r.id) }),
      updatedAt: r.updatedAt.toISOString(),
    };
    const visible = r.access === "busy" ? availabilityOf(record, r.availabilityKey) : record;
    if (visible) records.set(r.id, cutToFit(visible));
  }
  return records;
}

type SuggestionRow = {
  id: string; messageId: string; mailboxId: string; evidence: string;
  proposed: unknown; sourceWords: string | null; createdAt: Date;
};

/** The account's open suggestions, whichever of them the caller named. */
function suggestionRows(db: Db, accountId: string, ids?: readonly string[]) {
  return db.select({
    id: calSuggestions.id, messageId: calSuggestions.messageId, mailboxId: calSuggestions.mailboxId,
    evidence: calSuggestions.evidence, proposed: calSuggestions.proposed, sourceWords: calSuggestions.sourceWords,
    createdAt: calSuggestions.createdAt,
  }).from(calSuggestions).where(and(
    eq(calSuggestions.accountId, accountId),
    ...(ids === undefined ? [] : [inArray(calSuggestions.id, [...ids])]),
    // A decided suggestion is no longer served: it drains as its own deletion.
    eq(calSuggestions.state, "open"),
  ));
}

function suggestionRecordOf(r: SuggestionRow): CalendarSuggestionRecord {
  return {
    id: r.id,
    messageId: r.messageId,
    mailboxId: r.mailboxId,
    evidence: r.evidence,
    proposed: r.proposed as CalendarSuggestionRecord["proposed"],
    sourceWords: r.sourceWords,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.createdAt.toISOString(),
  };
}

async function buildSuggestions(db: Db, accountId: string, ids: readonly string[]): Promise<Map<string, CalendarSuggestionRecord>> {
  if (ids.length === 0) return new Map();
  const rows = await suggestionRows(db, accountId, ids);
  return new Map(rows.map((r) => [r.id, suggestionRecordOf(r)]));
}

/** The newest open suggestions, in the order the first page leads with them. */
export async function leadSuggestions(db: Db, accountId: string, limit: number): Promise<CalendarSuggestionRecord[]> {
  const rows = await suggestionRows(db, accountId)
    .orderBy(desc(calSuggestions.createdAt), desc(calSuggestions.id)).limit(limit);
  return rows.map(suggestionRecordOf);
}

/** Every calendar kind's builder: refused by the compiler while one is missing. */
export const CALENDAR_BUILDERS: Builders = {
  calendar_connection: buildConnections,
  calendar: buildCalendars,
  calendar_event: buildEvents,
  calendar_suggestion: buildSuggestions,
};

/** The feed's build: every kind by its builder, and an event's status facts only where the request asked for them. */
export function buildCalendarRecords<K extends CalendarRecordKind>(
  db: Db, accountId: string, kind: K, ids: readonly string[], ask?: EventBuildAsk, switches: CalendarSwitches = {},
): Promise<Map<string, CalendarRecords[K]>> {
  const { capabilities } = switches;
  if (capabilities && kind === "calendar_connection") return buildConnections(db, accountId, ids, capabilities) as Promise<Map<string, CalendarRecords[K]>>;
  if (capabilities && kind === "calendar") return buildCalendars(db, accountId, ids, capabilities) as Promise<Map<string, CalendarRecords[K]>>;
  if (kind === "calendar_event" && (capabilities || ask?.facts === true)) {
    return buildEvents(db, accountId, ids, PROVEN_REPEATS, { facts: ask?.facts, ...switches }) as Promise<Map<string, CalendarRecords[K]>>;
  }
  return CALENDAR_BUILDERS[kind](db, accountId, ids);
}

/** When the account switched its calendar on, `null` while it is off or never was. */
export async function calendarEnabledAt(db: Db, accountId: string): Promise<Date | null> {
  const [row] = await db.select({ enabledAt: calSettings.enabledAt }).from(calSettings)
    .where(eq(calSettings.accountId, accountId)).limit(1);
  return row?.enabledAt ?? null;
}
