import { describe, expect, it } from "vitest";
import { readDateQuery } from "../../src/calendar/quick-date.js";
import { readQuickEntry } from "../../src/calendar/quick-entry.js";

const today = "2026-12-25";

describe("German week in calendar search", () => {
  it.each([
    ["in 1 Woche", "2027-01-01"],
    ["in 1 week", "2027-01-01"],
    ["in 2 Wochen", "2027-01-08"],
    ["in 1 Tag", "2026-12-26"],
    ["in 1 Wochenende", null],
  ])("reads %s as %s", (line, day) => {
    expect(readDateQuery(line, today)).toBe(day);
  });

  it("finds the day inside a sentence", () => {
    expect(readQuickEntry("Probe in 1 Woche", { today })).toMatchObject({
      title: "Probe",
      day: "2027-01-01",
      allDay: true,
    });
  });
});
