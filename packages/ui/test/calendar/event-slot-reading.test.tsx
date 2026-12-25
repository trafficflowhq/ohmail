/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { EventForm, type EventFormRow } from "@ohmail/ui/calendar";

afterEach(cleanup);

describe("event form slot reading", () => {
  it("case one: reads the date and reminder with their fields", () => {
    const row: EventFormRow = {
      id: "when",
      items: [
        { kind: "slot", value: "Tue 17 Nov", label: "End date", popup: "dialog" },
        { kind: "slot", value: "15 minutes before", label: "Alert" },
      ],
    };
    render(<EventForm rows={[row]} />);

    const endButton = screen.getByRole("button", { name: "End date" });
    expect(endButton.getAttribute("aria-description")).toBe("Tue 17 Nov");
    expect(endButton.getAttribute("data-tip")).toBe("End date");

    const alertButton = screen.getByRole("button", { name: "Alert" });
    expect(alertButton.getAttribute("aria-description")).toBe("15 minutes before");
    expect(alertButton.getAttribute("data-tip")).toBe("Alert");
  });

  it("case two: rerender updates the first description and hides the second when values match labels", () => {
    const first: EventFormRow = {
      id: "when",
      items: [
        { kind: "slot", value: "Tue 17 Nov", label: "End date" },
        { kind: "slot", value: "15 minutes before", label: "Alert" },
        { kind: "slot", value: "Secret", label: "Secret", hidden: true },
      ],
    };
    const { rerender } = render(<EventForm rows={[first]} />);
    expect(screen.getByRole("button", { name: "End date" }).getAttribute("aria-description")).toBe(
      "Tue 17 Nov",
    );
    expect(screen.queryByRole("button", { name: "Secret" })).toBeNull();

    const second: EventFormRow = {
      id: "when",
      items: [
        { kind: "slot", value: "Wed 18 Nov", label: "End date" },
        { kind: "slot", value: "Alert", label: "Alert" },
        { kind: "slot", value: "Secret", label: "Secret", hidden: true },
      ],
    };
    rerender(<EventForm rows={[second]} />);

    const endButton = screen.getByRole("button", { name: "End date" });
    expect(endButton.getAttribute("aria-description")).toBe("Wed 18 Nov");

    const alertButton = screen.getByRole("button", { name: "Alert" });
    expect(alertButton.getAttribute("aria-description")).toBeNull();

    expect(screen.queryByRole("button", { name: "Secret" })).toBeNull();
  });
});
