/** @vitest-environment jsdom */
/*
 * Coming back to the month after leaving it: walk to a day with the keys, move focus out, and let the app
 * pick another day. The single stop of Tab belongs to the newly picked day; while the keys rest in the grid
 * they keep their day, and a redraw with the same pick changes nothing.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MiniMonth, type MiniMonthDay } from "@ohmail/ui/calendar";

afterEach(cleanup);

const WEEKDAYS = ["M", "T", "W", "T", "F", "S", "S"];

/** 35 days starting on the last Monday of November, so December fills whole weeks between them. */
const DAYS: MiniMonthDay[] = Array.from({ length: 35 }, (_, i) => {
  const id = new Date(Date.UTC(2026, 10, 30 + i)).toISOString().slice(0, 10);
  return {
    id,
    number: String(Number(id.slice(8))),
    label: id,
    outside: !id.startsWith("2026-12"),
  };
});
/** The same days with one of them picked. */
const withPick = (picked: string, days: MiniMonthDay[] = DAYS) =>
  days.map((d) => (d.id === picked ? { ...d, picked: true } : d));

const onDayPress = vi.fn();
const page = (days: MiniMonthDay[]) => (
  <>
    <button type="button">Elsewhere</button>
    <MiniMonth size="rail" weekdays={WEEKDAYS} days={days} onDayPress={onDayPress} />
  </>
);

const day = (label: string) => screen.getByLabelText<HTMLButtonElement>(label);
const stopLabels = () =>
  within(screen.getByRole("grid"))
    .getAllByRole("button")
    .filter((b) => b.tabIndex === 0)
    .map((b) => b.getAttribute("aria-label"));

describe("a month returning to a newly picked day", () => {
  it("moves the single stop to the new pick when the keys were left for the page", () => {
    const { rerender } = render(page(withPick("2026-12-05")));
    act(() => day("2026-12-05").focus());
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(day("2026-12-06"));
    act(() => screen.getByRole("button", { name: "Elsewhere" }).focus());
    rerender(page(withPick("2026-12-12")));
    expect(screen.getByRole("button", { name: "Elsewhere" })).toBe(document.activeElement);
    expect(stopLabels()).toEqual(["2026-12-12"]);
    expect(onDayPress).not.toHaveBeenCalled();
  });

  it("keeps the stop and the focus on the walked-to day while the keys rest in the grid", () => {
    const { rerender } = render(page(withPick("2026-12-05")));
    act(() => day("2026-12-05").focus());
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    rerender(page(withPick("2026-12-12")));
    expect(document.activeElement).toBe(day("2026-12-06"));
    expect(stopLabels()).toEqual(["2026-12-06"]);
    /* A fresh days array with the same pick changes nothing. */
    rerender(
      page(
        withPick(
          "2026-12-12",
          DAYS.map((d) => ({ ...d })),
        ),
      ),
    );
    expect(document.activeElement).toBe(day("2026-12-06"));
    expect(stopLabels()).toEqual(["2026-12-06"]);
  });
});
