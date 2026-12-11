import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { calCalendars, calConnections } from "@trafficflow/db";
import { Secret } from "@ohmail/cal-providers";
import { newCalendarSyncMemory } from "../src/calendar/index.js";
import { calendarSyncPass } from "../src/calendar/sync-pass.js";
import {
  AVAILABLE,
  depsFor,
  eventsOf,
  openWorld,
  providersOf,
  scriptedReader,
  seedConnection,
  silentHttp,
  single,
  upsert,
  type World,
} from "./_calendar-world.js";

describe.skipIf(!AVAILABLE)("resuming the first calendar reading", () => {
  let world: World;
  beforeAll(async () => {
    world = await openWorld();
  }, 90_000);
  afterAll(async () => {
    await world?.close();
  });

  it.each(["throttled", "unavailable", "timeout"] as const)(
    "resumes the first reading at its saved page after a %s response",
    async (reason) => {
      const server = "https://dav.example.test/dav/";
      const t = await seedConnection(world, {
        provider: "caldav",
        serverUrl: server,
        credential: { kind: "basic", server, user: "fixture", password: new Secret("fixture") },
      });
      const pages = Array.from({ length: 4 }, (_, i) => {
        const id = `continued-${i}`;
        return { items: [upsert(`${id}.ics`, "current", single(id, i + 1))] };
      });
      const reader = scriptedReader("caldav", { readings: new Map([["", pages]]) });
      const real = reader.readChanges.bind(reader);
      let calls = 0;
      reader.readChanges = async (...args) => {
        const answer = await real(...args);
        return calls++ === 1 ? { ok: false, reason, retryAfterMs: null } : answer;
      };
      const deps = depsFor(world, providersOf({ caldav: { reader, http: silentHttp() } }));
      const signal = new AbortController().signal;
      expect(await calendarSyncPass(deps, t.due, signal)).toMatchObject({
        kind: "backed_off",
        word: reason,
      });
      expect(await eventsOf(world, t.accountId)).toHaveLength(1);

      await world.db
        .update(calCalendars)
        .set({ nextPollAt: null })
        .where(eq(calCalendars.accountId, t.accountId));
      await world.db
        .update(calConnections)
        .set({ nextPollAt: null })
        .where(eq(calConnections.accountId, t.accountId));
      const restarted = { ...deps, memory: newCalendarSyncMemory() };
      expect(await calendarSyncPass(restarted, t.due, signal)).toMatchObject({ kind: "synced", more: false });
      expect(reader.calls.map(({ cursor }) => cursor)).toEqual([null, "1", "1", "2", "3"]);
      expect(await eventsOf(world, t.accountId)).toHaveLength(4);
    },
    60_000,
  );
});
