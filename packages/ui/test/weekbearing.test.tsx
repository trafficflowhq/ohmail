/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { TimeGrid, type TimeGridDay } from "../src/calendar/Grids/TimeGrid.js";

afterEach(cleanup);

const tuesday: TimeGridDay = {
  id: "2026-11-17",
  weekday: "Tue",
  date: "17",
  label: "Tuesday 17 November",
  picked: true,
};
const wednesday: TimeGridDay = {
  id: "2026-11-18",
  weekday: "Wed",
  date: "18",
  label: "Wednesday 18 November",
  today: true,
};

describe("the week by day", () => {
  it("says which day column is the picked one, and keeps today on the head", () => {
    render(<TimeGrid days={[tuesday, wednesday]} firstHour={9} hourLabels={["09", "10"]} hourHeight={40} />);
    const pickedGroup = screen.getByRole("group", { name: "Tuesday 17 November" });
    const todayGroup = screen.getByRole("group", { name: "Wednesday 18 November" });
    expect(pickedGroup.getAttribute("aria-current")).toBe("true");
    expect(todayGroup.getAttribute("aria-current")).toBeNull();
    expect(screen.getByRole("button", { name: "Wednesday 18 November" }).getAttribute("aria-current")).toBe(
      "date",
    );
    expect(
      screen.getByRole("button", { name: "Tuesday 17 November" }).getAttribute("aria-current"),
    ).toBeNull();
  });

  it("leaves every column plain once the pick is gone", () => {
    const { rerender } = render(
      <TimeGrid days={[tuesday, wednesday]} firstHour={9} hourLabels={["09", "10"]} hourHeight={40} />,
    );
    rerender(
      <TimeGrid
        days={[{ ...tuesday, picked: false }, wednesday]}
        firstHour={9}
        hourLabels={["09", "10"]}
        hourHeight={40}
      />,
    );
    expect(
      screen.getByRole("group", { name: "Tuesday 17 November" }).getAttribute("aria-current"),
    ).toBeNull();
    expect(
      screen.getByRole("group", { name: "Wednesday 18 November" }).getAttribute("aria-current"),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Wednesday 18 November" }).getAttribute("aria-current")).toBe(
      "date",
    );
  });
});
