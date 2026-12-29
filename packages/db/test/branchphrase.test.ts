import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { eszettForms } from "../src/dialect/index.js";
import { ftsFoldedQueryOf } from "../src/dialect/sqlite.js";

/** The small node:sqlite database the sister test uses, closed after each probe. */
type Local = {
  exec(sql: string): void;
  prepare(sql: string): { all(...p: unknown[]): unknown[]; run(...p: unknown[]): unknown };
  close(): void;
};
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (path: string) => Local };

/** One table as the device store declares one, holding the three letters in the order they arrive. */
function seeded(): Local {
  const db = new DatabaseSync(":memory:");
  db.exec("create virtual table t using fts5(x, tokenize='porter unicode61 remove_diacritics 2')");
  for (const x of [
    "Sparkasse Düsseldorf Schlossstraße",
    "Sparkasse Düsseldorf Schlossstrasse",
    "Sparkasse Düsseldorf Schadowstraße",
  ]) {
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

describe("a pasted branch address in a quoted search", () => {
  it("finds the exact pasted row beside the ss spelling, leaving the other street out", () => {
    const db = seeded();
    try {
      expect(ask(db, '"Sparkasse Düsseldorf Schlossstraße"')).toEqual([1, 2]);
    } finally {
      db.close();
    }
  });

  it("keeps the one-word phrase and the four forms as they are", () => {
    const db = seeded();
    try {
      expect(ask(db, '"Schlossstraße"')).toEqual([1, 2]);
    } finally {
      db.close();
    }
    const forms = eszettForms("Schlossstraße");
    expect(new Set(forms).size).toBe(4);
    expect(forms[0]).toBe("Schlossstrasse");
  });

  it("adds the long pasted phrase once, on top of the eight generated forms", () => {
    const forms = eszettForms('"Sparkasse Düsseldorf Schlossstraße"');
    expect(forms.filter((f) => f === '"Sparkasse Düsseldorf Schlossstraße"')).toHaveLength(1);
    expect(forms).toHaveLength(9);
  });
});