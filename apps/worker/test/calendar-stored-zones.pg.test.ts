/**
 * EVENTS STORED BEFORE THEIR FILE'S OWN ZONES WERE READ, on a real Postgres: a turn works their times out again from
 * the text the store holds. Nobody is asked, not even where the sign-in no longer opens, and until it is done the
 * calendar's record does not say that its zones are read.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { DEFAULT_LIMITS, readCalendar } from "@ohmail/cal-core";
import { Secret, type ChangeItem } from "@ohmail/cal-providers";
import { calAlarms, calCalendars, calConnections, calCredentials, calEvents } from "@trafficflow/db";
import { dbFor } from "@trafficflow/services";
import { CALENDAR_BUILDERS } from "@trafficflow/services/calendar";
import { calendarSyncPass } from "@ohmail/organizer/calendar-sync-pass";
import {
  AVAILABLE, calendarsOf, changesOf, depsFor, openWorld, providersOf, scriptedReader, seedConnection, silentHttp, type World,
} from "../../../packages/organizer/test/_calendar-world.js";

const never = new AbortController().signal;
const SERVER = "https://dav.example.test/dav/";
const TZ = "TZID=Hill/Harbor";

const file = (zone: boolean, ...events: readonly (readonly string[])[]): string =>
  [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//elsewhere//calendar//EN",
    ...(zone
      ? ["BEGIN:VTIMEZONE", "TZID:Hill/Harbor", "BEGIN:STANDARD", "DTSTART:19700101T000000", "TZOFFSETFROM:+0545", "TZOFFSETTO:+0545", "END:STANDARD", "END:VTIMEZONE"]
      : []),
    ...events.flatMap((lines) => ["BEGIN:VEVENT", "DTSTAMP:20261113T120000Z", ...lines, "END:VEVENT"]),
    "END:VCALENDAR", "",
  ].join("\r\n");

const FILES: Readonly<Record<string, string>> = {
  "one.ics": file(true, [
    "UID:one@x.test", `DTSTART;${TZ}:20261223T090000`, `DTEND;${TZ}:20261223T100000`, "SUMMARY:Harbour talk",
    "BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Soon", "TRIGGER:-PT10M", "END:VALARM",
  ]),
  "weekly.ics": file(
    true,
    ["UID:weekly@x.test", `DTSTART;${TZ}:20261201T090000`, `DTEND;${TZ}:20261201T100000`, "RRULE:FREQ=WEEKLY;COUNT=5", `EXDATE;${TZ}:20261208T090000`, "SUMMARY:Rowing"],
    ["UID:weekly@x.test", `RECURRENCE-ID;${TZ}:20261215T090000`, `DTSTART;${TZ}:20261215T110000`, `DTEND;${TZ}:20261215T120000`, "SUMMARY:Rowing, later"],
  ),
  // Its file says nothing of the zone: nobody can tell the hour.
  "lost.ics": file(false, ["UID:lost@x.test", `DTSTART;${TZ}:20261223T090000`, `DTEND;${TZ}:20261223T100000`, "SUMMARY:Lost"]),
  "plain.ics": file(false, ["UID:plain@x.test", "DTSTART:20261223T090000Z", "DTEND:20261223T100000Z", "SUMMARY:Plain"]),
};

/** What the reader before this one handed over: the times with the bare name of the file's zone. */
const asBefore = (files: Readonly<Record<string, string>> = FILES): ChangeItem[] =>
  Object.entries(files).flatMap(([id, text]) => {
    const read = readCalendar(text, DEFAULT_LIMITS);
    if (!read.ok) throw new Error(read.reason);
    return read.calendar.events.map((event): ChangeItem => ({ kind: "upsert", id, version: "v1", event, text }));
  });

describe.skipIf(!AVAILABLE)("events stored before their file's zones were read", () => {
  let w: World;
  beforeAll(async () => {
    w = await openWorld();
  }, 120_000);
  afterAll(async () => {
    await w?.close();
  });

  it.each(["caldav", "ics"] as const)("stand at their hour after the next turn (%s), and nobody is asked", async (word) => {
    const t = await seedConnection(w, word === "caldav"
      ? { provider: word, credential: { kind: "basic", server: SERVER, user: "mila", password: new Secret(["kiln", "glaze"].join("-")) }, serverUrl: SERVER }
      : { provider: word, credential: { kind: "address", url: new Secret("https://feeds.example.test/a.ics") } });
    const reader = scriptedReader(word, { readings: new Map([["", [{ items: asBefore() }]]]), endToken: () => "kept" });
    const deps = () => depsFor(w, providersOf({ [word]: { reader, http: silentHttp() } }));
    expect(await calendarSyncPass(deps(), t.due, never)).toMatchObject({ kind: "synced", calendars: 1 });
    await w.db.update(calCalendars).set({ readerRevision: null }).where(eq(calCalendars.accountId, t.accountId));

    const rows = () =>
      w.db.select({ id: calEvents.providerId, day: calEvents.recurrenceId, at: calEvents.startsAt, zone: calEvents.startZone, text: calEvents.original })
        .from(calEvents).where(eq(calEvents.accountId, t.accountId)).orderBy(asc(calEvents.providerId), asc(calEvents.recurrenceId));
    const record = async () => {
      const [cal] = await calendarsOf(w, t.accountId);
      return (await CALENDAR_BUILDERS.calendar(dbFor(w.db, t.accountId), t.accountId, [cal!.id])).get(cal!.id)!;
    };
    const before = await rows();
    expect(before.find((r) => r.id === "one.ics")).toMatchObject({ zone: "Hill/Harbor" });
    expect(await record()).not.toHaveProperty("zonesRead");

    // The connection's turn has come, the calendar's reading has not, and the sign-in is gone.
    await w.db.update(calConnections).set({ nextPollAt: null }).where(eq(calConnections.accountId, t.accountId));
    await w.db.delete(calCredentials).where(eq(calCredentials.accountId, t.accountId));
    const asked = [reader.calls.length, reader.lists];
    await calendarSyncPass(deps(), t.due, never);
    expect([reader.calls.length, reader.lists]).toEqual(asked);

    const after = await rows();
    const day = Date.UTC(2026, 11, 15, 3, 15);
    expect(after.map(({ id, day: key, at, zone }) => [id, key, at.toISOString().slice(0, 16), zone])).toEqual([
      ["lost.ics", "", "2026-12-23T09:00", "Hill/Harbor"],
      ["one.ics", "", "2026-12-23T03:15", "Asia/Kathmandu"],
      ["plain.ics", "", "2026-12-23T09:00", null],
      ["weekly.ics", "", "2026-12-01T03:15", "Asia/Kathmandu"],
      ["weekly.ics", String(day), "2026-12-15T05:15", "Asia/Kathmandu"],
    ]);
    expect(after.map((r) => r.text)).toEqual(before.map((r) => r.text));
    const [one] = await w.db.select({ minutes: calAlarms.minutesBefore }).from(calAlarms)
      .innerJoin(calEvents, eq(calEvents.id, calAlarms.eventId))
      .where(and(eq(calAlarms.accountId, t.accountId), eq(calEvents.providerId, "one.ics")));
    expect(one).toEqual({ minutes: 10 });
    expect(await record()).toMatchObject({ zonesRead: true });

    // Once is enough.
    const told = await changesOf(w, t.accountId);
    await w.db.update(calConnections).set({ status: "active", nextPollAt: null }).where(eq(calConnections.accountId, t.accountId));
    await calendarSyncPass(deps(), t.due, never);
    const again = await changesOf(w, t.accountId);
    expect([again["calendar:update"], again["calendar_event:update"]]).toEqual([told["calendar:update"], told["calendar_event:update"]]);
  }, 60_000);

  it.each([
    { what: "large files one by one", names: ["a", "b", "c"], pad: 3, first: 1 },
    { what: "many small ones by the fifty", names: Array.from({ length: 60 }, (_, i) => String(100 + i)), pad: 0, first: 50 },
  ])("are read $what, and a waiting save ends the step for this turn", async ({ names, pad, first }) => {
    const t = await seedConnection(w, {
      provider: "caldav", credential: { kind: "basic", server: SERVER, user: "mila", password: new Secret(["kiln", "glaze"].join("-")) }, serverUrl: SERVER,
    });
    const files = Object.fromEntries(names.map((name) => [
      `${name}.ics`,
      file(true, [`UID:${name}@x.test`, `DTSTART;${TZ}:20261223T090000`, `DTEND;${TZ}:20261223T100000`, "SUMMARY:Pictures", ...Array<string>(pad).fill(`X-ELSEWHERE-PICTURE:${"m".repeat(1_000_000)}`)]),
    ]));
    // One more file that says nothing of its zone stands first: it is read once, and holds up nothing.
    const reader = scriptedReader("caldav", { readings: new Map([["", [{ items: asBefore({ "0.ics": FILES["lost.ics"]!, ...files }) }]]]), endToken: () => "kept" });
    const deps = depsFor(w, providersOf({ caldav: { reader, http: silentHttp() } }));
    expect(await calendarSyncPass(deps, t.due, never)).toMatchObject({ kind: "synced", calendars: 1 });
    await w.db.update(calCalendars).set({ readerRevision: null }).where(eq(calCalendars.accountId, t.accountId));
    const turn = async (saveWaits: boolean) => {
      await w.db.update(calConnections).set({ nextPollAt: null }).where(eq(calConnections.accountId, t.accountId));
      const outcome = await calendarSyncPass(deps, t.due, never, { yieldAsked: () => saveWaits });
      const placed = await w.db.select({ id: calEvents.id }).from(calEvents)
        .where(and(eq(calEvents.accountId, t.accountId), eq(calEvents.startZone, "Asia/Kathmandu")));
      const [cal] = await w.db.select({ mark: calCalendars.readerRevision }).from(calCalendars).where(eq(calCalendars.accountId, t.accountId));
      return { more: outcome.kind === "synced" && outcome.more, placed: placed.length, marked: cal!.mark !== null };
    };
    // The file without a zone is small, and takes one of the fifty places.
    expect(await turn(true)).toEqual({ more: true, placed: pad ? first : first - 1, marked: false });
    expect(await turn(false)).toEqual({ more: false, placed: names.length, marked: true });
  }, 60_000);

  /** A subscription whose stored rows name their file's zone alone, as an older version left them, and its turns by a worker that starts anew each time. */
  async function feedOf(count: number) {
    const t = await seedConnection(w, { provider: "ics", credential: { kind: "address", url: new Secret("https://feeds.example.test/a.ics") } });
    const files = Object.fromEntries(Array.from({ length: count }, (_, i) => [
      `${100 + i}.ics`, file(true, [`UID:${100 + i}@x.test`, `DTSTART;${TZ}:20261223T090000`, `DTEND;${TZ}:20261223T100000`, "SUMMARY:Far"]),
    ]));
    const reader = scriptedReader("ics", {
      // A feed always answers whole, also when it names nothing.
      readings: new Map([["", [{ items: asBefore(files) }]], ["kept", [{ items: [], mode: "whole", unchanged: true }]]]), endToken: () => "kept",
    });
    const turn = async (saveWaits: boolean) => {
      await w.db.update(calCalendars).set({ nextPollAt: null }).where(eq(calCalendars.accountId, t.accountId));
      await w.db.update(calConnections).set({ nextPollAt: null }).where(eq(calConnections.accountId, t.accountId));
      const before = reader.calls.length;
      const outcome = await calendarSyncPass(depsFor(w, providersOf({ ics: { reader, http: silentHttp() } })), t.due, never, { yieldAsked: () => saveWaits });
      const rows = await w.db.select({ zone: calEvents.startZone }).from(calEvents).where(eq(calEvents.accountId, t.accountId));
      const [cal] = await w.db.select({ mark: calCalendars.readerRevision }).from(calCalendars).where(eq(calCalendars.accountId, t.accountId));
      return {
        owed: rows.filter(({ zone }) => zone === "Hill/Harbor").length, marked: cal!.mark !== null,
        more: outcome.kind === "synced" && outcome.more, read: reader.calls.length - before,
      };
    };
    expect(await turn(false)).toEqual({ owed: count, marked: true, more: false, read: 1 });
    return { t, turn };
  }

  it("are all worked out over several turns before anybody is signed in or asked", async () => {
    const { t, turn } = await feedOf(120);
    await w.db.update(calCalendars).set({ readerRevision: null }).where(eq(calCalendars.accountId, t.accountId));
    // The person has to sign in again: that must not leave the rest of the events behind.
    await w.db.delete(calCredentials).where(eq(calCredentials.accountId, t.accountId));
    expect(await turn(true)).toEqual({ owed: 70, marked: false, more: true, read: 0 });
    expect(await turn(true)).toEqual({ owed: 20, marked: false, more: true, read: 0 });
    expect(await turn(true)).toEqual({ owed: 0, marked: true, more: false, read: 0 });
  }, 60_000);

  it("are worked out where another version wrote them beside the mark, by the next worker that starts", async () => {
    const { turn } = await feedOf(3);
    expect(await turn(false)).toEqual({ owed: 0, marked: true, more: false, read: 1 });
  }, 60_000);
});
