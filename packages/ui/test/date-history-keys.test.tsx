/** @vitest-environment jsdom */
/**
 * Alt+Arrow belongs to the browser — history back and forward — not to the picker's grid.
 * The grid must leave those keys unclaimed; before the fix it claimed them and moved a day.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { DatePicker } from "../src/primitives/DatePicker.js";

const LABELS = {
  dialog: "Pick a date",
  prevMonth: "Previous month",
  nextMonth: "Next month",
  today: "today",
};

/** Tuesday 2026-08-04, no floor — the picker's own starting shape. */
const TODAY = "2026-08-04";

let anchor: HTMLButtonElement | null = null;

afterEach(() => {
  cleanup();
  anchor?.remove();
  anchor = null;
});

function open() {
  const onPick = vi.fn();
  const onClose = vi.fn();
  anchor = document.createElement("button");
  document.body.appendChild(anchor);
  render(
    <DatePicker
      locale="en"
      today={TODAY}
      anchor={anchor}
      labels={LABELS}
      onPick={onPick}
      onClose={onClose}
    />,
  );
  const card = document.querySelector<HTMLElement>(".dp")!;
  const cell = (key: string) => card.querySelector<HTMLButtonElement>(`[data-day="${key}"]`);
  return { onPick, onClose, cell };
}

describe("Alt+arrows are left for the browser on the day grid", () => {
  it("leaves Alt+Left and Alt+Right alone: unclaimed, no move, no pick", () => {
    const { cell, onPick, onClose } = open();
    const day = cell(TODAY)!;
    day.focus();
    const back = fireEvent.keyDown(day, { key: "ArrowLeft", altKey: true });
    const forward = fireEvent.keyDown(day, { key: "ArrowRight", altKey: true });
    expect(back).toBe(true);
    expect(forward).toBe(true);
    expect(document.activeElement).toBe(day);
    expect(onPick).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("a plain arrow still moves the grid", () => {
    const { cell } = open();
    const day = cell(TODAY)!;
    day.focus();
    const moved = fireEvent.keyDown(day, { key: "ArrowRight" });
    expect(moved).toBe(false);
    expect(document.activeElement).toBe(cell("2026-08-05"));
  });
});
