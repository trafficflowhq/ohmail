/**
 * Microsoft's reading against the bench's double of Graph, started in this process on a port of its
 * own. The reader is made as a composing program makes it: the real request port over the address
 * gate, the double's address as the Graph base, the own-network policy. Nothing leaves the machine.
 *
 * The expected values are written from the double's seed (`support/ms-seed.json`): nine stored
 * events; in `cal-studio` between 16 November and 1 January eleven days, five of them single events,
 * five unchanged evenings of "Wheel class" (weekly on Tuesday 18:00 Europe/Zurich, six times from 17
 * November) and its third evening, moved to Wednesday 2 December 19:00.
 *
 * Microsoft has no test account yet: this proves the adapter against Microsoft's pages as the double
 * reads them, and nothing about a real mailbox.
 */
import {
  expandSeries,
  instant,
  intlZones,
  parseRRule,
  plainDate,
  recurrenceKeyOf,
  recurrenceKeyString,
  seriesOf,
  wall,
  zoned,
  type EventTime,
} from "@ohmail/cal-core";
import type { HostResolver } from "@trafficflow/core/net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { recordOf } from "../src/microsoft/convert.js";
import {
  makeReader,
  microsoftHosts,
  MS_GRAPH_BASE,
  MS_GRAPH_CALENDAR_SCOPE,
  provider,
} from "../src/microsoft/index.js";
import type { CalendarReader, ChangeItem, ChangePage, ChangeToken, Connection } from "../src/port.js";
import { fixedHostRequest, hopOf, type HttpPort } from "../src/request/index.js";
import { Secret } from "./support/calendar-test-accounts.ts";
import { MsDoubleClient } from "./support/ms-double-client.ts";
// @ts-expect-error a plain module
import { startMsDouble } from "./support/ms-double.mjs";

const ZURICH = "Europe/Zurich";
const NOW = Date.UTC(2026, 10, 14, 12, 0, 0);
const WINDOW = { start: instant(Date.UTC(2026, 10, 16)), end: instant(Date.UTC(2027, 0, 1)) };
const UID = "evt-wheel-class@ms-double.example";
const zones = intlZones();
const never = new AbortController().signal;
/** No name is looked up: the double is reached by its number. */
const NOBODY: HostResolver = { resolve: async () => [] };

let double: { base: string; origin: string; token: string; close: () => Promise<void> };
let ms: MsDoubleClient;
let reader: CalendarReader;
/** Every request the reader made, as method and path, and where its sign-in was allowed to travel. */
const sent: { method: string; path: string; tokenGoesTo: Record<string, boolean> }[] = [];

beforeAll(async () => {
  double = await startMsDouble({ port: 0 });
  ms = new MsDoubleClient({ base: double.base, token: new Secret(double.token) });
  const real = fixedHostRequest(microsoftHosts(double.base), {
    writes: false,
    resolver: NOBODY,
    policy: { kind: "own-network" },
  });
  const seeing: HttpPort = {
    request(url, o) {
      const { pathname, search } = new URL(url);
      sent.push({
        method: o.method,
        path: pathname + search,
        tokenGoesTo: Object.fromEntries(
          ["127.0.0.1", "graph.microsoft.com", "login.microsoftonline.com"].map((h) => [
            h,
            o.auth?.admits(hopOf(new URL(`https://${h}/`), null)) ?? false,
          ]),
        ),
      });
      return real.request(url, o);
    },
  };
  reader = makeReader({ http: seeing, clock: { now: () => NOW }, zones, graphBase: double.base });
});
afterAll(() => double.close());
beforeEach(async () => {
  await ms.reset();
  sent.length = 0;
});

const signedIn = (token = double.token): Connection => ({
  provider: "microsoft",
  credential: { kind: "bearer", accessToken: async () => ({ ok: true, token }) },
  start: null,
});
const studio = { id: "cal-studio" };
const page = (limit: number, cursor: string | null = null) => ({ limit, cursor, window: WINDOW });
const upserts = (items: readonly ChangeItem[]) =>
  items.filter((i): i is Extract<ChangeItem, { kind: "upsert" }> => i.kind === "upsert");
const keyOf = (t: EventTime): string => recurrenceKeyString(recurrenceKeyOf(t, zones));
const evening = (month: number, day: number): EventTime => zoned(wall(2026, month, day, 18), ZURICH);

/** One whole reading: every page to the end. */
async function round(
  since: ChangeToken | null,
  limit = 250,
): Promise<{ pages: ChangePage[]; token: ChangeToken }> {
  const pages: ChangePage[] = [];
  let cursor: string | null = null;
  for (;;) {
    const answer = await reader.readChanges(signedIn(), studio, since, page(limit, cursor), never);
    if (!answer.ok) throw new Error(`refused: ${answer.reason}`);
    pages.push(answer.value);
    const at = answer.value.cursor;
    if (at.kind === "end") {
      if (at.token === null) throw new Error("the reading ended with no token");
      return { pages, token: at.token };
    }
    cursor = at.value;
  }
}

describe("Microsoft: where it is reached, and that it is off unless named", () => {
  it("is the reader of the word microsoft, and Graph's base is Microsoft's own address unless the composing program names another", () => {
    expect(provider).toBe("microsoft");
    expect(reader.provider).toBe("microsoft");
    expect(MS_GRAPH_BASE).toBe("https://graph.microsoft.com/v1.0");
    expect([...microsoftHosts(MS_GRAPH_BASE)].sort()).toEqual([
      "graph.microsoft.com",
      "login.microsoftonline.com",
    ]);
    expect([...microsoftHosts(double.base)].sort()).toEqual(["127.0.0.1", "login.microsoftonline.com"]);
    // The calendar's permission and the one that keeps a sign-in; mail's are another registration's.
    expect(MS_GRAPH_CALENDAR_SCOPE).toBe("Calendars.ReadWrite offline_access");
  });

  it("is not made without a base, or with one that is no address of a service", () => {
    const deps = {
      http: { request: async () => ({ arrived: false as const, reason: "unknown" as const }) },
      clock: { now: () => NOW },
      zones,
    };
    // The one with a user and a password in it is put together here, so that no line of this file is shaped like one.
    const withSignIn = ["https://", "user", ":", "pw", "@", "graph.microsoft.com/v1.0"].join("");
    for (const base of [
      "",
      "graph.microsoft.com/v1.0",
      "ftp://graph.microsoft.com/v1.0",
      withSignIn,
      "https://graph.microsoft.com/v1.0?x=1",
      "https://graph.microsoft.com/v1.0#x",
    ]) {
      expect(() => makeReader({ ...deps, graphBase: base }), base).toThrow();
    }
  });
});

describe("Microsoft against the double: the calendars and the sign-in", () => {
  it("lists the three calendars, one of them not writable, none with a colour of its own", async () => {
    const answer = await reader.listCalendars(signedIn(), never);
    expect(answer).toEqual({
      ok: true,
      principal: ["mila", "lichtgrat.example"].join("@"),
      value: [
        {
          id: "cal-studio",
          name: "Calendar",
          color: null,
          writable: true,
          owned: true,
          byToken: true,
          zone: null,
        },
        {
          id: "cal-market",
          name: "Market",
          color: null,
          writable: true,
          owned: true,
          byToken: true,
          zone: null,
        },
        {
          id: "cal-closing-days",
          name: "Studio closing days",
          color: null,
          writable: false,
          owned: true,
          byToken: true,
          zone: null,
        },
      ],
    });
    expect(sent).toEqual([
      {
        method: "GET",
        path: "/v1.0/me/calendars",
        tokenGoesTo: { "127.0.0.1": true, "graph.microsoft.com": false, "login.microsoftonline.com": false },
      },
    ]);
  });

  it("uses canEdit on shared calendars independently of ownership", async () => {
    const mine = ["primary", "example.test"].join("@");
    const other = ["other", "example.test"].join("@");
    const http: HttpPort = {
      async request(url) {
        const body = new TextEncoder().encode(
          JSON.stringify({
            value: [
              { id: "primary", isDefaultCalendar: true, owner: { address: mine }, canEdit: true },
              { id: "shared", owner: { address: other }, canEdit: true },
              { id: "reader", owner: { address: other }, canEdit: false },
            ],
          }),
        );
        return { arrived: true, status: 200, body, header: () => null, location: null, url, hops: 0 };
      },
    };
    const shared = makeReader({ http, clock: { now: () => NOW }, zones, graphBase: double.base });
    const answer = await shared.listCalendars(signedIn(), never);
    expect(answer.ok && answer.value.map((cal) => [cal.id, cal.writable, cal.owned])).toEqual([
      ["primary", true, true],
      ["shared", true, undefined],
      ["reader", false, undefined],
    ]);
  });

  it("checks a sign-in on the calendars and names the account by who owns its default calendar", async () => {
    expect(await reader.checkSignIn(signedIn(), never)).toEqual({
      ok: true,
      value: { principal: "mila@lichtgrat.example", addresses: ["mila@lichtgrat.example"] },
    });
    expect(await reader.checkSignIn(signedIn("not-the-double-s-own"), never)).toEqual({
      ok: false,
      reason: "sign_in_refused",
      retryAfterMs: null,
    });
  });
});

describe("Microsoft against the double: a window read whole", () => {
  it("hands the five single events, the series as its rule and its changed evening; an expanded day is an identity and never an item", async () => {
    const { pages, token } = await round(null);
    expect(pages.length).toBe(1);
    const [only] = pages as [ChangePage];
    expect(
      only.items.map((i) => [i.kind, i.kind === "upsert" ? i.id : null, i.kind === "upsert" ? i.text : null]),
    ).toEqual([
      ["upsert", "evt-wheel-class", null],
      ["upsert", "evt-glaze-firing", null],
      ["upsert", "evt-catalogue-proofs", null],
      ["upsert", "evt-kiln-handover", null],
      ["upsert", "evt-catalogue-shoot", null],
      ["upsert", "evt-kiln-service", null],
      ["upsert", "evt-wheel-class.2026-12-01", null],
    ]);
    expect({
      mode: only.mode,
      unchanged: only.unchanged,
      left: only.left,
      refreshMs: only.refreshMs,
    }).toEqual({ mode: "whole", unchanged: false, left: [], refreshMs: null });
    expect(only.expanded).toEqual({
      window: WINDOW,
      seen: [
        ["2026-11-17", evening(11, 17)],
        ["2026-11-24", evening(11, 24)],
        ["2026-12-01", evening(12, 1)],
        ["2026-12-08", evening(12, 8)],
        ["2026-12-15", evening(12, 15)],
        ["2026-12-22", evening(12, 22)],
      ].map(([date, originalStart]) => ({ providerId: `evt-wheel-class.${date}`, uid: UID, originalStart })),
    });
    expect(token.provider).toBe("microsoft");
    expect(token.value.length).toBeLessThanOrEqual(4096);

    const [series, glaze, , handover, shoot, , moved] = upserts(only.items).map((i) => i.event);
    expect({
      uid: series!.uid,
      was: series!.recurrenceId,
      start: series!.start,
      end: series!.end,
      rules: series!.rules.map((r) => r.rule),
      summary: series!.summary,
    }).toEqual({
      uid: UID,
      was: null,
      start: evening(11, 17),
      end: zoned(wall(2026, 11, 17, 19, 30), ZURICH),
      // ms-seed.json: weekly, every 1, on Tuesday, weeks beginning on Monday, numbered 6.
      rules: [parseRRule("FREQ=WEEKLY;COUNT=6;BYDAY=TU;WKST=MO")],
      summary: "Wheel class",
    });
    expect({
      uid: moved!.uid,
      was: moved!.recurrenceId,
      start: moved!.start,
      end: moved!.end,
      rules: moved!.rules,
    }).toEqual({
      uid: UID,
      was: evening(12, 1),
      start: zoned(wall(2026, 12, 2, 19), ZURICH),
      end: zoned(wall(2026, 12, 2, 20, 30), ZURICH),
      rules: [],
    });
    expect({
      uid: glaze!.uid,
      summary: glaze!.summary,
      description: glaze!.description,
      start: glaze!.start,
      end: glaze!.end,
      organizer: [glaze!.organizer?.name, glaze!.organizer?.email],
      created: glaze!.created,
    }).toEqual({
      uid: "evt-glaze-firing@ms-double.example",
      summary: "Glaze firing",
      description: "Cone 6. The blue set for the catalogue goes in first.",
      start: zoned(wall(2026, 11, 19, 9), ZURICH),
      end: zoned(wall(2026, 11, 19, 11), ZURICH),
      organizer: ["Mila Brunner", "mila@lichtgrat.example"],
      created: instant(Date.UTC(2026, 10, 13, 12)),
    });
    expect(handover!.attendees.map((a) => [a.email, a.name, a.partstat, a.role])).toEqual([
      ["petra@makersfest.example", "Petra Wyss", "NEEDS-ACTION", "REQ-PARTICIPANT"],
    ]);
    expect([shoot!.organizer?.name, shoot!.organizer?.email]).toEqual([
      "Giulia Ferrari",
      "giulia@terracotta-milano.example",
    ]);
  });

  it("asks for the window once and for the series once, each under the Graph base, with the sign-in for that host alone", async () => {
    await round(null);
    expect(sent.map((s) => [s.method, s.path])).toEqual([
      [
        "GET",
        "/v1.0/me/calendars/cal-studio/calendarView/delta?startDateTime=2026-11-16T00:00:00Z&endDateTime=2027-01-01T00:00:00Z",
      ],
      ["GET", "/v1.0/me/calendars/cal-studio/events/evt-wheel-class"],
    ]);
    expect(
      sent.every(
        (s) =>
          s.tokenGoesTo["127.0.0.1"] === true &&
          !s.tokenGoesTo["graph.microsoft.com"] &&
          !s.tokenGoesTo["login.microsoftonline.com"],
      ),
    ).toBe(true);
  });

  it("hands the series so that its own expansion gives the days Microsoft showed: six evenings, the third on Wednesday at seven", async () => {
    const { pages } = await round(null);
    const [wheel] = seriesOf(
      upserts(pages[0]!.items).map((i) => i.event),
      zones,
    ).filter((s) => s.uid === UID);
    const evenings = expandSeries(
      wheel!,
      { startMs: WINDOW.start.epochMs, endMs: WINDOW.end.epochMs, viewerZone: ZURICH },
      zones,
    );
    // Zurich is an hour east of UTC from the last Sunday of October: 18:00 there is 17:00 UTC.
    expect(
      evenings.occurrences.map((o) =>
        o.start.kind === "zoned" ? [o.start.wall.month, o.start.wall.day, o.start.wall.hour] : null,
      ),
    ).toEqual([
      [11, 17, 18],
      [11, 24, 18],
      [12, 2, 19],
      [12, 8, 18],
      [12, 15, 18],
      [12, 22, 18],
    ]);
    // The comparison a sync makes: every day the rule gives is among the days seen, by the one key both have.
    expect(evenings.occurrences.map((o) => recurrenceKeyString(o.key)).sort()).toEqual(
      pages[0]!.expanded!.seen.map((s) => keyOf(s.originalStart)).sort(),
    );
  });

  it("reads the same window in pages of four: every page names its days, the series comes with each page that shows one", async () => {
    const { pages } = await round(null, 4);
    // By start: an evening, two single events, an evening | three single events, the moved evening | three evenings.
    expect(pages.map((p) => [p.items.length, p.expanded!.seen.length, p.mode])).toEqual([
      [3, 2, "whole"],
      [5, 1, "whole"],
      [1, 3, "whole"],
    ]);
    expect([...new Set(pages.flatMap((p) => upserts(p.items).map((i) => i.id)))].sort()).toEqual([
      "evt-catalogue-proofs",
      "evt-catalogue-shoot",
      "evt-glaze-firing",
      "evt-kiln-handover",
      "evt-kiln-service",
      "evt-wheel-class",
      "evt-wheel-class.2026-12-01",
    ]);
    expect(pages.flatMap((p) => p.expanded!.seen.map((s) => keyOf(s.originalStart)))).toEqual(
      [
        evening(11, 17),
        evening(11, 24),
        evening(12, 1),
        evening(12, 8),
        evening(12, 15),
        evening(12, 22),
      ].map(keyOf),
    );
    // Three pages of the window, and the series asked for once a page: nothing is kept between two calls.
    expect([
      sent.length,
      sent.filter((s) => s.path === "/v1.0/me/calendars/cal-studio/events/evt-wheel-class").length,
    ]).toEqual([6, 3]);
    expect((await ms.state()).requests).toBe(6);
  });

  it("reads an all-day event as its days and a call's link as the event's address", async () => {
    const answer = await reader.readChanges(signedIn(), { id: "cal-market" }, null, page(250), never);
    if (!answer.ok) throw new Error(`refused: ${answer.reason}`);
    const [market, call] = upserts(answer.value.items).map((i) => i.event);
    expect({
      start: market!.start,
      end: market!.end,
      shown: market!.transparency,
      summary: market!.summary,
    }).toEqual({
      start: plainDate(2026, 11, 21),
      end: plainDate(2026, 11, 22),
      shown: "TRANSPARENT",
      summary: "Market day",
    });
    expect({ url: call!.url, shown: call!.transparency, start: call!.start }).toEqual({
      url: "https://teams.ms-double.example/l/meetup-join/evt-stall-planning-call",
      shown: "OPAQUE",
      start: zoned(wall(2026, 11, 23, 10), ZURICH),
    });
    expect(answer.value.expanded).toEqual({ window: WINDOW, seen: [] });
  });

  it("hands a version that is the precondition Microsoft takes for a change", async () => {
    const { pages } = await round(null);
    const glaze = upserts(pages[0]!.items).find((i) => i.id === "evt-glaze-firing")!;
    const stale = await ms.graph("PATCH", "/me/events/evt-glaze-firing", {
      body: { subject: "lost" },
      headers: { "If-Match": 'W/"another"' },
    });
    const current = await ms.graph("PATCH", "/me/events/evt-glaze-firing", {
      body: { subject: "Glaze firing, second load" },
      headers: { "If-Match": glaze.version },
    });
    expect([stale.status, current.status]).toEqual([412, 200]);
  });
});

describe("Microsoft against the double: reminders, events of several days, and clocks Graph names no zone for", () => {
  const minutes = (e: { alarms: readonly { action: string | null; trigger: unknown }[] }) =>
    e.alarms.map((a) => [
      a.action,
      (a.trigger as { duration?: { minutes: number } } | null)?.duration?.minutes ?? null,
    ]);

  it("reads Outlook's reminder as the event's reminder, and none where it is off", async () => {
    const wall = (day: number, hour: number) => `2026-11-${day}T${String(hour).padStart(2, "0")}:00:00`;
    const at = (day: number) => ({
      start: { dateTime: wall(day, 8), timeZone: ZURICH },
      end: { dateTime: wall(day, 9), timeZone: ZURICH },
    });
    await ms.graph("POST", "/me/calendars/cal-market/events", {
      body: { subject: "Reminded", ...at(26), isReminderOn: true, reminderMinutesBeforeStart: 45 },
    });
    await ms.graph("POST", "/me/calendars/cal-market/events", {
      body: { subject: "Unreminded", ...at(27), isReminderOn: false, reminderMinutesBeforeStart: 15 },
    });
    const answer = await reader.readChanges(signedIn(), { id: "cal-market" }, null, page(250), never);
    if (!answer.ok) throw new Error(`refused: ${answer.reason}`);
    const by = new Map(upserts(answer.value.items).map((i) => [i.event.summary, i.event]));
    expect(minutes(by.get("Reminded")!)).toEqual([["DISPLAY", 45]]);
    expect(minutes(by.get("Unreminded")!)).toEqual([]);
    // The seed's events carry Graph's own default: on, a quarter of an hour ahead.
    expect(minutes(by.get("Market day")!)).toEqual([["DISPLAY", 15]]);
  });

  it("reads an all-day event of three days as its three days, and a timed one across midnight as its two moments", async () => {
    await ms.graph("POST", "/me/calendars/cal-market/events", {
      body: {
        subject: "Craft fair",
        isAllDay: true,
        start: { dateTime: "2026-11-27T00:00:00", timeZone: "UTC" },
        end: { dateTime: "2026-11-30T00:00:00", timeZone: "UTC" },
      },
    });
    await ms.graph("POST", "/me/calendars/cal-market/events", {
      body: {
        subject: "Night firing",
        start: { dateTime: "2026-11-28T22:00:00", timeZone: ZURICH },
        end: { dateTime: "2026-11-29T06:00:00", timeZone: ZURICH },
      },
    });
    const answer = await reader.readChanges(signedIn(), { id: "cal-market" }, null, page(250), never);
    if (!answer.ok) throw new Error(`refused: ${answer.reason}`);
    const by = new Map(upserts(answer.value.items).map((i) => [i.event.summary, i.event]));
    const fair = by.get("Craft fair")!;
    const night = by.get("Night firing")!;
    // A whole day ends at the next day's start: the fair's last day is the 29th.
    expect([fair.start, fair.end]).toEqual([plainDate(2026, 11, 27), plainDate(2026, 11, 30)]);
    expect([night.start, night.end]).toEqual([
      zoned(wall(2026, 11, 28, 22), ZURICH),
      zoned(wall(2026, 11, 29, 6), ZURICH),
    ]);
  });

  it("says of a record it leaves out whether it could hide a day of a series", () => {
    const at = {
      start: { dateTime: "2026-11-19T08:00:00", timeZone: "UTC" },
      end: { dateTime: "2026-11-19T07:00:00", timeZone: "Mars/Olympus_Mons" },
    };
    const single = recordOf(
      {
        id: "single-1",
        type: "singleInstance",
        changeKey: "k",
        ...at,
        originalStartTimeZone: "x".repeat(300),
      },
      zones,
      NOW,
    );
    const master = recordOf(
      {
        id: "master-1",
        type: "seriesMaster",
        changeKey: "k",
        ...at,
        recurrence: { pattern: { type: "hourly" }, range: { type: "noEnd" } },
      },
      zones,
      NOW,
    );
    const orphan = recordOf(
      { id: "day-1", type: "occurrence", originalStart: "2026-11-19T08:00:00Z" },
      zones,
      NOW,
    );
    expect([single, master, orphan].map((one) => (one.kind === "left" ? one.left : one.kind))).toEqual([
      { id: "single-1", reason: "zone_name_too_long", series: null },
      { id: "master-1", reason: "unreadable", series: null },
      // A day that names no series could be a day of any: the reader cannot say.
      { id: "day-1", reason: "unreadable" },
    ]);
  });

  it("keeps the moment of a time whose zone Outlook names in no way a clock can be read by, or not at all", () => {
    const base = {
      type: "singleInstance",
      subject: "Custom clock",
      changeKey: "k",
      start: { dateTime: "2026-11-19T08:00:00.0000000", timeZone: "UTC" },
      end: { dateTime: "2026-11-19T09:00:00.0000000", timeZone: "UTC" },
    };
    const custom = recordOf(
      {
        ...base,
        id: "custom-1",
        originalStartTimeZone: "tzone://Microsoft/Custom",
        originalEndTimeZone: "tzone://Microsoft/Custom",
      },
      zones,
      NOW,
    );
    const unnamed = recordOf({ ...base, id: "unnamed-1" }, zones, NOW);
    for (const one of [custom, unnamed]) {
      if (one.kind !== "item" || one.item.kind !== "upsert") throw new Error("not read");
      // Graph keeps no clock time without a zone: the moment it wrote in UTC is what the event is, in every viewer's zone.
      expect([one.item.event.start, one.item.event.end]).toEqual([
        instant(Date.UTC(2026, 10, 19, 8)),
        instant(Date.UTC(2026, 10, 19, 9)),
      ]);
    }
  });
});

describe("Microsoft against the double: what changed since", () => {
  it.each(["live", "restarted"] as const)(
    "yields an oversized %s provider page and resumes at the remaining series",
    async (mode) => {
      let now = NOW;
      let lists = 0;
      let pageSize: string | undefined;
      const requested: string[] = [];
      const start = { dateTime: "2026-11-20T10:00:00", timeZone: "UTC" };
      const end = { dateTime: "2026-11-20T11:00:00", timeZone: "UTC" };
      const records = Array.from({ length: 250 }, (_, i) => ({
        id: `day-${i}`,
        type: "occurrence",
        seriesMasterId: `master-${i}`,
        originalStart: "2026-11-20T10:00:00Z",
      }));
      const http: HttpPort = {
        async request(url, req) {
          now += 400;
          const id = new URL(url).pathname.split("/").at(-1)!;
          const body =
            id === "delta"
              ? {
                  value:
                    ++lists % 2 === 0 ? records.map(({ id, ...record }) => ({ ...record, id })) : records,
                  "@odata.deltaLink": `${MS_GRAPH_BASE}/me/calendars/cal-studio/calendarView/delta?complete=${lists}`,
                }
              : {
                  id,
                  type: "seriesMaster",
                  changeKey: "current",
                  start,
                  end,
                  originalStartTimeZone: "UTC",
                  recurrence: {
                    pattern: { type: "daily", interval: 1 },
                    range: { type: "noEnd", startDate: "2026-11-20" },
                  },
                };
          if (id === "delta") pageSize = req.headers.prefer;
          else requested.push(id);
          return {
            arrived: true,
            status: 200,
            header: () => null,
            body: new TextEncoder().encode(JSON.stringify(body)),
            location: null,
            url,
            hops: 0,
          };
        },
      };
      let cursor: string | null = null;
      const masters: string[] = [];
      const composition = { http, clock: { now: () => now }, zones, graphBase: MS_GRAPH_BASE };
      const active = makeReader(composition);
      const scope = {};
      for (let turn = 0; turn < 30; turn++) {
        // A new adapter has no process memory of the prior calls.
        const worker = mode === "live" ? active : makeReader(composition);
        const before = now;
        const result: Awaited<ReturnType<CalendarReader["readChanges"]>> = await worker.readChanges(
          signedIn("fixture"),
          studio,
          null,
          { ...page(250, cursor), scope },
          never,
        );
        if (!result.ok) throw new Error(result.reason);
        expect(now - before).toBeLessThan(10_000);
        expect(Number(pageSize?.split("=")[1])).toBeLessThanOrEqual(12);
        masters.push(...upserts(result.value.items).map((item) => item.id));
        cursor = result.value.cursor.kind === "more" ? result.value.cursor.value : null;
        if (cursor === null) {
          expect(result.value.cursor).toMatchObject({ kind: "end", token: { provider: "microsoft" } });
          break;
        }
      }
      expect(cursor).toBeNull();
      if (mode === "live") expect(lists).toBe(1);
      expect(requested).toEqual(records.map((record) => record.seriesMasterId));
      expect(masters).toEqual(requested);
    },
  );

  it("hands nothing when nothing changed, then what was made, changed and removed", async () => {
    const whole = await round(null);
    const quiet = await round(whole.token);
    expect(quiet.pages.map((p) => [p.mode, p.items, p.expanded])).toEqual([
      ["delta", [], { window: WINDOW, seen: [] }],
    ]);

    await ms.graph("POST", "/me/calendars/cal-studio/events", {
      body: {
        subject: "Kiln cooling",
        start: { dateTime: "2026-11-30T08:00:00", timeZone: ZURICH },
        end: { dateTime: "2026-11-30T09:00:00", timeZone: ZURICH },
      },
    });
    await ms.graph("PATCH", "/me/events/evt-glaze-firing", {
      body: { subject: "Glaze firing, second load" },
    });
    await ms.graph("DELETE", "/me/events/evt-catalogue-proofs");
    const next = await round(quiet.token);
    const items = next.pages.flatMap((p) => p.items);
    expect(items.filter((i) => i.kind === "gone")).toEqual([{ kind: "gone", id: "evt-catalogue-proofs" }]);
    expect(
      upserts(items)
        .map((i) => [i.event.summary, i.event.start])
        .sort(),
    ).toEqual([
      ["Glaze firing, second load", zoned(wall(2026, 11, 19, 9), ZURICH)],
      ["Kiln cooling", zoned(wall(2026, 11, 30, 8), ZURICH)],
    ]);
    expect((await round(next.token)).pages.flatMap((p) => p.items)).toEqual([]);
  });

  it("reports a removed evening of the series by Microsoft's id of it, and a whole reading then shows which evening is missing", async () => {
    const whole = await round(null);
    await ms.graph("DELETE", "/me/events/evt-wheel-class.2026-11-24");
    const next = await round(whole.token);
    expect(next.pages.flatMap((p) => p.items)).toEqual([{ kind: "gone", id: "evt-wheel-class.2026-11-24" }]);

    const again = await round(null);
    const [wheel] = seriesOf(
      upserts(again.pages[0]!.items).map((i) => i.event),
      zones,
    ).filter((s) => s.uid === UID);
    const seen = new Set(again.pages[0]!.expanded!.seen.map((s) => keyOf(s.originalStart)));
    const missing = expandSeries(
      wheel!,
      { startMs: WINDOW.start.epochMs, endMs: WINDOW.end.epochMs, viewerZone: ZURICH },
      zones,
    ).occurrences.filter((o) => !seen.has(recurrenceKeyString(o.key)));
    expect(missing.map((o) => recurrenceKeyString(o.key))).toEqual([keyOf(evening(11, 24))]);
  });

  it("answers a sync state Microsoft no longer keeps as a token that is gone, and does not go where the answer points", async () => {
    const whole = await round(null);
    await ms.expireSyncState();
    const before = (await ms.state()).requests!;
    sent.length = 0;
    expect(await reader.readChanges(signedIn(), studio, whole.token, page(250), never)).toEqual({
      ok: false,
      reason: "token_gone",
      retryAfterMs: null,
    });
    expect([sent.length, (await ms.state()).requests! - before]).toEqual([1, 1]);
  });

  it("answers a throttled request with the wait Microsoft named", async () => {
    await ms.throttleNext(2, 7);
    expect(await reader.listCalendars(signedIn(), never)).toEqual({
      ok: false,
      reason: "throttled",
      retryAfterMs: 7000,
    });
    expect(await reader.readChanges(signedIn(), studio, null, page(250), never)).toEqual({
      ok: false,
      reason: "throttled",
      retryAfterMs: 7000,
    });
    expect((await reader.listCalendars(signedIn(), never)).ok).toBe(true);
  });

  it("answers a calendar that is not there, and a token of another calendar or another window, without reading anything into the wrong place", async () => {
    expect(await reader.readChanges(signedIn(), { id: "cal-nothing" }, null, page(250), never)).toEqual({
      ok: false,
      reason: "not_found",
      retryAfterMs: null,
    });
    const whole = await round(null);
    sent.length = 0;
    const gone = { ok: false, reason: "token_gone", retryAfterMs: null };
    expect(await reader.readChanges(signedIn(), { id: "cal-market" }, whole.token, page(250), never)).toEqual(
      gone,
    );
    const wider = {
      limit: 250,
      cursor: null,
      window: { start: WINDOW.start, end: instant(Date.UTC(2027, 1, 1)) },
    };
    expect(await reader.readChanges(signedIn(), studio, whole.token, wider, never)).toEqual(gone);
    expect(
      await reader.readChanges(
        signedIn(),
        studio,
        { provider: "google", value: whole.token.value },
        page(250),
        never,
      ),
    ).toEqual(gone);
    expect(sent).toEqual([]);
    // The token itself still reads, with or without the window named again.
    expect(
      (
        await reader.readChanges(
          signedIn(),
          studio,
          whole.token,
          { limit: 250, cursor: null, window: null },
          never,
        )
      ).ok,
    ).toBe(true);
  });
});

describe("Microsoft: a day answered on its own in Outlook", () => {
  // An invitation repeating every eight weeks, the series answered "maybe". The day of 8 December was
  // then accepted on its own in Outlook, which makes it a changed day of the series; Graph's page of days
  // may write such a day without its original start, and the day read by its own address carries it.
  const master = {
    id: "series",
    type: "seriesMaster",
    changeKey: "series-2",
    "@odata.etag": 'W/"series-2"',
    iCalUId: "lunch",
    isOrganizer: false,
    organizer: { emailAddress: { address: "host@example.invalid" } },
    responseStatus: { response: "tentativelyAccepted" },
    subject: "Lunch",
    originalStartTimeZone: "Central Europe Standard Time",
    originalEndTimeZone: "Central Europe Standard Time",
    start: { dateTime: "2025-02-04T11:00:00.0000000", timeZone: "UTC" },
    end: { dateTime: "2025-02-04T12:30:00.0000000", timeZone: "UTC" },
    recurrence: {
      pattern: {
        type: "weekly",
        interval: 8,
        daysOfWeek: ["tuesday"],
        firstDayOfWeek: "sunday",
        index: "first",
      },
      range: { type: "noEnd", startDate: "2025-02-04", recurrenceTimeZone: "Central Europe Standard Time" },
    },
  };
  const graphTime = (date: string, hour: number, minute: number) =>
    `${date}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00.0000000`;
  const day = (id: string, date: string, type: string, response: string) => ({
    ...master,
    id,
    type,
    seriesMasterId: "series",
    recurrence: null,
    responseStatus: { response },
    start: { dateTime: graphTime(date, 11, 0), timeZone: "UTC" },
    end: { dateTime: graphTime(date, 12, 30), timeZone: "UTC" },
  });
  const plain = {
    ...day("day-feb", "2027-02-02", "occurrence", "tentativelyAccepted"),
    originalStart: "2027-02-02T11:00:00Z",
  };
  // The changed day as the page writes it: without its original start, and without whether the account organizes it.
  const { isOrganizer: _organizer, ...answered } = day("day-dec", "2026-12-08", "exception", "accepted");

  it.each(["both fields", "only the organizer flag"])(
    "shows the day's own answer while the series keeps its own when the page leaves out %s",
    async (missing) => {
      const asked: string[] = [];
      const http: HttpPort = {
        async request(url) {
          const { pathname, search } = new URL(url);
          const id = decodeURIComponent(pathname.split("/").at(-1)!);
          asked.push(`${id}${decodeURIComponent(search)}`);
          const body =
            id === "delta"
              ? {
                  value: [
                    plain,
                    missing === "both fields"
                      ? answered
                      : {
                          ...answered,
                          originalStart: new Date(Date.UTC(2026, 11, 8, 11)).toISOString(),
                        },
                  ],
                  "@odata.deltaLink": `${MS_GRAPH_BASE}/me/calendars/cal-studio/calendarView/delta?complete=1`,
                }
              : id === "series"
                ? master
                : id === "day-dec"
                  ? { id: "day-dec", originalStart: "2026-12-08T11:00:00Z", isOrganizer: false }
                  : null;
          return body === null
            ? {
                arrived: true,
                status: 404,
                header: () => null,
                body: new Uint8Array(),
                location: null,
                url,
                hops: 0,
              }
            : {
                arrived: true,
                status: 200,
                header: () => null,
                body: new TextEncoder().encode(JSON.stringify(body)),
                location: null,
                url,
                hops: 0,
              };
        },
      };
      const lunch = makeReader({
        http,
        clock: { now: () => Date.UTC(2026, 11, 7, 16) },
        zones,
        graphBase: MS_GRAPH_BASE,
      });
      const window = { start: instant(Date.UTC(2026, 10, 28)), end: instant(Date.UTC(2027, 3, 1)) };
      const result = await lunch.readChanges(
        signedIn("fixture"),
        studio,
        null,
        { limit: 250, cursor: null, window },
        never,
      );
      if (!result.ok) throw new Error(result.reason);
      const read = upserts(result.value.items);
      expect(result.value.left).toEqual([]);
      expect(read.find((item) => item.id === "series")).toMatchObject({
        selfResponse: "TENTATIVE",
        event: { recurrenceId: null },
      });
      const own = read.find((item) => item.id === "day-dec");
      expect(own).toMatchObject({ selfResponse: "ACCEPTED", event: { uid: "lunch" } });
      expect(keyOf(own!.event.recurrenceId!)).toBe(String(Date.UTC(2026, 11, 8, 11)));
      expect(result.value.expanded!.seen.map((s) => keyOf(s.originalStart)).sort()).toEqual(
        [Date.UTC(2026, 11, 8, 11), Date.UTC(2027, 1, 2, 11)].map(String).sort(),
      );
      expect(asked).toContain("day-dec?$select=id,originalStart,isOrganizer");
      // A token from before such days were read whole names no state: the calendar is read whole once more.
      const cursor = result.value.cursor;
      if (cursor.kind !== "end" || cursor.token === null) throw new Error("the reading ended with no token");
      expect(
        (
          await lunch.readChanges(
            signedIn("fixture"),
            studio,
            cursor.token,
            { limit: 250, cursor: null, window },
            never,
          )
        ).ok,
      ).toBe(true);
      const earlier = { provider: "microsoft" as const, value: cursor.token.value.replace(/^\d+;/, "") };
      expect(
        await lunch.readChanges(
          signedIn("fixture"),
          studio,
          earlier,
          { limit: 250, cursor: null, window },
          never,
        ),
      ).toMatchObject({ ok: false, reason: "token_gone" });
    },
  );

  it("tells an unchanged day by its own start when Graph's page writes it without its original start", async () => {
    const { originalStart: _start, ...listed } = plain;
    const http: HttpPort = {
      async request(url) {
        const id = decodeURIComponent(new URL(url).pathname.split("/").at(-1)!);
        const body =
          id === "delta"
            ? {
                value: [listed],
                "@odata.deltaLink": `${MS_GRAPH_BASE}/me/calendars/cal-studio/calendarView/delta?complete=1`,
              }
            : master;
        return {
          arrived: true,
          status: 200,
          header: () => null,
          body: new TextEncoder().encode(JSON.stringify(body)),
          location: null,
          url,
          hops: 0,
        };
      },
    };
    const lunch = makeReader({
      http,
      clock: { now: () => Date.UTC(2026, 11, 7, 16) },
      zones,
      graphBase: MS_GRAPH_BASE,
    });
    const window = { start: instant(Date.UTC(2026, 10, 28)), end: instant(Date.UTC(2027, 3, 1)) };
    const result = await lunch.readChanges(
      signedIn("fixture"),
      studio,
      null,
      { limit: 250, cursor: null, window },
      never,
    );
    if (!result.ok) throw new Error(result.reason);
    expect(result.value.left).toEqual([]);
    expect(result.value.expanded!.seen.map((s) => keyOf(s.originalStart))).toEqual([
      String(Date.UTC(2027, 1, 2, 11)),
    ]);
  });
});
