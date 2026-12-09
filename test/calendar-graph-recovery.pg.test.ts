import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { calCalendars, calConnections, calEvents } from "@trafficflow/db";
import { Secret, type HttpPort } from "@ohmail/cal-providers";
import { CALENDAR_BUILDERS } from "@trafficflow/services/calendar";
import { dbFor } from "../packages/services/src/context.js";
import { makeReader as makeMicrosoftReader } from "@ohmail/cal-providers/microsoft";
import { calendarSyncPass } from "../packages/organizer/src/calendar/sync-pass.js";
import { loadDueConnections } from "../packages/organizer/src/calendar/index.js";
import {
  AVAILABLE,
  ZONES,
  connectionOf,
  depsFor,
  eventsOf,
  eq,
  openWorld,
  providersOf,
  seedConnection,
  type World,
} from "../packages/organizer/test/_calendar-world.js";

import { closePublishedCalendar, loadPublishedCalendar, mountPublishedCalendar, warmPublishedCalendar } from "./calendar-published-frame.js";

afterEach(closePublishedCalendar);

const never = new AbortController().signal;

describe.skipIf(!AVAILABLE)("Outlook recovery with a previously synchronized calendar", () => {
  let w: World;
  beforeAll(async () => {
    w = await openWorld();
    await warmPublishedCalendar();
  }, 120_000);
  afterAll(async () => {
    await w?.close();
  });

  it("stores missing and named Graph zones, holds events during a 503, and recovers on the scheduled retry", async () => {
    const t = await seedConnection(w, {
      provider: "microsoft",
      credential: { kind: "oauth", provider: "microsoft", refreshToken: new Secret("refresh-fixture") },
    });
    const graphBase = "https://graph.example.invalid/v1.0";
    let now = Date.UTC(2026, 10, 15);
    const clock = { now: () => now };
    let outage = false;
    let eventReads = 0;
    const http: HttpPort = {
      async request(url) {
        const path = new URL(url).pathname;
        const reading = path.endsWith("/calendarView/delta");
        if (reading) eventReads++;
        const failed = reading && outage;
        const json = path.endsWith("/token")
          ? { access_token: "short-fixture", expires_in: 3_600 }
          : reading
            ? {
                "@odata.deltaLink": `${graphBase}/me/calendars/studio/calendarView/delta?$deltatoken=next`,
                value: [
                  {
                    id: "workshop",
                    subject: "Workshop",
                    type: "singleInstance",
                    start: {
                      dateTime: new Date(Date.UTC(2026, 10, 16, 10)).toISOString().slice(0, -1),
                    },
                    end: {
                      dateTime: new Date(Date.UTC(2026, 10, 16, 11)).toISOString().slice(0, -1),
                    },
                  },
                  {
                    id: "named-workshop",
                    subject: "Named workshop",
                    type: "singleInstance",
                    originalStartTimeZone: "W. Europe Standard Time",
                    start: {
                      dateTime: new Date(Date.UTC(2026, 10, 16, 10)).toISOString().slice(0, -1),
                      timeZone: "W. Europe Standard Time",
                    },
                    end: {
                      dateTime: new Date(Date.UTC(2026, 10, 16, 11)).toISOString().slice(0, -1),
                      timeZone: "W. Europe Standard Time",
                    },
                  },
                ],
              }
            : { value: [{ id: "studio", name: "Studio", canEdit: true }] };
        return {
          arrived: true,
          status: failed ? 503 : 200,
          header: (name) => (failed && name.toLowerCase() === "retry-after" ? "600" : null),
          location: null,
          url,
          hops: 0,
          body: new TextEncoder().encode(JSON.stringify(failed ? {} : json)),
        };
      },
    };
    const reader = makeMicrosoftReader({ http, graphBase, clock, zones: ZONES });
    const deps = depsFor(w, providersOf({ microsoft: { reader, http } }), {
      clock,
      oauth: {
        google: null,
        microsoft: async () => ({
          clientId: "calendar-test-client",
          clientSecret: "fixture-value",
          defaultTenant: "common",
          kind: "confidential",
        }),
      },
    });
    const turn = () => calendarSyncPass(deps, t.due, never);
    const mirrorRecord = async () => {
      const records = await CALENDAR_BUILDERS.calendar_connection(dbFor(w.db, t.accountId), t.accountId, [
        t.connectionId,
      ]);
      return records.get(t.connectionId);
    };
    expect(await turn()).toMatchObject({ kind: "synced" });
    const events = await eventsOf(w, t.accountId);
    const storedTimes = await w.db
      .select({
        providerId: calEvents.providerId,
        startKind: calEvents.startKind,
        startZone: calEvents.startZone,
        startsAt: calEvents.startsAt,
        endsAt: calEvents.endsAt,
      })
      .from(calEvents)
      .where(eq(calEvents.accountId, t.accountId));
    expect(events.map(({ providerId, title }) => [providerId, title])).toEqual([
      ["named-workshop", "Named workshop"],
      ["workshop", "Workshop"],
    ]);
    const byProvider = new Map(storedTimes.map((event) => [event.providerId, event]));
    expect(byProvider.get("workshop")).toMatchObject({
      startKind: "instant",
      startZone: null,
      startsAt: new Date(Date.UTC(2026, 10, 16, 10)),
      endsAt: new Date(Date.UTC(2026, 10, 16, 11)),
    });
    expect(byProvider.get("named-workshop")).toMatchObject({
      startKind: "zoned",
      startZone: "Europe/Berlin",
      startsAt: new Date(Date.UTC(2026, 10, 16, 9)),
      endsAt: new Date(Date.UTC(2026, 10, 16, 10)),
    });
    const published = await loadPublishedCalendar(w, t.accountId);
    for (const [timeZone, fallback, named] of [
      ["Europe/Zurich", /Workshop, 11:00 to 12:00/, /Named workshop, 10:00 to 11:00/],
      ["America/New_York", /Workshop, 05:00 to 06:00/, /Named workshop, 04:00 to 05:00/],
    ] as const) {
      const view = await mountPublishedCalendar(published, { timeZone });
      try {
        expect(view.screen.getByRole("button", { name: fallback })).toBeTruthy();
        expect(view.screen.getByRole("button", { name: named })).toBeTruthy();
      } finally {
        view.unmount();
      }
    }
    const syncedAt = (await connectionOf(w, t.accountId, t.connectionId)).lastSyncedAt;
    expect(syncedAt).not.toBeNull();

    outage = true;
    await w.db.update(calCalendars).set({ nextPollAt: null }).where(eq(calCalendars.accountId, t.accountId));
    await w.db
      .update(calConnections)
      .set({ nextPollAt: null })
      .where(eq(calConnections.accountId, t.accountId));
    for (const expected of ["active", "active", "failing"]) {
      const calls = eventReads;
      const failed = await turn();
      expect(eventReads).toBe(calls + 1);
      expect(failed).toMatchObject({ kind: "backed_off", word: "throttled" });
      if (failed.kind !== "backed_off") throw new Error("Graph retry was not scheduled");
      expect(failed.untilMs - now).toBeGreaterThanOrEqual(600_000);
      expect(await connectionOf(w, t.accountId, t.connectionId)).toMatchObject({
        status: expected,
        errorCode: "throttled",
        lastSyncedAt: syncedAt,
        nextPollAt: new Date(failed.untilMs),
      });
      expect(await eventsOf(w, t.accountId)).toEqual(events);
      expect(await mirrorRecord()).toMatchObject({
        provider: "microsoft",
        status: expected,
        errorCode: "throttled",
        lastSyncedAt: syncedAt?.toISOString(),
        nextPollAt: new Date(failed.untilMs).toISOString(),
      });
      const readDue = () =>
        loadDueConnections(deps.db, new Date(now), 10, (column) => eq(column, t.accountId));
      now = failed.untilMs - 1;
      expect(await readDue()).toEqual([]);
      now = failed.untilMs;
      expect(await readDue()).toHaveLength(1);
    }

    outage = false;
    expect(await turn()).toMatchObject({ kind: "synced" });
    expect(await mirrorRecord()).toMatchObject({ status: "active", errorCode: null });
    expect((await eventsOf(w, t.accountId)).map(({ providerId, title }) => [providerId, title])).toEqual(
      events.map(({ providerId, title }) => [providerId, title]),
    );
  });
});
