import { createRequire } from "node:module";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import { partOperandsOf, pgDialect, sqliteDialect } from "../src/dialect/index.js";

type Sqlite = {
  exec(sql: string): void;
  prepare(sql: string): { all(...p: unknown[]): { rowid: number }[]; run(...p: unknown[]): unknown };
  close(): void;
};
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (path: string) => Sqlite };

/** The eight full-text tables of the store, empty, as the part arm reads them. */
const TABLES = [
  "messages_fts", "messages_part_fts", "message_bodies_fts", "message_bodies_part_fts",
  "message_people_fts", "message_files_fts", "message_files_part_fts", "stopwords_fts",
] as const;

/** Three letters: one holds each typed word in a different part, one in both, one only in its subject. */
const LETTERS = [
  { subject: "lantern", body: "overview" },
  { subject: "lantern overview", body: "" },
  { subject: "lantern", body: "over" },
] as const;

function store(): Sqlite {
  const db = new DatabaseSync(":memory:");
  for (const t of TABLES) db.exec(`create virtual table ${t} using fts5(x)`);
  for (const l of LETTERS) {
    for (const t of ["messages_fts", "messages_part_fts"] as const) db.prepare(`insert into ${t}(x) values (?)`).run(l.subject);
    for (const t of ["message_bodies_fts", "message_bodies_part_fts"] as const) db.prepare(`insert into ${t}(x) values (?)`).run(l.body);
  }
  return db;
}

/** The rowids the part arm's two readings answer together over the joined store. */
function found(db: Sqlite, q: string): number[] {
  const arms = sqliteDialect().search.partWords(q);
  expect(arms, "the part arm answers").not.toBeNull();
  const compiler = new SQLiteSyncDialect();
  const ids = new Set<number>();
  for (const arm of [arms!.head, arms!.text]) {
    const compiled = compiler.sqlToQuery(arm.pred);
    for (const row of db.prepare("select m.rowid from messages_fts m join message_bodies_fts b on b.rowid=m.rowid where " + compiled.sql).all(...compiled.params)) ids.add(row.rowid);
  }
  return [...ids].sort((a, b) => a - b);
}

describe("a stopword that starts a longer word in the letter's other part", () => {
  it("splits the kept words of the one positive group into two operands", () => {
    expect(partOperandsOf("lante over")).toEqual([[0], [1]]);
    expect(sqliteDialect().search.partWords("lante over")?.across).toBe(true);
    expect(pgDialect().search.partWords("lante over")?.across).toBe(true);
  });

  it("finds the letter whose two parts each hold one typed word", () => {
    const db = store();
    try {
      expect(found(db, "lante over")).toEqual([1, 2]);
    } finally {
      db.close();
    }
  });

  it("control: a typed prefix past the stopword reads the same words and finds the same letters", () => {
    expect(partOperandsOf("lante overvi")).toEqual([[0], [1]]);
    const db = store();
    try {
      expect(found(db, "lante overvi")).toEqual([1, 2]);
    } finally {
      db.close();
    }
  });
});