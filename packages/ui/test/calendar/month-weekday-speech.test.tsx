/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, isInaccessible, render } from "@testing-library/react";
import { MonthGrid, type MonthGridWeek } from "@ohmail/ui/calendar";

afterEach(cleanup);

const LETTERS = ["M", "T", "W", "T", "F", "S", "S"];
const NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** One week: Monday 7 December 2026 through Sunday 13 December 2026. */
function week(): MonthGridWeek {
  return {
    id: "w-first",
    days: NAMES.map((name, i) => ({
      id: `day-${7 + i}`,
      number: String(7 + i),
      label: `${name} ${7 + i} December`,
    })),
  };
}

describe("the month grid's weekday initials", () => {
  it("leaves the seven loose letters out of speech while they stay printed in order", () => {
    const { container } = render(<MonthGrid weekdays={LETTERS} weeks={[week()]} compact />);
    const wrapper = container.querySelector<HTMLElement>(".oh-mo-wd");
    expect(wrapper).not.toBeNull();
    const spans = wrapper!.querySelectorAll("span");
    expect(spans.length).toBe(7);
    expect(isInaccessible(spans[0]!)).toBe(true);
    expect(wrapper!.textContent).toBe("MTWTFSS");
  });

  it("still hears a press on a date and names the day itself", () => {
    const onDayPress = vi.fn();
    render(<MonthGrid weekdays={LETTERS} weeks={[week()]} compact onDayPress={onDayPress} />);
    const button = Array.from(document.querySelectorAll<HTMLButtonElement>("button.oh-mo-date")).find(
      (b) => b.getAttribute("aria-label") === "Thursday 10 December",
    );
    expect(button).toBeDefined();
    fireEvent.click(button!);
    expect(onDayPress).toHaveBeenCalledTimes(1);
    expect(onDayPress).toHaveBeenCalledWith("day-10");
  });
});
