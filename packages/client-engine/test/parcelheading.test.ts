import { describe, expect, it } from "vitest";
import { quotedHistoryOfText } from "../src/quoted-history.js";

/** The same letter shape the sister test uses: greeting, banner, header block, new words. */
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

describe("a dashed forward heading whose dashes end in a colon keeps the letter open", () => {
  it("keeps the letter open when the heading ends in a colon", () => {
    expect(quotedHistoryOfText(lines("---------- Forwarded message: ---------"))).toBeNull();
  });

  it("keeps the letter open when the heading has no colon", () => {
    expect(quotedHistoryOfText(lines("---------- Forwarded message ---------"))).toBeNull();
  });

  it("still folds after the original-message heading", () => {
    expect(quotedHistoryOfText(lines("---------- Original Message ---------"))).toEqual({
      at: "trailing",
      start: 2,
      end: 9,
    });
  });
});