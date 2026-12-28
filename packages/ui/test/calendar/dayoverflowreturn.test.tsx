/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MonthGrid, type MonthGridWeek } from "@ohmail/ui/calendar";

afterEach(cleanup);

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

function week(first: number): MonthGridWeek {
  return {
    id: `w${first}`,
    days: NAMES.map((name, i) => ({
      id: `d${first + i}`,
      number: String(first + i),
      label: `${name} ${first + i} November`,
    })),
  };
}

/** Wednesday (the fourth day) and Friday carry overflow marks. */
function weekWithOverflow(): MonthGridWeek {
  const w = week(2);
  w.days[2]!.more = { text: "+2", label: "2 more on 4 November" };
  w.days[4]!.more = { text: "+1", label: "1 more on 6 November" };
  return w;
}

function withoutWednesdayOverflow(week: MonthGridWeek): MonthGridWeek {
  const days = week.days.map((d) => (d.id === "d4" ? { ...d, more: undefined } : d));
  return { ...week, days };
}

describe("keeping the date focused when the overflow goes", () => {
  it("lands on the day's date button when a refresh takes its overflow button away", () => {
    const onDayPress = vi.fn();
    const onMorePress = vi.fn();
    const view = render(
      <MonthGrid
        weekdays={WEEKDAYS}
        weeks={[weekWithOverflow()]}
        onDayPress={onDayPress}
        onMorePress={onMorePress}
      />,
    );
    const wednesday = screen.getByRole("button", { name: "2 more on 4 November" });
    wednesday.focus();
    expect(document.activeElement).toBe(wednesday);
    view.rerender(
      <MonthGrid
        weekdays={WEEKDAYS}
        weeks={[withoutWednesdayOverflow(weekWithOverflow())]}
        onDayPress={onDayPress}
        onMorePress={onMorePress}
      />,
    );
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Wednesday 4 November" }));
    expect(onDayPress).not.toHaveBeenCalled();
    expect(onMorePress).not.toHaveBeenCalled();
  });

  it("lets focus keep its place on an overflow button that stays", () => {
    const onDayPress = vi.fn();
    const onMorePress = vi.fn();
    const view = render(
      <MonthGrid
        weekdays={WEEKDAYS}
        weeks={[weekWithOverflow()]}
        onDayPress={onDayPress}
        onMorePress={onMorePress}
      />,
    );
    const friday = screen.getByRole("button", { name: "1 more on 6 November" });
    friday.focus();
    expect(document.activeElement).toBe(friday);
    view.rerender(
      <MonthGrid
        weekdays={WEEKDAYS}
        weeks={[withoutWednesdayOverflow(weekWithOverflow())]}
        onDayPress={onDayPress}
        onMorePress={onMorePress}
      />,
    );
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "1 more on 6 November" }));
    expect(onDayPress).not.toHaveBeenCalled();
    expect(onMorePress).not.toHaveBeenCalled();
  });
});
