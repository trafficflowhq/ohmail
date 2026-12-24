import { describe, expect, it } from "vitest";
import type { MailboxDTO } from "../src/mailboxes.js";

/**
 * A MAILBOX'S STORED CONDITION is one of three, and no fourth: the pane, the worker and the server branch on it, and a
 * new word would reach a screen that has no sentence for it. The type program of the tests holds it, both ways.
 */
const CONDITIONS = { connected: true, error: true, disabled: true } satisfies Record<
  MailboxDTO["status"],
  true
>;

describe("a mailbox's stored condition", () => {
  it("is one of the three words the wire declares", () => {
    expect(Object.keys(CONDITIONS)).toEqual(["connected", "error", "disabled"]);
  });
});
