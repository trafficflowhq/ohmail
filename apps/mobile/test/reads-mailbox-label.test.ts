import { describe, expect, it } from "vitest";
import { Copy } from "../src/copy";
import { EN } from "../src/copy.en";
import { DE } from "../src/copy.de";

/**
 * ═══ THE PHONE NAMES THE MAILBOX A MESSAGE ARRIVED IN ════════════════════════════════════════
 *
 * Parity with the browser's News surfaces: above one mailbox a News card and the message screen
 * say which of the person's own addresses received the message. The derivation is the same shape
 * as `apps/webapp/app/shell/mailbox-label.ts` and gated the same way — INSIDE, so no screen
 * re-derives "does this account have more than one address" — and the FACE is the same too, which
 * is the point of reading `displayName` off the roster at all: one mailbox, one word, every
 * surface. The projection carries it (`WorldMail.mailboxLabel`); nothing new goes on the wire.
 */



describe("the sentence is a delivery claim, in both languages", () => {
  it("English and German differ, and both name the label", () => {
    expect(EN.deliveredTo("Work")).toBe("Delivered to Work");
    expect(DE.deliveredTo("Work")).toBe("Zugestellt an Work");
    expect(EN.deliveredTo("Work")).not.toBe(DE.deliveredTo("Work"));
    expect(Copy.deliveredTo("Work")).toContain("Work");
  });

  it("it is a DELIVERY claim and never a To-header one — the two cannot be read as the same", () => {
    // The phone's message screen shows no recipients at all, so the wording is the only thing
    // that says which question this answers.
    for (const said of [EN.deliveredTo("Work"), DE.deliveredTo("Work")]) {
      expect(said.toLowerCase()).not.toContain("to:");
      expect(said.toLowerCase()).not.toContain("cc");
    }
  });
});
