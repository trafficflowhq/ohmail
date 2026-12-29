import { describe, expect, it } from "vitest";
import { quotedHistoryOfText } from "../src/quoted-history.js";

/** One letter with its inline answer twice, opened with the writer's mark (or with none). */
const letter = (m: string): string[] => [
  "Thanks.",
  "",
  "From: Sales",
  "Sent: Monday, 12 May 2025",
  "To: Team",
  "Subject: Details",
  "",
  "Which train should I take?",
  m + "Take the nine.",
  "Where shall we meet tomorrow?",
  m + "Gate five.",
  "Please let me know soon.",
];

describe("signed inline answers stay visible in an Outlook letter", () => {
  it("keeps the answers when the mark's name has a typographic apostrophe", () => {
    expect(quotedHistoryOfText(letter("[Anne O\u2019Neil] "))).toBeNull();
  });

  it("keeps the answers when the mark's name carries combining marks", () => {
    expect(quotedHistoryOfText(letter("[\u0926\u0940\u092A\u093E] "))).toBeNull();
  });

  it("folds the same letter when the answers are unsigned", () => {
    expect(quotedHistoryOfText(letter(""))).toEqual({ at: "trailing", start: 2, end: 12 });
  });
});