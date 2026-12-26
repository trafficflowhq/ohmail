import { createRequire } from "node:module";
import { drizzle } from "drizzle-orm/pg-proxy";
import { describe, expect, it } from "vitest";
import { buildCalendarRecords } from "../src/calendar/feed.js";
import { CALENDAR_WINDOW, calendarSnapshotPage } from "../src/calendar/snapshot.js";

/**
 * THE FIRST PAGE READS THE CONNECTIONS ONCE.
 *
 * A device with an empty calendar used to be served twice over: the page picked the connection ids,
 * then the builder fetched those very rows a second time. One ordered read serves both, and what it
 * serves is what the builder would have served — same rows, same order, same words.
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

/** Eight connections of one account and one of another, the odd ones a second later. */
function world() {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (path: string) => Sqlite };
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`create table cal_connections (
    id text not null primary key, account_id text not null, provider text not null, label text not null,
    status text not null, error_code text, mailbox_id text, server_url text, source_host text,
    consented_at text, last_synced_at text, next_poll_at text, created_at text not null, updated_at text not null)`);
  const insert = sqlite.prepare(`insert into cal_connections (id, account_id, provider, label, status, error_code,
    mailbox_id, server_url, source_host, consented_at, last_synced_at, next_poll_at, created_at, updated_at)
    values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (let i = 8; i >= 0; i -= 1) {
    insert.run(`c${i}`, i === 0 ? "theirs" : "mine", "google", `L${i}`, "active", null, null, null, null,
      null, null, null, new Date(Date.parse(UPDATED) + (i % 2) * 1000).toISOString(), UPDATED);
  }
  let reads = 0;
  const db = drizzle(async (sql: string, params: (string | null)[]) => {
    if (!sql.includes('from "cal_connections"')) return { rows: [], rowCount: 0 };
    reads += 1;
    const statement = sqlite.prepare(sql.replace(/\$\d+/g, "?"));
    statement.setReturnArrays(true);
    return { rows: statement.all(...params), rowCount: 0 };
  }) as unknown as Parameters<typeof calendarSnapshotPage>[0];
  return { db, count: () => reads, reset: () => { reads = 0; }, close: () => sqlite.close() };
}

describe("the first page's connections", () => {
  it("are read in one statement, in the snapshot's order, and an empty id list reads nothing", async () => {
    const w = world();
    try {
      const ids = ["c2", "c4", "c6", "c8", "c1", "c3", "c5", "c7"];
      const reference = await buildCalendarRecords(w.db, "mine", "calendar_connection", ids);
      w.reset();

      const page = await calendarSnapshotPage(w.db, "mine", {
        now: new Date("2026-11-25T12:00:00Z"), window: CALENDAR_WINDOW, span: null, after: null,
        excludeSuggestions: true, limit: 50,
      });
      expect(page.lead).toEqual(ids.map((id) => {
        const entity = reference.get(id)!;
        return { kind: "calendar_connection" as const, id, entity, updatedAt: entity.updatedAt };
      }));
      expect(w.count(), "the first page read the connections table more than once").toBe(1);

      w.reset();
      const empty = await buildCalendarRecords(w.db, "mine", "calendar_connection", []);
      expect(empty.size).toBe(0);
      expect(w.count(), "an empty id list still ran a statement").toBe(0);
    } finally {
      w.close();
    }
  });
});