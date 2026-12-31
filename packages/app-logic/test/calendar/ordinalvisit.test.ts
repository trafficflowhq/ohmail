import { describe, expect, it } from "vitest";
import { readDateQuery } from "../../src/calendar/quick-date.js";
import { readQuickEntry } from "../../src/calendar/quick-entry.js";

const today = "2026-12-27";
const options = { today };

describe("typing an ordinal day in a calendar entry", () => {
  it("keeps January 3rd with its year, hour and marks", () => {
    const line = "Review on January 3rd, 2027 at 9am";
    expect(readQuickEntry(line, options)).toMatchObject({
      title: "Review",
      day: "2027-01-03",
      from: 540,
      to: 600,
      marks: [
        [7, 27],
        [28, 34],
      ],
    });
    expect(readDateQuery("January 3rd, 2027", today)).toBe("2027-01-03");
  });

  it("reads a day-first month written with an ordinal", () => {
    expect(readQuickEntry("Visit 21st March 2027", options)).toMatchObject({
      title: "Visit",
      day: "2027-03-21",
      allDay: true,
    });
  });

  it("leaves an ordinal that names no month in the title", () => {
    expect(readQuickEntry("Team 1st place tomorrow", options)).toMatchObject({
      title: "Team 1st place",
      day: "2026-12-28",
    });
  });
});
