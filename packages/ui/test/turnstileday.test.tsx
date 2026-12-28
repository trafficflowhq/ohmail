/** @vitest-environment jsdom */
/* A month arrow the browser blurs as it turns off hands the keys to the day that holds them;
 * a blur on purpose to another control still clears the memory. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MiniMonth, type MiniMonthDay, type MiniMonthHead } from "@ohmail/ui/calendar";

afterEach(cleanup);

const WEEKDAYS = [..."MTWTFSS"];

/** A week of seven days, numbered 1 to 7; the days before `floor` cannot be pressed. */
function week(lead: string, floor: number): MiniMonthDay[] {
  return Array.from({ length: 7 }, (_, i) => ({
    id: `${lead}-${i}`,
    number: String(i + 1),
    label: `${lead} ${i + 1}`,
    disabled: i + 1 < floor,
  }));
}

const head = (lead: string, before: boolean, after: boolean): MiniMonthHead => ({
  title: lead,
  hot: false,
  before: { label: "the month before", onPress: before ? () => {} : undefined },
  after: { label: "the month after", onPress: after ? () => {} : undefined },
});

const named = () => document.activeElement?.getAttribute("aria-label");

describe("the keys when a month arrow turns off", () => {
  it("the day that holds the keys takes the place when the browser blurs a disabled arrow", () => {
    const onDayPress = vi.fn();
    const month = (lead: string, back: boolean) => (
      <MiniMonth
        size="picker"
        takesKeys={false}
        weekdays={WEEKDAYS}
        days={week(lead, 3)}
        head={head(lead, back, true)}
        onDayPress={onDayPress}
      />
    );
    const { rerender } = render(month("leaf", true));
    const arrow = screen.getByRole<HTMLButtonElement>("button", { name: "the month before" });
    arrow.focus();
    arrow.click();
    const doc = arrow.ownerDocument;
    const was = doc.body.getAttribute("tabindex");
    doc.body.setAttribute("tabindex", "-1");
    const set = arrow.setAttribute.bind(arrow);
    const spy = vi.spyOn(arrow, "setAttribute").mockImplementation((name, value) => {
      set(name, value);
      if (name === "disabled") doc.body.focus();
    });
    try {
      rerender(month("ash", false));
      expect(named()).toBe("ash 3");
      expect(onDayPress).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      if (was === null) doc.body.removeAttribute("tabindex");
      else doc.body.setAttribute("tabindex", was);
    }
  });

  it("a focused way on that turns off hands the keys to the picked day", () => {
    const days = week("moss", 0).map((d) => (d.id === "moss-4" ? { ...d, picked: true } : d));
    const { rerender } = render(
      <MiniMonth weekdays={WEEKDAYS} days={days} head={head("moss", true, true)} onDayPress={() => {}} />,
    );
    screen.getByRole<HTMLButtonElement>("button", { name: "the month after" }).focus();
    rerender(
      <MiniMonth weekdays={WEEKDAYS} days={days} head={head("moss", true, false)} onDayPress={() => {}} />,
    );
    expect(named()).toBe("moss 5");
  });

  it("a blur on purpose to another control clears the memory, and the keys stay where they went", () => {
    const month = (after: boolean) => (
      <div>
        <button type="button">the page</button>
        <MiniMonth
          weekdays={WEEKDAYS}
          days={week("fern", 0)}
          head={head("fern", true, after)}
          onDayPress={() => {}}
        />
      </div>
    );
    const { rerender } = render(month(true));
    screen.getByRole<HTMLButtonElement>("button", { name: "the month after" }).focus();
    const page = screen.getByRole<HTMLButtonElement>("button", { name: "the page" });
    page.focus();
    rerender(month(false));
    expect(document.activeElement).toBe(page);
  });
});
