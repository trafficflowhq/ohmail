import { describe, expect, it } from "vitest";
import { readDateQuery } from "../../src/calendar/quick-date.js";
import { readQuickEntry } from "../../src/calendar/quick-entry.js";

const today = "2026-11-10";

describe("a pasted date with a comma before the year", () => {
  it("reads a day-first date in a search", () => {
    expect(readDateQuery("5 March, 2027", today)).toBe("2027-03-05");
  });

  it("keeps the date in a quick entry with an ordinal day", () => {
    expect(readQuickEntry("Meeting 5th March, 2027 10am", { today })).toMatchObject({
      title: "Meeting",
      day: "2027-03-05",
      from: 600,
      to: 660,
      marks: [
        [8, 23],
        [24, 28],
      ],
    });
  });

  it("still reads a month-first date written with a comma", () => {
    expect(readDateQuery("March 5, 2027", today)).toBe("2027-03-05");
  });
});
