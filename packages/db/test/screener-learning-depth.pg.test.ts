import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq } from "drizzle-orm";
import { accounts, mailboxes, messages } from "@trafficflow/db";
import { schema } from "@trafficflow/db/cloud";
import { brandDialect, carryDialect } from "@trafficflow/db/dialect";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { recordScreenerChoice } from "../src/screener-learning-choice.js";
import { changeScreenerLearning, readScreenerLearning } from "../src/screener-learning.js";

const PG_UP = await realPgAvailable();
const accountId = randomUUID();
const mailboxId = randomUUID();
const messageId = randomUUID();
const decisionId = randomUUID();
const now = new Date("2026-12-03T10:15:00Z");

let client: ReturnType<typeof postgres>;
let db: ReturnType<typeof drizzle<typeof schema>>;

describe.skipIf(!PG_UP)("Screener learner evidence on Postgres", () => {
  beforeAll(async () => {
    await runMigrations(PG_TEST_URL);
    client = postgres(PG_TEST_URL, { max: 2, onnotice: () => {} });
    db = brandDialect(drizzle(client, { schema }), "pg");
    await db.insert(accounts).values({ id: accountId });
    await db.insert(mailboxes).values({ id: mailboxId, accountId, provider: "imap", address: "mailbox@example.test" });
    await db.insert(messages).values({
      id: messageId, accountId, mailboxId, bodyHash: "fixture", dedupKey: "learner-depth",
      subject: "Your invoice", fromAddress: "billing@company.example", fromName: "Company Billing",
      authVerdict: "aligned", date: now, createdAt: now,
    });
  }, 120_000);

  afterAll(async () => {
    await db.delete(messages).where(eq(messages.id, messageId));
    await db.delete(mailboxes).where(eq(mailboxes.id, mailboxId));
    await db.delete(accounts).where(eq(accounts.id, accountId));
    await client.end({ timeout: 5 });
  });

  it("persists sender, domain, and authentication evidence with the learned choice", async () => {
    await readScreenerLearning(db, { accountId, mailboxId }, now);
    await changeScreenerLearning(db, { accountId, mailboxId }, { kind: "notice" }, now);
    await db.transaction(tx => recordScreenerChoice(carryDialect(db, tx), { accountId, mailboxId }, {
      messageId, decisionId, actionId: randomUUID(), chosen: "ohmail/Receipts", at: now,
    }));
    const state = await readScreenerLearning(db, { accountId, mailboxId }, now);
    expect(state?.lessons).toEqual([expect.objectContaining({
      topic: "invoice", chosen: "ohmail/Receipts", authVerdict: "aligned",
      senderName: "Company Billing", senderKey: expect.stringMatching(/^[a-f0-9]{64}$/),
      domainKey: expect.stringMatching(/^[a-f0-9]{64}$/),
    })]);
  });
});
