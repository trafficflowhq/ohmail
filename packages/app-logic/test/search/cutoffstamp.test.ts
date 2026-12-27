import { expect, it } from "vitest";
import { narrowingFromLink } from "../../src/search/link.js";
import { filtersOf } from "../../src/search/question.js";

it("drops a malformed link cutoff instead of rolling it to a fake date", () => {
  for (const before of ["1", "2026-02-30T12:00:00Z"]) {
    const narrowing = narrowingFromLink({ before, unread: "1" });
    expect(narrowing.before).toBeUndefined();
    expect(filtersOf(narrowing, "people")).toEqual({ unread: true });
  }
});

it("keeps a valid link cutoff with its offset and ends the day before it", () => {
  const narrowing = narrowingFromLink({ before: "2026-02-28T13:00:00+01:00" });
  expect(narrowing.before).toBe("2026-02-28T12:00:00.000Z");
  expect(filtersOf(narrowing, "people").dateTo).toBe("2026-02-28T11:59:59.999Z");
});

it("keeps a cutoff past the year 9999 as the app itself writes it", () => {
  const written = new Date(Date.UTC(10_000, 0, 1, 0, 30)).toISOString();
  expect(written.startsWith("+01")).toBe(true);
  expect(narrowingFromLink({ before: written }).before).toBe(written);
});
