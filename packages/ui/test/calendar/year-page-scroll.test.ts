/** @vitest-environment jsdom */
/*
 * A year has a scrollable sheet and no month buttons: PageUp and PageDown belong to the browser there,
 * the day under the keys stays put. With a way-on button mounted, a page key still pages.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useDayKeys } from "../../src/calendar/Shell/day-keys.js";
import type { MiniMonthDay } from "../../src/calendar/Shell/MiniMonth.js";

afterEach(cleanup);

const onDayPress = vi.fn();

/** One month's grid: days from the Monday on or before its first, marked outside by the month they fall in. */
function monthDays(): MiniMonthDay[] {
  const first = Date.parse("2026-01-01");
  const start = first - ((new Date(first).getUTCDay() + 6) % 7) * 86_400_000;
  return Array.from({ length: 42 }, (_, i) => {
    const day = new Date(start + i * 86_400_000);
    const id = day.toISOString().slice(0, 10);
    return {
      id,
      number: String(day.getUTCDate()),
      label: id,
      outside: !id.startsWith("2026-01"),
      picked: id === "2026-01-15",
    };
  });
}

const event = (key: string) => ({
  key,
  nativeEvent: new KeyboardEvent("keydown", { key }),
  preventDefault: vi.fn(),
  stopPropagation: vi.fn(),
});

describe("page keys with no way-on buttons", () => {
  it("a year leaves the page keys to the browser", async () => {
    const { result } = renderHook(() => useDayKeys(monthDays(), "year", false, onDayPress));
    expect(result.current.stopId).toBe("2026-01-15");
    for (const key of ["PageUp", "PageDown"]) {
      const e = event(key);
      await act(async () => result.current.keys(e as unknown as Parameters<typeof result.current.keys>[0]));
      expect(e.preventDefault).not.toHaveBeenCalled();
      expect(e.stopPropagation).not.toHaveBeenCalled();
      expect(result.current.stopId).toBe("2026-01-15");
    }
  });

  it("with a way-on button the page keys still page", async () => {
    const { result } = renderHook(() => useDayKeys(monthDays(), "rail", false, onDayPress));
    const button = document.createElement("button");
    const click = vi.fn();
    button.addEventListener("click", click);
    result.current.after.current = button;
    const e = event("PageDown");
    await act(async () => result.current.keys(e as unknown as Parameters<typeof result.current.keys>[0]));
    expect(e.preventDefault).toHaveBeenCalledTimes(1);
    expect(e.stopPropagation).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
  });
});
