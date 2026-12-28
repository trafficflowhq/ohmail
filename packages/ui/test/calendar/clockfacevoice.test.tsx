/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { TimeGrid, type TimeGridDay } from "../../src/calendar/Grids/TimeGrid.js";

afterEach(cleanup);

const day: TimeGridDay = { id: "d", label: "Monday", weekday: "Mon", date: "7", today: true };

function currentTimeText(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[aria-current="time"]')).map(
    (el) => el.textContent ?? "",
  );
}

describe("naming the current time among the hours", () => {
  it("marks the one current hour, also at a quarter past", () => {
    const { container, rerender } = render(
      <TimeGrid
        days={[day]}
        heads={false}
        firstHour={7}
        hourHeight={60}
        hourLabels={["07:00", "08:00", "09:00"]}
        secondAxis={{ label: "London", hours: ["06:00", "07:00", "08:00"] }}
        now={{ minutes: 480, label: "08:00" }}
      />,
    );
    expect(currentTimeText(container)).toEqual(["08:00"]);
    rerender(
      <TimeGrid
        days={[day]}
        heads={false}
        firstHour={7}
        hourHeight={60}
        hourLabels={["07:00", "08:00", "09:00"]}
        secondAxis={{ label: "London", hours: ["06:00", "07:00", "08:00"] }}
        now={{ minutes: 495, label: "08:15" }}
      />,
    );
    expect(currentTimeText(container)).toEqual(["08:15"]);
  });

  it("names nothing once today's line is gone", () => {
    const { container } = render(
      <TimeGrid
        days={[{ ...day, today: false }]}
        heads={false}
        firstHour={7}
        hourHeight={60}
        hourLabels={["07:00", "08:00", "09:00"]}
        secondAxis={{ label: "London", hours: ["06:00", "07:00", "08:00"] }}
        now={{ minutes: 480, label: "08:00" }}
      />,
    );
    expect(currentTimeText(container)).toEqual([]);
  });
});
