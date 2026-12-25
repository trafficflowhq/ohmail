/** @vitest-environment jsdom */
/*
 * The small month's cells speak the pick: a day the app picked is said to be selected, where the
 * markup alone kept it a picture only. Today keeps aria-current and is not mistaken for the pick.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MiniMonth, type MiniMonthDay } from "@ohmail/ui/calendar";

afterEach(cleanup);

const WEEKDAYS = ["M", "T", "W", "T", "F", "S", "S"];

/** Seven days; the second is today, the third the one picked. */
const days = (pick: (id: string) => boolean = () => false): MiniMonthDay[] =>
  Array.from({ length: 7 }, (_, i) => ({
    id: String(i + 1),
    number: String(i + 1),
    label: "Day " + (i + 1),
    today: i === 1,
    picked: pick(String(i + 1)),
  }));

/** The cells said to be selected. */
const selected = () => screen.getAllByRole("gridcell", { selected: true });

describe("the small month tells the picked day from today", () => {
  it("says which cell holds the pick, and only that one", () => {
    const press = vi.fn();
    render(<MiniMonth weekdays={WEEKDAYS} days={days((id) => id === "3")} onDayPress={press} />);
    const cells = selected();
    expect(cells).toHaveLength(1);
    expect(within(cells[0]!).getByRole("button", { name: "Day 3" })).toBeDefined();
  });

  it("keeps today marked as today, not as the pick", () => {
    render(<MiniMonth weekdays={WEEKDAYS} days={days((id) => id === "3")} />);
    expect(screen.getByRole("button", { name: "Day 2" }).getAttribute("aria-current")).toBe("date");
    expect(screen.getByRole("button", { name: "Day 3" }).getAttribute("aria-current")).toBe(null);
  });

  it("walks the focus with the arrow without moving the pick", () => {
    render(<MiniMonth weekdays={WEEKDAYS} days={days((id) => id === "3")} />);
    fireEvent.keyDown(screen.getByRole("button", { name: "Day 3" }), { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Day 4" }));
    const cells = selected();
    expect(cells).toHaveLength(1);
    expect(within(cells[0]!).getByRole("button", { name: "Day 3" })).toBeDefined();
  });

  it("follows the pick when the app moves it", () => {
    const { rerender } = render(<MiniMonth weekdays={WEEKDAYS} days={days((id) => id === "3")} />);
    rerender(<MiniMonth weekdays={WEEKDAYS} days={days((id) => id === "5")} />);
    const moved = selected();
    expect(moved).toHaveLength(1);
    expect(within(moved[0]!).getByRole("button", { name: "Day 5" })).toBeDefined();
    rerender(<MiniMonth weekdays={WEEKDAYS} days={days()} />);
    expect(screen.queryAllByRole("gridcell", { selected: true })).toHaveLength(0);
    expect(screen.queryAllByRole("gridcell", { selected: false })).toHaveLength(0);
  });
});
