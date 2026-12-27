import { describe, expect, it } from "vitest";
import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { pgDialect } from "../src/dialect/index.js";

/**
 * SHORT ZONE NAMES RESOLVE BEFORE THEY BIND. PostgreSQL reads "CET" and "PST" as fixed offsets, but
 * Intl reads them as zones that observe summer time — so the month a June evening in Brussels or a
 * July morning in Los Angeles counts in must come from Intl's name, not the short name verbatim.
 * Regional names and offsets keep their own binding: a slash stays text, "+05:30" stays an interval.
 */
function fakeDb(responses: unknown[][]) {
  const statements: { sql: string; params: unknown[] }[] = [];
  let index = 0;
  return {
    statements,
    execute: async (statement: SQL) => {
      statements.push(new PgDialect().sqlToQuery(statement));
      return responses[index++] ?? [];
    },
  };
}

/** The policy check answered, then an empty grouped read — the shape every case starts from. */
const policyOn = () => fakeDb([[[true]], []]);

/** The resolved zone name Intl gives this runtime for the short name. */
const resolved = (zone: string) => new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone;

async function secondQuery(zone: string) {
  const db = policyOn();
  const rows = await pgDialect().lockedMonths(db, sql`m.date`, sql`true`, zone);
  expect(rows).toEqual([]);
  expect(db.statements).toHaveLength(2);
  return db.statements[1]!;
}

describe("locked months count summer mail in the month history opens", () => {
  it("CET binds the name Intl resolves, read as text", async () => {
    const query = await secondQuery("CET");
    expect(query.params).toEqual([resolved("CET")]);
    expect(query.sql).toContain("::text");
    expect(query.params[0]).toBe("Europe/Brussels");
  });

  it("PST binds the name Intl resolves, read as text", async () => {
    const query = await secondQuery("PST");
    expect(query.params).toEqual([resolved("PST")]);
    expect(query.sql).toContain("::text");
    expect(query.params[0]).toBe("America/Los_Angeles");
  });

  it("a regional name stays text with its one parameter", async () => {
    const db = policyOn();
    expect(await pgDialect().lockedMonths(db, sql`m.date`, sql`true`, "Europe/Zurich")).toEqual([]);
    expect(db.statements).toHaveLength(2);
    expect(db.statements[1]!.params).toEqual(["Europe/Zurich"]);
    expect(db.statements[1]!.sql).toContain("::text");
  });

  it("an offset stays an interval with its one parameter", async () => {
    const db = policyOn();
    expect(await pgDialect().lockedMonths(db, sql`m.date`, sql`true`, "+05:30")).toEqual([]);
    expect(db.statements).toHaveLength(2);
    expect(db.statements[1]!.params).toEqual(["+05:30"]);
    expect(db.statements[1]!.sql).toContain("::interval");
  });
});