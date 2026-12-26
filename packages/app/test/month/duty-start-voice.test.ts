/** A run chip's spoken name tells two timed shifts apart: it says the span's own start, not the piece's. */
import { describe, expect, it } from "vitest";
import type { ViewEvent } from "@ohmail/app-logic/calendar";
import { spokenRun } from "../../src/month/spoken-run.js";

const item: ViewEvent = { title: "Duty", state: "plain" } as ViewEvent;
const words = (() => "to") as unknown as Parameters<typeof spokenRun>[2];

const piece = (startMinute: number | null) => ({ item, startMinute });

describe("spokenRun on a multi-day run", () => {
  it("says the span's own start clock when the piece shows none", () => {
    expect(
      spokenRun(
        piece(null),
        { first: "2026-11-01", last: "2026-11-03", allDay: false, startMinute: 540, endMinute: 720 },
        words,
        "en",
        "2026",
      ),
    ).toBe("09:00 Duty, Sunday 1 November to Tuesday 3 November");
  });

  it("tells the second shift apart by its own start clock", () => {
    expect(
      spokenRun(
        piece(null),
        { first: "2026-11-01", last: "2026-11-03", allDay: false, startMinute: 660, endMinute: 840 },
        words,
        "en",
        "2026",
      ),
    ).toBe("11:00 Duty, Sunday 1 November to Tuesday 3 November");
  });

  it("says a whole-day run without a clock", () => {
    expect(
      spokenRun(
        piece(null),
        { first: "2026-11-01", last: "2026-11-03", allDay: true, startMinute: null, endMinute: null },
        words,
        "en",
        "2026",
      ),
    ).toBe("Duty, Sunday 1 November to Tuesday 3 November");
  });
});
