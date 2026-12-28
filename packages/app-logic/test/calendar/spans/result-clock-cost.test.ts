import { describe, expect, it, vi } from "vitest";
import { clockTime } from "../../../src/calendar/spans/format.js";

/** The two languages the grid clock covers, each with the tag its words are written under. */
const LANGUAGES = [
  { locale: "en", tag: "en-GB" },
  { locale: "de", tag: "de" },
] as const;

/** What the platform says for a minute of the day, built once before any spy runs. */
function platformTimes(tag: string): string[] {
  const f = new Intl.DateTimeFormat(tag, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "UTC",
  });
  const said: string[] = [];
  for (let i = 0; i < 1200; i += 1) {
    const start = 480 + (i % 36) * 15;
    for (const minute of [start, start + 45]) {
      said.push(f.format(new Date(Date.UTC(2024, 0, 1, 0, minute))));
    }
  }
  return said;
}

describe("search results written from the grid clock", () => {
  it("formats every pair of ends without building a date", () => {
    const expected = new Map(LANGUAGES.map(({ locale, tag }) => [locale, platformTimes(tag)]));
    for (const { locale } of LANGUAGES) {
      const wanted = expected.get(locale)!;
      const actual: string[] = [];
      const spy = vi.spyOn(Date, "UTC");
      let said = 0;
      try {
        for (let i = 0; i < 1200; i += 1) {
          const start = 480 + (i % 36) * 15;
          actual.push(clockTime(start, locale), clockTime(start + 45, locale));
          said = spy.mock.calls.length;
        }
      } finally {
        spy.mockRestore();
      }
      expect(actual).toEqual(wanted);
      expect(said).toBe(0);
    }
  });

  it("keeps reading the end of the day as the day's start", () => {
    expect(clockTime(1440, "en")).toBe("00:00");
  });
});
