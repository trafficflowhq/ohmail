/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Palette } from "../../src/base/Overlays/Palette.js";

afterEach(cleanup);

function renderPalette() {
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
    />,
  );
  return { line: screen.getByRole("combobox"), onRun, onQuery };
}

describe("a held Enter in the open palette", () => {
  it("takes the repeat of a held Enter without running the marked command", () => {
    const { line, onRun, onQuery } = renderPalette();

    // False means the palette took the key; a held repeat must not run anything.
    expect(fireEvent.keyDown(line, { key: "Enter", repeat: true })).toBe(false);

    expect(onRun).not.toHaveBeenCalled();
    expect(onQuery).not.toHaveBeenCalled();
  });

  it("runs the newly marked command once after arrows and a fresh Enter", () => {
    const { line, onRun } = renderPalette();

    fireEvent.keyDown(line, { key: "ArrowDown" });
    fireEvent.keyDown(line, { key: "ArrowDown" });
    fireEvent.keyDown(line, { key: "ArrowDown" });
    fireEvent.keyDown(line, { key: "Enter" });

    expect(onRun).toHaveBeenCalledTimes(1);
    expect(onRun).toHaveBeenCalledWith("news");
    cleanup();
  });
});
