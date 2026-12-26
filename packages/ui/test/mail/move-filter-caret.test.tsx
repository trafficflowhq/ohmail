/** @vitest-environment jsdom */
/**
 * EDITING THE WORD IN THE FIND LINE AT ITS START OR END IS NOT A MENU MOVE (the Move menu's find line): Home and End
 * put the caret at the start or the end of the word, as in every text field; the menu must not steal those keys and
 * walk the focus to a folder row. The arrows still walk.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MovePickerFolders } from "../../src/mail/Lists/MovePicker.js";
import { menuKeys } from "../../src/base/Overlays/menu-keys.js";

afterEach(cleanup);

const find = { label: "Find", value: "Work", onChange: () => undefined };
const folders = [
  { id: "alpha", name: "A" },
  { id: "beta", name: "B" },
];

/** The find line inside the menu's real key handling, wrapped as the menu wraps it. */
function renderPicker(): HTMLElement {
  const box = document.createElement("div");
  document.body.append(box);
  render(
    <div onKeyDown={(event) => menuKeys(event, false, vi.fn(), undefined)}>
      <MovePickerFolders find={find} folders={folders} onMove={vi.fn()} />
    </div>,
    { container: box },
  );
  return box;
}

describe("the Move menu's find line with Home and End", () => {
  it.each([
    ["Home", {}],
    ["End", {}],
    ["Home", { ctrlKey: true }],
    ["End", { shiftKey: true }],
  ])("%s keeps the caret in the field and is not cancelled", (key, mods) => {
    renderPicker();
    const line = screen.getByRole("textbox", { name: "Find" });
    line.focus();
    expect(fireEvent.keyDown(line, { key, ...mods }), "the field may use the key").toBe(true);
    expect(document.activeElement, "the focus stays on the find line").toBe(line);
  });

  it("ArrowDown is still consumed and moves the focus to the first folder", () => {
    renderPicker();
    const line = screen.getByRole("textbox", { name: "Find" });
    line.focus();
    expect(fireEvent.keyDown(line, { key: "ArrowDown" }), "the menu takes the arrow").toBe(false);
    expect(screen.getByRole("menuitem", { name: "A" })).toBe(document.activeElement);
  });
});
