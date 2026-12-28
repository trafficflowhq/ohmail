/** @vitest-environment jsdom */
/**
 * Two same-titled meetings in different rooms read apart: the description above the day's hours and the week's
 * nearest-meeting description carry the room, while the visible words stay as they are.
 */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DayView } from "../../src/day/index.js";
import { WeekView } from "../../src/week/index.js";
import { at, date, event, mountView, PLANS } from "../support/time-views.js";

afterEach(cleanup);

const DAY = date(2026, 11, 18);

/** The hours scrolled so the early meetings lie above the hours in view. */
function scrolled(container: HTMLElement): void {
  const el = container.querySelector<HTMLElement>(".oh-tg-scroll")!;
  Object.defineProperty(el, "clientHeight", { configurable: true, value: 600 });
  act(() => {
    el.scrollTop = 420;
    fireEvent.scroll(el);
  });
}

const clinic = (id: string, second: string) =>
  event(id, at(2026, 11, 18, 5), at(2026, 11, 18, 5, 30), { title: "Clinic", second });

describe("the rooms of same-titled meetings read apart", () => {
  it("Day tells the two clinics apart in the description above", () => {
    const { container } = mountView(DayView, {
      anchor: DAY,
      events: [clinic("a", "East"), clinic("b", "West")],
    });
    scrolled(container);
    const above = screen.getByRole("button", { name: /above the hours/ });
    const ids = (above.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean);
    const said = ids.map((id) => document.getElementById(id)?.textContent ?? "").sort();
    expect(said).toEqual(["05:00 Clinic · East", "05:00 Clinic · West"]);
    const texts = Array.from(above.querySelectorAll(".oh-oos-text")).map((node) => node.textContent);
    expect(texts).toEqual(["05:00 Clinic", "05:00 Clinic"]);
  });

  it("Week names the morning clinic's room and leaves the trimmed evening room out", () => {
    const events = [
      clinic("a", "West"),
      event("Dinner", at(2026, 11, 18, 22), at(2026, 11, 18, 23), { second: " Dinner " }),
    ];
    const { container } = mountView(WeekView, { anchor: DAY, events, plan: PLANS.desktop });
    scrolled(container);
    within(container).getByRole("button", {
      name: /above the hours/,
      description: "Clinic, 05:00 to 05:30 · West",
    });
    within(container).getByRole("button", {
      name: /below the hours/,
      description: "Dinner, 22:00 to 23:00",
    });
  });
});
