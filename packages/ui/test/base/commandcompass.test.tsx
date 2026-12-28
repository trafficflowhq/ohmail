/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Palette, type PaletteCommand } from "../../src/base/Overlays/Palette.js";

afterEach(cleanup);

const commands: PaletteCommand[] = [
  { id: "home", label: "Home", icon: "ohbox" },
  { id: "news", label: "News", icon: "news" },
];

function palette(query: string, list: readonly PaletteCommand[], onRun: (id: string) => void) {
  return (
    <Palette
      open
      label="Commands"
      inputLabel="Find"
      placeholder="Type"
      query={query}
      onQuery={vi.fn()}
      commands={list}
      onRun={onRun}
      empty="Empty"
      onClose={vi.fn()}
    />
  );
}

function renderPalette(query: string, list: readonly PaletteCommand[]) {
  const onRun = vi.fn();
  const view = render(palette(query, list, onRun));
  return {
    line: screen.getByRole("combobox"),
    onRun,
    change: (q: string, cmds: readonly PaletteCommand[]) => view.rerender(palette(q, cmds, onRun)),
  };
}

describe("the option a screen reader follows", () => {
  it("moves the combobox reference to the one command left after filtering", () => {
    const view = renderPalette("", commands);
    const options = screen.getAllByRole("option");
    const homeId = options[0]!.id;
    const newsId = options[1]!.id;
    expect(view.line.getAttribute("aria-activedescendant")).toBe(homeId);
    view.change("ne", commands.slice(1));
    const reference = view.line.getAttribute("aria-activedescendant");
    expect(reference).not.toBe(homeId);
    expect(reference).toBe(newsId);
    const left = screen.getAllByRole("option");
    expect(reference).toBe(left[0]!.id);
    expect(left[0]!.getAttribute("aria-selected")).toBe("true");
  });

  it("runs the marked command with Enter and drops the reference when nothing is left", () => {
    const view = renderPalette("ne", commands.slice(1));
    fireEvent.keyDown(view.line, { key: "Enter" });
    expect(view.onRun).toHaveBeenCalledTimes(1);
    expect(view.onRun).toHaveBeenCalledWith("news");
    view.change("zz", []);
    expect(view.line.getAttribute("aria-activedescendant")).toBeNull();
  });
});
