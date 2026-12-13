import { expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeTestDb } from "../src/testing.js";
import { recordAiUse, monthlyAiUses, type Tx } from "@trafficflow/db";

it("counts unmetered work by function for one account and calendar month", async () => {
  const db = (await makeTestDb()) as unknown as Tx;
  const id = randomUUID();
  const now = new Date();
  for (const action of ["action", "action", "draft", "screener"] as const)
    await recordAiUse(db, id, action);
  await recordAiUse(db, randomUUID(), "draft");
  expect(await monthlyAiUses(db, id, now)).toEqual({ action: 2, draft: 1, screener: 1 });
  now.setUTCMonth(now.getUTCMonth() + 1);
  expect(await monthlyAiUses(db, id, now)).toEqual({});
});

it("accepts only closed, nonnegative monthly aggregates from the billing service", async () => {
  const { readAiSpend } = await import("../src/monthly-ai.js");
  const amounts = { action: 2, screener: 3, draft: 15, classify_ingest: 5, workflow: 15, propose: 20 };
  expect(readAiSpend({ amounts, setup: 1 })).toEqual({ metered: true, amounts, setup: 1 });
  expect(readAiSpend({ amounts: { action: -1 }, setup: 0 })).toBeUndefined();
  expect(readAiSpend({ amounts: { unknown: 1 }, setup: 0 })).toBeUndefined();
});

it("keeps the allowance start and both check categories", async () => {
  const { readAiSpend } = await import("../src/monthly-ai.js");
  const since = new Date().toISOString();
  const amounts = { action: 2, actionStreams: 5, actionScreened: 1 };
  expect(readAiSpend({ amounts, setup: 0, since })).toEqual({ metered: true, amounts, setup: 0, since });
});
