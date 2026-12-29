import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb } from "@trafficflow/db/testing";
import {
  drafts, mailboxes, messages, threads, workflowRuns, workflows, type RefundObligation, type RefundObligationPort, type SpendPort, type Tx,
} from "@trafficflow/db";
import { WorkflowExecutor, type DraftInput, type DraftPort, type WorkflowRunRow } from "@trafficflow/core";
import { fakeSpendPort } from "./helpers/spend-port-fake.js";

/** A reply a workflow drafts lands in Drafts like one asked for by hand, and is held to the same: it is no received letter. */
const NOW = new Date("2026-07-28T12:00:00Z");
const THANKS = "Dear Ms Lindner Thank you for the clear explanation of the new terms, everything is settled now. Kind regards Moritz Vogt";

function drafter(...bodies: string[]): DraftPort & { asked: DraftInput[] } {
  const asked: DraftInput[] = [];
  return { asked, async draft(input) {
    asked.push(input);
    return { subject: "Re: Terms", body: bodies[Math.min(asked.length, bodies.length) - 1]!, rationale: "" };
  } };
}

async function run(port: DraftPort, money: { credits?: SpendPort; consentRefunds?: RefundObligationPort } = {}) {
  const db = await makeTestDb();
  const accountId = randomUUID();
  const [mailbox] = await db.insert(mailboxes).values({ accountId, provider: "imap", address: "s.lindner@office.example" }).returning();
  const [thread] = await db.insert(threads).values({ accountId, subject: "Terms" }).returning();
  const letter = async (fromAddress: string, snippet: string, seconds: number) => {
    const [row] = await db.insert(messages).values({
      accountId, mailboxId: mailbox!.id, threadId: thread!.id, bodyHash: "h", dedupKey: randomUUID(), subject: "Terms", fromAddress,
      fromName: fromAddress.startsWith("m.vogt") ? "Moritz Vogt" : null, snippet, date: new Date(NOW.getTime() + seconds * 1000),
      nativeLocator: { folder: "INBOX", ref: "1:5" },
    }).returning();
    return row!.id;
  };
  await letter("s.lindner@office.example", "The terms start with the signature.", 1);
  const messageId = await letter("m.vogt@club.example", THANKS, 2);
  const steps = [{ tool: "draft_reply" as const, args: { messageId } }];
  const [workflow] = await db.insert(workflows).values({ accountId, name: "wf", enabled: true, steps, trigger: { kind: "manual" } }).returning();
  const [row] = await db.insert(workflowRuns)
    .values({ accountId, workflowId: workflow!.id, status: "running", trigger: { kind: "manual" } }).returning();
  const claimed: WorkflowRunRow = { id: row!.id, accountId, workflowId: workflow!.id, stepCursor: row!.stepCursor, status: "running" };
  const outcome = await new WorkflowExecutor().runOne({ db: db as unknown as Tx, drafter: port, now: () => NOW, ...money }, claimed);
  return { outcome, stored: await db.select({ body: drafts.body }).from(drafts).where(eq(drafts.accountId, accountId)) };
}

describe("a workflow's drafted reply", () => {
  it("is asked for once more where it is the letter, and the second one is stored", async () => {
    const port = drafter(THANKS, "You are welcome.");
    const { outcome, stored } = await run(port);
    expect(outcome.status).toBe("succeeded");
    expect(stored).toEqual([{ body: "You are welcome." }]);
    expect(port.asked.map((input) => input.repeated)).toEqual([undefined, true]);
    expect(port.asked[0]!.context.threadMessages).toMatchObject([{ from: "s.lindner@office.example", writtenByOwner: true }]);
  });

  it("ends the run as a declined draft where the letter comes back twice, and stores nothing", async () => {
    const port = drafter(THANKS);
    const { outcome, stored } = await run(port);
    expect(outcome).toMatchObject({ status: "failed", reason: "model_declined" });
    expect(port.asked).toHaveLength(2);
    expect(stored).toEqual([]);
  });

  it.each([
    ["the letter twice", drafter(THANKS), "model_declined"],
    ["a model that cannot be reached", { draft: async () => { throw new Error("connection closed"); } } as DraftPort, "error"],
  ])("owes the credits where they cannot be given back at once, and only then: %s", async (_name, port, reason) => {
    for (const lost of [true, false]) {
      const credits = fakeSpendPort();
      if (lost) credits.releasesAreLost();
      const owed: RefundObligation[] = [];
      const settled: string[] = [];
      const consentRefunds: RefundObligationPort = {
        owe: async (debt) => { owed.push(debt); }, settle: async (_accountId, attempt) => { settled.push(attempt); },
      };
      const { outcome } = await run(port, { credits, consentRefunds });
      expect(outcome).toMatchObject({ status: "failed", reason });
      expect(credits.spends).toHaveLength(1);
      expect(owed).toMatchObject([{ action: "workflow", reason: "drafter_failed" }]);
      expect(settled).toEqual(lost ? [] : [owed[0]!.attempt]);
    }
  });
});
