/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TimePicker } from "../../src/calendar/TimePicker.js";
import { DAY_CHOICES } from "../../src/calendar/time-picker-options.js";

function anchorInPage(): HTMLElement {
  const input = document.createElement("input");
  document.body.append(input);
  return input;
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe("the clock list of the time picker", () => {
  it("names its list with the label of the field being edited", () => {
    const anchor = anchorInPage();
    render(
      <TimePicker
        anchor={anchor}
        value="09:00"
        choices={DAY_CHOICES}
        label="From"
        onPick={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const dialog = screen.getByRole("dialog", { name: "From" });
    const list = dialog.querySelector('[role="listbox"]') as HTMLElement;
    expect(list.getAttribute("aria-label")).toBe("From");
    const selected = screen
      .getAllByRole("option")
      .filter((option) => option.getAttribute("aria-selected") === "true");
    expect(selected).toHaveLength(1);
    expect(selected[0]?.getAttribute("data-time")).toBe("540");
  });

  it("carries a new label into the list when the field changes", () => {
    const anchor = anchorInPage();
    const onPick = vi.fn();
    const world = (label: string, value: string) => (
      <TimePicker
        anchor={anchor}
        value={value}
        choices={DAY_CHOICES}
        label={label}
        onPick={onPick}
        onClose={vi.fn()}
      />
    );
    const { rerender } = render(world("From", "09:00"));
    rerender(world("Bis", "10:00"));
    expect(screen.queryByRole("listbox", { name: "From" })).toBeNull();
    const list = screen.getByRole("listbox", { name: "Bis" });
    const selected = screen
      .getAllByRole("option")
      .filter((option) => option.getAttribute("aria-selected") === "true");
    expect(selected).toHaveLength(1);
    expect(selected[0]?.getAttribute("data-time")).toBe("600");
    const quarter = list.querySelector<HTMLElement>('[data-time="615"]');
    expect(quarter).toBeTruthy();
    fireEvent.click(quarter!);
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith("10:15");
    anchor.remove();
  });
});
