/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Palette } from "../../src/base/Overlays/Palette.js";

afterEach(cleanup);

const commands = [
  { id: "home", label: "Home", icon: "ohbox" },
  { id: "news", label: "News", icon: "news" },
];

function renderPalette(open: boolean) {
  const onRun = vi.fn();
  const onClose = vi.fn();
  const view = render(
    <Palette
      open={open}
      label="Commands"
      inputLabel="Find"
      placeholder="Type"
      query=""
      onQuery={vi.fn()}
      commands={commands}
      onRun={onRun}
      empty="Empty"
      onClose={onClose}
    />,
  );
  return { ...view, line: screen.getByRole("combobox"), onRun, onClose };
}

describe("the mark of the command palette", () => {
  it("keeps the mark across a new commands array while open", () => {
    const { line, rerender } = renderPalette(true);
    fireEvent.keyDown(line, { key: "ArrowDown" });
    rerender(
      <Palette
        open
        label="Commands"
        inputLabel="Find"
        placeholder="Type"
        query=""
        onQuery={vi.fn()}
        commands={[...commands]}
        onRun={vi.fn()}
        empty="Empty"
        onClose={vi.fn()}
      />,
    );
    const options = screen.getAllByRole("option");
    expect(options[1].getAttribute("aria-selected")).toBe("true");
  });

  it("starts again at the first command when the same palette reopens", () => {
    const view = renderPalette(true);
    fireEvent.keyDown(view.line, { key: "ArrowDown" });
    view.rerender(
      <Palette
        open={false}
        label="Commands"
        inputLabel="Find"
        placeholder="Type"
        query=""
        onQuery={vi.fn()}
        commands={commands}
        onRun={view.onRun}
        empty="Empty"
        onClose={view.onClose}
      />,
    );
    view.rerender(
      <Palette
        open
        label="Commands"
        inputLabel="Find"
        placeholder="Type"
        query=""
        onQuery={vi.fn()}
        commands={commands}
        onRun={view.onRun}
        empty="Empty"
        onClose={view.onClose}
      />,
    );
    const line = screen.getByRole("combobox");
    const options = screen.getAllByRole("option");
    expect(options[0].getAttribute("aria-selected")).toBe("true");
    expect(line.getAttribute("aria-activedescendant")).toBe(options[0].getAttribute("id"));
    fireEvent.keyDown(line, { key: "Enter" });
    expect(view.onRun).toHaveBeenCalledTimes(1);
    expect(view.onRun).toHaveBeenCalledWith("home");
  });
});
