/** @vitest-environment jsdom */
/**
 * Page Up must land on a pickable day when it enters the floor's month from the following month.
 *
 * Stepping back a month keeps the day-of-month, which can land BEFORE the minimum — then the
 * lone tab stop sits on a disabled cell and Enter does nothing. Entering the floor's month
 * from the following month must land on the first day the floor allows (June 2 back to May 20
 * with a floor of May 20), while a legal step (June 27 back to May 27) keeps that very day.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { DatePicker } from "../../src/primitives/DatePicker.js";

afterEach(cleanup);

const LABELS = {
  dialog: "Pick a date",
  prevMonth: "Previous month",
  nextMonth: "Next month",
  today: "today",
};

/** The floor: nothing before May 20 2026 may be picked. */
const MIN = "2026-05-20";

function open(today: string) {
  const onPick = vi.fn();
  const anchor = document.createElement("button");
  document.body.appendChild(anchor);
  render(
    <DatePicker
      locale="en"
      today={today}
      min={MIN}
      anchor={anchor}
      labels={LABELS}
      onPick={onPick}
      onClose={vi.fn()}
    />,
  );
  const card = document.querySelector<HTMLElement>(".dp")!;
  const cell = (key: string) => card.querySelector<HTMLButtonElement>(`[data-day="${key}"]`);
  const stop = () =>
    [...card.querySelectorAll<HTMLButtonElement>("[data-day]")].find((c) => c.tabIndex === 0)!;
  return { onPick, card, cell, stop };
}

describe("Page Up keeps the picker on a usable day at the earliest month", () => {
  it("lands on the floor from June 2, and Enter picks that day", () => {
    const { onPick, cell, stop } = open("2026-06-02");
    stop().focus();
    // A plain step would focus May 2 — disabled, dead to Enter. It must be May 20.
    fireEvent.keyDown(stop(), { key: "PageUp" });
    const here = stop();
    expect(here.dataset.day).toBe(MIN);
    expect(here.getAttribute("aria-disabled")).toBeNull();
    expect(here).toBe(cell(MIN));
    fireEvent.keyDown(here, { key: "Enter" });
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith(MIN);
  });

  it("keeps a legal day-of-month, and Enter picks it", () => {
    const { onPick, stop } = open("2026-06-27");
    stop().focus();
    fireEvent.keyDown(stop(), { key: "PageUp" });
    const here = stop();
    expect(here.dataset.day).toBe("2026-05-27");
    fireEvent.keyDown(here, { key: "Enter" });
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith("2026-05-27");
  });
});
