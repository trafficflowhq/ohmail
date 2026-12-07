import { createHash, randomBytes, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "@trafficflow/api";
import { calendarNoticeRoutes, makeCalendarNoticeDoor } from "@trafficflow/api/calendar-notices";
import { createLogger } from "@trafficflow/core";
import { makeOwnedDb, type OwnedDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { dbFor } from "@trafficflow/services";
import { NOTICE_LOCK_TIMEOUT_MS, pullForNotice } from "@trafficflow/services/calendar";

/**
 * A PROVIDER'S NOTICE NEVER WAITS LONG ON A ROW ANOTHER TRANSACTION HOLDS, on a real Postgres: a turn's own write, a
 * removal. The pull gives up after {@link NOTICE_LOCK_TIMEOUT_MS}, moves nothing, and the door answers the call as it
 * answers every call. Every id and word here is made at run time.
 */
const PG_UP = await realPgAvailable();
const ORIGIN = "https://api.notices.example.test";

describe.skipIf(!PG_UP)("a notice's pull meets a row another transaction holds", { timeout: 15_000 }, () => {
  let owned: OwnedDb;
  /** Another pool of the store's own: what plants and reads the rows, and the transaction that holds one. */
  let other: OwnedDb;
  beforeAll(async () => {
    await runMigrations(PG_TEST_URL);
    owned = makeOwnedDb(PG_TEST_URL);
    other = makeOwnedDb(PG_TEST_URL);
  }, 120_000);
  afterAll(async () => {
    await other?.close();
    await owned?.close();
  });
  const run = (q: ReturnType<typeof sql>) => other.db.execute(q) as unknown as Promise<Record<string, unknown>[]>;

  /** An account, one Google connection and one calendar, last read ten minutes ago and due in an hour, with a live channel on it. */
  async function seed() {
    const [accountId, connectionId, calendarId, channelId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const word = randomBytes(32).toString("base64url");
    await run(sql`insert into accounts (id, name) values (${accountId}, ${`pull-lock-${accountId.slice(0, 8)}`})`);
    await run(sql`insert into cal_connections (id, account_id, provider, status, last_synced_at, next_poll_at)
      values (${connectionId}, ${accountId}, 'google', 'active', now() - interval '10 minutes', now() + interval '1 hour')`);
    await run(sql`insert into cal_calendars (id, account_id, connection_id, provider_id, last_synced_at, next_poll_at)
      values (${calendarId}, ${accountId}, ${connectionId}, ${`cal-${calendarId}`}, now() - interval '10 minutes', now() + interval '1 hour')`);
    await run(sql`insert into cal_push_channels (account_id, connection_id, calendar_id, provider, channel_id, token_hash, resource_id, expires_at)
      values (${accountId}, ${connectionId}, ${calendarId}, 'google', ${channelId}, ${createHash("sha256").update(word, "utf8").digest("hex")}, null, now() + interval '1 day')`);
    return { accountId, connectionId, calendarId, channelId, word };
  }
  type Seeded = Awaited<ReturnType<typeof seed>>;
  const polls = async (s: Seeded) => [
    ...await run(sql`select next_poll_at::text as at, 1 as n from cal_connections where id = ${s.connectionId}
      union all select next_poll_at::text, 2 from cal_calendars where id = ${s.calendarId} order by n`),
  ].map((r) => r.at as string);

  /** Runs `then` while another transaction holds the named row FOR UPDATE, and lets it go after. */
  async function whileHeld<T>(table: "cal_connections" | "cal_calendars", id: string, then: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const released = new Promise<void>((go) => { release = go; });
    let held!: () => void;
    const holding = new Promise<void>((go) => { held = go; });
    const tx = other.db.transaction(async (t) => {
      await t.execute(sql`select 1 from ${sql.identifier(table)} where id = ${id} for update`);
      held();
      await released;
    });
    await holding;
    try {
      return await then();
    } finally {
      release();
      await tx;
    }
  }

  it.each(["cal_connections", "cal_calendars"] as const)("held on %s: gives up after its wait, as a lock timeout, and moves no row", async (table) => {
    const s = await seed();
    const before = await polls(s);
    const scope = { accountId: s.accountId, connectionId: s.connectionId, calendarId: s.calendarId };
    const { took, err } = await whileHeld(table, table === "cal_connections" ? s.connectionId : s.calendarId, async () => {
      const t0 = performance.now();
      const err = await pullForNotice(dbFor(owned.db as never, s.accountId), scope).then(() => null, (e: unknown) => e);
      return { took: performance.now() - t0, err };
    });
    expect(codeOf(err)).toBe("55P03");
    expect(took).toBeGreaterThanOrEqual(NOTICE_LOCK_TIMEOUT_MS * 0.9);
    expect(took).toBeLessThan(NOTICE_LOCK_TIMEOUT_MS + 2_500);
    // One transaction: where the calendar was held, the connection's pull before it went back too.
    expect(await polls(s)).toEqual(before);
    // Once the row is let go, the same notice moves both.
    await pullForNotice(dbFor(owned.db as never, s.accountId), scope);
    expect((await polls(s)).every((at, i) => at !== before[i])).toBe(true);
  });

  it("is answered at the door as every call is, without waiting past the pull's own wait", async () => {
    const s = await seed();
    const lines: string[] = [];
    const door = makeCalendarNoticeDoor({
      microsoftValidation: false, now: () => 0,
      log: createLogger({ service: "api", level: "debug", sink: (line: string) => { lines.push(line); } }),
    });
    const app = createApp(calendarNoticeRoutes);
    const deps = { db: owned.db, now: () => new Date(), requestId: "", session: null, services: { calendarNotices: door } } as never;
    const call = () => app.handle(new Request(`${ORIGIN}/calendar/notices/google`, {
      method: "POST", headers: { "x-goog-channel-id": s.channelId, "x-goog-channel-token": s.word },
    }), deps);
    const before = await polls(s);
    const { res, took } = await whileHeld("cal_connections", s.connectionId, async () => {
      const t0 = performance.now();
      const res = await call();
      return { res, took: performance.now() - t0 };
    });
    expect([res.status, res.headers.get("cache-control"), await res.text()]).toEqual([202, "no-store", ""]);
    expect(took).toBeLessThan(NOTICE_LOCK_TIMEOUT_MS + 2_500);
    expect(await polls(s)).toEqual(before);
  });
});

function codeOf(err: unknown): string | null {
  for (let e: unknown = err, depth = 0; e !== null && typeof e === "object" && depth < 5; e = (e as { cause?: unknown }).cause, depth++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return null;
}
