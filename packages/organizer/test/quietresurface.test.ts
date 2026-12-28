import { describe, it, expect, vi } from "vitest";
import { type Tx } from "@trafficflow/db";
import { bubbleUpPass } from "../src/bubble-up-pass.js";

const NOW = new Date(1800000000000);
const ACCOUNT = "a";

/** A fresh fake per draw: one SELECT over a due-row join, a transaction for each flip. */
const fakeTx = () => ({
  select: vi.fn(() => ({ from: () => ({ innerJoin: () => ({ where: async () => [] }) }) })),
  transaction: vi.fn(),
});

describe("bubbleUpPass — an empty mailbox set asks the database for nothing", () => {
  it("flips nothing and selects not at all when the caller organizes no mailbox", async () => {
    const draws: readonly (readonly string[] | undefined)[] = [[], ["one"], ["one", "two"]];
    const expectedSelects = [0, 1, 1];
    let at = 0;
    for (const ids of draws) {
      const tx = fakeTx();
      const res = await bubbleUpPass(
        tx as unknown as Tx,
        NOW,
        ids === undefined ? ({ accountId: ACCOUNT } as never) : { accountId: ACCOUNT, mailboxIds: ids },
      );
      expect(res).toEqual({ flipped: 0 });
      expect(tx.transaction).not.toHaveBeenCalled();
      expect(tx.select).toHaveBeenCalledTimes(expectedSelects[at]!);
      at++;
    }
  });

  it("refuses with no mailbox set at all, having touched nothing", async () => {
    const tx = fakeTx();
    const res = await bubbleUpPass(tx as unknown as Tx, NOW, { accountId: ACCOUNT } as never);
    expect(res).toEqual({
      flipped: 0,
      refused: "no mailbox scope was passed: this pass flips only mailboxes its caller organizes",
    });
    expect(tx.select).not.toHaveBeenCalled();
    expect(tx.transaction).not.toHaveBeenCalled();
  });
});
