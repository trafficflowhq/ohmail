/**
 * The filing total is the account's, but the elsewhere report counts its own scope: the
 * decisions waiting for the holder's mailbox alone, and a mixed wire loses no mailbox.
 */
import { describe, expect, it } from "vitest";
import {
  deriveMailState,
  seedGrowth,
  type FilingFacts,
  type MailStateInputs,
  type MailboxFacts,
} from "../src/mail-state/mail-state.js";

const NOW = Date.parse("2026-09-08T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const noFiling: FilingFacts = {
  due: 0,
  deferred: 0,
  oldestPendingAt: null,
  nextAttemptAt: null,
  attempts: 0,
  lastRefusalClass: null,
  asOf: new Date(NOW).toISOString(),
  lastCycleAt: ago(20_000),
};
const mailbox = (over: Partial<MailboxFacts> = {}): MailboxFacts => ({
  id: "mb1",
  address: "person@example.invalid",
  status: "connected",
  errorCode: null,
  disabledReason: null,
  syncBlockedReason: null,
  syncBlockedSince: null,
  lastSyncAt: ago(30_000),
  initialImportCompletedAt: ago(600_000),
  createdAt: ago(900_000),
  ...over,
});
/** The reader install that holds the mailbox: its decisions wait for the named holder. */
const deskHolds = {
  organizerRole: "reader" as const,
  organizedBy: { kind: "local" as const, name: "Desk", since: ago(86_400_000) },
  organizerState: "held" as const,
  organizeConsentedAt: ago(86_400_000),
};
const inputs = (over: Partial<MailStateInputs> = {}): MailStateInputs =>
  ({
    sync: { bootstrapping: false, failures: 0, terminal: false, refused: false },
    failureStreak: 3,
    mailboxes: [mailbox()],
    mirrored: 495,
    growth: seedGrowth(495),
    freshness: { state: "current" as const, asOf: ago(30_000) },
    engineFreshness: { state: "current" as const, asOf: ago(30_000) },
    now: NOW,
    demo: false,
    scope: null,
    ...over,
  }) as MailStateInputs;

/** Desk holds "a" with the given filing facts; extra fields go on the mailbox itself. */
const deskMailbox = (f: Partial<FilingFacts>, over: Partial<MailboxFacts> = {}) =>
  mailbox({ id: "a", address: "one@example.invalid", filing: { ...noFiling, ...f }, ...deskHolds, ...over });
/** Desk holds "a" with one due decision; the second mailbox is given whole. */
const withDeskAnd = (other: Partial<MailboxFacts>) =>
  inputs({
    mailboxes: [deskMailbox({ due: 1 }), mailbox({ id: "b", address: "two@example.invalid", ...other })],
  });

describe("the filing total is the account's and the elsewhere report counts one mailbox", () => {
  it("the elsewhere report counts the holder's mailbox alone, not the account total", () => {
    // One decision waits for Desk, four are handled on the other side: the holder is owed one.
    const s = deriveMailState(withDeskAnd({ filing: { ...noFiling, due: 4 } }));
    expect(s.key).toBe("filing");
    expect(s.pending).toBe(5);
    expect(s.address).toBeNull();
    expect(s.filing).toMatchObject({ arm: "elsewhere", count: 1, deferred: 0 });
    expect(s.filing?.who?.mailboxId).toBe("a");
  });

  it("a legacy count on the other mailbox states the same total and the same report", () => {
    const s = deriveMailState(withDeskAnd({ pendingMoves: 4 }));
    expect(s.key).toBe("filing");
    expect(s.pending).toBe(5);
    expect(s.address).toBeNull();
    expect(s.filing).toMatchObject({ arm: "elsewhere", count: 1, deferred: 0 });
    expect(s.filing?.who?.mailboxId).toBe("a");
  });

  it("one mailbox on both wires is one number, never the sum of two representations", () => {
    const i = inputs({ mailboxes: [deskMailbox({ due: 1, deferred: 1 }, { pendingMoves: 2 })] });
    const s = deriveMailState(i);
    expect(s.pending).toBe(2);
    expect(s.filing).toMatchObject({ count: 2, deferred: 1 });
  });
});
