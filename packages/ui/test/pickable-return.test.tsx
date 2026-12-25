/** @vitest-environment jsdom */
/**
 * The Previous-month step must not strand the cursor on a day the floor forbids.
 *
 * Stepping back a month keeps the day-of-month, which can land BEFORE the minimum — then the
 * lone tab stop sits on a disabled cell and Enter does nothing. The step must instead return
 * the first pickable day of the month being shown, and a month step that stays legal (June 27
 * back to May 27 with a floor of May 20) keeps that very day.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { DatePicker } from "../src/primitives/DatePicker.js";

afterEach(cleanup);

const LABELS = {
  dialog: "Pick a date",
  prevMonth: "Previous month",
  nextMonth: "Next month",
  today: "today",
};

/** The floor: nothing before May 20 2026 may be picked. */
const MIN = "2026-05-20";

function open(today: string, over: Partial<React.ComponentProps<typeof DatePicker>> = {}) {
  const onPick = vi.fn();
  const onClose = vi.fn();
  const anchor = document.createElement("button");
  document.body.appendChild(anchor);
  const utils = render(
    <DatePicker
      locale="en"
      today={today}
      min={MIN}
      anchor={anchor}
      labels={LABELS}
      onPick={onPick}
      onClose={onClose}
      {...over}
    />,
  );
  const card = document.querySelector<HTMLElement>(".dp")!;
  const cell = (key: string) => card.querySelector<HTMLButtonElement>(`[data-day="${key}"]`);
  const cells = () => [...card.querySelectorAll<HTMLButtonElement>("[data-day]")];
  return { onPick, onClose, anchor, card, cell, cells, ...utils };
}

describe("Previous returns the first pickable day of the month it shows", () => {
  it("clamps a stepped-back cursor to the floor, and Enter picks that day", () => {
    const { card, cells, cell, onPick } = open("2026-06-02");
    fireEvent.click(card.querySelector<HTMLButtonElement>(".dp-nav-prev")!);
    // The old step put the tab stop on May 2 — disabled, dead to Enter. It must be May 20.
    const stops = cells().filter((c) => c.tabIndex === 0);
    expect(stops).toHaveLength(1);
    expect(stops[0]!.dataset.day).toBe(MIN);
    expect(stops[0]!.getAttribute("aria-disabled")).toBeNull();
    expect(stops[0]).toBe(cell(MIN));
    stops[0]!.focus();
    fireEvent.keyDown(stops[0]!, { key: "Enter" });
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith(MIN);
  });

  it("keeps a legal day-of-month, and an enabled month button keeps focus", () => {
    const { card, cells } = open("2026-06-27");
    const prev = card.querySelector<HTMLButtonElement>(".dp-nav-prev")!;
    const next = card.querySelector<HTMLButtonElement>(".dp-nav-next")!;
    fireEvent.click(prev);
    expect(cells().filter((c) => c.tabIndex === 0)[0]!.dataset.day).toBe("2026-05-27");
    next.focus();
    fireEvent.click(next);
    expect(cells().filter((c) => c.tabIndex === 0)[0]!.dataset.day).toBe("2026-06-27");
    // The Next arrow is never disabled, so focus must still rest on it after the step.
    expect(document.activeElement).toBe(next);
  });
});
