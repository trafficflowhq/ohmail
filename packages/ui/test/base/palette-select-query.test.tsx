/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Palette } from "../../src/base/Overlays/Palette.js";

afterEach(cleanup);

function renderPalette() {
  const onKey = vi.fn(() => false);
  const onRun = vi.fn();
  const onQuery = vi.fn();
  render(
    <Palette
      open
      label="Commands"
      inputLabel="Find"
      placeholder="Type"
      query=""
      onQuery={onQuery}
      commands={[
        { id: "home", label: "Home", icon: "ohbox" },
        { id: "news", label: "News", icon: "news" },
      ]}
      onRun={onRun}
      empty="Empty"
      onKey={onKey}
    />,
  );
  return { line: screen.getByRole("combobox"), onRun, onKey };
}

function selectedId(line: HTMLElement): string | null {
  const descendant = line.getAttribute("aria-activedescendant");
  return descendant ? (document.getElementById(descendant)?.textContent ?? null) : null;
}

describe("the palette keys the browser needs for selecting text", () => {
  it("leaves the shifted arrows to the browser so the selection can move", () => {
    const { line, onRun } = renderPalette();

    // True means the event was not taken: jsdom has no native selection, so the return is the proof.
    expect(fireEvent.keyDown(line, { key: "ArrowDown", shiftKey: true })).toBe(true);
    expect(fireEvent.keyDown(line, { key: "ArrowUp", shiftKey: true })).toBe(true);
    expect(selectedId(line)).toContain("Home");
    expect(onRun).not.toHaveBeenCalled();
  });

  it("still moves the mark and runs with the plain arrows and Enter", () => {
    const { line, onRun } = renderPalette();

    expect(fireEvent.keyDown(line, { key: "ArrowDown" })).toBe(false);
    expect(selectedId(line)).toContain("News");

    fireEvent.keyDown(line, { key: "Enter" });
    expect(onRun).toHaveBeenCalledTimes(1);
    expect(onRun).toHaveBeenCalledWith("news");
  });
});
