import { describe, expect, it } from "vitest";
import { brandDialect } from "@trafficflow/db/dialect";
import type { Tx } from "@trafficflow/db";
import { runSenderNameBackfill } from "../src/sender-name-backfill.js";

/* The device store answers the header projections as JSON strings, the server store as jsonb
   arrays; the backfill must read both. One-row query stub, dry run only — no database. */

type StoreName = "sqlite" | "pg";

const ENC_FROM = JSON.stringify(["Mila <sender@host.invalid>"]);
const ENC_TO = JSON.stringify(["Jo <first-to@host.invalid>"]);
const ENC_CC = JSON.stringify(["Al <only-cc@host.invalid>"]);
const FILLED = { scanned: 1, fillable: 1, fromName: 1, toAddresses: 1, ccAddresses: 1, written: 0 };

function oneRowDb(store: StoreName, row: Record<string, unknown>): Tx {
  const stub: Record<string, () => unknown> = {
    select: () => stub,
    from: () => stub,
    innerJoin: () => stub,
    where: () => stub,
    orderBy: () => stub,
    limit: () => Promise.resolve([row]),
  };
  return brandDialect(stub, store) as unknown as Tx;
}

function candidateRow(hFrom: unknown, hTo: unknown, hCc: unknown): Record<string, unknown> {
  return { id: "m", accountId: "a", fromName: null, toEmpty: true, ccEmpty: true, hFrom, hTo, hCc };
}

function runOne(store: StoreName, row: Record<string, unknown>) {
  return runSenderNameBackfill({ db: oneRowDb(store, row), apply: false, maxRows: 1 });
}

describe("stored header arrays through the backfill", () => {
  it("fills every field from encoded header arrays on the device store", async () => {
    const result = await runOne("sqlite", candidateRow(ENC_FROM, ENC_TO, ENC_CC));
    expect(result).toMatchObject(FILLED);
  });

  it("fills every field from direct header arrays on the server store", async () => {
    const result = await runOne(
      "pg",
      candidateRow(
        ["Mila <sender@host.invalid>"],
        ["Jo <first-to@host.invalid>"],
        ["Al <only-cc@host.invalid>"],
      ),
    );
    expect(result).toMatchObject(FILLED);
  });

  it("fills only what is well-formed on the device store", async () => {
    const result = await runOne(
      "sqlite",
      candidateRow("not json at all", JSON.stringify("a single string, not an array"), ENC_CC),
    );
    expect(result).toMatchObject({ scanned: 1, fillable: 1, ccAddresses: 1, written: 0 });
    expect(result.fromName).toBe(0);
    expect(result.toAddresses).toBe(0);
  });

  it("never reinterprets a scalar as an array on the server store", async () => {
    const result = await runOne("pg", candidateRow(ENC_FROM, ENC_TO, ENC_CC));
    expect(result).toMatchObject({ scanned: 1, fillable: 0, written: 0 });
    expect(result.fromName).toBe(0);
    expect(result.toAddresses).toBe(0);
    expect(result.ccAddresses).toBe(0);
  });
});
