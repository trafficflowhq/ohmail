import { describe, expect, it, vi } from "vitest";
import { mirrorCoverage, uuidSuccessor, type StoreTimeline } from "../src/store-pages.js";

/**
 * The coverage counts land in arrival months. While the mirror keeps one month's rows, the month
 * string is reformatted on every arrival today; these runs pin the month walk to once per month.
 */

/** Twelve November arrivals, one on each day of the first half of the month. */
function novemberRows(): { sortAt: string }[] {
  const rows: { sortAt: string }[] = [];
  for (let day = 1; day <= 12; day += 1) {
    rows.push({ sortAt: `2026-11-${String(day).padStart(2, "0")}` });
  }
  return rows;
}

describe("one month of arrivals", () => {
  it("formats the month string once for twelve rows of the same month", () => {
    const t: StoreTimeline = {
      total: 12,
      months: [{ month: "2026-11", count: 12, first: { date: "2026-11-12T00:00:00Z", id: "m" } }],
      undated: 0,
    };
    const spy = vi.spyOn(Date.prototype, "toISOString");
    let calls = 0;
    let out: ReturnType<typeof mirrorCoverage> | undefined;
    try {
      out = mirrorCoverage(t, novemberRows());
      calls = spy.mock.calls.length;
    } finally {
      spy.mockRestore();
    }
    expect(out).toEqual({ whole: true });
    expect(calls).toBeLessThanOrEqual(1);
  });
});

describe("the month walk across a mixed set", () => {
  const mixed: StoreTimeline = {
    total: 4,
    months: [
      { month: "2026-03", count: 2, first: { date: "2026-03-31T12:00:00Z", id: "mar" } },
      { month: "2026-02", count: 1, first: { date: "2026-02-28T23:30:00Z", id: "feb" } },
    ],
    undated: 1,
  };
  const rows = [
    { sortAt: "2026-03-01T00:00:00Z" },
    { date: "2026-03-01T00:30:00+01:00" },
    {},
    { sortAt: "2026-03-31T12:00:00Z" },
  ];

  it("the offset row counts in its own month, and the walk still answers whole", () => {
    expect(mirrorCoverage(mixed, rows)).toEqual({ whole: true });
  });

  it("with the offset row gone, the short month names where it starts", () => {
    const out = mirrorCoverage(mixed, [rows[0]!, rows[2]!, rows[3]!]);
    expect(out).toEqual({
      whole: false,
      below: { date: "2026-02-28T23:30:00Z", id: uuidSuccessor("feb") },
    });
  });
});