import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { mailboxes, messages, needsActionLetters } from "@trafficflow/db";
import { makeTestDb } from "@trafficflow/db/testing";
import { makeDrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";

/**
 * THE SIGNATURE KEPT FOR NEEDS ACTION, written with its letter: a pending row never attempted, keyed by the
 * sender, holding the signature as read, and the letter's own authentication verdict untouched.
 */
const ACCOUNT = "00000000-0000-4000-8000-0000000000c1";
const MAILBOX = "00000000-0000-4000-8000-0000000000d1";

describe("a letter's signature kept for Needs action", () => {
  it("is born with the letter on a pending row, and nothing else changes", async () => {
    const db = await makeTestDb();
    await db.insert(mailboxes).values({
      id: MAILBOX,
      accountId: ACCOUNT,
      provider: "imap",
      address: "me@home.example",
      status: "connected",
    });
    const repo = makeDrizzleRepo(db as never);
    const kept = JSON.stringify([
      { d: "paperbird.example", s: "s1", a: "rsa-sha256", sub: false, h: "AA==", b: "AA==" },
    ]);
    const base = {
      senderCheck: null,
      accountId: ACCOUNT,
      mailboxId: MAILBOX,
      date: null,
      subject: "Your card was declined",
      fromAddress: "billing+7f3a@paperbird.example",
      authVerdict: "unavailable" as const,
      flags: { no_ai: false, no_forward: false, no_kb: false, priority: false },
    };
    const signed = await repo.insertMessage({
      ...base,
      canonical: { messageIdHeader: "a@paperbird.example", bodyHash: "h1" },
      dedupKey: "mid:<a@paperbird.example>",
      nativeLocator: { folder: "ohmail/Receipts", ref: "1:1" },
      needsActionSignature: kept,
    });
    const plain = await repo.insertMessage({
      ...base,
      canonical: { messageIdHeader: "b@paperbird.example", bodyHash: "h2" },
      dedupKey: "mid:<b@paperbird.example>",
      nativeLocator: { folder: "ohmail/Receipts", ref: "1:2" },
    });
    const rows = await db.select().from(needsActionLetters).where(eq(needsActionLetters.accountId, ACCOUNT));
    expect(rows).toEqual([
      expect.objectContaining({
        messageId: signed.id,
        verdict: "pending",
        attempts: 0,
        signature: kept,
        domain: "billing@paperbird.example",
      }),
    ]);
    expect(rows.some((r) => r.messageId === plain.id)).toBe(false);
    const [m] = await db
      .select({ auth: messages.authVerdict })
      .from(messages)
      .where(eq(messages.id, signed.id));
    expect(m!.auth).toBe("unavailable");
  });
});
