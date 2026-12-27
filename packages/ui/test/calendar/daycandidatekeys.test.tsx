/** @vitest-environment jsdom */
/*
 * A key fired while the input method is composing belongs to the candidate window, not the month:
 * an Enter with isComposing presses no day, an arrow with keyCode 229 moves no stop. A plain
 * ArrowRight moves to the next day and a plain Enter there presses it once.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MiniMonth, type MiniMonthDay } from "@ohmail/ui/calendar";

afterEach(cleanup);

const WEEKDAYS = ["M", "T", "W", "T", "F", "S", "S"];

const DAYS: MiniMonthDay[] = [
  { id: "a", number: "1", label: "One" },
  { id: "b", number: "2", label: "Two" },
];

describe("keys while the input method composes", () => {
  it("leaves an Enter and an arrow with keyCode 229 to the candidate window", () => {
    const press = vi.fn();
    render(<MiniMonth weekdays={WEEKDAYS} days={DAYS} onDayPress={press} />);
    const one = screen.getByRole<HTMLButtonElement>("button", { name: "One" });
    act(() => one.focus());
    expect(fireEvent.keyDown(one, { key: "Enter", isComposing: true })).toBe(true);
    expect(press).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(one, { key: "ArrowRight", keyCode: 229 })).toBe(true);
    expect(document.activeElement).toBe(one);
    expect(press).not.toHaveBeenCalled();
  });

  it("still moves on a plain ArrowRight and presses the day it lands on", () => {
    const press = vi.fn();
    render(<MiniMonth weekdays={WEEKDAYS} days={DAYS} onDayPress={press} />);
    const one = screen.getByRole<HTMLButtonElement>("button", { name: "One" });
    act(() => one.focus());
    expect(fireEvent.keyDown(one, { key: "ArrowRight" })).toBe(false);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Two");
    const two = screen.getByRole<HTMLButtonElement>("button", { name: "Two" });
    expect(fireEvent.keyDown(two, { key: "Enter" })).toBe(false);
    expect(press.mock.calls).toEqual([["b"]]);
  });
});
