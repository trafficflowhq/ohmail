import { describe, expect, it } from "vitest";

import { junkRowMatches } from "../../src/screener/junk-window.js";
import { senderMatches } from "../../src/press/quarantine-shelf.js";

/** "Müller" written decomposed: the diaeresis as its own combining mark after the u. */
const DECOMPOSED_NAME = "Mu\u0308ller";
/** The same name composed, upper-cased as a typed query arrives. */
const COMPOSED_QUERY = " MÜLLER ";

type JunkRow = Parameters<typeof junkRowMatches>[0];
type Sender = Parameters<typeof senderMatches>[0];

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

const neutralSender = (name: string | null): Sender["from"] => ({ name, address: "someone@example.org" });

describe("a sender name whose umlaut arrived decomposed", () => {
  it("junkRowMatches finds the decomposed name with a composed upper-cased query", () => {
    const row = junkRow("Clay", neutralSender(DECOMPOSED_NAME));
    expect(junkRowMatches(row, COMPOSED_QUERY)).toBe(true);
  });

  it("senderMatches finds the same decomposed name", () => {
    const sender: Sender = { from: neutralSender(DECOMPOSED_NAME), held: [] };
    expect(senderMatches(sender, COMPOSED_QUERY)).toBe(true);
  });

  it("both find a composed subject against a decomposed query, name null", () => {
    const row = junkRow(COMPOSED_QUERY.trim(), neutralSender(null));
    expect(junkRowMatches(row, "Mu\u0308ller")).toBe(true);
    const sender: Sender = {
      from: neutralSender(null),
      held: [{ id: "m-1", subject: COMPOSED_QUERY.trim(), time: "", body: "" }],
    };
    expect(senderMatches(sender, "Mu\u0308ller")).toBe(true);
  });

  it("a plain Muller does not match the decomposed name", () => {
    const row = junkRow("Clay", neutralSender(DECOMPOSED_NAME));
    expect(junkRowMatches(row, "Muller")).toBe(false);
    const sender: Sender = { from: neutralSender(DECOMPOSED_NAME), held: [] };
    expect(senderMatches(sender, "Muller")).toBe(false);
  });

  it("unrelated text stays false", () => {
    const row = junkRow("Clay", neutralSender(DECOMPOSED_NAME));
    expect(junkRowMatches(row, "unrelated words")).toBe(false);
    const sender: Sender = { from: neutralSender(DECOMPOSED_NAME), held: [] };
    expect(senderMatches(sender, "unrelated words")).toBe(false);
  });

  it("whitespace-only queries still match every row", () => {
    const row = junkRow("Clay", neutralSender(DECOMPOSED_NAME));
    expect(junkRowMatches(row, "   ")).toBe(true);
    const sender: Sender = { from: neutralSender(DECOMPOSED_NAME), held: [] };
    expect(senderMatches(sender, "   ")).toBe(true);
  });

  it("unchanged case-insensitive substrings still match", () => {
    const row = junkRow("weekly Clay report", neutralSender(DECOMPOSED_NAME));
    expect(junkRowMatches(row, "WEEKLY")).toBe(true);
    const sender: Sender = { from: neutralSender(DECOMPOSED_NAME), held: [] };
    expect(senderMatches(sender, "example")).toBe(true);
  });

  it("a held subject written decomposed matches the composed query", () => {
    const sender: Sender = {
      from: neutralSender(null),
      held: [{ id: "m-1", subject: `Re: ${DECOMPOSED_NAME}`, time: "", body: "" }],
    };
    expect(senderMatches(sender, "MÜLLER")).toBe(true);
  });
});
