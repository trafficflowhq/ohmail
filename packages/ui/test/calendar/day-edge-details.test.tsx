/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { OutOfSightCapsule } from "@ohmail/ui/calendar";

afterEach(cleanup);

describe("the day edge capsule's details", () => {
  it("says the times and titles it shows as its description", () => {
    render(
      <OutOfSightCapsule
        side="above"
        items={[
          { kind: "outlined", text: "08:00 Review" },
          { kind: "outlined", text: "07:30 Standup" },
        ]}
        label="2 events above"
      />,
    );
    const button = screen.getByRole("button", {
      name: "2 events above",
      description: "08:00 Review 07:30 Standup",
    });
    expect(button.textContent).toContain("08:00 Review");
  });

  it("leaves the description out where nothing shown has text", () => {
    const { rerender } = render(<OutOfSightCapsule side="above" items={[]} label="Earlier" />);
    rerender(
      <OutOfSightCapsule
        side="above"
        items={[
          { kind: "outlined" },
          { kind: "outlined" },
          { kind: "outlined" },
          { kind: "outlined" },
          { kind: "outlined", text: "Later" },
        ]}
        label="Earlier"
      />,
    );
    const button = screen.getByRole("button", { name: "Earlier" });
    expect(button.getAttribute("aria-describedby")).toBeNull();
    expect(screen.queryByText("Later")).toBeNull();
  });
});
