import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { ftsFoldedQueryOf } from "../src/dialect/sqlite.js";

/** The small node:sqlite database the sister test uses, closed after each probe. */
type Local = {
  exec(sql: string): void;
  prepare(sql: string): { all(...p: unknown[]): unknown[]; run(...p: unknown[]): unknown };
  close(): void;
};
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (path: string) => Local };

/** One table as the device store declares one, holding the four probes in the order they are asked of. */
function seeded(): Local {
  const db = new DatabaseSync(":memory:");
  db.exec("create virtual table t using fts5(x, tokenize='porter unicode61 remove_diacritics 2')");
  for (const x of ["straße nord", "strasse nord", "straße schloss", "strasse schloß"]) {
    db.prepare("insert into t(x) values (?)").run(x);
  }
  return db;
}

/** The rowids the query's built match reads, in row order. */
function ask(db: Local, q: string): number[] {
  return db
    .prepare("select rowid from t where t match ? order by rowid")
    .all(ftsFoldedQueryOf(q).match!)
    .map((r) => Number((r as { rowid: number }).rowid));
}

describe("excluding one street spelling", () => {
  it("folds the positive word both ways while the exclusion stays literal", () => {
    const db = seeded();
    try {
      expect(ask(db, "strasse -schloss")).toEqual([1, 2, 4]);
      expect(ask(db, 'straße -"schloß"')).toEqual([1, 2, 3]);
    } finally {
      db.close();
    }
  });

  it("keeps the excluded spelling out of every form", () => {
    const db = seeded();
    try {
      expect(ask(db, "strasse -nord")).toEqual([3, 4]);
    } finally {
      db.close();
    }
  });
});