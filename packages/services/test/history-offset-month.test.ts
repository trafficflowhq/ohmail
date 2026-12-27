import { describe, expect, it } from "vitest";
import { parseReaderZone, zonedMonth, zonedMonthOf } from "../src/reader-clock.js";
import { ServiceError } from "../src/errors.js";

/**
 * The web client spells a fixed reader offset with a colon ("+05:30"); the same offset also arrives
 * compact ("+0530"). Both spellings must open the same calendar months.
 */

describe("history offset month", () => {
  const pairs: [string, string, string][] = [
    ["+05:30", "+0530", "2026-08-31T18:30:00.000Z"],
    ["-03:30", "-0330", "2026-09-01T03:30:00.000Z"],
  ];

  it.each(pairs)("reads the September window of %s as %s does", (colon, compact, start) => {
    expect(parseReaderZone(colon)).toBe(colon);
    const zoned = zonedMonth(2026, 9, colon);
    const plain = zonedMonth(2026, 9, compact);
    expect(zoned.month).toBe(plain.month);
    expect(zoned.start.toISOString()).toBe(start);
    expect([zoned.start.toISOString(), zoned.end.toISOString()]).toEqual(
      [plain.start.toISOString(), plain.end.toISOString()],
    );
  });

  it.each(pairs)("answers the month at start minus one millisecond and at start for %s", (colon, compact) => {
    for (const zone of [colon, compact]) {
      const start = zonedMonth(2026, 9, zone).start;
      expect(zonedMonthOf(new Date(start.getTime() - 1), zone)).toEqual([2026, 8]);
      expect(zonedMonthOf(start, zone)).toEqual([2026, 9]);
    }
  });

  it("refuses an offset whose hour is past the clock", () => {
    let thrown: unknown;
    try {
      parseReaderZone("+24:00");
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ServiceError);
    expect((thrown as ServiceError).code).toBe("validation_failed");
    expect((thrown as ServiceError).httpStatus).toBe(400);
  });
});