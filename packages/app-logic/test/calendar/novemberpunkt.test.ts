import { describe, expect, it } from "vitest";
import { readDateQuery } from "../../src/calendar/quick-date.js";
import { readQuickEntry } from "../../src/calendar/quick-entry.js";

const today = "2026-11-10";
const options = { today };

describe("typing a German day-dot date", () => {
  it("reads a search for am 12.11 as this year's day", () => {
    expect(readDateQuery("am 12.11", today)).toBe("2026-11-12");
  });

  it("books a dentist appointment on the day-dot date with its hour", () => {
    const line = "Zahnarzt am 12.11 um 9 Uhr";
    expect(readQuickEntry(line, options)).toMatchObject({
      title: "Zahnarzt",
      day: "2026-11-12",
      from: 540,
      to: 600,
      allDay: false,
    });
    expect(readQuickEntry(line, options)?.marks.map(([from, to]) => line.slice(from, to))).toEqual([
      "am 12.11",
      "um 9 Uhr",
    ]);
  });

  it("keeps a dot time without a day when the day prefix is missing", () => {
    const line = "Zahnarzt um 12.11";
    const result = readQuickEntry(line, options);
    expect(result).toMatchObject({ title: "Zahnarzt", from: 731, to: 791 });
    expect(result?.day).toBeUndefined();
  });
});
