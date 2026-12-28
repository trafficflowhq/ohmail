/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AgendaRow } from "@ohmail/ui/calendar";

afterEach(cleanup);

describe("the date waypoint", () => {
  it("says no expansion state where the press only walks to the date", () => {
    const onOpen = vi.fn();
    render(
      <AgendaRow
        mark={{ kind: "mail", icon: "calendar" }}
        title="Monday"
        time=""
        second="Go to date"
        onOpen={onOpen}
      />,
    );
    const row = screen.getByRole("button", { name: /Monday.*Go to date/ });
    expect(row.hasAttribute("aria-expanded")).toBe(false);
    fireEvent.keyDown(row, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("still says it stands closed when the event row was given no open value", () => {
    render(<AgendaRow mark={{ kind: "calendar", tone: 243 }} title="Lunch" time="12:15" />);
    const row = screen.getByRole("button", { name: /Lunch/ });
    expect(row.getAttribute("aria-expanded")).toBe("false");
  });
});
