/** @vitest-environment jsdom */
/**
 * ON A PHONE'S NARROW WEEK, the hidden-busy times keep their hour off the free stretches: the grid counts them as
 * taken, so an hour split by a hidden meeting is no free stretch, and letting the hidden list go empty shows it again.
 */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { WeekView } from "../../src/week/index.js";
import { at, date, event, mountView, PLANS } from "../support/time-views.js";

afterEach(cleanup);

const day = date(2026, 11, 19);
const visible = [
  event("A", at(2026, 11, 19, 9), at(2026, 11, 19, 10)),
  event("B", at(2026, 11, 19, 12), at(2026, 11, 19, 13)),
];
const hidden = [event("H", at(2026, 11, 19, 10, 30), at(2026, 11, 19, 11, 30))];

describe("the compact week and the hidden hours", () => {
  it("does not offer an hour the hidden meetings occupy as free", () => {
    const { container } = mountView(WeekView, {
      anchor: day,
      plan: PLANS.phone,
      events: visible,
      hiddenBusy: hidden,
    });
    expect(container.querySelector(".oh-tg-free")).toBeNull();
    expect(screen.queryByRole("button", { name: /^H,/ })).toBeNull();
    expect(screen.getByRole("button", { name: /^A,/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^B,/ })).toBeTruthy();
  });

  it("shows the stretch as free once the hidden meetings are gone", () => {
    const m = mountView(WeekView, {
      anchor: day,
      plan: PLANS.phone,
      events: visible,
      hiddenBusy: hidden,
    });
    m.rerender({ hiddenBusy: [] });
    const free = m.container.querySelectorAll(".oh-tg-free");
    expect(free.length).toBe(1);
    expect(free[0]!.textContent).toBe("2 h free");
  });
});
