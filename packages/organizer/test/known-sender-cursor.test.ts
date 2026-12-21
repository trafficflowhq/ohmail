import { describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { instancesAfter } from "../src/known-sender-backfill.js";

/**
 * THE WALK'S CURSOR BINDS NO BIGINT. The phone's SQLite binding takes text, numbers, null, booleans and
 * blobs and refuses a bigint, so a raw one failed the walk's second page there, every hour, before its
 * cursor could move. The epoch is bound as its decimal text and cast in the statement, on every store.
 */
describe("the known-sender walk's cursor", () => {
  for (const [store, dialect] of [
    ["server", new PgDialect()],
    ["device", new SQLiteSyncDialect()],
  ] as const) {
    it(`binds the epoch as text and the uid as a number on the ${store} store`, () => {
      const q = dialect.sqlToQuery(instancesAfter("4294967296", 4000000000));
      expect(q.params.map((p) => typeof p)).toEqual(["string", "number"]);
      expect(q.params[0]).toBe("4294967296");
      expect(q.sql).toContain("cast(");
    });
  }
});
