import { createRequire } from "node:module";
import { sql, type SQL } from "drizzle-orm";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { expect, it } from "vitest";
import { sqliteDialect } from "../src/dialect/index.js";

type Sqlite = { exec(sql: string): void; prepare(sql: string): { all(...p: unknown[]): unknown[] }; close(): void };
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (path: string) => Sqlite };

const subjects = [
  "STRAẞE.pdf", "Straße.pdf", "STRASSE.pdf", "StrasseXpdf", "STRASSE.PDF",
  "κοσ.pdf", "κος.pdf", "ΚΟΣ.pdf",
];

/** An in-memory store shaped like the device one: part tables in lockstep with the head columns. */
function store(): Sqlite {
  const db = new DatabaseSync(":memory:");
  for (const t of ["messages_part_fts", "message_people_fts", "message_bodies_part_fts", "message_files_part_fts"]) {
    db.exec(`create virtual table ${t} using fts5(x)`);
  }
  db.exec("create table m(id, subject, from_name, from_address, to_addresses, cc_addresses)");
  db.exec("create table b(text)");
  db.exec("create table s(terms)");
  db.exec("create table attachments(message_id, filename)");
  db.exec("insert into b(text) values ('')");
  db.exec("insert into s(terms) values ('')");
  subjects.forEach((subject, id) => {
    db.prepare("insert into m(id, subject, from_name, from_address, to_addresses, cc_addresses) values (?, ?, '', '', '', '')").run(id, subject);
    db.prepare("insert into messages_part_fts(x) values (?)").run(subject);
  });
  return db;
}

/** The ids the words arm's predicate keeps, over that store, for one query. */
function idsFor(db: Sqlite, query: string): number[] {
  const pred = sqliteDialect().search.words(query).text.pred;
  const { sql: text, params } = new SQLiteSyncDialect().sqlToQuery(pred as SQL);
  return (db.prepare(`select id from m, b, s where ${text} order by id`).all(...params) as { id: number }[]).map((r) => r.id);
}

it("finds a street word written with sharp s and with sigma in both spellings", () => {
  const db = store();
  try {
    expect(idsFor(db, "strasse.pdf")).toEqual([0, 1, 2, 4]);
    expect(idsFor(db, "κος.pdf")).toEqual([5, 6, 7]);
    expect(idsFor(db, "κοσ.pdf")).toEqual([5, 6, 7]);
  } finally {
    db.close();
  }
});