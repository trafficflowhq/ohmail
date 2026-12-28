import { describe, expect, it } from "vitest";
import { salesPitchText } from "../src/campaign-mail.js";

/**
 * A prospective client writes "We're looking for ..." or "I'm looking for ..." with an ASCII or
 * typographic apostrophe; both must be recognised as an enquiry, not a sales pitch.
 */
describe("salesPitchText and the typographic apostrophe", () => {
  it("reads no pitch in a We're looking-for enquiry", () => {
    expect(salesPitchText(
      "We build websites for companies. We’re looking for a designer. Can we arrange a free consultation?",
    )).toBe(false);
  });

  it("reads no pitch in an I'm looking-for enquiry", () => {
    expect(salesPitchText(
      "We build websites for companies. I’m looking for a designer. Can we arrange a free consultation?",
    )).toBe(false);
  });

  it("reads the same enquiry with an ASCII apostrophe as no pitch", () => {
    expect(salesPitchText(
      "We build websites for companies. We're looking for a designer. Can we arrange a free consultation?",
    )).toBe(false);
  });

  it("still reads a pitch once the enquiry sentence is gone", () => {
    expect(salesPitchText(
      "We build websites for companies. Can we arrange a free consultation?",
    )).toBe(true);
  });
});