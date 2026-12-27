/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { CalendarRow, InvitationCard } from "@ohmail/ui/calendar";

afterEach(cleanup);

function describedTarget(id: string | null): HTMLElement | null {
  return id ? document.getElementById(id) : null;
}

describe("a calendar browsed past its controls", () => {
  it("keeps the lock words and the dot words in hidden nodes", () => {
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
        viewOnlyLabel="View only"
        defaultLabel="New events go here"
      />,
    );
    const toggle = screen.getByRole("switch", { name: "Show Team", description: "View only" });
    const lockWords = describedTarget(toggle.getAttribute("aria-describedby"));
    expect(lockWords).not.toBeNull();
    expect(lockWords?.hidden).toBe(true);
    expect(lockWords?.textContent).toBe("View only");

    const menu = screen.getByRole("button", { name: /Team/, description: "New events go here" });
    const dotWords = describedTarget(menu.getAttribute("aria-describedby"));
    expect(dotWords).not.toBeNull();
    expect(dotWords?.hidden).toBe(true);
    expect(dotWords?.textContent).toBe("New events go here");
  });

  it("keeps the compact card's conflict words hidden, and drops them with the description", () => {
    const { rerender } = render(
      <InvitationCard
        kind="Invitation"
        title="Clay"
        when="10:00"
        compact
        around={[{ tag: "overlaps", text: "Lunch" }]}
      />,
    );
    const group = screen.getByRole("group", { name: "Invitation", description: "overlaps Lunch" });
    const words = describedTarget(group.getAttribute("aria-describedby"));
    expect(words).not.toBeNull();
    expect(words?.hidden).toBe(true);
    expect(words?.textContent).toBe("overlaps Lunch");

    rerender(<InvitationCard kind="Invitation" title="Clay" when="10:00" compact />);
    const plain = screen.getByRole("group", { name: "Invitation" });
    expect(plain.getAttribute("aria-describedby")).toBeNull();
  });
});
