/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TimePicker } from "../../src/calendar/TimePicker.js";
import { DAY_CHOICES } from "../../src/calendar/time-picker-options.js";

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

/** A modal standing in the page, with the typed field inside it and the focus on it. */
function modalWithField(): HTMLElement {
  const modal = document.createElement("div");
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  const input = document.createElement("input");
  modal.append(input);
  document.body.append(modal);
  input.focus();
  return modal;
}

function world(anchor: HTMLElement, onPick: () => void) {
  return (
    <TimePicker
      anchor={anchor}
      value="09:00"
      choices={DAY_CHOICES}
      label="From"
      onPick={onPick}
      onClose={vi.fn()}
    />
  );
}

describe("the hour choices inside the open letter's modal", () => {
  it("keeps the picker inside the modal that holds the field", () => {
    const modal = modalWithField();
    const field = modal.querySelector("input")!;
    render(world(field, vi.fn()));
    const list = within(modal).getByRole("listbox", { name: "From" });
    const selected = within(list)
      .getAllByRole("option")
      .filter((option) => option.getAttribute("aria-selected") === "true");
    expect(selected).toHaveLength(1);
    expect(selected[0]?.getAttribute("data-time")).toBe("540");
    expect(document.activeElement).toBe(field);
  });

  it("follows the field back out to the page when the field stands alone", () => {
    const modal = modalWithField();
    const kept = modal.querySelector("input")!;
    const onPick = vi.fn();
    const { rerender } = render(world(kept, onPick));
    const loose = document.createElement("input");
    document.body.append(loose);
    rerender(world(loose, onPick));
    const dialogs = screen.getAllByRole("dialog", { name: "From" });
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0]?.parentElement).toBe(document.body);
    expect(within(modal).queryByRole("listbox", { name: "From" })).toBeNull();
    const quarter = screen
      .getByRole("listbox", { name: "From" })
      .querySelector<HTMLElement>('[data-time="555"]');
    fireEvent.click(quarter!);
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith("09:15");
  });
});
