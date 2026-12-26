/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { CalendarRow } from "@ohmail/ui/calendar";

afterEach(cleanup);

describe("a calendar row's default words", () => {
  it("describes the name menu button with the new-events words of the calendar that has them", () => {
    const onToggle = vi.fn();
    const onMenu = vi.fn();
    const { rerender } = render(
      <div>
        <CalendarRow
          name="Team"
          tone={243}
          shown
          switchLabel="Show Team"
          defaultLabel="New events go here"
          onToggle={onToggle}
          onMenu={onMenu}
        />
        <CalendarRow
          name="Work"
          tone={153}
          shown
          switchLabel="Show Work"
          onToggle={onToggle}
          onMenu={onMenu}
        />
      </div>,
    );
    screen.getByRole("switch", { name: "Show Team" });
    screen.getByRole("switch", { name: "Show Work" });
    screen.getByRole("button", { name: "Team", description: "New events go here" });
    expect(screen.queryByRole("button", { name: "Work", description: "New events go here" })).toBeNull();

    rerender(
      <div>
        <CalendarRow
          name="Team"
          tone={243}
          shown
          switchLabel="Show Team"
          onToggle={onToggle}
          onMenu={onMenu}
        />
        <CalendarRow
          name="Work"
          tone={153}
          shown
          switchLabel="Show Work"
          defaultLabel="New events go here"
          onToggle={onToggle}
          onMenu={onMenu}
        />
      </div>,
    );
    expect(screen.queryByRole("button", { name: "Team", description: "New events go here" })).toBeNull();
    screen.getByRole("button", { name: "Work", description: "New events go here" });
  });

  it("leaves a plain calendar row without a description on its name button", () => {
    const onToggle = vi.fn();
    const onMenu = vi.fn();
    render(
      <CalendarRow
        name="Team"
        tone={243}
        shown
        switchLabel="Show Team"
        onToggle={onToggle}
        onMenu={onMenu}
      />,
    );
    const menu = screen.getByRole("button", { name: "Team" });
    expect(menu.getAttribute("aria-describedby")).toBeNull();
    screen.getByRole("switch", { name: "Show Team" });
  });
});
