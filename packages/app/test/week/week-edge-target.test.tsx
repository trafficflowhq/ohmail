/** @vitest-environment jsdom */
/**
 * The edge buttons say which meeting they reveal, not only the day: the description is the nearest event's own
 * chip words, so a reader hears the same name and state on the capsule as on the chip itself.
 */
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { dayHead } from "@ohmail/app-logic/calendar";
import { afterEach, describe, expect, it } from "vitest";
import { WeekView } from "../../src/week/index.js";
import { at, date, event, mountView, PLANS } from "../support/time-views.js";

const events = [
  event("Earlier", at(2026, 11, 18, 4), at(2026, 11, 18, 4, 30)),
  event("Train", at(2026, 11, 18, 5), at(2026, 11, 18, 5, 30)),
  event("Dinner", at(2026, 11, 18, 22), at(2026, 11, 18, 23)),
];

/** The week around the 18th, scrolled so two meetings lie above and one below the hours in view. */
function scrolled(): HTMLElement {
  const m = mountView(WeekView, { anchor: date(2026, 11, 18), events, plan: PLANS.desktop }, "en");
  const el = m.container.querySelector<HTMLElement>(".oh-tg-scroll")!;
  Object.defineProperty(el, "clientHeight", { configurable: true, value: 600 });
  act(() => {
    el.scrollTop = 7 * 60;
    fireEvent.scroll(el);
  });
  return m.container;
}

const nameOf = (day: number): string => dayHead(date(2026, 11, day), "en").label;

afterEach(() => {
  act(() => cleanup());
});

describe("the edge buttons say which meeting they reveal", () => {
  it("describes the nearest meeting above", () => {
    const root = scrolled();
    within(root).getByRole("button", {
      name: `${nameOf(18)} · 2 events above the hours in view: show the nearest`,
      description: "Train, 05:00 to 05:30",
    });
  });

  it("describes the nearest meeting below", () => {
    const root = scrolled();
    within(root).getByRole("button", {
      name: `${nameOf(18)} · An event below the hours in view: show it`,
      description: "Dinner, 22:00 to 23:00",
    });
  });

  it("keeps the lower button's full name and no capsule text of its own", () => {
    const root = scrolled();
    const below = within(root).getByRole("button", {
      name: `${nameOf(18)} · An event below the hours in view: show it`,
    });
    expect(below.querySelector(".oh-oos-text")).toBe(null);
  });
});
