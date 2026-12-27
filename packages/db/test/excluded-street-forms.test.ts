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

/** One table as the device store declares one, holding the three probes in the order they are asked of. */
function seeded(): Local {
  const db = new DatabaseSync(":memory:");
  db.exec("create virtual table t using fts5(x, tokenize='porter unicode61 remove_diacritics 2')");
  for (const x of ["plan alte strasse", "plan alte straße", "plan neu"]) {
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

describe("a query that excludes a street spelling", () => {
  it("keeps each excluded spelling out of the other forms", () => {
    const db = seeded();
    try {
      // The excluded spelling is quoted; the other form must not sneak in as a separate query.
      expect(ask(db, 'plan -"alte strasse"')).toEqual([2, 3]);
      // The exclusion wrapped in parentheses still reaches the tokenizer as one negated word.
      expect(ask(db, "plan (-straße)")).toEqual([1, 3]);
      // A doubled dash excludes nothing, so the fold runs and both spellings read.
      expect(ask(db, "--strasse")).toEqual([1, 2]);
    } finally {
      db.close();
    }
  });

  it("holds the bare exclusion and the plain query as they are", () => {
    const db = seeded();
    try {
      expect(ask(db, "plan -strasse")).toEqual([2, 3]);
      expect(ask(db, "plan")).toEqual([1, 2, 3]);
    } finally {
      db.close();
    }
  });
});