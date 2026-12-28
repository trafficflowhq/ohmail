import { createRequire } from "node:module";
import type { SQL } from "drizzle-orm";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import { brandDialect } from "@trafficflow/db/dialect";
import { SearchService } from "../src/search-service.js";

/**
 * The directory's ranking must ask the store whether a stored name has anything in it, not whether
 * it is the empty string. A name of only tabs reads as blank to the store's predicate, so the real
 * name of the same sender outranks it while every count and the latest date stay as they are.
 */

const BASE = 1_770_000_000_000;

interface Statement {
  setReturnArrays(on: boolean): void;
  all(...params: unknown[]): unknown[][];
}
interface Sqlite {
  prepare(sql: string): Statement;
  exec(sql: string): void;
  close(): void;
}

function world() {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
    DatabaseSync: new (path: string) => Sqlite;
  };
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`create table messages (
    account_id text not null, deleted_at integer, from_address text, from_name text,
    auth_verdict text, date integer)`);
  const insert = sqlite.prepare(`insert into messages
    (account_id, deleted_at, from_address, from_name, auth_verdict, date) values (?, ?, ?, ?, ?, ?)`);
  const rows: [string, string, number][] = [
    ["first@example.test", "Ada", BASE],
    ["first@example.test", "\t", BASE + 1],
    ["second@example.test", "Ben", BASE + 2],
    ["second@example.test", "Bob", BASE + 3],
  ];
  for (const [address, name, date] of rows) insert.run("a", null, address, name, "pass", date);
  const render = new SQLiteSyncDialect();
  let calls = 0;
  const db = brandDialect({
    all: async (statement: SQL) => {
      calls += 1;
      const { sql: text, params } = render.sqlToQuery(statement);
      const prepared = sqlite.prepare(text);
      prepared.setReturnArrays(true);
      return prepared.all(...params);
    },
  }, "sqlite");
  const ctx = {
    db,
    accountId: "a",
    userId: null,
    requestId: "nameballot",
    now: () => new Date(BASE),
  };
  return { ctx, calls: () => calls, close: () => sqlite.close() };
}

describe("the sender directory's name ranking", () => {
  it("keeps a sender's real name when their latest header carries only tabs", async () => {
    const w = world();
    try {
      const out = await new SearchService().search(w.ctx as never, { q: "", parts: "senders" });
      const byAddress = new Map(out.senders.map((s) => [s.address, s]));
      expect(byAddress.get("first@example.test")).toEqual({
        address: "first@example.test", name: "Ada", count: 2, lastAt: BASE + 1,
      });
      expect(byAddress.get("second@example.test")).toEqual({
        address: "second@example.test", name: "Bob", count: 2, lastAt: BASE + 3,
      });
      expect(out.total).toBe(4);
      expect(w.calls(), "the directory read the store more than once").toBe(1);
    } finally {
      w.close();
    }
  });
});