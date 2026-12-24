import { describe, expect, it } from "vitest";
import { connectBlock, type ConnectBlock, type ConnectFacts } from "../../../src/mailboxes/pane/rows.js";

/**
 * WHY THE OFFER TO CONNECT A MAILBOX IS WITHHELD. The server's own order, so the pane never names a refusal that would
 * not be the one met; and every unknown leaves the offer standing.
 */
const may = (mailboxes: number | null) => ({ canAddMailbox: true, mailboxes });
const MAY_NOT = { canAddMailbox: false, mailboxes: 1 };

describe("connectBlock", () => {
  it.each<[string, ConnectFacts, ConnectBlock | null]>([
    [
      "an address not confirmed comes first",
      { emailVerified: false, access: MAY_NOT, enabledCount: 1 },
      "email_unverified",
    ],
    [
      "an account that may add no other is told that, not that it is full",
      { emailVerified: true, access: MAY_NOT, enabledCount: 1 },
      "cannot_add",
    ],
    ["a full plan", { emailVerified: true, access: may(2), enabledCount: 2 }, "at_limit"],
    ["room left", { emailVerified: true, access: may(2), enabledCount: 1 }, null],
    ["no limit, whatever the count", { emailVerified: true, access: may(null), enabledCount: 900 }, null],
    ["a list not read yet", { emailVerified: true, access: may(1), enabledCount: null }, null],
    ["a verdict not read yet", { emailVerified: true, access: null, enabledCount: 1 }, null],
    ["a session not read yet", { emailVerified: null, access: may(2), enabledCount: 1 }, null],
  ])("%s", (_what, facts, block) => {
    expect(connectBlock(facts)).toBe(block);
  });
});
