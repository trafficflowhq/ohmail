/** @vitest-environment jsdom */
/**
 * Two all-day pills of the same name in one week: each pill carries the days it stands on as an
 * aria description, so the ear tells them apart while both keep the name "Fair, all day".
 */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { WeekView } from "../../src/week/index.js";
import { date, event, mountView } from "../support/time-views.js";

afterEach(cleanup);

describe("two same-named all-day pills in one week", () => {
  it("keep their name and tell their days apart as a description", () => {
    mountView(WeekView, {
      anchor: date(2026, 11, 18),
      events: [
        event("fair-one", date(2026, 11, 16), date(2026, 11, 17), { title: "Fair" }),
        event("fair-two", date(2026, 11, 19), date(2026, 11, 22), { title: "Fair" }),
      ],
    });
    const both = screen.getAllByRole("button", { name: "Fair, all day" });
    expect(both).toHaveLength(2);
    expect(both.map((b) => b.getAttribute("aria-description")).sort()).toEqual([
      "Monday, 16 November 2026",
      "Thursday, 19 November 2026 to Saturday, 21 November 2026",
    ]);
  });

  it("a cancelled single-day pill keeps its name and describes its day", () => {
    mountView(WeekView, {
      anchor: date(2026, 11, 18),
      events: [event("Show", date(2026, 11, 18), date(2026, 11, 19), { state: "off" })],
    });
    const cancelled = screen.getByRole("button", { name: "Show, all day, cancelled" });
    expect(cancelled.getAttribute("aria-description")).toBe("Wednesday, 18 November 2026");
  });
});
