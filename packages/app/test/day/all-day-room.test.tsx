/** @vitest-environment jsdom */
/**
 * Two same-day all-day pills in different rooms: each carries its room in its aria description,
 * so the ear tells them apart while both keep the name "Fair, all day".
 */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DayView } from "../../src/day/index.js";
import { date, event, mountView } from "../support/time-views.js";

afterEach(cleanup);

describe("same-day all-day pills in different rooms", () => {
  it("keep their name and tell their rooms apart as a description", () => {
    mountView(DayView, {
      anchor: date(2026, 11, 18),
      events: [
        event("fair-one", date(2026, 11, 18), date(2026, 11, 19), { title: "Fair", second: "Hall A" }),
        event("fair-two", date(2026, 11, 18), date(2026, 11, 19), { title: "Fair", second: "Hall B" }),
      ],
    });
    const both = screen.getAllByRole("button", { name: "Fair, all day" });
    expect(both).toHaveLength(2);
    expect(both.map((b) => b.getAttribute("aria-description")).sort()).toEqual([
      "Wednesday, 18 November 2026 · Hall A",
      "Wednesday, 18 November 2026 · Hall B",
    ]);
  });

  it("a pill whose second line comes from a later letter keeps the date alone", () => {
    mountView(DayView, {
      anchor: date(2026, 11, 18),
      events: [
        event("Show", date(2026, 11, 18), date(2026, 11, 19), {
          title: "Show",
          second: "Changed",
          letter: { id: "change", cancelled: false, text: "Changed" },
        }),
      ],
    });
    const shown = screen.getByRole("button", { name: "Show, all day, Changed" });
    expect(shown.getAttribute("aria-description")).toBe("Wednesday, 18 November 2026");
  });
});
