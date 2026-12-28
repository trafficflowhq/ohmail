import { describe, expect, it } from "vitest";
import { recipientRows } from "../../src/text/format.js";

/** A received letter carrying only what the chip builder reads, cast down to the row's own shape. */
const letter = (
  to: { name: string | null; address: string }[],
  cc: { name: string | null; address: string }[] = [],
): Parameters<typeof recipientRows>[0] =>
  ({
    from: { name: null, address: "postbox@red-letter.invalid" },
    to,
    cc,
    folder: "INBOX",
    mailboxId: "m1",
  }) as unknown as Parameters<typeof recipientRows>[0];

describe("a recipient name with nothing a reader can see", () => {
  it("reads as no name at all: the chip carries null and the stored address", () => {
    const rows = recipientRows(
      letter(
        [{ name: "\u200B", address: "one@quiet-ink.invalid" }],
        [{ name: "\u201C\u2060\u201D", address: "two@quiet-ink.invalid" }],
      ),
      [],
    );
    expect(rows.to).toEqual([{ me: false, name: null, address: "one@quiet-ink.invalid" }]);
    expect(rows.cc).toEqual([{ me: false, name: null, address: "two@quiet-ink.invalid" }]);
  });

  it("keeps a name a reader can see, unchanged", () => {
    const rows = recipientRows(letter([{ name: "Ada Lee", address: "ada@green-ink.invalid" }]), []);
    expect(rows.to).toEqual([{ me: false, name: "Ada Lee", address: "ada@green-ink.invalid" }]);
  });
});
