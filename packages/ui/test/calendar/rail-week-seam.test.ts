/** @vitest-environment jsdom */
/*
 * An arrow that leaves the last week of the month carries on into the month beside: the day it left,
 * a stride on from where that day falls there — not back to the month's first day. A page keeps its way.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useDayKeys } from "../../src/calendar/Shell/day-keys.js";
import type { MiniMonthDay } from "../../src/calendar/Shell/MiniMonth.js";

afterEach(cleanup);

const onDayPress = vi.fn();

/** One month's grid: the days from a start, marked outside by the month they fall in. */
function month(from: string, inMonth: string): MiniMonthDay[] {
  const start = Date.parse(from);
  return Array.from({ length: 42 }, (_, i) => {
    const day = new Date(start + i * 86_400_000);
    const id = day.toISOString().slice(0, 10);
    return { id, number: String(day.getUTCDate()), label: id, outside: !id.startsWith(inMonth) };
  });
}

/** A month with the month beside it behind its after button: pressing it redraws that month. */
function picker(days: MiniMonthDay[], next: MiniMonthDay[]) {
  const { result, rerender } = renderHook(
    (props: { view: MiniMonthDay[] }) => useDayKeys(props.view, "rail", false, onDayPress),
    { initialProps: { view: days } },
  );
  const button = document.createElement("button");
  button.addEventListener("click", () => rerender({ view: next }));
  result.current.after.current = button;
  return result;
}

function press(result: ReturnType<typeof picker>, key: string) {
  act(() =>
    result.current.keys({
      key,
      nativeEvent: new KeyboardEvent("keydown", { key }),
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as Parameters<typeof result.current.keys>[0]),
  );
}

describe("an arrow past the last week of the month", () => {
  it("carries on from the day it left, in the month beside, instead of the month's first", () => {
    const result = picker(month("2026-10-26", "2026-11"), month("2026-11-30", "2026-12"));
    act(() => result.current.hold("2026-12-06"));
    press(result, "ArrowRight");
    expect(result.current.stopId).toBe("2026-12-07");

    const fresh = picker(month("2026-10-26", "2026-11"), month("2026-11-30", "2026-12"));
    act(() => fresh.current.hold("2026-12-06"));
    press(fresh, "ArrowDown");
    expect(fresh.current.stopId).toBe("2026-12-13");
  });

  it("a page still goes a month on by the same date", () => {
    const result = picker(month("2026-10-26", "2026-11"), month("2026-11-30", "2026-12"));
    act(() => result.current.hold("2026-11-20"));
    press(result, "PageDown");
    expect(result.current.stopId).toBe("2026-12-20");
  });
});
