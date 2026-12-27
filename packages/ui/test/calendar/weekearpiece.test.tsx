/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { EventChip } from "../../src/calendar/Grids/EventChip.js";
import { TimeGrid } from "../../src/calendar/Grids/TimeGrid.js";

afterEach(cleanup);

const hours = ["09:00", "10:00", "11:00"];

function asOldReader(node: HTMLElement) {
  node.removeAttribute("aria-description");
}

describe("the described words reach readers without aria-description", () => {
  it("keeps each pill's own day apart", () => {
    render(
      <>
        <EventChip size="pill" tone={null} title="Trip" label="Trip" description="Monday" />
        <EventChip size="pill" tone={null} title="Trip" label="Trip" description="Tuesday" />
      </>,
    );
    const pills = screen.getAllByRole("button", { name: "Trip" });
    pills.forEach(asOldReader);
    expect(pills[0].getAttribute("aria-describedby")).not.toBe(pills[1].getAttribute("aria-describedby"));
    expect(screen.getByRole("button", { name: "Trip", description: "Monday" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Trip", description: "Tuesday" })).toBeTruthy();
  });

  it("the day hears the cursor time, and drops every trace with the cursor", () => {
    const { rerender } = render(
      <TimeGrid
        heads={false}
        days={[
          { id: "mon", weekday: "Mon", date: "3", label: "Monday", cursor: { minutes: 545, length: 30 } },
        ]}
        firstHour={9}
        hourHeight={60}
        hourLabels={hours}
        onDayContextMenu={vi.fn()}
      />,
    );
    asOldReader(screen.getByRole("group", { name: "Monday" }));
    expect(screen.getByRole("group", { name: "Monday", description: "09:05" })).toBeTruthy();

    rerender(
      <TimeGrid
        heads={false}
        days={[{ id: "mon", weekday: "Mon", date: "3", label: "Monday" }]}
        firstHour={9}
        hourHeight={60}
        hourLabels={hours}
        onDayContextMenu={vi.fn()}
      />,
    );
    const bare = screen.getByRole("group", { name: "Monday" });
    expect(bare.hasAttribute("aria-description")).toBe(false);
    expect(bare.hasAttribute("aria-describedby")).toBe(false);
    expect(screen.queryByText("09:05")).toBeNull();
  });
});
