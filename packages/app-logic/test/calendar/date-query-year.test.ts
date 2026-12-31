/**
 * A day typed without its year in Calendar Search and Go to date is the nearest one: a search looks back as well as
 * ahead, and around New Year the calendar year of the day would send it a year away.
 */
import { describe, expect, it } from "vitest";
import { readDateQuery } from "../../src/calendar/quick-date.js";
import { readQuickEntry } from "../../src/calendar/quick-entry.js";

describe("a day typed without its year", () => {
  it.each([
    ["3.1.", "2026-12-31", "2027-01-03"],
    ["3 Jan", "2026-12-31", "2027-01-03"],
    ["31.12.", "2027-01-01", "2026-12-31"],
    ["24 Dezember", "2027-01-03", "2026-12-24"],
    ["am 12.11", "2026-11-10", "2026-11-12"],
    ["on 1 March", "2026-05-20", "2026-03-01"],
    ["1 February", "2026-11-10", "2027-02-01"],
    ["29.02.", "2027-12-20", "2028-02-29"],
    ["29.02.", "2028-09-01", "2028-02-29"],
    ["29 Februar", "2026-12-31", "2028-02-29"],
  ])("%s on %s is %s", (typed, today, day) => {
    expect(readDateQuery(typed, today)).toBe(day);
  });

  it("finds on New Year's Eve the appointment just written with the same words", () => {
    const today = "2026-12-31";
    expect(readDateQuery("3.1.", today)).toBe(readQuickEntry("Dentist am 3.1.", { today })?.day);
  });

  it("keeps a year that is typed", () => {
    expect(readDateQuery("3.1.2026", "2026-12-31")).toBe("2026-01-03");
    expect(readDateQuery("31 December 2027", "2027-01-01")).toBe("2027-12-31");
  });
});
