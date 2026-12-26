import { describe, expect, it } from "vitest";

import { senderMatches } from "../../src/press/quarantine-shelf.js";

type Sender = Parameters<typeof senderMatches>[0];

/** Synthetic sender: fixed address, optional name, one held letter per given subject. */
const senderWith = (name: string | null, subjects: readonly string[]): Sender => ({
  from: { name, address: "someone@example.org" },
  held: subjects.map((subject) => ({ id: "m-1", subject, time: "", body: "" }) as Sender["held"][number]),
});

describe("a Greek sender in shelf results keeps its prefix as the query grows", () => {
  it("a name in Greek capitals matches its short lower-cased prefixes", () => {
    const sender = senderWith("ΚΩΣΤΑΣ", []);
    expect(senderMatches(sender, "ΚΩΣ")).toBe(true);
    expect(senderMatches(sender, "ΚΩΣΤ")).toBe(true);
  });

  it("a held subject matches the middle prefix and stays accented-sensitive", () => {
    const sender = senderWith(null, ["κόσμος"]);
    expect(senderMatches(sender, "οσ")).toBe(true);
    expect(senderMatches(sender, "κο")).toBe(false);
  });
});
