/**
 * THE DEADLINE YEAR FOLLOWS THE READER, NOT THE HOST. One evening of 31 December, seen from two
 * clocks: in Zurich it is already the next year, on a UTC clock it is not. A deadline of the older
 * year must name its year for the Zurich reader and drop it for the UTC one; a deadline of the new
 * year does the reverse.
 */
import { expect, it, vi } from "vitest";
import { setFormatWords } from "@ohmail/app-logic/text";
import { shortCivilDateStamp } from "@ohmail/app-logic/text/format";
import { dueDay } from "../../src/action/due.js";

/** The last evening of 2026: past midnight in Zurich, still 2026 in UTC. */
const EVENING = new Date("2026-12-31T23:30:00.000Z");

/** A fresh clock whose year answers as the UTC host's would, whatever zone the test runner wears. */
function hostClock(): Date {
  const now = new Date(EVENING);
  vi.spyOn(now, "getFullYear").mockReturnValue(2026);
  return now;
}

it("in Zurich the last evening already reads the next year, and each language keeps its stamp", () => {
  for (const locale of ["en", "de"] as const) {
    setFormatWords({ locale: () => locale, zone: () => "Europe/Zurich", translatorOf: () => null });
    try {
      const now = hostClock();
      expect(dueDay(locale, "2026-12-31", now)).toBe(`${shortCivilDateStamp("2026-12-31", locale)} 2026`);
      expect(dueDay(locale, "2027-01-01", now)).toBe(shortCivilDateStamp("2027-01-01", locale));
    } finally {
      setFormatWords(null);
    }
  }
});

it("on a UTC clock the same evening still belongs to 2026, and an unreadable day stays as written", () => {
  setFormatWords({ locale: () => "en", zone: () => "UTC", translatorOf: () => null });
  try {
    const now = hostClock();
    expect(dueDay("en", "2026-12-31", now)).toBe(shortCivilDateStamp("2026-12-31", "en"));
    expect(dueDay("en", "2027-01-01", now)).toBe(`${shortCivilDateStamp("2027-01-01", "en")} 2027`);
    expect(dueDay("en", "not-a-date", now)).toBe("not-a-date");
  } finally {
    setFormatWords(null);
  }
});
