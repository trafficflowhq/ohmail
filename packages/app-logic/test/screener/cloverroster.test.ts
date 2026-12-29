import { describe, expect, it } from "vitest";

import { senderMatches } from "../../src/press/quarantine-shelf.js";

type Sender = Parameters<typeof senderMatches>[0];

const neutralSender = (name: string | null): Sender["from"] => ({ name, address: "someone@example.org" });
const senderNamed = (name: string): Sender => ({ from: neutralSender(name), held: [] });

/** The name as a phone or word processor types it: the curly apostrophe, not the straight key. */
const curled = "Nora O\u2019Neill";
/** The same name as the straight apostrophe key types it. */
const straight = "Nora O'Neill";

describe("a surname whose apostrophe came curled from the keyboard", () => {
  it("the curled name matches the straight-apostrophe query", () => {
    expect(senderMatches(senderNamed(curled), "O'Neill")).toBe(true);
  });

  it("the straight name matches the curled-apostrophe query", () => {
    expect(senderMatches(senderNamed(straight), "O\u2019Neill")).toBe(true);
  });

  it("the apostrophe still stands: the name does not match ONeill", () => {
    expect(senderMatches(senderNamed(curled), "ONeill")).toBe(false);
  });
});
