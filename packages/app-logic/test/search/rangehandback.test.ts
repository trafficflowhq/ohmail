import { describe, expect, it } from "vitest";
import { narrowingFromLink, searchLink } from "../../src/search/link.js";
import { narrowingMatch } from "../../src/search/narrowing.js";
import { dayBounds, filtersOf } from "../../src/search/question.js";

describe("a shared search with the two days in reverse order", () => {
  it("restores the dates in order and lets the middle letter through", () => {
    const n = narrowingFromLink({ since: "2026-12-20", until: "2026-12-10" });
    expect(n.date).toEqual({ from: "2026-12-10", to: "2026-12-20" });
    const keeps = narrowingMatch(n);
    expect(keeps({ id: "m", date: "2026-12-15T12:00:00Z" } as never)).toBe(true);
    const bounds = dayBounds("2026-12-10");
    const boundsEnd = dayBounds("2026-12-20");
    expect(filtersOf(n, "people")).toEqual({
      dateFrom: bounds?.first,
      dateTo: boundsEnd?.last,
    });
    const words = searchLink("", [], n);
    expect(words.since).toBe("2026-12-10");
    expect(words.until).toBe("2026-12-20");
  });

  it("keeps the one real end when the other day is not a day", () => {
    const n = narrowingFromLink({ since: "2026-02-30", until: "2026-12-20" });
    expect(n.date).toEqual({ from: null, to: "2026-12-20" });
  });

  it("keeps date null when no day was linked", () => {
    expect(narrowingFromLink({}).date).toBe(null);
  });
});
