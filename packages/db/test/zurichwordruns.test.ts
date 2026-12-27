import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { partOperandsOf, partWordsOf } from "../src/dialect/index.js";
import { ftsQueryOf } from "../src/dialect/sqlite.js";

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
  for (const x of ["Büro Zürich", "Bu ro Zu rich", "Zürich", "Büro"]) db.prepare("insert into t(x) values (?)").run(x);
  return db;
}

/** The rowids the query's one built match reads, in row order. */
function ask(db: Local, q: string): number[] {
  return db
    .prepare("select rowid from t where t match ? order by rowid")
    .all(ftsQueryOf(q).match!)
    .map((r) => Number((r as { rowid: number }).rowid));
}

describe("Büro Zürich typed with decomposed umlauts", () => {
  it("reads a decomposed umlaut as the composed one in a match", () => {
    const db = seeded();
    try {
      for (const form of ["NFC", "NFD"] as const) {
        const buro = "Büro".normalize(form);
        const zurich = "Zürich".normalize(form);
        expect(ask(db, buro), form).toEqual([1, 4]);
        expect(ask(db, zurich), form).toEqual([1, 3]);
        expect(ask(db, `${buro} ${zurich}`), form).toEqual([1]);
      }
    } finally {
      db.close();
    }
  });

  it("reads a decomposed umlaut in an excluded operand", () => {
    const db = seeded();
    try {
      // Composed Zürich, decomposed Büro behind the minus: the first row holds both words.
      expect(ask(db, `Zürich - ${"Büro".normalize("NFD")}`)).toEqual([3]);
    } finally {
      db.close();
    }
  });

  it("splits the pair into two whole words, not four run halves", () => {
    const q = "Büro Zürich".normalize("NFD");
    expect(partWordsOf(q)).toEqual(["Büro", "Zürich"]);
    expect(partOperandsOf(q)).toEqual([[0], [1]]);
  });
});