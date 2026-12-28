import { describe, expect, it } from "vitest";

import { senderMatches } from "../../src/press/quarantine-shelf.js";
import { junkRowMatches } from "../../src/screener/junk-window.js";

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

const NEUTRAL_ADDRESS = "someone@example.org";

/** One table for both filters: same name, same subject, same query, same expectation. */
const TABLE: ReadonlyArray<{
  what: string;
  name: string | null;
  subject: string;
  query: string;
  found: boolean;
}> = [
  {
    what: "a query without the umlaut finds a wholesale name",
    name: "Großhandel",
    subject: "Rechnung",
    query: "grosshandel",
    found: true,
  },
  {
    what: "a query without the eszett finds a street subject",
    name: null,
    subject: "Hauptstraße",
    query: "STRASSE",
    found: true,
  },
  {
    what: "a Greek prefix ending in a capital sigma finds the longer word",
    name: "ΚΟΣΜΟΣ",
    subject: "Info",
    query: "ΚΟΣ",
    found: true,
  },
  {
    what: "a plain spelling without the umlaut stays a miss",
    name: "Müller",
    subject: "Info",
    query: "Muller",
    found: false,
  },
];

describe("both spam filters spell the query one way", () => {
  for (const { what, name, subject, query, found } of TABLE) {
    it(`junkRowMatches: ${what}`, () => {
      expect(junkRowMatches(junkRow(subject, { name, address: NEUTRAL_ADDRESS }), query)).toBe(found);
    });

    it(`senderMatches: ${what}`, () => {
      const sender: Sender = {
        from: { name, address: NEUTRAL_ADDRESS },
        held: [{ id: "m-1", subject, time: "", body: "" }],
      };
      expect(senderMatches(sender, query)).toBe(found);
    });
  }
});
