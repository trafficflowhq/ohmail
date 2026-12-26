/** @vitest-environment jsdom */
/**
 * THE DAY's out-of-sight capsule reads the same minute as the grid's label: a meeting at 05:59:45 is said
 * "05:59" above the hours, never rounded up to "06:00".
 */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import type { EventTime } from "@ohmail/app-logic/calendar";
import { afterEach, describe, expect, it } from "vitest";
import { DayView } from "../../src/day/index.js";
import { at, date, event, mountView } from "../support/time-views.js";

afterEach(cleanup);

const DAY = date(2026, 11, 12);

/** A floating clock time: a meeting written with no zone. */
const float = (hour: number, minute: number, second: number): EventTime => ({
  kind: "floating",
  wall: { year: 2026, month: 11, day: 12, hour, minute, second },
});

/** The hours' scroller, shown `height` px tall and scrolled to `top`. */
function scrollHours(container: HTMLElement, top: number, height: number): HTMLElement {
  const el = container.querySelector<HTMLElement>(".oh-tg-scroll")!;
  Object.defineProperty(el, "clientHeight", { configurable: true, value: height });
  el.scrollTop = top;
  fireEvent.scroll(el);
  return el;
}

describe("the capsule's clock", () => {
  it("says the minute on the clock above and below the hours, not the rounded one", () => {
    const { container } = mountView(DayView, {
      anchor: DAY,
      events: [
        event("Kiln check", float(5, 59, 45), float(6, 30, 0)),
        event("Dinner", at(2026, 11, 12, 19), at(2026, 11, 12, 21)),
      ],
    });
    // 60 px an hour; the view shows 10:00 to 15:00.
    scrollHours(container, 600, 300);
    const above = screen.getByRole("button", { name: "An event above the hours in view: show it" });
    expect(above.textContent).toContain("05:59 Kiln check");
    const below = screen.getByRole("button", { name: "An event below the hours in view: show it" });
    expect(below.textContent).toContain("19:00 Dinner");
  });
});
