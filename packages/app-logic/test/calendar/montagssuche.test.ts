import { describe, expect, it } from "vitest";
import { readDateQuery } from "../../src/calendar/quick-entry.js";

// Wednesday of that week, so the short forms reach the following week.
const today = "2026-12-23";

describe("short weekday forms in calendar search", () => {
  it.each([
    ["am Mo.", "2026-12-28"],
    ["am Di.", "2026-12-29"],
  ])("reads %s as %s", (line, day) => {
    expect(readDateQuery(line, today)).toBe(day);
  });

  it("keeps the lowercased short form out", () => {
    expect(readDateQuery("am mo.", today)).toBe(null);
  });

  it("still reads an uppercase month, day and year", () => {
    expect(readDateQuery("JANUARY 3RD, 2027", today)).toBe("2027-01-03");
  });
});
