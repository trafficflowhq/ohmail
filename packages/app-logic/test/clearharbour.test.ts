import { describe, expect, it } from "vitest";
import { pullChecked, withPullAnswers } from "../src/session/pull-new-mail.js";
import { serverUnreachable, type MailboxFacts } from "../src/mail-state/mail-state.js";

const SINCE = Date.UTC(2026, 11, 20, 12);
const stamp = (offsetMs: number): string => new Date(SINCE + offsetMs).toISOString();

interface RowFacts extends MailboxFacts {
  localMarker: string;
}

function rowFacts(overrides: Partial<RowFacts> = {}): RowFacts {
  return {
    id: "A",
    address: "someone@example.test",
    status: "connected",
    errorCode: null,
    disabledReason: null,
    syncBlockedReason: null,
    syncBlockedSince: null,
    createdAt: stamp(-600_000),
    lastSyncAt: stamp(-120_000),
    unreachableSince: stamp(-60_000),
    localMarker: "kept",
    ...overrides,
  };
}

function answerFacts(overrides: Partial<MailboxFacts> = {}): MailboxFacts {
  return {
    id: "A",
    address: "someone@example.test",
    status: "connected",
    errorCode: null,
    disabledReason: null,
    syncBlockedReason: null,
    syncBlockedSince: null,
    createdAt: stamp(-600_000),
    lastSyncAt: stamp(2_000),
    ...overrides,
  };
}

describe("recovery after a check mail clears the outage", () => {
  it("drops the stale outage stamp when the answer is fresh and local", () => {
    const row = Object.freeze(rowFacts());
    const answer = Object.freeze(answerFacts());
    const checks = new Map([["A", { since: SINCE, answer }]]);
    const [merged] = withPullAnswers([row], checks);
    expect(merged).not.toBe(row);
    expect(serverUnreachable(merged)).toBe(false);
    expect("unreachableSince" in merged).toBe(false);
    expect(pullChecked(merged, SINCE)).toBe(true);
    expect(merged.lastSyncAt).toBe(stamp(2_000));
    expect(merged.localMarker).toBe("kept");
  });

  it("keeps an outage that starts after the check began", () => {
    const row = Object.freeze(rowFacts({ unreachableSince: stamp(4_000) }));
    const answer = Object.freeze(answerFacts());
    const checks = new Map([["A", { since: SINCE, answer }]]);
    const [merged] = withPullAnswers([row], checks);
    expect(serverUnreachable(merged)).toBe(true);
  });

  it("keeps the stamp while a hosted scan answers instead", () => {
    const row = Object.freeze(rowFacts({ hostedLastSyncAt: null }));
    const answer = Object.freeze(answerFacts({ hostedLastSyncAt: null }));
    const checks = new Map([["A", { since: SINCE, answer }]]);
    const [merged] = withPullAnswers([row], checks);
    expect(serverUnreachable(merged)).toBe(true);
  });
});
