/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Palette } from "../../src/base/index.js";

afterEach(cleanup);

function renderPalette(onRun: (id: string) => void, onClose: () => void) {
  render(
    <Palette
      open
      onClose={onClose}
      label="Commands"
      inputLabel="Find"
      placeholder="Type"
      query=""
      onQuery={vi.fn()}
      commands={[
        { id: "one", label: "One", icon: "search" },
        { id: "two", label: "Two", icon: "search" },
      ]}
      onRun={onRun}
      empty="Empty"
    />,
  );
}

describe("the palette caret stays on the line", () => {
  it("keeps the focus and the mark when a press starts on a command", () => {
    const onRun = vi.fn();
    const onClose = vi.fn();
    renderPalette(onRun, onClose);

    const first = screen.getByRole("option", { name: "One" });
    const two = screen.getByRole("option", { name: "Two" });
    const combobox = screen.getByRole("combobox");
    /* fireEvent alone does not move the focus; only the cancelled mouse down keeps it. */
    expect(fireEvent.mouseDown(two, { button: 0 })).toBe(false);
    fireEvent.mouseUp(combobox);

    expect(onRun).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(combobox);
    expect(combobox.getAttribute("aria-activedescendant")).toBe(first.id);
  });

  it("still runs a command on an ordinary click", () => {
    const onRun = vi.fn();
    const onClose = vi.fn();
    renderPalette(onRun, onClose);

    const two = screen.getByRole("option", { name: "Two" });
    fireEvent.click(two);

    expect(onRun).toHaveBeenCalledTimes(1);
    expect(onRun).toHaveBeenCalledWith("two");
  });
});
