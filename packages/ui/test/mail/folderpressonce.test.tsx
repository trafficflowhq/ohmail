/** @vitest-environment jsdom */
/**
 * ONE PRESS MOVES: holding Enter in the Move menu's find line must not move mail. Only the first press of a fresh
 * Enter takes the first enabled folder; a repeat (the key still down as the menu opened) is ignored.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MovePickerFolders } from "../../src/mail/Lists/MovePicker.js";
import { menuKeys } from "../../src/base/Overlays/menu-keys.js";

afterEach(cleanup);

const find = { label: "Find", value: "", onChange: () => undefined };
const folders = [
  { id: "closed", name: "A", disabled: true },
  { id: "work", name: "Work" },
];

/** The find line inside the menu's real key handling, wrapped as the menu wraps it. */
function renderPicker(): { box: HTMLElement; onMove: ReturnType<typeof vi.fn> } {
  const box = document.createElement("div");
  document.body.append(box);
  const onMove = vi.fn();
  render(
    <div onKeyDown={(event) => menuKeys(event, false, vi.fn(), undefined)}>
      <MovePickerFolders find={find} folders={folders} onMove={onMove} />
    </div>,
    { container: box },
  );
  return { box, onMove };
}

describe("one press of Enter in the find line moves mail once", () => {
  it("a held Enter (repeat) is not a new press: nothing moves", () => {
    const { onMove } = renderPicker();
    const line = screen.getByRole("textbox", { name: "Find" });
    line.focus();
    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    line.dispatchEvent(event);
    expect(event.defaultPrevented, "the repeat is still claimed").toBe(true);
    expect(onMove, "a repeat never moves mail").not.toHaveBeenCalled();
  });

  it("a fresh Enter prevents the default and takes the first enabled folder", () => {
    const { onMove } = renderPicker();
    const line = screen.getByRole("textbox", { name: "Find" });
    line.focus();
    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    line.dispatchEvent(event);
    expect(event.defaultPrevented, "the press is claimed").toBe(true);
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove).toHaveBeenCalledWith("work");
  });
});
