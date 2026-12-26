import { describe, expect, it } from "vitest";
import { quotedHistoryOfText } from "../src/quoted-history.js";

/** A forward's letter: greeting, banner, header block, then the writer's new words. */
const lines = (banner: string) => [
  "Hello",
  "",
  banner,
  "From: Kai",
  "Date: 12 May 2026",
  "To: Sue",
  "Subject: Trip",
  "",
  "Bring boots.",
];

describe("a forward banner keeps its letter open with accents arriving in two parts", () => {
  it("reads the French banner as a forward when each accent is one letter", () => {
    expect(quotedHistoryOfText(lines("---------- Message transféré ---------"))).toBeNull();
  });

  it("reads the French banner as a forward when each accent arrives in two parts", () => {
    const banner = "---------- Message transféré ---------".normalize("NFD");
    expect(quotedHistoryOfText(lines(banner))).toBeNull();
  });

  it("still folds a plain banner the way it did before", () => {
    expect(quotedHistoryOfText(lines("---------- Original Message ---------"))).toEqual({
      at: "trailing",
      start: 2,
      end: 9,
    });
  });
});