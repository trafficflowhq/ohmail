import { expect, it } from "vitest";
import {
  DEFAULT_LIMITS,
  expandSeries,
  intlZones,
  momentOrUtc,
  readCalendar,
  seriesOf,
} from "@ohmail/cal-core";
import { deleteAudienceOf } from "@ohmail/app-logic/calendar";
import { worldOf } from "../packages/app/test/states/calrest-world.js";
import { removableEvent } from "../packages/app/src/calendar/editable-event.js";
import { reviewedEventAct } from "../packages/app/src/calendar/event-action-act.js";
import { parseCalendarAct } from "../packages/db/src/calendar/write-act.js";
import { writeCallOf } from "../packages/organizer/src/calendar/write-request.js";
import { makeWriter as davWriter } from "../packages/cal-providers/src/caldav/index.js";
import { makeWriter as graphWriter } from "../packages/cal-providers/src/microsoft/index.js";
import { google, connection } from "../packages/cal-providers/test/support/google-events-fake.js";
import type { HttpPort } from "../packages/cal-providers/src/request/index.js";
import type { CalendarWriter, Connection } from "../packages/cal-providers/src/port.js";
import { gardenGuests, guestOrganizer } from "../packages/app/test/calendar/guest-fixture.js";

const organizer = guestOrganizer.address;
const guest = gardenGuests[2]!.address;
const zones = intlZones();
const day = (date: number) => Date.UTC(2026, 10, date);
const now = () => day(1);
const signal = new AbortController().signal;
const rule = "FREQ=WEEKLY;COUNT=4";
const version = '"first"';
const original = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "BEGIN:VEVENT",
  "UID:studio",
  "DTSTART;VALUE=DATE:20261102",
  "DTEND;VALUE=DATE:20261103",
  "RRULE:" + rule,
  "ORGANIZER:mailto:" + organizer,
  "ATTENDEE:mailto:" + guest,
  "END:VEVENT",
  "END:VCALENDAR",
  "",
].join("\r\n");
type Provider = "google" | "microsoft" | "icloud" | "caldav";
type Scope = "occurrence" | "following" | "record";

// Start with a cached organizer copy without the optional removal details.
function request(provider: Provider, kind: Scope, providerId: string, versionTag: string) {
  const world = worldOf({ state: "weekly-meeting", signedOut: false, secondZone: false, refused: false });
  const record = world.port.events()[0]!.record;
  const cloud = provider === "google" || provider === "microsoft";
  const place = cloud
    ? provider
    : provider === "icloud"
      ? "caldav:caldav.icloud.com"
      : "caldav:calendar.test";
  const cal = world.engine.store.get<{ id: string; connectionId: string }>("calendar", record.calendarId)!;
  Object.assign(world.engine.store.get("calendar_connection", cal.connectionId)!, {
    provider: cloud ? provider : "caldav",
  });
  const at = String(day(9));
  const face = { recordId: record.id, ref: { event: record.id, occurrence: at } } as Parameters<
    typeof removableEvent
  >[2];
  const current = removableEvent(
    { engine: world.engine } as Parameters<typeof removableEvent>[0],
    world.port,
    face,
    [organizer],
    zones,
  );
  expect(current).not.toBeNull();
  const scope = kind === "record" ? { kind } : { kind, at };
  expect(current!.record.deleteScopes).toContain(kind);
  const { audience } = deleteAudienceOf(current!.record.deleteMembers!, scope)!;
  expect(audience).toEqual({ organizer, guests: [guest] });
  const act = reviewedEventAct(
    { kind: "delete" },
    face,
    { ...current!, exception: null },
    scope,
    "UTC",
    zones,
    () => "",
    audience,
    "Meeting cancelled",
  );
  if (act?.kind !== "calendar_event_delete") throw new Error("Missing removal");
  const reviewed = { ...act, eventId: "00000000-0000-4000-8000-000000000001" };
  const queued = parseCalendarAct(reviewed);
  expect(queued).toEqual(reviewed);
  const call = writeCallOf({
    act: queued!,
    place,
    base: versionTag,
    organizer,
    owners: new Set([organizer]),
    access: "owner",
    to: null,
    zones,
    now: now(),
    event: {
      providerId,
      versionTag,
      original: cloud ? null : original,
      organizer,
      myAnswer: null,
      ownInvitee: null,
      repeatRule: rule,
      recurrenceId: "",
      addedDates: null,
      excludedDates: [],
      startKind: "date",
      startLocal: "20261102",
      startZone: null,
      endKind: "date",
      endLocal: "20261103",
      endZone: null,
      changedDays: 0,
      excludesByRule: false,
      reachesForward: false,
      deleteGuests: record.invitees,
    },
  });
  expect(call.kind).toBe(kind === "following" ? "end" : "remove");
  return async (writer: CalendarWriter, conn: Connection, id: string) => {
    if (call.kind === "end")
      return writer.endSeries(
        conn,
        { id },
        call.target,
        { then: null, mayBeDone: false, deleteFollowing: call.deleteFollowing },
        signal,
      );
    if (call.kind !== "remove") throw new Error("Missing target");
    return writer.remove(conn, { id }, call.target, signal);
  };
}

const expected = { occurrence: [2, 16, 23], following: [2], record: [] };
function dates(text: string) {
  if (!text) return [];
  const read = readCalendar(text, DEFAULT_LIMITS);
  if (!read.ok) throw new Error("Unreadable series");
  return seriesOf(read.calendar.events, zones).flatMap((series) =>
    expandSeries(series, { startMs: day(1), endMs: day(30), viewerZone: "UTC" }, zones).occurrences.map((o) =>
      new Date(momentOrUtc(o.start, zones)).getUTCDate(),
    ),
  );
}

const scopes = ["occurrence", "following", "record"] as const;
it.each(scopes)("removes the selected Google dates under %s", async (kind) => {
  const g = google();
  const master = g.plant("studio", {
    organizer: { email: organizer },
    attendees: [{ email: guest }],
    recurrence: ["RRULE:" + rule],
    start: { date: "2026-11-02" },
    end: { date: "2026-11-03" },
  });
  const instance = {
    ...g.records.get(master.id),
    id: "second",
    etag: '"second"',
    recurrence: undefined,
    recurringEventId: master.id,
    originalStartTime: { date: "2026-11-09" },
    start: { date: "2026-11-09" },
    end: { date: "2026-11-10" },
  };
  g.generated.set(master.id, instance);
  const send = request("google", kind, master.id, master.version);
  const result = await send(g.writer, connection, "cal-1");
  expect(result.ok).toBe(true);
  const writes = g.sent.filter((s) => s.method !== "GET");
  const one = kind === "occurrence";
  expect(writes.map((s) => [s.method, s.url.split("/events/")[1], s.ifMatch, s.body])).toEqual([
    [
      kind === "following" ? "PATCH" : "DELETE",
      (one ? "second" : "studio") + "?sendUpdates=all",
      one ? instance.etag : master.version,
      kind === "following" ? { recurrence: ["RRULE:FREQ=WEEKLY;UNTIL=20261108"] } : null,
    ],
  ]);
  const saved = g.records.get(master.id);
  const recurrence = saved?.recurrence as string[] | undefined;
  expect(g.records.get(instance.id)?.status === "cancelled").toBe(one);
  const remaining =
    !saved || saved.status === "cancelled"
      ? []
      : dates(original.replace("RRULE:" + rule, recurrence!.join("\r\n")));
  const removed = result.ok && result.items[0];
  const except =
    removed && removed.kind === "cancelled_occurrence"
      ? new Date(momentOrUtc(removed.originalStart, zones)).getUTCDate()
      : null;
  expect(remaining.filter((d) => d !== except)).toEqual(expected[kind]);
});

function fake(
  answer: (method: string, path: string, body: string | null) => [number, string],
  writes: unknown[],
) {
  const http: HttpPort = {
    async request(url, r) {
      const path = new URL(url).pathname;
      if (["POST", "PUT", "DELETE", "PATCH"].includes(r.method))
        writes.push([
          r.method,
          path,
          r.precondition?.kind === "unchanged" ? r.precondition.tag : null,
          r.body?.startsWith("{") ? JSON.parse(r.body) : r.body,
        ]);
      const [status, body] = answer(r.method, path, r.body);
      return {
        arrived: true,
        status,
        url,
        location: null,
        hops: 0,
        header: (name) =>
          name.toLowerCase() === "dav"
            ? "1, calendar-access, calendar-auto-schedule"
            : name.toLowerCase() === "etag"
              ? '"after"'
              : null,
        body: new TextEncoder().encode(body),
      };
    },
  };
  return { http, zones, clock: { now }, graphBase: "https://graph.test/v1.0" };
}

for (const provider of ["icloud", "caldav"] as const) {
  it.each(scopes)("removes the selected " + provider + " dates under %s", async (kind) => {
    const root = "https://" + (provider === "icloud" ? "caldav.icloud.com" : "calendar.test") + "/studio/";
    const conn: Connection = {
      provider: "caldav",
      start: root,
      credential: { kind: "basic", user: "fixture", password: () => "" },
    };
    let held =
      provider === "icloud"
        ? original.replace("BEGIN:VEVENT", "PRODID:-//Apple Inc.//iCloud//EN\r\nBEGIN:VEVENT")
        : original;
    const writes: unknown[] = [];
    let scheduled = false;
    const writer = davWriter(
      fake((method, _path, body) => {
        if (method === "OPTIONS") scheduled = true;
        if (method === "PUT" || method === "DELETE") {
          held = body ?? "";
          return [204, ""];
        }
        if (method === "REPORT")
          return [
            207,
            '<multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><response><href>/studio/week.ics</href><propstat><prop><getetag>"after"</getetag><c:calendar-data>' +
              held +
              "</c:calendar-data></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>",
          ];
        return [200, held];
      }, writes),
    );
    const send = request(provider, kind, root + "week.ics", version);
    const result = await send(writer, conn, root);
    expect(result.ok).toBe(true);
    expect(scheduled).toBe(true);
    expect(writes).toEqual([
      [kind === "record" ? "DELETE" : "PUT", "/studio/week.ics", version, held || null],
    ]);
    if (kind === "occurrence") expect(held).toContain("EXDATE;VALUE=DATE:20261109");
    if (kind === "following") expect(held).toContain("RRULE:FREQ=WEEKLY;UNTIL=20261108");
    expect(dates(held)).toEqual(expected[kind]);
    if (kind !== "record") expect(result).toMatchObject({ items: [{ kind: "upsert", version: '"after"' }] });
  });
}

it.each(scopes)("removes the selected Microsoft dates under %s", async (kind) => {
  const time = (n: number) => ({ dateTime: new Date(day(n)).toISOString().slice(0, 19), timeZone: "UTC" });
  const range = {
    type: "numbered",
    startDate: "2026-11-02",
    numberOfOccurrences: 4,
    recurrenceTimeZone: "UTC",
  };
  const pattern = { type: "weekly", daysOfWeek: ["monday"], interval: 1, firstDayOfWeek: "monday" };
  const master = {
    id: "studio",
    type: "seriesMaster",
    changeKey: "first",
    "@odata.etag": version,
    iCalUId: "studio",
    isOrganizer: true,
    isAllDay: true,
    organizer: { emailAddress: { address: organizer } },
    attendees: [{ emailAddress: { address: guest }, type: "required" }],
    recurrence: { pattern, range },
    cancelledOccurrences: [],
    exceptionOccurrences: [],
    start: time(2),
    end: time(3),
    originalStartTimeZone: "UTC",
    originalEndTimeZone: "UTC",
  };
  const instance = {
    ...master,
    id: "second",
    type: "occurrence",
    seriesMasterId: master.id,
    recurrence: null,
    changeKey: "second",
    "@odata.etag": '"second"',
    originalStart: new Date(day(9)).toISOString(),
    start: time(9),
    end: time(10),
  };
  const writes: unknown[] = [];
  let remaining = dates(original);
  const writer = graphWriter(
    fake((method, path, body) => {
      if (method === "POST") {
        remaining = path.endsWith("/second/cancel")
          ? remaining.filter((n) => day(n) !== Date.parse(instance.originalStart))
          : [];
        return [202, ""];
      }
      if (method === "PATCH") {
        const { recurrence } = JSON.parse(body!);
        remaining = remaining.filter((n) => day(n) <= Date.parse(recurrence.range.endDate));
        return [200, JSON.stringify({ ...master, recurrence, changeKey: "after", "@odata.etag": '"after"' })];
      }
      return [200, JSON.stringify(path.endsWith("/instances") ? { value: [instance] } : master)];
    }, writes),
  );
  const send = request("microsoft", kind, master.id, version);
  const result = await send(writer, { ...connection, provider: "microsoft" }, "calendar");
  expect(result.ok).toBe(true);
  const one = kind === "occurrence";
  const prefix = "/v1.0/me/events/";
  expect(writes).toEqual([
    kind === "following"
      ? [
          "PATCH",
          prefix + "studio",
          version,
          {
            recurrence: {
              pattern,
              range: {
                type: "endDate",
                startDate: range.startDate,
                endDate: "2026-11-08",
                recurrenceTimeZone: "UTC",
              },
            },
          },
        ]
      : [
          "POST",
          prefix + (one ? "second" : "studio") + "/cancel",
          one ? instance["@odata.etag"] : version,
          { comment: "Meeting cancelled" },
        ],
  ]);
  expect(remaining).toEqual(expected[kind]);
});

it("cancels only the reviewed Google exception and keeps a different date intact", async () => {
  const g = google();
  const master = g.plant("studio", {
    organizer: { email: organizer }, attendees: [{ email: guest }], recurrence: ["RRULE:" + rule],
    start: { date: "2026-11-02" }, end: { date: "2026-11-03" },
  });
  const child = {
    ...g.records.get(master.id), id: "second", etag: '"second"', recurrence: undefined,
    recurringEventId: master.id, originalStartTime: { date: "2026-11-09" },
    start: { date: "2026-11-10" }, end: { date: "2026-11-11" },
  };
  g.records.set(child.id, child);
  const occurrence = { kind: "instant" as const, epochMs: day(9) };
  const remove = (version: string) => g.writer.remove(connection, { id: "cal-1" }, {
    ...master, text: null, recurringSeries: true, occurrence, audience: { organizer, guests: [guest] },
    exception: { id: child.id, version, occurrence },
  }, signal);
  expect(await remove('"old"')).toMatchObject({ ok: false, reason: "version_stale" });
  expect(await remove(child.etag)).toMatchObject({ ok: true, items: [{ kind: "cancelled_occurrence" }] });
  expect(g.sent.filter(s => s.method !== "GET").map(s => [s.method, s.url.split("/events/")[1], s.ifMatch]))
    .toEqual([["DELETE", "second?sendUpdates=all", child.etag]]);
  expect(g.records.get(master.id)?.recurrence).toEqual(["RRULE:" + rule]);
});

it("ends a Google series after an earlier changed date without touching it", async () => {
  const g = google();
  const master = g.plant("studio", {
    organizer: { email: organizer }, attendees: [{ email: guest }], recurrence: ["RRULE:" + rule],
    start: { date: "2026-11-02" }, end: { date: "2026-11-03" },
  });
  const child = {
    ...g.records.get(master.id), id: "first", etag: '"moved"', recurrence: undefined,
    recurringEventId: master.id, originalStartTime: { date: "2026-11-02" },
    start: { date: "2026-11-03" }, end: { date: "2026-11-04" },
  };
  g.records.set(child.id, child);
  const send = request("google", "following", master.id, master.version);
  expect(await send(g.writer, connection, "cal-1")).toMatchObject({ ok: true });
  expect(g.records.get(master.id)?.recurrence).toEqual(["RRULE:FREQ=WEEKLY;UNTIL=20261108"]);
  expect(g.records.get(child.id)).toEqual(child);
});
