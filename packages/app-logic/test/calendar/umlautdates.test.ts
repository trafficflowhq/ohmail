import { describe, expect, it } from "vitest";

import { readDateQuery } from "../../src/calendar/quick-date.js";
import { readQuickEntry } from "../../src/calendar/quick-entry.js";

const today = "2026-12-26";

describe("pasted German dates with combining umlauts", () => {
  it("reads a decomposed day word as the day after tomorrow", () => {
    const reading = readQuickEntry(`Lunch u\u0308bermorgen`, { today });
    expect(reading?.title).toBe("Lunch");
    expect(reading?.day).toBe("2026-12-28");
    expect(reading?.allDay).toBe(true);
    expect(reading?.marks).toEqual([[6, 17]]);
  });

  it("reads a decomposed month as the nearest such day", () => {
    expect(readDateQuery(`1 Ma\u0308rz`, today)).toBe("2027-03-01");
  });

  it("still reads the precomposed day word with its own marks", () => {
    const reading = readQuickEntry("Lunch übermorgen", { today });
    expect(reading?.day).toBe("2026-12-28");
    expect(reading?.marks).toEqual([[6, 16]]);
  });
});
