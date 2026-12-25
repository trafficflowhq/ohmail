/**
 * A reply that carries only a thank you and a quoted date offers nothing. The quote stops at the
 * letter's own first line break, whichever shape it takes: CRLF as a unit, a bare CR, U+2028, U+2029.
 */
import { describe, expect, it } from "vitest";
import { readFound } from "@ohmail/cal-core/found/rules";
import { foundLetterText } from "@ohmail/cal-core/found/text";
import type { FoundContext, FoundLetter } from "@ohmail/cal-core";
import { intlZones } from "@ohmail/cal-core/time/zones";
import { at } from "./support.js";

const ZURICH = "Europe/Zurich";
/** One instant for both the letter's date and the reading's. */
const MOMENT = { kind: "instant", epochMs: at("2026-12-01T12:00:00Z") } as const;

const context: FoundContext = {
  zone: ZURICH,
  now: MOMENT,
  zones: intlZones(),
};

const letterOf = (body: string): FoundLetter => ({
  subject: "",
  body,
  sentAt: MOMENT,
  language: "en",
  place: "ohbox",
});

const read = (body: string) => readFound(letterOf(body), context);

/** The shapes of a line break that a mail program may hand over. */
const SEPARATORS = ["\r", "\u2028", "\u2029"];

describe("a quoted date after a line break", () => {
  it.each(SEPARATORS)("the date stays with the quote after %o", (separator) => {
    const body = `Thanks${separator}> 12 March 2027 at 15:30`;
    const r = read(body);
    expect(foundLetterText(letterOf(body))).toBe("\nThanks");
    expect(r.findings.map((f) => f.key)).toEqual([]);
  });

  it("CRLF as a unit still finds the date", () => {
    const body = "Thanks\r\n12 March 2027 at 15:30";
    const r = read(body);
    expect(foundLetterText(letterOf(body))).toBe("\nThanks\n12 March 2027 at 15:30");
    expect(r.findings.map((f) => f.key)).toEqual(["2027-03-12T15:30"]);
  });
});
