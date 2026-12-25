/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Palette } from "../../src/base/Overlays/Palette.js";

afterEach(cleanup);

function renderPalette() {
  const onKey = vi.fn(() => false);
  const onRun = vi.fn();
  const onClose = vi.fn();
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
  return { line: screen.getByRole("combobox"), onKey, onRun, onClose, onQuery };
}

describe("the palette while a composition is under way", () => {
  it.each([
    { name: "isComposing", flag: { isComposing: true } },
    { name: "keyCode", flag: { isComposing: false, keyCode: 229 } },
  ])("leaves the keys to the browser when the event carries $name", ({ flag }) => {
    const { line, onKey, onRun, onClose, onQuery } = renderPalette();

    // True means the browser default is allowed: the event was not taken.
    expect(fireEvent.keyDown(line, { key: "Enter", ...flag })).toBe(true);
    expect(fireEvent.keyDown(line, { key: "ArrowDown", ...flag })).toBe(true);

    expect(onKey).not.toHaveBeenCalled();
    expect(onRun).not.toHaveBeenCalled();
    expect(onQuery).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    const options = screen.getAllByRole("option");
    expect(options[0].getAttribute("aria-selected")).toBe("true");

    // Plain keys still work afterwards: the arrow moves the mark, Enter runs it.
    fireEvent.keyDown(line, { key: "ArrowDown" });
    fireEvent.keyDown(line, { key: "Enter" });
    expect(onRun).toHaveBeenCalledTimes(1);
    expect(onRun).toHaveBeenCalledWith("news");
  });
});
