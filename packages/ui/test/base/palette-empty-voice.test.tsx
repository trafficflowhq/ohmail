/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Palette, type PaletteCommand } from "../../src/base/Overlays/Palette.js";

afterEach(cleanup);

const home: PaletteCommand = { id: "home", label: "Home", icon: "ohbox" };

function renderPalette(commands: readonly PaletteCommand[], empty: string) {
  const onRun = vi.fn();
  const element = (cmds: readonly PaletteCommand[], empt: string) => (
    <Palette
      open
      label="Commands"
      inputLabel="Find"
      placeholder="Type"
      query=""
      onQuery={vi.fn()}
      commands={cmds}
      onRun={onRun}
      empty={empt}
    />
  );
  const view = render(element(commands, empty));
  return {
    rerender: (cmds: readonly PaletteCommand[], empt: string) => view.rerender(element(cmds, empt)),
    onRun,
  };
}

describe("the palette when nothing matches", () => {
  it("announces the empty word and keeps the visible copy out of speech", () => {
    const { rerender } = renderPalette([home], "None");
    const line = screen.getByRole("combobox");
    const status = screen.getByRole("status");

    line.focus();
    fireEvent.change(line, { target: { value: "xyz" } });
    rerender([], "None");

    // Same component and same status node across the rerenders.
    expect(screen.getByRole("combobox")).toBe(line);
    expect(screen.getByRole("status")).toBe(status);
    expect(status.className).toContain("oh-vh");
    expect(status.textContent).toBe("None");

    // No active descendant and no options while empty.
    expect(line.getAttribute("aria-activedescendant")).toBeNull();
    expect(screen.queryAllByRole("option")).toHaveLength(0);

    // The visible copy stays in the listbox but under an aria-hidden wrapper.
    const box = screen.getByRole("listbox");
    expect(box.textContent).toBe("None");
    const hidden = box.querySelector('[aria-hidden="true"]');
    expect(hidden).not.toBeNull();
    expect(hidden?.textContent).toBe("None");
  });

  it("speaks a changed empty word, clears when Home returns, and Enter runs Home once", () => {
    const { rerender, onRun } = renderPalette([home], "None");
    const line = screen.getByRole("combobox");
    const status = screen.getByRole("status");
    rerender([], "None");

    // A changed empty word is announced on the same status node.
    rerender([], "Kein Treffer");
    expect(screen.getByRole("status")).toBe(status);
    expect(status.textContent).toBe("Kein Treffer");

    // Restoring Home clears the status; focus stays on Find and the mark names Home.
    line.focus();
    rerender([home], "Kein Treffer");
    expect(status.textContent).toBe("");
    expect(document.activeElement).toBe(line);
    const options = screen.getAllByRole("option");
    expect(line.getAttribute("aria-activedescendant")).toBe(options[0].id);

    fireEvent.keyDown(line, { key: "Enter" });
    expect(onRun).toHaveBeenCalledTimes(1);
    expect(onRun).toHaveBeenCalledWith("home");
  });
});
