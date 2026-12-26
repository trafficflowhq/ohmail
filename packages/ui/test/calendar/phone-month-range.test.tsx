/** @vitest-environment jsdom */
/*
 * The compact phone month has no head and no label. Its grid takes the month's name from the dates it
 * covers: the first and last day in display order that is not outside, named as they already are.
 * A label supplied keeps its place; the other sizes are left as they were.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MiniMonth, type MiniMonthDay } from "@ohmail/ui/calendar";

afterEach(cleanup);

const WEEKDAYS = ["M", "T", "W", "T", "F", "S", "S"];

/** 35 days from the last of November 2026 to the third of January 2027; December lies within. */
function days(): MiniMonthDay[] {
  const start = Date.UTC(2026, 10, 30);
  return Array.from({ length: 35 }, (_, i) => {
    const at = new Date(start + i * 86_400_000);
    const number = at.getUTCDate();
    return {
      id: at.toISOString().slice(0, 10),
      number: String(number),
      label: `December ${number}`,
      outside: at.getUTCMonth() !== 11,
    };
  });
}

describe("the phone month's grid, named by the dates it covers", () => {
  it("takes its name from the first and last day of the month", () => {
    render(<MiniMonth size="phone" compactDays weekdays={WEEKDAYS} days={days()} onDayPress={vi.fn()} />);
    expect(screen.getByRole("grid", { name: "December 1 – December 31" })).toBeTruthy();
  });

  it("keeps a label supplied, over what the dates would say", () => {
    const { rerender } = render(
      <MiniMonth size="phone" compactDays weekdays={WEEKDAYS} days={days()} onDayPress={vi.fn()} />,
    );
    rerender(
      <MiniMonth
        size="phone"
        compactDays
        weekdays={WEEKDAYS}
        days={days()}
        label="December 2026"
        onDayPress={vi.fn()}
      />,
    );
    expect(screen.getByRole("grid", { name: "December 2026" })).toBeTruthy();
  });

  it("names one day by itself, and none at all leaves the grid without a name", () => {
    const single = days()
      .filter((d) => !d.outside)
      .slice(0, 1);
    const none = days().map((d) => ({ ...d, outside: true }));
    const { rerender } = render(
      <MiniMonth size="phone" compactDays weekdays={WEEKDAYS} days={single} onDayPress={vi.fn()} />,
    );
    expect(screen.getByRole("grid", { name: "December 1" })).toBeTruthy();
    rerender(<MiniMonth size="phone" compactDays weekdays={WEEKDAYS} days={none} onDayPress={vi.fn()} />);
    expect(screen.getByRole("grid").getAttribute("aria-label")).toBeNull();
  });

  it("leaves the other sizes as they were, without a name", () => {
    render(<MiniMonth size="rail" weekdays={WEEKDAYS} days={days()} onDayPress={vi.fn()} />);
    expect(screen.getByRole("grid").getAttribute("aria-label")).toBeNull();
  });
});
