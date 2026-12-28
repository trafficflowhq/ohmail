import { createRequire } from "node:module";
import { sql, type SQL } from "drizzle-orm";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { expect, it } from "vitest";
import { sqliteDialect } from "../src/dialect/index.js";

type Sqlite = { exec(sql: string): void; prepare(sql: string): { all(...p: unknown[]): unknown[]; run(...p: unknown[]): void }; close(): void };
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (path: string) => Sqlite };

/** Six bodies in id order: a version number, then decimals alone and beside punctuation. */
const bodies = [
  "Release 2.3.14",
  "Budget 3.14.",
  "Release 3.14.2",
  "Price 13.14",
  "Budget 3.14",
  "3.14!",
];

/** One letter per body, part tables in lockstep; head, people and file tables stay empty. */
function store(extra?: string): Sqlite {
  const db = new DatabaseSync(":memory:");
  for (const t of ["messages_part_fts", "message_people_fts", "message_bodies_part_fts", "message_files_part_fts"]) {
    db.exec(`create virtual table ${t} using fts5(x)`);
  }
  db.exec("create table m(id, subject, from_name, from_address, to_addresses, cc_addresses)");
  db.exec("create table b(text)");
  db.exec("create table s(terms)");
  db.exec("create table attachments(message_id, filename)");
  db.exec("insert into s(terms) values ('')");
  for (const [i, text] of [...bodies, ...(extra === undefined ? [] : [extra])].entries()) {
    db.prepare("insert into m(id, subject, from_name, from_address, to_addresses, cc_addresses) values (?, 'Memo', '', '', '', '')").run(i);
    db.prepare("insert into b(text) values (?)").run(text);
    db.prepare("insert into message_bodies_part_fts(x) values (?)").run(text);
  }
  return db;
}

/** The ids the words arm's text predicate keeps over that store, for one query. */
function idsFor(db: Sqlite, query: string): number[] {
  const pred = sqliteDialect().search.words(query).text.pred;
  const { sql: text, params } = new SQLiteSyncDialect().sqlToQuery(pred as SQL);
  const rows = db.prepare(`select id from m, b, s where m.rowid = b.rowid and ${text} order by id`).all(...params) as { id: number }[];
  return rows.map((r) => r.id);
}

it("keeps a decimal that stands alone and lets a version number go", () => {
  const db = store();
  try {
    expect(idsFor(db, "3.14")).toEqual([1, 4, 5]);
  } finally {
    db.close();
  }
});

it("still finds the number when a letter opens with the dot before it", () => {
  const db = store("Note .3.14!");
  try {
    // One select over the seventh body: only id zero leaves the answer.
    expect(idsFor(db, "3.14")).toEqual([1, 4, 5, 6]);
  } finally {
    db.close();
  }
});