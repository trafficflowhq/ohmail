import { describe, expect, it } from "vitest";

import { junkRowMatches } from "../../src/screener/junk-window.js";
import { spamTextMatches } from "../../src/press/quarantine-shelf.js";

type JunkRow = Parameters<typeof junkRowMatches>[0];

/** One row whose text hides lookalike characters that read as nothing: a soft hyphen inside the
 * subject and a zero width space inside the sender name. */
const row: JunkRow = {
  mailboxId: "mb-1",
  uid: 1,
  uidValidity: "1",
  subject: "Rech\u00adnung Straße",
  from: { name: "Mü\u200bller", address: "office@example.invalid" },
  date: null,
  messageIdHeader: null,
  seen: false,
  origin: "provider",
};

describe("a hidden break inside the stored words", () => {
  it("junkRowMatches finds the word the soft hyphen hides", () => {
    expect(junkRowMatches(row, "rechnung")).toBe(true);
  });

  it("junkRowMatches finds the name the zero width space hides", () => {
    expect(junkRowMatches(row, "Müller")).toBe(true);
  });

  it("spamTextMatches finds the word the soft hyphen hides", () => {
    expect(spamTextMatches(row.from, [row], "rechnung")).toBe(true);
  });

  it("spamTextMatches finds the name the zero width space hides", () => {
    expect(spamTextMatches(row.from, [row], "Müller")).toBe(true);
  });

  it("the folded eszett still matches the plain query", () => {
    expect(junkRowMatches(row, "strasse")).toBe(true);
    expect(spamTextMatches(row.from, [row], "strasse")).toBe(true);
  });

  it("a blank trimmed query still matches every row", () => {
    expect(junkRowMatches(row, "   ")).toBe(true);
    expect(spamTextMatches(row.from, [row], "   ")).toBe(true);
  });

  it("a nonblank query that keys to nothing matches no row", () => {
    expect(junkRowMatches(row, "\u200b")).toBe(false);
    expect(spamTextMatches(row.from, [row], "\u200b")).toBe(false);
  });
});

it("keeps the address spellings distinct while the same letters match in a name", () => {
  const address = "i\u0307kbal@example.invalid";
  const sender = { name: address, address };
  expect(spamTextMatches(sender, [], sender.address)).toBe(true);
  expect(spamTextMatches(sender, [], "ikbal@example.invalid")).toBe(false);
  expect(spamTextMatches({ ...sender, name: "İkbal" }, [], "ikbal")).toBe(true);
  expect(spamTextMatches({ ...sender, address: "straße@example.invalid" }, [], "strasse")).toBe(false);
});

it("finds either domain spelling while leaving the mailbox spelling intact", () => {
  const sender = { name: null, address: "café@xn--bcher-kva.example" };
  for (const domain of ["bücher.example", "bu\u0308cher.example"]) {
    expect(spamTextMatches(sender, [], domain)).toBe(true);
    expect(spamTextMatches(sender, [], `café@${domain}`)).toBe(true);
    expect(spamTextMatches(sender, [], `cafe\u0301@${domain}`)).toBe(false);
  }
});
