import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { accounts, calCalendars, calConnections, calSettings, type Tx } from "@trafficflow/db";
import { makeTestDb } from "@trafficflow/db/testing";
import { calendarPool, passDb } from "../src/calendar/connection.js";
import { newCalendarSyncMemory } from "../src/calendar/memory.js";
import { applyListing, pruneUnlistedCalendars, storedCalendars } from "../src/calendar/calendars.js";

/**
 * A CONNECTION THAT HOLDS CALENDARS KEEPS THEM WHEN ITS PROVIDER ANSWERS WITH NONE.
 *
 * `applyListing` counts a stored calendar as gone only when the listing names something else:
 * an answer that names no calendar at all decides nothing, because a provider that replies empty
 * is likelier having a bad moment than a person having emptied their calendar. The count is what
 * feeds `pruneUnlistedCalendars`, which takes a row out after two listings miss it — so an empty
 * answer that counted its own emptiness would, on its second turn, delete the person's calendars
 * and everything on them. A listing that does name calendars still counts the one it left out.
 */

async function connectionHoldingNothing() {
  const db = await makeTestDb();
  const [account] = await db
    .insert(accounts)
    .values({ name: "empty-listing" })
    .returning({ id: accounts.id });
  const accountId = account!.id;
  await db.insert(calSettings).values({ accountId, enabledAt: new Date() });
  const [held] = await db
    .insert(calConnections)
    .values({
      accountId,
      provider: "caldav",
      label: "",
      status: "active",
      serverUrl: "https://caldav.example.invalid/dav",
    })
    .returning({ id: calConnections.id });
  const key = { accountId, id: held!.id };
  const ctx = {
    db: passDb(calendarPool(db as unknown as Tx), accountId),
    key,
    memory: newCalendarSyncMemory(),
    halted: () => false,
  };
  const stored = () => db.transaction((tx) => storedCalendars(tx as unknown as Tx, key));
  const names = async () =>
    (
      await db
        .select({ name: calCalendars.name })
        .from(calCalendars)
        .where(eq(calCalendars.accountId, accountId))
        .orderBy(asc(calCalendars.name))
    ).map((r) => r.name);
  return { ctx, stored, names };
}

const work = { id: "work-collection", name: "Work", color: null, writable: true, byToken: true, zone: null };
const home = { id: "home-collection", name: "Home", color: null, writable: false, byToken: true, zone: null };

describe("a listing that names no calendar", () => {
  it("keeps every calendar the connection already holds, through two such answers in a row", async () => {
    const t = await connectionHoldingNothing();
    const opened = await applyListing(t.ctx, [work, home], await t.stored());
    expect(opened).toEqual({ ok: true, changed: 2, missing: [], duplicates: [] });

    for (const turn of [1, 2]) {
      const applied = await applyListing(t.ctx, [], await t.stored());
      expect(applied, `the empty answer on turn ${turn} decides nothing`).toEqual({
        ok: true,
        changed: 0,
        missing: [],
        duplicates: [],
      });
      const pruned = await pruneUnlistedCalendars(t.ctx, applied.missing);
      expect(pruned, `the empty answer on turn ${turn} takes nothing away`).toEqual({
        ok: true,
        changed: 0,
        removed: 0,
      });
    }

    expect(await t.names()).toEqual(["Home", "Work"]);
  });

  it("does not stop a listing that names calendars from counting the one it left out", async () => {
    const t = await connectionHoldingNothing();
    await applyListing(t.ctx, [work, home], await t.stored());
    const [homeRow] = (await t.stored()).filter((c) => c.providerId === home.id);

    const once = await applyListing(t.ctx, [work], await t.stored());
    expect(once.missing).toEqual([homeRow!.id]);
    expect((await pruneUnlistedCalendars(t.ctx, once.missing)).removed).toBe(0);
    expect(await t.names()).toEqual(["Home", "Work"]);

    const twice = await applyListing(t.ctx, [work], await t.stored());
    expect(twice.missing).toEqual([homeRow!.id]);
    expect((await pruneUnlistedCalendars(t.ctx, twice.missing)).removed).toBe(1);
    expect(await t.names()).toEqual(["Work"]);
  });
});
