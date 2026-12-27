/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MiniMonth, TodayList } from "@ohmail/ui/calendar";

afterEach(cleanup);

function asOldReader(node: Element) {
  node.removeAttribute("aria-description");
}

const weekNumbers = [{ number: 50, label: "Week 50", description: "7 December" }];
const row = {
  id: "a",
  mark: { kind: "outlined" } as const,
  time: "11",
  title: "Review",
  tag: { text: "To answer" },
};

describe("spoken notes older screen readers can hear", () => {
  it("the month day and its week keep their description without aria-description", () => {
    render(
      <MiniMonth
        weekdays={[..."MTWTFSS"]}
        days={[{ number: "7", label: "Monday 7", id: "7", description: "2 events" }]}
        weekNumbers={weekNumbers}
      />,
    );
    asOldReader(screen.getByRole("button", { name: "Monday 7" }));
    asOldReader(screen.getByRole("button", { name: "Week 50" }));
    expect(screen.getByRole("button", { name: "Monday 7", description: "2 events" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Week 50", description: "7 December" })).toBeTruthy();
  });

  it("today's rows hear their tag; Coming up and bare days carry no reference", () => {
    const { rerender } = render(<TodayList kind="today" label="Today" rows={[row]} />);
    const day = screen.getByRole("button", { name: "11 Review" });
    asOldReader(day);
    expect(screen.getByRole("button", { name: "11 Review", description: "To answer" })).toBeTruthy();

    rerender(<TodayList kind="coming" label="Today" rows={[row]} />);
    expect(screen.getByRole("button", { name: "Review 11 To answer" }).hasAttribute("aria-describedby")).toBe(
      false,
    );

    render(<MiniMonth weekdays={[..."MTWTFSS"]} days={[{ number: "8", label: "Tuesday 8", id: "8" }]} />);
    expect(screen.getByRole("button", { name: "Tuesday 8" }).hasAttribute("aria-describedby")).toBe(false);
  });
});
