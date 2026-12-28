/**
 * An added RDATE period keeps its extra meeting even when the calendar file writes the date-times
 * with separators: the start and the end both read, and a compact start beside a separated end is
 * the same period.
 */
import { describe, expect, it } from "vitest";
import { readCalendar } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { instant } from "../src/time/types.js";
import { oneEvent } from "./support.js";

const morning = Date.UTC(2026, 11, 16, 10);
const forenoon = Date.UTC(2026, 11, 16, 11, 30);

function read(lines: readonly string[]) {
  const result = readCalendar(oneEvent(lines), DEFAULT_LIMITS);
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return result.calendar.events[0]!.added;
}

describe("an added period written with date separators", () => {
  it("keeps the extra meeting when both period operands carry separators", () => {
    const added = read([
      "DTSTART:2026-12-09T10:00:00Z",
      "DURATION:PT30M",
      "RDATE;VALUE=PERIOD:2026-12-16T10:00:00Z/2026-12-16T11:30:00Z",
    ]);
    expect(added).toEqual([{ start: instant(morning), end: instant(forenoon), duration: null }]);
  });

  it("keeps the extra meeting when only the period start is compact", () => {
    const added = read([
      "DTSTART:2026-12-09T10:00:00Z",
      "DURATION:PT30M",
      "RDATE;VALUE=PERIOD:20261216T100000Z/2026-12-16T11:30:00Z",
    ]);
    expect(added).toEqual([{ start: instant(morning), end: instant(forenoon), duration: null }]);
  });

  it("keeps a compact start with a duration length", () => {
    const added = read([
      "DTSTART:2026-12-09T10:00:00Z",
      "DURATION:PT30M",
      "RDATE;VALUE=PERIOD:20261216T100000Z/PT90M",
    ]);
    expect(added).toHaveLength(1);
    expect(added[0]!.start).toEqual(instant(morning));
    expect(added[0]!.end).toBeNull();
    expect(added[0]!.duration?.minutes).toBe(90);
  });
});
