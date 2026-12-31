import { describe, expect, it } from "vitest";
import { readDateQuery } from "../../src/calendar/quick-date.js";
import { readQuickEntry } from "../../src/calendar/quick-entry.js";

const today = "2026-11-10";
const options = { today };

describe("a spaced year after a German day-dot date", () => {
  it("reads a search for 12.11. 2027 as that day in the typed year", () => {
    expect(readDateQuery("12.11. 2027", today)).toBe("2027-11-12");
  });

  it("reads a search for the leap day 29.02. 2028", () => {
    expect(readDateQuery("29.02. 2028", today)).toBe("2028-02-29");
  });

  it("books Kurs on 12.11. 2027 with one mark over the whole am phrase", () => {
    const line = "Kurs am 12.11. 2027";
    expect(readQuickEntry(line, options)).toMatchObject({
      title: "Kurs",
      day: "2027-11-12",
      allDay: true,
    });
    expect(readQuickEntry(line, options)?.marks.map(([from, to]) => line.slice(from, to))).toEqual([
      "am 12.11. 2027",
    ]);
  });

  it("books the leap-day course on 2028-02-29 with one mark over the phrase", () => {
    const line = "Kurs am 29.02. 2028";
    expect(readQuickEntry(line, options)).toMatchObject({
      title: "Kurs",
      day: "2028-02-29",
      allDay: true,
    });
    expect(readQuickEntry(line, options)?.marks.map(([from, to]) => line.slice(from, to))).toEqual([
      "am 29.02. 2028",
    ]);
  });

  it("keeps the year-less reading when a time follows the dot-date", () => {
    expect(readQuickEntry("Kurs am 12.11. 09:30", options)).toMatchObject({
      title: "Kurs",
      day: "2026-11-12",
      from: 570,
      to: 630,
    });
  });

  it("does not fall back to an inferred year when the typed year makes no day", () => {
    expect(readDateQuery("12.11. 0000", today)).toBeNull();
  });
});
