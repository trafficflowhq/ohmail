/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CalendarRow } from "@ohmail/ui/calendar";

afterEach(cleanup);

function rowOf(node: HTMLElement): HTMLElement {
  const wrapper = node.closest(".oh-calrow");
  expect(wrapper).not.toBeNull();
  return wrapper as HTMLElement;
}

describe("the calendar row's context opener", () => {
  it("takes the button that holds the keys as the opener on a keyboard opening", () => {
    const onMenu = vi.fn();
    const onToggle = vi.fn();
    const onContext = vi.fn();
    render(
      <CalendarRow
        name="Mila"
        tone={243}
        shown
        switchLabel="Show Mila"
        onMenu={onMenu}
        onContext={onContext}
        onToggle={onToggle}
      />,
    );
    const switchButton = screen.getByRole("switch", { name: "Show Mila" });
    switchButton.focus();
    fireEvent.keyDown(switchButton, { key: `F${10}`, shiftKey: true });
    expect(onContext).toHaveBeenCalledTimes(1);
    const [at, opener] = onContext.mock.calls[0]!;
    expect(at).toBe(rowOf(switchButton));
    expect(opener).toBe(switchButton);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("takes the name button on a plain context key opening", () => {
    const onMenu = vi.fn();
    const onToggle = vi.fn();
    const onContext = vi.fn();
    render(
      <CalendarRow
        name="Mila"
        tone={243}
        shown
        switchLabel="Show Mila"
        onMenu={onMenu}
        onContext={onContext}
        onToggle={onToggle}
      />,
    );
    const nameButton = screen.getByRole("button", { name: /Mila/ });
    nameButton.focus();
    fireEvent.keyDown(nameButton, { key: "ContextMenu" });
    expect(onContext).toHaveBeenCalledTimes(1);
    const [at, opener] = onContext.mock.calls[0]!;
    expect(at).toBe(rowOf(nameButton));
    expect(opener).toBe(nameButton);
    expect(onToggle).not.toHaveBeenCalled();
  });
});
