import { describe, expect, it } from "vitest";

import { quotedHistoryOfText } from "../src/quoted-history.js";

const lines = [
  "See details below.",
  "",
  "From: Team",
  "Sent: Monday, 7 September 2026 10:00",
  "To: Office",
  "Subject: Workshop",
  "",
  "The workshop has moved to the third floor.",
  "Please bring the signed original and your notes.",
];

describe("forward subjects with direction marks", () => {
  it("keeps a forward open when its subject opens with an Arabic letter mark", () => {
    expect(quotedHistoryOfText(lines, { subject: "\u061c" + "Fwd: Workshop" })).toBeNull();
  });

  it("keeps a forward open when a directional isolate wraps the prefix after a list tag", () => {
    expect(quotedHistoryOfText(lines, { subject: "[Team] " + "\u2066" + "Fwd:" + "\u2069" + " Workshop" })).toBeNull();
  });

  it("still folds a plain reply subject", () => {
    expect(quotedHistoryOfText(lines, { subject: "Re: Workshop" })).toEqual({
      at: "trailing",
      start: 2,
      end: 9,
    });
  });
});