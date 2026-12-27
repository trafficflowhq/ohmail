/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { TimeGrid, type TimeGridDay } from "../../src/calendar/Grids/TimeGrid.js";

afterEach(cleanup);

const day: TimeGridDay = { id: "d", label: "Monday", weekday: "Mon", date: "7", today: true };

function axisText(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll<HTMLElement>(".oh-tg-hr")).map((el) => el.textContent ?? "");
}

describe("the current time among the hours", () => {
  it("stands between its neighbouring hours of the day, ahead of the second zone's hours", () => {
    const { container } = render(
      <TimeGrid
        days={[day]}
        heads={false}
        firstHour={9}
        hourHeight={60}
        hourLabels={["09", "10", "11"]}
        secondAxis={{ label: "London", hours: ["08", "09", "10"] }}
        now={{ minutes: 601, label: "10:01" }}
      />,
    );
    expect(axisText(container)).toEqual(["09", "10:01", "11", "08", "09", "10"]);
    const nowSpan = container.querySelector<HTMLElement>("[data-now]");
    expect(nowSpan?.style.top).toBe("61px");
  });

  it("keeps its place without a second zone, and vanishes with the line of today", () => {
    const { container, rerender } = render(
      <TimeGrid
        days={[day]}
        heads={false}
        firstHour={9}
        hourHeight={60}
        hourLabels={["09", "10", "11"]}
        now={{ minutes: 570, label: "09:30" }}
      />,
    );
    expect(axisText(container)).toEqual(["09", "09:30", "10", "11"]);
    rerender(
      <TimeGrid
        days={[{ ...day, today: false }]}
        heads={false}
        firstHour={9}
        hourHeight={60}
        hourLabels={["09", "10", "11"]}
        now={{ minutes: 570, label: "09:30" }}
      />,
    );
    expect(axisText(container)).toEqual(["09", "10", "11"]);
  });
});
