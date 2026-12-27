import { describe, expect, it } from "vitest";
import { mirrorCoverage, readTimelineWire, timelineSegments } from "../src/store-pages.js";

/**
 * A server may list its months in any order. An odd one listing August before September made the
 * first segment August, so paging strictly below its first row skipped every September letter.
 */

const AUGUST_ID = "00000000-0000-4000-8000-000000000000";
const SEPTEMBER_ID = "00000000-0000-4000-8000-000000000001";

const august = { month: "2026-08", count: 1, first: { date: "2026-08-05T12:00:00.000Z", id: AUGUST_ID } };
const september = { month: "2026-09", count: 1, first: { date: "2026-09-05T12:00:00.000Z", id: SEPTEMBER_ID } };

describe("months listed oldest-first still page newest-first", () => {
  it("reads August-then-September into newest-first months and pages below September", () => {
    const wire = { total: 2, months: [august, september] };
    const parsed = readTimelineWire(wire);
    expect(parsed?.months.map((m) => m.month)).toEqual(["2026-09", "2026-08"]);
    expect(mirrorCoverage(parsed!, [])).toEqual({
      whole: false,
      below: { date: "2026-09-05T12:00:00.000Z", id: "00000000-0000-4000-8000-000000000002" },
    });
    // The input stays as the server sent it: August still first in it.
    expect((wire.months[0] as { month: string }).month).toBe("2026-08");
  });

  it("leaves a wire already newest-first untouched, undated tail included", () => {
    const wire = { total: 3, undated: 1, seek: true, months: [september, august] };
    const parsed = readTimelineWire(wire);
    expect(parsed).toEqual({
      total: 3, undated: 1, seek: true,
      months: [
        { month: "2026-09", count: 1, first: { date: "2026-09-05T12:00:00.000Z", id: SEPTEMBER_ID } },
        { month: "2026-08", count: 1, first: { date: "2026-08-05T12:00:00.000Z", id: AUGUST_ID } },
      ],
    });
    expect(timelineSegments(parsed!).map((s) => s.month)).toEqual(["2026-09", "2026-08", null]);
  });
});