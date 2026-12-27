/** @vitest-environment jsdom */
/**
 * The out-of-sight capsules name the day they open: a press scrolls to an event on a named day, so the day belongs
 * in the button's name, ahead of what the capsule says.
 */
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { dayHead } from "@ohmail/app-logic/calendar";
import { afterEach, describe, expect, it } from "vitest";
import { WeekView } from "../../src/week/index.js";
import { at, date, event, mountView, PLANS } from "../support/time-views.js";

const events = [
  event("dawn-early-first", at(2026, 11, 17, 5), at(2026, 11, 17, 5, 30)),
  event("dawn-early-second", at(2026, 11, 18, 5), at(2026, 11, 18, 5, 30)),
  event("late-evening-one", at(2026, 11, 18, 22), at(2026, 11, 18, 23)),
];

/** The week around the 18th of November, scrolled so events lie above and below the hours in view. */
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

describe("the out-of-sight capsules name their day", () => {
  it("names the seventeenth on its above button", () => {
    const root = scrolled();
    within(root).getByRole("button", {
      name: `${nameOf(17)} · An event above the hours in view: show it`,
    });
  });

  it("names the eighteenth on its above button", () => {
    const root = scrolled();
    within(root).getByRole("button", {
      name: `${nameOf(18)} · An event above the hours in view: show it`,
    });
  });

  it("names the eighteenth on its below button", () => {
    const root = scrolled();
    within(root).getByRole("button", {
      name: `${nameOf(18)} · An event below the hours in view: show it`,
    });
  });

  it("keeps three capsules and no more", () => {
    const root = scrolled();
    expect(root.querySelectorAll("button.oh-oos")).toHaveLength(3);
  });
});
