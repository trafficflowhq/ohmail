/** @vitest-environment jsdom */
/*
 * A page keys off the day under the keys, not off the head: from December 6 shown in November's rail
 * PageUp lands on November 6, from October 31 PageDown lands on November 30. Paging away past the
 * month on screen goes on by two months, the head's way on pressed twice.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useDayKeys } from "../../src/calendar/Shell/day-keys.js";
import type { MiniMonthDay } from "../../src/calendar/Shell/MiniMonth.js";

afterEach(cleanup);

const onDayPress = vi.fn();
const MONTHS = ["2026-09", "2026-10", "2026-11", "2026-12", "2027-01"];

/** One month's grid: 42 days from the Monday on or before its first, marked outside by the month they fall in. */
function monthDays(month: string): MiniMonthDay[] {
  const first = Date.parse(`${month}-01`);
  const start = first - ((new Date(first).getUTCDay() + 6) % 7) * 86_400_000;
  return Array.from({ length: 42 }, (_, i) => {
    const day = new Date(start + i * 86_400_000);
    const id = day.toISOString().slice(0, 10);
    return { id, number: String(day.getUTCDate()), label: id, outside: !id.startsWith(month) };
  });
}

/** The rail with both way-on buttons kept: clicking one draws the month beside the one shown. */
function rail() {
  const { result, rerender } = renderHook(
    (props: { month: string }) => useDayKeys(monthDays(props.month), "rail", false, onDayPress),
    { initialProps: { month: "2026-11" } },
  );
  let at = MONTHS.indexOf("2026-11");
  const wire = (name: "before" | "after", step: number) => {
    const button = document.createElement("button");
    button.addEventListener("click", () => {
      at += step;
      rerender({ month: MONTHS[at]! });
    });
    result.current[name].current = button;
  };
  wire("before", -1);
  wire("after", 1);
  return result;
}

async function press(result: ReturnType<typeof rail>, key: string) {
  await act(async () =>
    result.current.keys({
      key,
      nativeEvent: new KeyboardEvent("keydown", { key }),
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as Parameters<typeof result.current.keys>[0]),
  );
}

describe("a page keys off the day under the keys, not off the head", () => {
  it("from the month beside on screen, the keys land a month from the held day", async () => {
    const up = rail();
    act(() => up.current.hold("2026-12-06"));
    await press(up, "PageUp");
    expect(up.current.stopId).toBe("2026-11-06");

    const down = rail();
    act(() => down.current.hold("2026-12-06"));
    await press(down, "PageDown");
    expect(down.current.stopId).toBe("2027-01-06");
    expect(onDayPress).not.toHaveBeenCalled();
  });

  it("from the month before on screen, a page down lands on the month shown and up goes two back", async () => {
    const down = rail();
    act(() => down.current.hold("2026-10-31"));
    await press(down, "PageDown");
    expect(down.current.stopId).toBe("2026-11-30");

    const up = rail();
    act(() => up.current.hold("2026-10-31"));
    await press(up, "PageUp");
    expect(up.current.stopId).toBe("2026-09-30");
    expect(onDayPress).not.toHaveBeenCalled();
  });

  it("an inside day still pages one month by the same date", async () => {
    const result = rail();
    act(() => result.current.hold("2026-11-20"));
    await press(result, "PageDown");
    expect(result.current.stopId).toBe("2026-12-20");
    expect(onDayPress).not.toHaveBeenCalled();
  });
});
