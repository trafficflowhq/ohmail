/**
 * A MEETING SOMEBODY ELSE ORGANIZES, MOVED OR CANCELLED AT MICROSOFT. A repeating meeting the
 * account is invited to and has not answered, every three months on the first Tuesday since
 * December 2025, read by the real Microsoft reader and the real sync pass.
 *
 * Graph's change query over a calendar view lists "events that are outside the date range and
 * that have been added, deleted, or updated" under `@removed`, and a series' own record is never
 * inside a view: a series the organizer changed comes back as removed beside its days, in any
 * order and on any page. The records are written here as Graph writes them, served page by page
 * in the order a test names; after the reading the calendar keeps the series with the
 * organizer's change, never the day at its old place.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { intlZones } from "@ohmail/cal-core";
import { Secret, type HttpPort } from "@ohmail/cal-providers";
import { makeReader as makeMicrosoftReader } from "@ohmail/cal-providers/microsoft";
import { calCalendars, calConnections, calEvents } from "@trafficflow/db";
import { calendarSyncPass } from "@ohmail/organizer/calendar-sync-pass";
import {
  AVAILABLE, depsFor, openWorld, providersOf, seedConnection, tokenEndpoint, type World,
} from "../../../packages/organizer/test/_calendar-world.js";

const never = new AbortController().signal;
const SERIES = "evt-leaders-coffee";
const GRAPH = "https://graph.example.test/v1.0";
const CALENDAR = `${GRAPH}/me/calendars/cal-studio`;
const SELF = "mila@lichtgrat.example";
type Rec = Record<string, unknown>;

/** A wall time in Zurich as Graph answers it without a zone asked for: in UTC. The series' days fall outside summer time but in June and September. */
const utc = (day: string, hhmm: string): string => {
  const summer = ["06", "09"].includes(day.slice(5, 7));
  const [h, m] = hhmm.split(":").map(Number);
  return new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), h! - (summer ? 2 : 1), m!)).toISOString().slice(0, 19);
};
const at = (day: string, hhmm: string) => ({ dateTime: `${utc(day, hhmm)}.0000000`, timeZone: "UTC" });
/** The first Tuesday of every third month from December 2025, twelve of them: the window's days. */
const DAYS = Array.from({ length: 12 }, (_, i) => {
  const first = new Date(Date.UTC(2025, 11 + 3 * i, 1));
  first.setUTCDate(1 + ((2 - first.getUTCDay() + 7) % 7));
  return first.toISOString().slice(0, 10);
});
/** What every record of the meeting carries: the organizer, the account among the invitees, no answer yet. */
const MEETING: Rec = {
  "@odata.type": "#microsoft.graph.event",
  iCalUId: `${SERIES}@quarter.example`,
  subject: "Leaders coffee",
  bodyPreview: "The quarter's coffee.",
  body: { contentType: "html", content: "<p>The quarter's coffee.</p>" },
  originalStartTimeZone: "Europe/Zurich",
  originalEndTimeZone: "Europe/Zurich",
  isAllDay: false,
  isCancelled: false,
  isOrganizer: false,
  showAs: "tentative",
  responseStatus: { response: "notResponded", time: "0001-01-01T00:00:00Z" },
  organizer: { emailAddress: { name: "Nora Keller", address: "nora@quarter.example" } },
  attendees: [
    { type: "required", status: { response: "accepted", time: "2025-11-20T10:00:00Z" }, emailAddress: { name: "Ivo Frei", address: "ivo@quarter.example" } },
    { type: "required", status: { response: "none", time: "0001-01-01T00:00:00Z" }, emailAddress: { name: "Mila Brunner", address: SELF } },
  ],
  lastModifiedDateTime: "2025-11-20T10:00:00Z",
};
/** The series' own record at a version, its days from `from` to `to` in Zurich. */
const seriesAt = (version: string, from: string, to: string): Rec => ({
  ...MEETING, id: SERIES, type: "seriesMaster", "@odata.etag": `W/"${version}"`, changeKey: version,
  start: at("2025-12-02", from), end: at("2025-12-02", to),
  recurrence: {
    pattern: { type: "relativeMonthly", interval: 3, month: 0, dayOfMonth: 0, daysOfWeek: ["tuesday"], firstDayOfWeek: "sunday", index: "first" },
    range: { type: "noEnd", startDate: "2025-12-02", endDate: "0001-01-01", recurrenceTimeZone: "Europe/Zurich", numberOfOccurrences: 0 },
  },
});
/** One day of the series as the view shows it, unchanged, from `from` to `to`; originally at `first`. */
const dayOf = (day: string, version: string, from: string, to: string, first = from): Rec => ({
  ...MEETING, id: `${SERIES}.${day}`, type: "occurrence", seriesMasterId: SERIES, "@odata.etag": `W/"${version}"`, changeKey: version,
  originalStart: `${utc(day, first)}Z`, start: at(day, from), end: at(day, to),
});

describe.skipIf(!AVAILABLE)("a meeting somebody else organizes, changed at Microsoft", () => {
  let w: World;
  beforeAll(async () => {
    w = await openWorld();
  }, 120_000);
  afterAll(async () => {
    await w?.close();
  });

  /**
   * A connection whose Graph is served from `graph.series` (the series' own record, or none) and
   * `graph.view` (the window read whole); a reading from a token is served `graph.delta`, one
   * page each.
   */
  async function served(series: Rec, days: Rec[]) {
    const state: { series: Rec | null; view: Rec[]; delta: Rec[][] } = { series, view: days, delta: [] };
    let round = 0;
    const json = (url: string, status: number, body: unknown) => ({
      arrived: true as const, status, header: () => null, body: new TextEncoder().encode(JSON.stringify(body)), location: null, url, hops: 0,
    });
    const pageOf = (url: string, value: Rec[], next: string | null) =>
      json(url, 200, { value, ...(next === null ? { "@odata.deltaLink": `${CALENDAR}/calendarView/delta?$deltatoken=r${++round}` } : { "@odata.nextLink": next }) });
    const trade = tokenEndpoint(async () => ({ status: 200, body: { access_token: ["short", "ms", "fixture"].join("-"), expires_in: 3600 } }));
    const http: HttpPort = {
      async request(url, req) {
        if (new URL(url).hostname === "login.microsoftonline.com") return trade.request(url, req);
        if (url === `${GRAPH}/me/calendars`) {
          return json(url, 200, { value: [{ id: "cal-studio", name: "Calendar", canEdit: true, isDefaultCalendar: true, owner: { name: "Mila Brunner", address: SELF } }] });
        }
        if (url === `${CALENDAR}/events/${SERIES}`) {
          return state.series === null ? json(url, 404, { error: { code: "ErrorItemNotFound", message: "The specified object was not found in the store." } }) : json(url, 200, state.series);
        }
        if (url.startsWith(`${CALENDAR}/calendarView/delta?startDateTime=`)) return pageOf(url, state.view, null);
        const page = /\$(?:deltatoken|skiptoken)=(?:r\d+|p(\d+))$/.exec(url);
        if (page !== null) {
          const at = page[1] === undefined ? 0 : Number(page[1]);
          const value = state.delta[at];
          if (value === undefined) throw new Error(`no page ${at} for ${url}`);
          return pageOf(url, value, at + 1 < state.delta.length ? `${CALENDAR}/calendarView/delta?$skiptoken=p${at + 1}` : null);
        }
        throw new Error(`the test serves nothing at ${url}`);
      },
    };
    const now = Date.UTC(2026, 10, 20, 12);
    const reader = makeMicrosoftReader({ http, clock: { now: () => now }, zones: intlZones(), graphBase: GRAPH });
    const t = await seedConnection(w, { provider: "microsoft", credential: { kind: "oauth", provider: "microsoft", refreshToken: new Secret(["lasting", "ms", "fixture"].join("-")) } });
    const deps = depsFor(w, providersOf({ microsoft: { reader, http } }), {
      clock: { now: () => now },
      oauth: { google: null, microsoft: async () => ({ clientId: "calendar-test-client", clientSecret: ["ms", "fixture"].join("-"), defaultTenant: "common", kind: "confidential" }) },
    });
    const turn = async () => {
      await w.db.update(calCalendars).set({ nextPollAt: null }).where(eq(calCalendars.accountId, t.accountId));
      await w.db.update(calConnections).set({ nextPollAt: null }).where(eq(calConnections.accountId, t.accountId));
      expect(await calendarSyncPass(deps, t.due, never)).toMatchObject({ kind: "synced", calendars: 1 });
    };
    /** The series' stored rows: which day each replaces (`""` for the series), where it starts, and the days the series leaves out. */
    const rows = async () => (await w.db.select().from(calEvents).where(and(eq(calEvents.accountId, t.accountId))))
      .filter((r) => r.uid === series.iCalUId)
      .map((r) => ({ replaces: r.recurrenceId, start: r.startLocal, excluded: ((r.excludedDates ?? []) as { value: string }[]).map((d) => d.value) }))
      .sort((a, b) => a.replaces.localeCompare(b.replaces));
    const token = async () => (await w.db.select({ syncToken: calCalendars.syncToken }).from(calCalendars).where(eq(calCalendars.accountId, t.accountId)))[0]?.syncToken ?? null;
    await turn();
    expect(await rows()).toEqual([{ replaces: "", start: "20251202T093000", excluded: [] }]);
    expect(await token()).not.toBeNull();
    return { state, turn, rows, token };
  }

  /** The series' own record as Microsoft hands it on: its change removed, as Graph lists a changed event outside the view. */
  const removed = (id: string): Rec => ({ "@odata.type": "#microsoft.graph.event", id, "@removed": { reason: "deleted" } });
  /** 1 December 2026 09:30 in Zurich, the day the organizer changes, as the stored key of that day. */
  const FIRST_OF_DECEMBER = String(Date.UTC(2026, 11, 1, 8, 30));

  const before = () => ({ series: seriesAt("v1", "09:30", "10:00"), days: DAYS.map((d) => dayOf(d, "v1", "09:30", "10:00")) });

  it("one day moved by the organizer: the day shows at its new time, never at its old one, whichever page names the series as removed", async () => {
    const was = before();
    const t = await served(was.series, was.days);
    // Exchange keeps a changed day on its series' record: the series changes with it.
    const moved: Rec = { ...dayOf("2026-12-01", "v2", "09:30", "10:00"), type: "exception", start: at("2026-12-03", "10:00"), end: at("2026-12-03", "10:30") };
    t.state.series = seriesAt("v2", "09:30", "10:00");
    t.state.view = was.days.map((d) => (d.id === moved.id ? moved : d));
    // The moved day, then the series as removed, then a day of the series again, each on a page of its own.
    t.state.delta = [[moved], [removed(SERIES)], [dayOf("2027-03-02", "v2", "09:30", "10:00")]];
    await t.turn();
    const shown = [
      { replaces: "", start: "20251202T093000", excluded: [] },
      { replaces: FIRST_OF_DECEMBER, start: "20261203T100000", excluded: [] },
    ];
    expect(await t.rows()).toEqual(shown);
    // The series stays and the window is read whole once more, which finds the same.
    expect(await t.token()).toBeNull();
    await t.turn();
    expect(await t.rows()).toEqual(shown);
    expect(await t.token()).not.toBeNull();
  }, 60_000);

  it("the whole series moved by the organizer: the series shows at its new time after the reading that names it as removed", async () => {
    const was = before();
    const t = await served(was.series, was.days);
    t.state.series = seriesAt("v2", "14:00", "14:30");
    t.state.view = DAYS.map((d) => dayOf(d, "v2", "14:00", "14:30"));
    // Every day of the window at its new time, then the series as removed.
    t.state.delta = [t.state.view, [removed(SERIES)]];
    await t.turn();
    expect(await t.rows()).toEqual([{ replaces: "", start: "20251202T140000", excluded: [] }]);
    await t.turn();
    expect(await t.rows()).toEqual([{ replaces: "", start: "20251202T140000", excluded: [] }]);
  }, 60_000);

  it("one day cancelled by the organizer: the series stays, and the day leaves it", async () => {
    const was = before();
    const t = await served(was.series, was.days);
    t.state.series = seriesAt("v2", "09:30", "10:00");
    t.state.view = was.days.filter((d) => d.id !== `${SERIES}.2026-12-01`);
    // The cancelled day and the changed series, both as removed.
    t.state.delta = [[removed(`${SERIES}.2026-12-01`)], [removed(SERIES)]];
    await t.turn();
    // The series keeps its other days while the window is read whole again.
    expect(await t.rows()).toEqual([{ replaces: "", start: "20251202T093000", excluded: [] }]);
    expect(await t.token()).toBeNull();
    await t.turn();
    expect(await t.rows()).toEqual([{ replaces: "", start: "20251202T093000", excluded: ["20261201T093000"] }]);
  }, 60_000);

  it("a series the organizer deleted goes, with the days it changed", async () => {
    const was = before();
    const t = await served(was.series, was.days);
    t.state.series = null;
    t.state.view = [];
    t.state.delta = [was.days.map((d) => removed(String(d.id))), [removed(SERIES)]];
    await t.turn();
    expect(await t.rows()).toEqual([]);
  }, 60_000);
});
