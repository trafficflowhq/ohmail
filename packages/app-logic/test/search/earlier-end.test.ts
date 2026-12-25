import { describe, expect, it } from "vitest";
import { NO_NARROWING, dayBounds, filtersOf, upperDate } from "../../src/search/question.js";

describe("the earlier end stays when a link cuts later", () => {
  it("keeps the picked last day when the cutoff falls after it", () => {
    const n = {
      ...NO_NARROWING,
      date: { from: null, to: "2026-01-01" },
      before: "2026-02-01T00:00:00.000Z",
    };
    const last = dayBounds("2026-01-01")?.last ?? null;
    expect(upperDate(n)).toBe(last);
    expect(filtersOf(n, "people").dateTo).toBe(last);
  });

  it("ends one millisecond before a cutoff that falls before the picked day", () => {
    const n = {
      ...NO_NARROWING,
      date: { from: null, to: "2026-01-01" },
      before: "2025-12-01T00:00:00.000Z",
    };
    expect(upperDate(n)).toBe("2025-11-30T23:59:59.999Z");
  });

  it("falls back to the picked last day when the cutoff cannot be read", () => {
    const n = { ...NO_NARROWING, date: { from: null, to: "2026-01-01" }, before: "bad" };
    expect(upperDate(n)).toBe(dayBounds("2026-01-01")?.last ?? null);
  });

  it("has no upper bound with neither a day nor a cutoff", () => {
    expect(upperDate(NO_NARROWING)).toBeNull();
  });
});
