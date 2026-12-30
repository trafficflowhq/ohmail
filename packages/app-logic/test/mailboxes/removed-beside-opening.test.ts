/**
 * The first sync's "12,400 of 40,000" beside a mailbox the person removed. A removed mailbox keeps its row, so the
 * count of mailboxes that are not opening has to leave it out, as every other reading of the rows does.
 */
import { describe, expect, it } from "vitest";
import {
  deriveMailState,
  growthStep,
  seedGrowth,
  type MailStateInputs,
  type MailboxFacts,
} from "@ohmail/app-logic/mail-state/mail-state";

const NOW = Date.parse("2026-09-17T12:00:00.000Z");

const mailbox = (over: Partial<MailboxFacts> = {}): MailboxFacts => ({
  id: "mb1",
  address: "desk@example.test",
  status: "connected",
  errorCode: null,
  disabledReason: null,
  syncBlockedReason: null,
  syncBlockedSince: null,
  lastSyncAt: new Date(NOW - 30_000).toISOString(),
  initialImportCompletedAt: new Date(NOW - 30_000).toISOString(),
  createdAt: new Date(NOW - 60_000).toISOString(),
  ...over,
});

/** The mailbox being imported: connected an hour ago, no completion stamp, 12,400 of 40,000 in. */
const opening = (): MailboxFacts =>
  mailbox({
    initialImportCompletedAt: null,
    createdAt: new Date(NOW - 3_600_000).toISOString(),
    messageCount: 12_400,
    hostedMessageCount: 40_000,
  });

/** The row a removed mailbox leaves: its own first sync ended long ago. */
const removed = (): MailboxFacts =>
  mailbox({
    id: "mb0",
    address: "old@example.test",
    status: "disabled",
    disabledReason: null,
    lastSyncAt: new Date(NOW - 90 * 86_400_000).toISOString(),
    initialImportCompletedAt: new Date(NOW - 90 * 86_400_000).toISOString(),
    createdAt: new Date(NOW - 100 * 86_400_000).toISOString(),
    messageCount: 0,
    hostedMessageCount: 0,
  });

/** A mirror that is growing — the one shape the `importing` arm is the verdict for. */
function growingTo(to: number): MailStateInputs["growth"] {
  let g = seedGrowth(0);
  g = growthStep(g, Math.max(1, Math.floor(to / 2)), NOW - 8_000);
  return growthStep(g, to, NOW);
}

function state(mailboxes: MailboxFacts[]) {
  return deriveMailState({
    sync: { bootstrapping: false, failures: 0, terminal: false, refused: false, ownerLost: false },
    failureStreak: 3,
    mailboxes,
    mirrored: 120,
    pulled: 12_400,
    growth: growingTo(120),
    freshness: { state: "current", asOf: new Date(NOW - 30_000).toISOString() },
    engineFreshness: { state: "current", asOf: new Date(NOW - 30_000).toISOString() },
    now: NOW,
    demo: false,
    scope: null,
  });
}

describe("the first sync's count beside a removed mailbox", () => {
  it("quotes 12,400 of 40,000 while one mailbox is importing", () => {
    const s = state([opening()]);
    expect(s.key).toBe("importing");
    expect([s.count, s.total]).toEqual([12_400, 40_000]);
  });

  it("still quotes it when the account also holds a removed mailbox", () => {
    const s = state([opening(), removed()]);
    expect(s.key).toBe("importing");
    expect([s.count, s.total]).toEqual([12_400, 40_000]);
  });

  it("keeps the numerator when the opening row carries no count of its own", () => {
    const noCount = mailbox({
      initialImportCompletedAt: null,
      createdAt: new Date(NOW - 3_600_000).toISOString(),
      hostedMessageCount: 40_000,
    });
    const s = state([noCount, removed()]);
    expect(s.key).toBe("importing");
    expect([s.count, s.total], "the pair, not a zero").toEqual([12_400, 40_000]);
  });
});
