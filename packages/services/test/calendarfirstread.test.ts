import { createRequire } from "node:module";
import { drizzle } from "drizzle-orm/pg-proxy";
import { describe, expect, it } from "vitest";
import { buildCalendarRecords } from "../src/calendar/feed.js";
import { CALENDAR_WINDOW, calendarSnapshotPage } from "../src/calendar/snapshot.js";

/**
 * THE FIRST PAGE READS THE CALENDARS ONCE.
 *
 * The page picked the calendar ids, then the builder fetched those very rows again. One ordered read
 * serves both, and what it serves is what the builder would have served — same rows, same order.
 */

const UPDATED = "2026-11-25T10:00:00.000Z";

interface Statement {
  setReturnArrays(on: boolean): void;
  all(...params: (string | null)[]): unknown[][];
}
interface Sqlite {
  prepare(sql: string): Statement;
  exec(sql: string): void;
  close(): void;
}

/** Twelve calendars of one account over two connections, plus one calendar of another account. */
function world() {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (path: string) => Sqlite };
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`create table cal_connections (
    id text not null primary key, account_id text not null, provider text not null, organizer_addresses text)`);
  const connection = sqlite.prepare(`insert into cal_connections (id, account_id, provider, organizer_addresses) values (?, ?, ?, ?)`);
  connection.run("x", "mine", "google", null);
  connection.run("y", "mine", "google", null);
  connection.run("z", "theirs", "google", null);
  sqlite.exec(`create table cal_calendars (
    id text not null primary key, account_id text not null, connection_id text not null, name text not null,
    color text, local_color text, access text not null, native_move integer not null, auto_schedule integer not null,
    shown integer not null, time_zone text, availability_key text, window_start integer, window_end integer,
    last_synced_at text, error_code text, updated_at text not null, reader_revision integer not null)`);
  const insert = sqlite.prepare(`insert into cal_calendars (id, account_id, connection_id, name, color, local_color,
    access, native_move, auto_schedule, shown, time_zone, availability_key, window_start, window_end,
    last_synced_at, error_code, updated_at, reader_revision)
    values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (let i = 12; i >= 0; i -= 1) {
    insert.run(`k${i}`, i === 0 ? "theirs" : "mine", i === 0 ? "z" : (i % 2 === 1 ? "x" : "y"), `cal ${i}`,
      null, null, "reader", 0, 0, 1, null, null, null, null, null, null, UPDATED, 0);
  }
  let reads = 0;
  const db = drizzle(async (sql: string, params: (string | null)[]) => {
    if (!sql.includes('from "cal_calendars"')) return { rows: [], rowCount: 0 };
    reads += 1;
    const statement = sqlite.prepare(sql.replace(/\$\d+/g, "?"));
    statement.setReturnArrays(true);
    return { rows: statement.all(...params), rowCount: 0 };
  }) as unknown as Parameters<typeof calendarSnapshotPage>[0];
  return { db, count: () => reads, reset: () => { reads = 0; }, close: () => sqlite.close() };
}

describe("the first page's calendars", () => {
  it("are read in one statement, in the snapshot's order, and an empty id list reads nothing", async () => {
    const w = world();
    try {
      const ids = ["k1", "k11", "k3", "k5", "k7", "k9", "k10", "k12", "k2", "k4", "k6", "k8"];
      const reference = await buildCalendarRecords(w.db, "mine", "calendar", ids);
      expect(reference.size).toBe(12);
      w.reset();

      const page = await calendarSnapshotPage(w.db, "mine", {
        now: new Date("2026-11-25T12:00:00Z"), window: CALENDAR_WINDOW, span: null, after: null,
        excludeSuggestions: true, limit: 50,
      });
      expect(page.lead).toEqual(ids.map((id) => {
        const entity = reference.get(id)!;
        return { kind: "calendar" as const, id, entity, updatedAt: entity.updatedAt };
      }));
      expect(w.count(), "the first page read the calendars table more than once").toBe(1);

      w.reset();
      const empty = await buildCalendarRecords(w.db, "mine", "calendar", []);
      expect(empty.size).toBe(0);
      expect(w.count(), "an empty id list still ran a statement").toBe(0);

      w.reset();
      const one = await buildCalendarRecords(w.db, "mine", "calendar", ["k1"]);
      expect(one.get("k1")).toEqual(reference.get("k1"));
      expect([...one.keys()]).toEqual(["k1"]);
      expect(w.count(), "a named id list read the calendars table more than once").toBe(1);
    } finally {
      w.close();
    }
  });
});