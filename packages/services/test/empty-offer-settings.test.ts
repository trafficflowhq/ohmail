import type { Tx } from "@trafficflow/db";
import { brandDialect } from "@trafficflow/db/dialect";
import { describe, expect, it, vi } from "vitest";
import { heldReleaseFingerprint, heldReleaseSummary } from "../src/held-release-service.js";

/* AN EMPTY OFFER HAS NOTHING TO HAVE SAID "NOT NOW" TO, so the summary must not read the
   settings row for a dismissal: one execute (the groups query) and two selects (the address
   list, the sender projection) are the whole read. The fake counts statements; no database,
   no timing. */

interface FakeChain {
  from: () => FakeChain;
  innerJoin: (...parts: unknown[]) => FakeChain;
  groupBy: (...parts: unknown[]) => FakeChain;
  orderBy: (...parts: unknown[]) => FakeChain;
  limit: (...parts: unknown[]) => unknown[];
  where: (...parts: unknown[]) => unknown[] | FakeChain;
}

function fakeDb(stored: string | null, senders: { sender: string; count: number }[]) {
  const execute = vi.fn(async () => [] as unknown[][]);
  const select = vi.fn((fields: Record<string, unknown>): FakeChain => {
    const chain: FakeChain = {
      from: () => chain,
      innerJoin: () => chain,
      groupBy: () => chain,
      orderBy: () => chain,
      limit: () => senders,
      where: () => {
        if ("address" in fields) return [];
        if ("dismissed" in fields) return [{ dismissed: stored }];
        return chain;
      },
    };
    return chain;
  });
  const db = brandDialect({ execute, select }, "pg") as unknown as Tx;
  return { db, execute, select };
}

describe("the held-release summary over an empty offer", () => {
  it("reads no dismissal row when nothing is held", async () => {
    const { db, execute, select } = fakeDb("past", []);
    const summary = await heldReleaseSummary(db, "acct-empty-offer");
    expect(summary).toEqual({ groups: [], total: 0, senders: [], fingerprint: "", dismissed: false });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledTimes(2);
  });

  it("still reads the dismissal for a contact-only offer", async () => {
    const senders = [{ sender: "known@example.test", count: 2 }];
    const stored = heldReleaseFingerprint([], senders);
    const { db, execute, select } = fakeDb(stored, senders);
    const summary = await heldReleaseSummary(db, "acct-empty-offer");
    expect(summary).toEqual({ groups: [], total: 0, senders, fingerprint: stored, dismissed: true });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledTimes(3);
  });
});