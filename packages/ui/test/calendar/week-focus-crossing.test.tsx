/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { TimeGrid, type TimeGridDay } from "@ohmail/ui/calendar";

afterEach(cleanup);

const hours = ["09:00", "10:00", "11:00"];
const cursor = { minutes: 555, length: 60 };

/** Two stable days, with the cursor on whichever of them the week names. */
function daysWithCursorOn(id: "mon" | "tue"): TimeGridDay[] {
  return [
    { id: "mon", weekday: "Mon", date: "3", label: "Monday", cursor: id === "mon" ? cursor : undefined },
    { id: "tue", weekday: "Tue", date: "4", label: "Tuesday", cursor: id === "tue" ? cursor : undefined },
  ];
}

describe("moving across a week keeps the keyboard on the new day", () => {
  it("hands the focus from the old day to the new day when the cursor moves", () => {
    const menuKey = vi.fn();
    const { rerender } = render(
      <TimeGrid
        heads={false}
        days={daysWithCursorOn("mon")}
        firstHour={9}
        hourHeight={60}
        hourLabels={hours}
        onDayContextMenu={vi.fn()}
        onDayMenuKey={menuKey}
      />,
    );
    screen.getByRole("group", { name: "Monday" }).focus();

    rerender(
      <TimeGrid
        heads={false}
        days={daysWithCursorOn("tue")}
        firstHour={9}
        hourHeight={60}
        hourLabels={hours}
        onDayContextMenu={vi.fn()}
        onDayMenuKey={menuKey}
      />,
    );
    expect(document.activeElement).toBe(screen.getByRole("group", { name: "Tuesday" }));

    const event = new KeyboardEvent("keydown", { key: "ContextMenu", bubbles: true });
    (document.activeElement as HTMLElement).dispatchEvent(event);
    expect(menuKey).toHaveBeenCalledTimes(1);
    expect(menuKey.mock.calls[0]?.[0]).toBe("tue");
    expect(menuKey.mock.calls[0]?.[1]).toBe(555);
    expect(menuKey.mock.calls[0]?.[2]?.nativeEvent).toBe(event);
  });

  it("leaves a control outside the grid where it stands", () => {
    const { rerender } = render(
      <>
        <button type="button">A button beside the grid</button>
        <TimeGrid
          heads={false}
          days={daysWithCursorOn("tue")}
          firstHour={9}
          hourHeight={60}
          hourLabels={hours}
          onDayContextMenu={vi.fn()}
          onDayMenuKey={vi.fn()}
        />
      </>,
    );
    const outside = screen.getByRole("button", { name: "A button beside the grid" });
    outside.focus();

    rerender(
      <>
        <button type="button">A button beside the grid</button>
        <TimeGrid
          heads={false}
          days={daysWithCursorOn("mon")}
          firstHour={9}
          hourHeight={60}
          hourLabels={hours}
          onDayContextMenu={vi.fn()}
          onDayMenuKey={vi.fn()}
        />
      </>,
    );
    expect(document.activeElement).toBe(outside);
  });
});
