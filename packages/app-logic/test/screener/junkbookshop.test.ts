import { describe, expect, it } from "vitest";

import { junkRowMatches } from "../../src/screener/junk-window.js";
import { shelfRowMatches } from "../../src/press/quarantine-shelf.js";

/** A row whose sender has no display name and an A-label domain, printed on screen decoded. */
type JunkRow = Parameters<typeof junkRowMatches>[0];

const junkRow = (subject: string, from: JunkRow["from"]): JunkRow => ({
  mailboxId: "mb-1",
  uid: 1,
  uidValidity: "1",
  subject,
  from,
  date: null,
  messageIdHeader: null,
  seen: false,
  origin: "provider",
});

const row = junkRow("Order", { name: null, address: ["shop", "xn--bcher-kva.test"].join("@") });

describe("search Junk for the domain as it is printed on the row", () => {
  it("junkRowMatches finds the decoded domain spelling", () => {
    expect(junkRowMatches(row, "bücher")).toBe(true);
  });

  it("shelfRowMatches finds the decoded domain spelling", () => {
    const shelf = { sender: { from: row.from, held: [row] } } as unknown as Parameters<
      typeof shelfRowMatches
    >[0];
    expect(shelfRowMatches(shelf, "bücher")).toBe(true);
  });

  it("both still find the raw A-label spelling", () => {
    const shelf = { sender: { from: row.from, held: [row] } } as unknown as Parameters<
      typeof shelfRowMatches
    >[0];
    expect(junkRowMatches(row, "xn--bcher-kva")).toBe(true);
    expect(shelfRowMatches(shelf, "xn--bcher-kva")).toBe(true);
  });

  it("both reject an unrelated domain word", () => {
    const shelf = { sender: { from: row.from, held: [row] } } as unknown as Parameters<
      typeof shelfRowMatches
    >[0];
    expect(junkRowMatches(row, "books")).toBe(false);
    expect(shelfRowMatches(shelf, "books")).toBe(false);
  });
});
