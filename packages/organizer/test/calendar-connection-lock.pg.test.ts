/**
 * TWO TURNS THAT EACH WRITE ONE CONNECTION'S ROW, AT ONCE, ON A REAL POSTGRES: two workers in a deploy's overlap. Each takes
 * the row for its write as the fence takes it, in one step, so the second waits for the first and neither is ended by the
 * database as a deadlock. Every value here is invented.
 */
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PG_TEST_URL } from "@trafficflow/db/testing";
import { calConnections } from "@trafficflow/db";
import { calendarPool, inConnection, passDb } from "../src/calendar/index.js";
import { calendarSyncPass } from "../src/calendar/sync-pass.js";
import {
  AVAILABLE,
  Secret,
  capturedLog,
  depsFor,
  eq,
  openWorld,
  providersOf,
  scriptedReader,
  seedConnection,
  silentHttp,
  type World,
} from "./_calendar-world.js";

describe.skipIf(!AVAILABLE)("two turns writing one connection's row at once", { timeout: 30_000 }, () => {
  let w: World;
  let holder: ReturnType<typeof postgres>;
  beforeAll(async () => {
    w = await openWorld(6);
    holder = postgres(PG_TEST_URL, { max: 1, onnotice: () => {} });
  }, 120_000);
  afterAll(async () => {
    await holder?.end({ timeout: 5 });
    await w?.close();
  });

  it("shares one slot across bound handles and rejects nested transactions", async () => {
    const a = await seedConnection(w, { provider: "caldav", credential: null });
    const { log, lines } = capturedLog();
    const pool = calendarPool(w.db, { slots: 1, log });
    const reader = scriptedReader("caldav", { readings: new Map([["", [{ items: [] }]]]) });
    const deps = depsFor(w, providersOf({ caldav: { reader, http: silentHttp() } }), { db: pool });
    const concurrent = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const read = reader.readChanges.bind(reader);
    let calling = 0;
    reader.readChanges = async (...args) => {
      if (++calling === 2) concurrent.resolve();
      await release.promise;
      calling--;
      return read(...args);
    };
    const turns = [1, 2].map(async () => {
      const c = await seedConnection(w, {
        provider: "caldav",
        serverUrl: "https://dav.example.test/",
        credential: { kind: "basic", user: "fixture", password: new Secret("fixture") },
      });
      return calendarSyncPass(deps, c.due, new AbortController().signal);
    });
    await concurrent.promise;
    expect(calling).toBe(2);
    const db = passDb(pool, a.accountId);
    const key = { accountId: a.accountId, id: a.connectionId };
    let active = 0,
      high = 0;
    await Promise.all(
      [db, passDb(pool, a.accountId)].map((handle) =>
        inConnection(handle, key, async () => {
          high = Math.max(high, ++active);
          await new Promise((resolve) => setTimeout(resolve, 25));
          active--;
        }),
      ),
    );
    expect(calling).toBe(2);
    release.resolve();
    expect((await Promise.all(turns)).map((t) => t.kind)).toEqual(["synced", "synced"]);
    expect(high).toBe(1);
    expect(lines.filter((line) => line.includes("calendar_pool"))).toHaveLength(0);
    await expect(inConnection(db, key, () => inConnection(db, key, async () => true))).rejects.toThrow(
      /nested/,
    );
    expect(await inConnection(db, key, async () => true)).toBe(true);
  });

  it("both write, one after the other: neither is ended as a deadlock", async () => {
    const seeded = await seedConnection(w, { provider: "caldav", credential: null });
    const key = { accountId: seeded.accountId, id: seeded.connectionId };
    const db = passDb(calendarPool(w.db), seeded.accountId);
    const turn = (label: string) =>
      inConnection(
        db,
        key,
        async ({ tx }) => {
          await tx.update(calConnections).set({ label }).where(eq(calConnections.id, key.id));
          return label;
        },
        { lock: "no key update" },
      );
    // A third transaction holds the row, so both turns wait at their fence and are let in together.
    let release!: () => void;
    const released = new Promise<void>((go) => {
      release = go;
    });
    let held!: () => void;
    const holding = new Promise<void>((go) => {
      held = go;
    });
    const hold = holder.begin(async (t) => {
      await t`select 1 from cal_connections where id = ${key.id} for update`;
      held();
      await released;
    });
    await holding;
    const both = Promise.allSettled([turn("first"), turn("second")]);
    // Both are waiting on the held row before it is let go.
    for (let i = 0; i < 100; i++) {
      const [{ n }] = await w.sql<{ n: number }[]>`select count(*)::int as n from pg_stat_activity
        where wait_event_type = 'Lock' and query ilike '%cal_connections%' and datname = current_database()`;
      if (n >= 2) break;
      await new Promise((go) => setTimeout(go, 20));
    }
    release();
    await hold;
    const settled = await both;
    expect(
      settled.map((s) =>
        s.status === "fulfilled" ? s.value : String((s.reason as { code?: string }).code ?? s.reason),
      ),
    ).toEqual(["first", "second"]);
  });
});
