/** @vitest-environment jsdom */
/**
 * The edge buttons say what lies out of sight for the ear: a failed save and a cancelled event join their words in
 * the description, while the visible words stay as they are.
 */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DayView } from "../../src/day/index.js";
import { WeekView } from "../../src/week/index.js";
import { at, date, event, mountView, PLANS } from "../support/time-views.js";

afterEach(cleanup);

const DAY = date(2026, 11, 18);
const events = [
  event("Train", at(2026, 11, 18, 5), at(2026, 11, 18, 5, 30), {
    status: { failed: true, text: "Not saved", mark: "warn" },
  }),
  event("Ferry", at(2026, 11, 18, 4), at(2026, 11, 18, 4, 30), { state: "off" }),
  event("Dinner", at(2026, 11, 18, 22), at(2026, 11, 18, 23)),
];

/** The hours scrolled so two meetings lie above the hours in view and one below. */
function scrolled(container: HTMLElement): void {
  const el = container.querySelector<HTMLElement>(".oh-tg-scroll")!;
  Object.defineProperty(el, "clientHeight", { configurable: true, value: 600 });
  act(() => {
    el.scrollTop = 420;
    fireEvent.scroll(el);
  });
}

describe("the edge buttons say the failed save and the cancelled event", () => {
  it("Day says both states in the description and keeps the visible words", () => {
    const { container } = mountView(DayView, { anchor: DAY, events });
    scrolled(container);
    const above = screen.getByRole("button", {
      name: /above the hours/,
      description: "05:00 Train, Not saved 04:00 Ferry, cancelled",
    });
    const texts = Array.from(above.querySelectorAll(".oh-oos-text")).map((node) => node.textContent);
    expect(texts).toEqual(["05:00 Train", "04:00 Ferry"]);
    const below = screen.getByRole("button", { name: /below the hours/ });
    expect(below.textContent).toContain("22:00 Dinner");
  });

  it("Week says the failed save in the nearest meeting's description", () => {
    const { container } = mountView(WeekView, { anchor: DAY, events, plan: PLANS.desktop });
    scrolled(container);
    within(container).getByRole("button", {
      name: /above the hours/,
      description: "Train, 05:00 to 05:30, Not saved",
    });
  });
});
