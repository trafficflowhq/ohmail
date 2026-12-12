import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { SQLITE_JOURNAL } from "@ohmail/db-mail/sqlite-journal";
import { migrateSqlite } from "../src/sqlite-migrate.js";

/**
 * ACTION'S TWO ENTRIES (Needs action in code), both unreleased: 0249 holds the four outcomes Action closes a
 * lift with (`done`, `not_action`, `off`, `moved`) and no retired column, and a device store migrated through
 * 0249 gains what 0250 adds (the Screened out switch, the matter key, the signature read at intake). The two
 * were edited in place before any release shipped them; once one ships, it is never edited again.
 */
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (path: string, options?: { enableForeignKeyConstraints?: boolean }) => {
    exec(sql: string): void;
    prepare(sql: string): { all(...params: unknown[]): unknown[] };
  };
};

const textOf = (path: string) => readFileSync(new URL(`../../db-mail/${path}`, import.meta.url), "utf8");

describe("Needs action's columns reach a store that applied 0249 first", () => {
  it("0249 holds Action's four outcomes and no retired column, in both twins", () => {
    for (const twin of ["drizzle/0249_needs_action.sql", "drizzle-sqlite/0249_needs_action.sql"]) {
      const text = textOf(twin);
      expect(text, twin).toContain(`IN ('done', 'not_action', 'off', 'moved')`);
      expect(text, twin).not.toContain("not_important");
      expect(text, twin).not.toContain("streak_spent");
    }
  });

  it("a device store refuses an outcome Action does not have", async () => {
    const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
    await migrateSqlite({
      run: async (s: string) => { db.exec(s); },
      all: async <T,>(s: string) => db.prepare(s).all() as T[],
    }, SQLITE_JOURNAL);
    // The letter's own row is not the point here: its key is checked by the CHECK alone.
    db.exec("PRAGMA foreign_keys = OFF");
    const insert = (outcome: string) => db.exec(
      `insert into needs_action_letters (message_id, account_id, domain, verdict, outcome) values ('m-${outcome}', 'a', 'd', 'yes', '${outcome}')`,
    );
    for (const outcome of ["done", "not_action", "off", "moved"]) expect(() => insert(outcome), outcome).not.toThrow();
    expect(() => insert("not_important")).toThrow();
  });

  it("a device store migrated through 0249, then upgraded, holds the matter, the signature and the switch", async () => {
    const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
    const target = {
      run: async (s: string) => { db.exec(s); },
      all: async <T,>(s: string) => db.prepare(s).all() as T[],
    };
    const through = SQLITE_JOURNAL.findIndex((e) => e.name === "0249_needs_action.sql");
    await migrateSqlite(target, SQLITE_JOURNAL.slice(0, through + 1));
    const applied = await migrateSqlite(target, SQLITE_JOURNAL);
    expect(applied).toContain("0250_needs_action_matter.sql");
    const columns = (table: string) => (db.prepare(`pragma table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
    expect(columns("needs_action_letters")).toEqual(expect.arrayContaining(["matter", "signature"]));
    expect(columns("account_settings")).toContain("needs_action_screened_at");
    const indexes = (db.prepare("pragma index_list(needs_action_letters)").all() as { name: string }[]).map((i) => i.name);
    expect(indexes).toContain("needs_action_letters_account_matter_idx");
  });

  it("adds the Off operation to a store upgraded from the previous journal", async () => {
    const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
    const target = {
      run: async (s: string) => { db.exec(s); },
      all: async <T,>(s: string) => db.prepare(s).all() as T[],
    };
    const through = SQLITE_JOURNAL.findIndex((e) => e.name === "0250_needs_action_matter.sql");
    await migrateSqlite(target, SQLITE_JOURNAL.slice(0, through + 1));
    const off = SQLITE_JOURNAL.slice(0, through + 2);
    expect(await migrateSqlite(target, off)).toEqual(["0251_needs_action_off.sql"]);
    expect(db.prepare("select needs_action_off from account_settings").all()).toEqual([]);
    expect(await migrateSqlite(target, off)).toEqual([]);

    db.exec("PRAGMA foreign_keys = OFF");
    db.exec(`insert into outbound_sends (id, account_id, idempotency_key, minted_message_id, status, created_at)
      values ('held', 'account', 'attempt', 'message', 'unverified', 1)`);
    const recovery = SQLITE_JOURNAL.slice(0, through + 3);
    expect(await migrateSqlite(target, recovery)).toEqual(["0252_send_recovery.sql"]);
    expect(db.prepare("select status, held_at, rechecked_at from outbound_sends where id = 'held'").all())
      .toEqual([{ status: "unverified", held_at: null, rechecked_at: null }]);
    await migrateSqlite(target, SQLITE_JOURNAL);
    expect(await migrateSqlite(target, SQLITE_JOURNAL)).toEqual([]);
  });
});
