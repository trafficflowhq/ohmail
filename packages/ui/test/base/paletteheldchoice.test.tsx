/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Palette, type PaletteCommand } from "../../src/base/Overlays/Palette.js";

afterEach(cleanup);

const amber: PaletteCommand = { id: "amber", label: "Amber", icon: "tags" };
const blue: PaletteCommand = { id: "blue", label: "Blue", icon: "tags" };
const work: PaletteCommand = { id: "work", label: "Work", icon: "tags" };

describe("a tag inserted above the marked command", () => {
  it("keeps the mark where it was when a row lands above it", () => {
    const onRun = vi.fn();
    const view = render(
      <Palette
        open
        label="Tags"
        inputLabel="Find"
        placeholder="Type"
        query="tag"
        onQuery={vi.fn()}
        commands={[blue, work]}
        onRun={onRun}
        empty="Empty"
        onClose={vi.fn()}
      />,
    );
    expect(screen.getAllByRole("option")[0]!.getAttribute("aria-selected")).toBe("true");
    view.rerender(
      <Palette
        open
        label="Tags"
        inputLabel="Find"
        placeholder="Type"
        query="tag"
        onQuery={vi.fn()}
        commands={[amber, blue, work]}
        onRun={onRun}
        empty="Empty"
        onClose={vi.fn()}
      />,
    );
    const options = screen.getAllByRole("option");
    expect(options[1]!.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("combobox").getAttribute("aria-activedescendant")).toBe(options[1]!.id);
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(onRun).toHaveBeenCalledTimes(1);
    expect(onRun).toHaveBeenCalledWith("blue");
  });

  it("marks the first command again when the query changes", () => {
    const onRun = vi.fn();
    const view = render(
      <Palette
        open
        label="Tags"
        inputLabel="Find"
        placeholder="Type"
        query=""
        onQuery={vi.fn()}
        commands={[amber, blue, work]}
        onRun={onRun}
        empty="Empty"
        onClose={vi.fn()}
      />,
    );
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
    view.rerender(
      <Palette
        open
        label="Tags"
        inputLabel="Find"
        placeholder="Type"
        query="ta"
        onQuery={vi.fn()}
        commands={[amber, blue, work]}
        onRun={onRun}
        empty="Empty"
        onClose={vi.fn()}
      />,
    );
    expect(screen.getAllByRole("option")[0]!.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(onRun).toHaveBeenCalledWith("amber");
  });
});
