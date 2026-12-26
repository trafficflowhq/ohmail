/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Palette, type PaletteCommand } from "../../src/base/Overlays/Palette.js";

afterEach(cleanup);

const pair: PaletteCommand[] = [
  { id: "home", label: "Home", icon: "ohbox" },
  { id: "news", label: "News", icon: "news" },
];
const search: PaletteCommand = { id: "search", label: "Search", icon: "search" };

function renderPalette(commands: PaletteCommand[], onRun: (id: string) => void) {
  return render(
    <Palette
      open
      label="Commands"
      inputLabel="Find"
      placeholder="Type"
      query=""
      onQuery={vi.fn()}
      commands={commands}
      onRun={onRun}
      empty="Empty"
      onClose={vi.fn()}
    />,
  );
}

describe("the command palette's anchor", () => {
  it("keeps the arrows' choice when a live offer appears above it", () => {
    const onRun = vi.fn();
    const view = renderPalette(pair, onRun);
    const line = screen.getByRole("combobox");
    fireEvent.keyDown(line, { key: "ArrowDown" });
    view.rerender(
      <Palette
        open
        label="Commands"
        inputLabel="Find"
        placeholder="Type"
        query=""
        onQuery={vi.fn()}
        commands={[search, ...pair]}
        onRun={onRun}
        empty="Empty"
        onClose={vi.fn()}
      />,
    );
    const chosen = document.getElementById(line.getAttribute("aria-activedescendant") ?? "");
    expect(chosen?.textContent).toContain("News");
    expect(chosen?.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(line, { key: "Enter" });
    expect(onRun).toHaveBeenCalledTimes(1);
    expect(onRun).toHaveBeenCalledWith("news");
  });

  it("still wraps back to the first command on a second ArrowDown", () => {
    const onRun = vi.fn();
    const view = renderPalette(pair, onRun);
    const line = screen.getByRole("combobox");
    fireEvent.keyDown(line, { key: "ArrowDown" });
    fireEvent.keyDown(line, { key: "ArrowDown" });
    fireEvent.keyDown(line, { key: "Enter" });
    expect(onRun).toHaveBeenCalledTimes(1);
    expect(onRun).toHaveBeenCalledWith("home");
  });
});
