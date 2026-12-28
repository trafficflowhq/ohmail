/** @vitest-environment jsdom */
/*
 * A small month leaves shifted keys to the browser and the app: a key with Shift held — an arrow or
 * Enter — is not the month's; the month answers only the plain keys.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MiniMonth, type MiniMonthDay } from "@ohmail/ui/calendar";

afterEach(cleanup);

const WEEKDAYS = ["M", "T", "W", "T", "F", "S", "S"];

/** Seven enabled days labelled 1 through 7; the first is picked, so the keys rest on it. */
const days: MiniMonthDay[] = Array.from({ length: 7 }, (_, i) => ({
  id: `day-${i + 1}`,
  number: String(i + 1),
  label: String(i + 1),
  outside: false,
  picked: i === 0,
}));

const keys = () => document.activeElement?.getAttribute("aria-label");
/** The day Tab stops on: the grid's first button, the picked day. */
const tabIn = () => act(() => within(screen.getByRole("grid")).getAllByRole("button")[0]!.focus());

describe("shifted keys in a small month", () => {
  it("Shift with an arrow or with Enter is not the month's: it stays on the day and presses nothing", () => {
    const onDayPress = vi.fn();
    render(<MiniMonth weekdays={WEEKDAYS} days={days} onDayPress={onDayPress} />);
    tabIn();
    expect(keys()).toBe("1");
    expect(fireEvent.keyDown(document.activeElement!, { key: "ArrowRight", shiftKey: true })).toBe(true);
    expect(keys()).toBe("1");
    expect(fireEvent.keyDown(document.activeElement!, { key: "Enter", shiftKey: true })).toBe(true);
    expect(keys()).toBe("1");
    expect(onDayPress).not.toHaveBeenCalled();
  });

  it("the plain keys still move and press: an arrow walks to the next day, Enter presses it", () => {
    const onDayPress = vi.fn();
    render(<MiniMonth weekdays={WEEKDAYS} days={days} onDayPress={onDayPress} />);
    tabIn();
    expect(fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" })).toBe(false);
    expect(keys()).toBe("2");
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(onDayPress).toHaveBeenCalledTimes(1);
    expect(onDayPress).toHaveBeenCalledWith("day-2");
  });
});
