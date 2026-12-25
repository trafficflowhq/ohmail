/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FolderFold } from "../../src/mail/Lists/FolderFold.js";

afterEach(cleanup);

/** A fresh tree with one folder and a find line holding one letter. */
function renderFind() {
  const onOpen = vi.fn();
  const change = vi.fn();
  render(
    <FolderFold
      label="Folders"
      groups={[{ folders: [{ id: "work", name: "Work" }] }]}
      onOpen={onOpen}
      find={{ label: "Find", value: "w", onChange: change }}
    />,
  );
  return { line: screen.getByLabelText("Find"), onOpen, change };
}

describe("find line during name composition", () => {
  it.each([
    { name: "composing", flags: { isComposing: true } },
    { name: "legacy composing", flags: { isComposing: false, keyCode: 229 } },
  ])("$name keystrokes leave the browser's own behaviour alone", ({ flags }) => {
    const { line, onOpen, change } = renderFind();
    expect(fireEvent.keyDown(line, { key: "Enter", ...flags })).toBe(true);
    expect(fireEvent.keyDown(line, { key: "Escape", ...flags })).toBe(true);
    expect(onOpen).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
  });

  it("plain Enter opens the top match once", () => {
    const { line, onOpen } = renderFind();
    fireEvent.keyDown(line, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith("work");
  });

  it("plain Escape empties the line once", () => {
    const { line, change } = renderFind();
    fireEvent.keyDown(line, { key: "Escape" });
    expect(change).toHaveBeenCalledTimes(1);
    expect(change).toHaveBeenCalledWith("");
  });
});
