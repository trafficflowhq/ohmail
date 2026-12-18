import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as signIn from "../src/calendar/sign-in.js";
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

  it("yields to a save at the first page and resumes without repeating requests", async () => {
    const t = await seedConnection(world, {
      provider: "caldav",
      serverUrl: "https://dav.example.test/",
      credential: { kind: "basic", user: "fixture", password: new Secret("fixture") },
    });
    const reader = scriptedReader("caldav", {
      readings: new Map([["", Array.from({ length: 4 }, () => ({ items: [] }))]]),
    });
    const deps = depsFor(world, providersOf({ caldav: { reader, http: silentHttp() } }));
    const signal = new AbortController().signal;
    expect(
      await calendarSyncPass(deps, t.due, signal, { yieldAsked: () => reader.calls.length === 1 }),
    ).toMatchObject({ more: true, pages: 1 });
    expect(await calendarSyncPass(deps, t.due, signal, { budget: { pages: 1, ms: 10000 } })).toMatchObject({
      more: true,
      pages: 1,
    });
    expect(await calendarSyncPass(deps, t.due, signal)).toMatchObject({ more: false, pages: 2 });
    expect(reader.calls.map((c) => c.cursor)).toEqual([null, "1", "2", "3"]);
  });

  it("an empty save leaves even a missing credential untouched", async () => {
    const t = await seedConnection(world, { provider: "caldav", credential: null });
    const reader = scriptedReader("caldav", { readings: new Map() });
    const deps = depsFor(world, providersOf({ caldav: { reader, http: silentHttp() } }));
    const row = () =>
      world.db
        .select({ status: calConnections.status, updated: calConnections.updatedAt })
        .from(calConnections)
        .where(eq(calConnections.id, t.connectionId));
    const before = await row();
    const transactions = vi.spyOn(world.db, "transaction");
    const credentials = vi.spyOn(signIn, "sealedCredentialOf");
    expect(await calendarSyncPass(deps, t.due, new AbortController().signal, { save: true })).toEqual({
      kind: "synced",
      calendars: 0,
      pages: 0,
      changed: 0,
      dropped: 0,
      more: true,
      writesOwedAt: null,
    });
    const counts = [transactions.mock.calls.length, credentials.mock.calls.length];
    transactions.mockRestore();
    credentials.mockRestore();
    expect(counts).toEqual([1, 0]);
    expect(await row()).toEqual(before);
    expect([reader.calls.length, reader.lists]).toEqual([0, 0]);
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
