/** @vitest-environment jsdom */
/*
 * When the month catches up (a page drawn after the keys left), the pending landing must not pull the
 * focus out of a field the typing went to: it keeps working when a control outside the grid holds it,
 * and still lands on the new day when the focus stayed in the grid or was lost to the body.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MiniMonth, type MiniMonthDay, type MiniMonthHead } from "@ohmail/ui/calendar";

afterEach(cleanup);

const WEEKDAYS = Array.from("MTWTFSS");

/** Seven days of one month, each pressable. */
const monthOf = (name: string): MiniMonthDay[] =>
  Array.from({ length: 7 }, (_, i) => {
    const n = String(i + 1);
    return { id: `${name}${n}`, number: n, label: `${name}${n}` };
  });

const head = (title: string, after: () => void): MiniMonthHead => ({
  title,
  hot: false,
  before: { label: "Prev" },
  after: { label: "Next", onPress: after },
});

const shell = (title: string, after: () => void) => (
  <>
    <input aria-label="date field" />
    <MiniMonth head={head(title, after)} weekdays={WEEKDAYS} days={monthOf(title)} onDayPress={() => {}} />
  </>
);

describe("the date field keeps the typing while the month catches up", () => {
  it("leaves the focus where the typing went when the new month is drawn", () => {
    const after = vi.fn();
    const { rerender } = render(shell("May", after));
    act(() => screen.getByLabelText("May1").focus());
    fireEvent.keyDown(document.activeElement!, { key: "PageDown" });
    expect(after).toHaveBeenCalledTimes(1);
    act(() => screen.getByLabelText("date field").focus());
    rerender(shell("Jun", after));
    expect(document.activeElement).toBe(screen.getByLabelText("date field"));
  });

  it("still lands on the first day of the new month when the focus stayed in the grid", () => {
    const after = vi.fn();
    const { rerender } = render(shell("May", after));
    act(() => screen.getByLabelText("May1").focus());
    fireEvent.keyDown(document.activeElement!, { key: "PageDown" });
    expect(after).toHaveBeenCalledTimes(1);
    rerender(shell("Jun", after));
    const stop = document.activeElement as HTMLElement;
    expect(stop.getAttribute("aria-label")).toBe("Jun1");
    expect(stop.tabIndex).toBe(0);
  });
});
