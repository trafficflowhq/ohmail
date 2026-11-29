import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { CalendarReader } from "@ohmail/cal-providers";
import { calCalendars, calConnections, calEvents, calWrites } from "@trafficflow/db";
import { loadDueConnections } from "../src/calendar/roster.js";
import { calendarSyncPass } from "../src/calendar/sync-pass.js";
import { LIST_EVERY_MS, TOKEN_POLL_MS, WAIT_DAY_MS } from "../src/calendar/words.js";
import { calendarWriteDrain } from "../src/calendar/write-drain.js";
import {
  AVAILABLE,
  Secret,
  ZONES,
  capturedLog,
  connectionOf,
  depsFor,
  openWorld,
  providersOf,
  recordWrite,
  scriptedReader,
  scriptedWriter,
  seedConnection,
  silentHttp,
  single,
  upsert,
  type World,
} from "./_calendar-world.js";

describe.skipIf(!AVAILABLE)("CalDAV recovery and event holds", () => {
  let world: World;
  beforeAll(async () => {
    world = await openWorld();
  }, 120_000);
  afterAll(async () => {
    await world?.close();
  });

  async function account() {
    const server = "https://calendar.example.test";
    const seeded = await seedConnection(world, {
      provider: "caldav",
      serverUrl: server,
      credential: { kind: "basic", user: "fixture", password: new Secret("fixture") },
    });
    const calendar = {
      id: `${server}/share/`,
      name: "Shared",
      color: null,
      writable: true,
      byToken: true,
      zone: null,
    };
    const item = upsert(`${calendar.id}saved.ics`, '"v1"', single("saved", 20));
    const scripted = scriptedReader("caldav", {
      readings: new Map([
        ["", [{ items: [item] }]],
        ["t1", [{ items: [] }]],
      ]),
    });
    const writer = scriptedWriter("caldav");
    const answer = { refuseEvents: false, busy: false, lookupWait: undefined as number | undefined };
    const reader: CalendarReader = {
      ...scripted,
      async listCalendars() {
        if (answer.busy) return { ok: false, reason: "throttled", retryAfterMs: 90_000_000 };
        return {
          ok: true,
          value: [calendar],
          ...(answer.lookupWait === undefined ? {} : { incomplete: { retryAfterMs: answer.lookupWait } }),
        };
      },
      async readChanges(connection, calendar, since, page, signal) {
        if (answer.refuseEvents) return { ok: false, reason: "redirect_invalid", retryAfterMs: null };
        return scripted.readChanges(connection, calendar, since, page, signal);
      },
    };
    let now = Date.now();
    const clock = { now: () => now };
    const deps = depsFor(world, providersOf({ caldav: { reader, writer, http: silentHttp() } }), {
      clock,
      drainWrites: calendarWriteDrain({ clock, zones: ZONES, log: capturedLog().log }),
    });
    const turn = async () => {
      const [due] = await loadDueConnections(deps.db, new Date(now), 1, (id) => eq(id, seeded.accountId));
      return due && calendarSyncPass(deps, due, new AbortController().signal);
    };
    expect(await turn()).toMatchObject({ kind: "synced", calendars: 1 });
    return {
      ...seeded,
      calendar,
      answer,
      writer,
      turn,
      clock,
      advance(ms: number) {
        now += ms;
      },
    };
  }

  it.each(["complete", "incomplete"] as const)(
    "uses the %s listing at event resumption to drain an edit",
    async (listing) => {
      const t = await account();
      t.advance(LIST_EVERY_MS);
      t.answer.refuseEvents = true;
      t.answer.lookupWait = WAIT_DAY_MS - 10_000;
      expect(await t.turn()).toMatchObject({ kind: "backed_off", word: "redirect_invalid" });
      const [event] = await world.db
        .select({ id: calEvents.id, updatedAt: calEvents.updatedAt })
        .from(calEvents)
        .where(eq(calEvents.accountId, t.accountId));
      const edit = await recordWrite(world, {
        accountId: t.accountId,
        key: "edit-shared-event",
        act: {
          kind: "calendar_event_update",
          eventId: event!.id,
          base: event!.updatedAt.toISOString(),
          scope: { kind: "record" },
          change: { title: "Edited" },
        },
      });

      t.advance(WAIT_DAY_MS - 10_000);
      t.calendar.writable = false;
      t.answer.lookupWait = undefined;
      expect(await t.turn()).toMatchObject({ kind: "synced", calendars: 0 });
      const access = () =>
        world.db
          .select({ access: calCalendars.access })
          .from(calCalendars)
          .where(eq(calCalendars.connectionId, t.connectionId));
      expect(await access()).toEqual([{ access: "reader" }]);
      expect(t.writer.calls).toHaveLength(0);

      t.advance(10_000);
      t.calendar.writable = true;
      t.answer.refuseEvents = false;
      if (listing === "incomplete") t.answer.lookupWait = 0;
      expect(await t.turn()).toMatchObject({ kind: "synced" });
      expect(await access()).toEqual([{ access: "writer" }]);
      const [write] = await world.db
        .select({ state: calWrites.state })
        .from(calWrites)
        .where(eq(calWrites.id, edit.id));
      expect(write?.state).toBe("applied");
      expect(t.writer.calls).toMatchObject([{ kind: "change", change: { summary: "Edited" } }]);
    },
  );

  it("keeps the stored deadline for an event-only hold made before the upgrade", async () => {
    const t = await account();
    t.advance(TOKEN_POLL_MS);
    t.answer.refuseEvents = true;
    const deadline = t.clock.now() + WAIT_DAY_MS;
    expect(await t.turn()).toMatchObject({ kind: "backed_off", word: "redirect_invalid", untilMs: deadline });
    await world.db
      .update(calConnections)
      .set({ listToken: null })
      .where(eq(calConnections.id, t.connectionId));

    t.advance(65_000);
    t.answer.busy = true;
    expect.soft(await t.turn()).toBeUndefined();
    expect
      .soft((await connectionOf(world, t.accountId, t.connectionId)).nextPollAt)
      .toEqual(new Date(deadline));

    t.advance(WAIT_DAY_MS - 65_000);
    t.answer.busy = false;
    t.answer.refuseEvents = false;
    expect(await t.turn()).toMatchObject({ kind: "synced" });
  });
});
