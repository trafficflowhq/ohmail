import { createRequire } from "node:module";
import { expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { sqliteDialect } from "../src/dialect/index.js";

const asSqlite = (f: ReturnType<typeof sql>): string => new SQLiteSyncDialect().sqlToQuery(f).sql;

/** The rendered month expression over a literal millisecond column, run on :memory: SQLite. */
function monthRows(values: Array<number | null>): Array<[string | null, number]> {
  const expression = asSqlite(sqliteDialect().monthBucket(sql.raw("ms")));
  const rows = values.map((v) => `(${v === null ? "NULL" : v})`).join(",");
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  try {
    const statement = db.prepare(
      `WITH v(ms) AS (VALUES ${rows}) SELECT ${expression} AS m, count(*) AS n FROM v GROUP BY 1 ORDER BY 1`,
    );
    return statement.all().map((row) => [row.m as string | null, row.n as number]);
  } finally {
    db.close();
  }
}

it("buckets milliseconds before and after the epoch into the right months", () => {
  const pairs = monthRows([-2678400001, -1, 0, 1, null]);
  expect(pairs).toEqual([
    [null, 1],
    ["1969-11", 1],
    ["1969-12", 1],
    ["1970-01", 2],
  ]);
});

it("matches each non-null instant's ISO month, zero and one staying in January", () => {
  const values = [-2678400001, -1, 0, 1];
  const expression = asSqlite(sqliteDialect().monthBucket(sql.raw("ms")));
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  try {
    const statement = db.prepare(
      `WITH v(ms) AS (VALUES ${values.map((v) => `(${v})`).join(",")}) SELECT ms, ${expression} AS m FROM v ORDER BY ms`,
    );
    const drawn = statement.all().map((row) => ({
      ms: row.ms as number,
      bucket: row.m,
      expected: new Date(row.ms as number).toISOString().slice(0, 7),
    }));
    expect(drawn.map((d) => d.bucket)).toEqual(drawn.map((d) => d.expected));
    expect(drawn.at(-2)!.bucket).toBe("1970-01");
    expect(drawn.at(-1)!.bucket).toBe("1970-01");
  } finally {
    db.close();
  }
});