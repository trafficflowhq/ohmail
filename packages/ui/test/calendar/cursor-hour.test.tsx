/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { TimeGrid, type TimeGridDay } from "@ohmail/ui/calendar";

afterEach(cleanup);

const hours = ["09:00", "10:00", "11:00"];

describe("the focused day says which hour the arrows reached", () => {
  it("describes the cursor's hour, and follows it as the arrows move", () => {
    const { rerender } = render(
      <TimeGrid
        heads={false}
        days={[
          { id: "mon", weekday: "Mon", date: "3", label: "Monday", cursor: { minutes: 540, length: 60 } },
        ]}
        firstHour={9}
        hourHeight={60}
        hourLabels={hours}
        onDayContextMenu={vi.fn()}
      />,
    );
    expect(screen.getByRole("group", { name: "Monday" }).getAttribute("aria-description")).toBe("09:00");

    rerender(
      <TimeGrid
        heads={false}
        days={[
          { id: "mon", weekday: "Mon", date: "3", label: "Monday", cursor: { minutes: 600, length: 60 } },
        ]}
        firstHour={9}
        hourHeight={60}
        hourLabels={hours}
        onDayContextMenu={vi.fn()}
      />,
    );
    expect(screen.getByRole("group", { name: "Monday" }).getAttribute("aria-description")).toBe("10:00");

    rerender(
      <TimeGrid
        heads={false}
        days={[
          { id: "mon", weekday: "Mon", date: "3", label: "Monday", cursor: { minutes: 615, length: 60 } },
        ]}
        firstHour={9}
        hourHeight={60}
        hourLabels={hours}
        onDayContextMenu={vi.fn()}
      />,
    );
    expect(screen.getByRole("group", { name: "Monday" }).getAttribute("aria-description")).toBe("10:15");
  });

  it("leaves the description off a day without a cursor", () => {
    render(
      <TimeGrid
        heads={false}
        days={[{ id: "mon", weekday: "Mon", date: "3", label: "Monday" }]}
        firstHour={9}
        hourHeight={60}
        hourLabels={hours}
        onDayContextMenu={vi.fn()}
      />,
    );
    expect(screen.getByRole("group", { name: "Monday" }).hasAttribute("aria-description")).toBe(false);
  });

  it("with heads on, only the day under the cursor carries the description", () => {
    const days: TimeGridDay[] = [
      { id: "mon", weekday: "Mon", date: "3", label: "Monday", cursor: { minutes: 540, length: 60 } },
      { id: "tue", weekday: "Tue", date: "4", label: "Tuesday" },
    ];
    render(
      <TimeGrid days={days} firstHour={9} hourHeight={60} hourLabels={hours} onDayContextMenu={vi.fn()} />,
    );
    const focused = screen.getByRole("group", { name: "Monday" });
    expect(focused.getAttribute("aria-description")).toBe("09:00");
    expect(focused.getAttribute("tabindex")).toBe("0");
    expect(screen.getByRole("group", { name: "Tuesday" }).hasAttribute("aria-description")).toBe(false);
  });
});
