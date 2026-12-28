import { createRequire } from "node:module";
import type { SQL } from "drizzle-orm";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import { brandDialect } from "@trafficflow/db/dialect";
import { SearchService } from "../src/search-service.js";

/**
 * JavaScript's trim also drops non-breaking spaces and other unicode whitespace; SQLite's trim
 * knows only ASCII blanks. A latest header holding just such a character must still lose the
 * ballot to the sender's real name, with every count and the latest date kept as they are.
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
    ["first@example.test", "\u00a0", BASE + 1],
    ["first@example.test", "\u202f", BASE + 2],
    ["second@example.test", "Ben", BASE + 3],
    ["second@example.test", "Bob", BASE + 4],
  ];
  for (const [address, name, date] of rows) insert.run("a", null, address, name, "pass", date);
  const render = new SQLiteSyncDialect();
  const db = brandDialect({
    all: async (statement: SQL) => {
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
    requestId: "senderwhitespace",
    now: () => new Date(BASE),
  };
  return { ctx, close: () => sqlite.close() };
}

describe("the sender directory trims as JavaScript trims", () => {
  it("keeps the real name when newer headers hold only unicode whitespace", async () => {
    const w = world();
    try {
      const out = await new SearchService().search(w.ctx as never, { q: "", parts: "senders" });
      const byAddress = new Map(out.senders.map((s) => [s.address, s]));
      expect(byAddress.get("first@example.test")).toEqual({
        address: "first@example.test", name: "Ada", count: 3, lastAt: BASE + 2,
      });
    } finally {
      w.close();
    }
  });

  it("keeps a name that beats an earlier one only on time", async () => {
    const w = world();
    try {
      const out = await new SearchService().search(w.ctx as never, { q: "", parts: "senders" });
      const byAddress = new Map(out.senders.map((s) => [s.address, s]));
      expect(byAddress.get("second@example.test")).toEqual({
        address: "second@example.test", name: "Bob", count: 2, lastAt: BASE + 4,
      });
    } finally {
      w.close();
    }
  });
});