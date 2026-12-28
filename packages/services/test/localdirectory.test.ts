import { createRequire } from "node:module";
import { drizzle } from "drizzle-orm/pg-proxy";
import { describe, expect, it } from "vitest";
import { brandDialect } from "@trafficflow/db/dialect";
import { ContactsService } from "../src/contacts-service.js";

/**
 * Finding contacts by address on the device. `q` is an escaped LIKE pattern bound through the
 * SQLite dialect arm, so an underscore in the query stays a literal character instead of becoming
 * the wildcard, and a padded query is trimmed before it is bounded and matched.
 */

interface Statement {
  setReturnArrays(on: boolean): void;
  all(...params: unknown[]): unknown[][];
  run(...params: unknown[]): unknown;
}
interface Sqlite {
  prepare(sql: string): Statement;
  exec(sql: string): void;
  close(): void;
}

/** Two contacts of one account and one of another, the second account reusing the first address. */
function world() {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (path: string) => Sqlite };
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`create table contacts (
    id text, account_id text, address text, name text, created_at text, source text)`);
  const insert = sqlite.prepare(`insert into contacts (id, account_id, address, name, created_at, source)
    values (?, ?, ?, ?, ?, ?)`);
  for (const [id, accountId, address] of [
    ["1", "a", "a_b@site.example"],
    ["2", "a", "axb@site.example"],
    ["3", "b", "a_b@site.example"],
  ]) {
    insert.run(id, accountId, address, null, "2026-12-01T00:00:00Z", null);
  }
  let calls = 0;
  const db = brandDialect(drizzle(async (sql: string, params: unknown[]) => {
    calls += 1;
    const statement = sqlite.prepare(sql.replace(/\$\d+/g, "?"));
    statement.setReturnArrays(true);
    return { rows: statement.all(...params), rowCount: 0 };
  }) as object, "sqlite");
  const ctx = { db, accountId: "a" } as unknown as Parameters<ContactsService["list"]>[0];
  return { ctx, service: new ContactsService(), count: () => calls, close: () => sqlite.close() };
}

describe("contacts by address", () => {
  it("match an underscore literally, case-insensitively, and never cross the account", async () => {
    const w = world();
    try {
      // Independent expectation: the owned fixtures, filtered by a literal case-insensitive includes.
      const owned = [
        { id: "1", address: "a_b@site.example" },
        { id: "2", address: "axb@site.example" },
      ];
      const expectIds = (q: string) => owned
        .filter((row) => row.address.toLowerCase().includes(q.toLowerCase()))
        .map((row) => row.id);

      const trimmed = await w.service.list(w.ctx, { q: " A_B " });
      expect(trimmed.items.map((c) => c.id)).toEqual(expectIds("a_b"));
      expect(trimmed.items.map((c) => c.id)).toEqual(["1"]);
      expect(trimmed.nextCursor).toBeNull();

      const site = await w.service.list(w.ctx, { q: "site" });
      expect(site.items.map((c) => c.id)).toEqual(expectIds("site"));
      expect(site.items.map((c) => c.id)).toEqual(["1", "2"]);
      expect(site.nextCursor).toBeNull();

      const all = await w.service.list(w.ctx);
      expect(all.items.map((c) => c.id)).toEqual(["1", "2"]);
      expect(all.nextCursor).toBeNull();

      expect(w.count(), "one statement per request").toBe(3);
    } finally {
      w.close();
    }
  });
});