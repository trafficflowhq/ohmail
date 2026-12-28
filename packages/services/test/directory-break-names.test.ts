import { createRequire } from "node:module";
import type { SQL } from "drizzle-orm";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import { brandDialect } from "@trafficflow/db/dialect";
import { SearchService } from "../src/search-service.js";

/**
 * A header whose name is only invisible break controls (zero width space, word joiner, discretionary
 * hyphen) shows nothing on screen and must count as blank, so the sender's real name wins the ballot.
 * A break inside a name stays: it changes the letters.
 */

const BASE = 1_770_000_000_000;

const ZERO_WIDTH = String.fromCharCode(0x200b);
const WORD_JOINER = String.fromCharCode(0x2060);
const SOFT_HYPHEN = String.fromCharCode(0x00ad);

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
    ["first@example.test", ZERO_WIDTH, BASE + 1],
    ["second@example.test", "Ada", BASE],
    ["second@example.test", WORD_JOINER + SOFT_HYPHEN, BASE + 1],
    ["third@example.test", "Ada", BASE],
    ["third@example.test", "Ben", BASE + 1],
    ["fourth@example.test", "Ada", BASE],
    ["fourth@example.test", `Jo${ZERO_WIDTH}n`, BASE + 1],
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
    requestId: "directory-break-names",
    now: () => new Date(BASE),
  };
  return { ctx, close: () => sqlite.close() };
}

describe("the sender directory sees past invisible name breaks", () => {
  it("lets breaks alone hide a real name and keeps breaks inside one", async () => {
    const w = world();
    try {
      const out = await new SearchService().search(w.ctx as never, { q: "", parts: "senders" });
      expect(out.senders).toHaveLength(4);
      const byAddress = new Map(out.senders.map((s) => [s.address, s]));
      for (const address of ["first@example.test", "second@example.test"]) {
        expect(byAddress.get(address)).toEqual({
          address, name: "Ada", count: 2, lastAt: BASE + 1,
        });
      }
      expect(byAddress.get("third@example.test")).toEqual({
        address: "third@example.test", name: "Ben", count: 2, lastAt: BASE + 1,
      });
      expect(byAddress.get("fourth@example.test")).toEqual({
        address: "fourth@example.test", name: `Jo${ZERO_WIDTH}n`, count: 2, lastAt: BASE + 1,
      });
    } finally {
      w.close();
    }
  });
});