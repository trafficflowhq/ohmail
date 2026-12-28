import { describe, expect, it } from "vitest";
import { quotedHistoryOfText } from "../src/quoted-history.js";

/**
 * Invisible break characters inside a forward prefix do not hide the forward: a zero width space
 * before WG or a word joiner before the colon of Fwd still leaves the forwarded text open.
 */
const LINES = ["Please read", "", "On Tuesday, a friend wrote:", "> Gate 4", "> Be there by six."];

const ZWSP = String.fromCharCode(0x200b);
const WJ = String.fromCharCode(0x2060);

describe("invisible breaks around a forward prefix", () => {
  it("keeps the forwarded text open with a zero width space before WG", () => {
    expect(quotedHistoryOfText(LINES, { subject: `${ZWSP}WG: Plan` })).toBeNull();
  });

  it("keeps the forwarded text open with a word joiner before the Fwd colon", () => {
    expect(quotedHistoryOfText(LINES, { subject: `Fwd${WJ}: Plan` })).toBeNull();
  });

  it("keeps the trailing cut when the forward sits behind a reply prefix", () => {
    expect(quotedHistoryOfText(LINES, { subject: "Re: WG: Plan" })).toEqual({
      at: "trailing",
      start: 2,
      end: 5,
    });
  });
});