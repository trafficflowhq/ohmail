/** @vitest-environment jsdom */
/*
 * Holding a key must not press the day again and again: one Enter or Space, one press of the day.
 * An arrow held keeps moving, each press one day on.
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

describe("holding a key on a day", () => {
  it("presses the day once however long Enter or Space is held", () => {
    const press = vi.fn();
    render(<MiniMonth weekdays={WEEKDAYS} days={DAYS} onDayPress={press} />);
    const one = screen.getByRole<HTMLButtonElement>("button", { name: "One" });
    act(() => one.focus());
    expect(fireEvent.keyDown(one, { key: "Enter" })).toBe(false);
    expect(fireEvent.keyDown(one, { key: "Enter", repeat: true })).toBe(false);
    expect(fireEvent.keyDown(one, { key: " ", repeat: true })).toBe(false);
    expect(press.mock.calls).toEqual([["a"]]);
  });

  it("keeps moving while an arrow is held, and a fresh Space presses the day it lands on", () => {
    const press = vi.fn();
    render(<MiniMonth weekdays={WEEKDAYS} days={DAYS} onDayPress={press} />);
    const one = screen.getByRole<HTMLButtonElement>("button", { name: "One" });
    act(() => one.focus());
    expect(fireEvent.keyDown(one, { key: "ArrowRight", repeat: true })).toBe(false);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Two");
    const two = screen.getByRole<HTMLButtonElement>("button", { name: "Two" });
    expect(fireEvent.keyDown(two, { key: " " })).toBe(false);
    expect(press.mock.calls).toEqual([["b"]]);
  });
});
