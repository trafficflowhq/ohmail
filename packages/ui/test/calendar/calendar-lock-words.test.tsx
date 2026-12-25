/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CalendarRow } from "@ohmail/ui/calendar";

afterEach(cleanup);

describe("a calendar row's lock words", () => {
  it("describes the visibility switch with the view-only words, and the menu stays its own button", () => {
    const onToggle = vi.fn();
    const onMenu = vi.fn();
    render(
      <CalendarRow
        name="Team"
        tone={243}
        shown
        switchLabel="Show Team"
        viewOnlyLabel="View only"
        onToggle={onToggle}
        onMenu={onMenu}
      />,
    );
    const toggle = screen.getByRole("switch", { name: "Show Team", description: "View only" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    const menu = screen.getByRole("button", { name: /Team/ });
    expect(menu).not.toBe(toggle);
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onToggle).toHaveBeenCalledWith(false);
    expect(onMenu).not.toHaveBeenCalled();
  });

  it("drops the description when the words go away, and each row describes its own switch", () => {
    const onToggle = vi.fn();
    const { rerender } = render(
      <CalendarRow
        name="Cedar"
        tone={243}
        shown
        switchLabel="Show Cedar"
        viewOnlyLabel="View only"
        onToggle={onToggle}
      />,
    );
    screen.getByRole("switch", { name: "Show Cedar", description: "View only" });
    rerender(<CalendarRow name="Cedar" tone={243} shown switchLabel="Show Cedar" onToggle={onToggle} />);
    const plain = screen.getByRole("switch", { name: "Show Cedar" });
    expect(plain.getAttribute("aria-describedby")).toBeNull();

    rerender(
      <div>
        <CalendarRow
          name="Cedar"
          tone={243}
          shown
          switchLabel="Show Cedar"
          viewOnlyLabel="View only"
          onToggle={onToggle}
        />
        <CalendarRow
          name="Alder"
          tone={153}
          shown
          switchLabel="Show Alder"
          viewOnlyLabel="Shared, read only"
          onToggle={onToggle}
        />
      </div>,
    );
    screen.getByRole("switch", { name: "Show Cedar", description: "View only" });
    screen.getByRole("switch", { name: "Show Alder", description: "Shared, read only" });
    expect(screen.queryByRole("switch", { name: "Show Cedar", description: "Shared, read only" })).toBeNull();
  });
});
