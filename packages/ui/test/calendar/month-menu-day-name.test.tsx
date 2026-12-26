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

describe("the month grid's date menu", () => {
  it("names the day's cell as a group and hears the menu key when the cell holds focus", () => {
    const onDateMenu = vi.fn();
    render(<MonthGrid weekdays={WEEKDAYS} weeks={[week(2)]} onDateMenu={onDateMenu} />);
    const cell = document.querySelector<HTMLElement>("[data-cal-drop-day]");
    expect(cell).not.toBeNull();
    fireEvent.contextMenu(cell!);
    expect(onDateMenu).toHaveBeenCalledTimes(1);
    const [id, opener] = onDateMenu.mock.calls[0]!;
    expect(id).toBe("d2");
    expect(opener).toBe(cell);
    cell!.focus();
    expect(document.activeElement).toBe(cell);
    const group = screen.getByRole("group", { name: "Monday 2 November" });
    expect(group).toBe(cell);
    expect(cell!.getAttribute("tabindex")).toBe("-1");
    fireEvent.keyDown(cell!, { key: `F${10}`, shiftKey: true });
    expect(onDateMenu).toHaveBeenCalledTimes(2);
    const [menuId, menuOpener, menuEvent] = onDateMenu.mock.calls[1]!;
    expect(menuId).toBe("d2");
    expect(menuOpener).toBe(cell);
    expect(menuEvent.type).toBe("keydown");
    fireEvent.keyDown(screen.getByRole("button", { name: "Monday 2 November" }), {
      key: `F${10}`,
      shiftKey: true,
    });
    expect(onDateMenu).toHaveBeenCalledTimes(3);
    const [buttonId, buttonOpener] = onDateMenu.mock.calls[2]!;
    expect(buttonId).toBe("d2");
    expect(buttonOpener).toBe(screen.getByRole("button", { name: "Monday 2 November" }));
  });
});
