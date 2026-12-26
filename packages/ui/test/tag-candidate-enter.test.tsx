/** @vitest-environment jsdom */
/**
 * The tag name's field and the input method's Enter.
 *
 * A composition's ending Enter arrives with keyCode 229 and no isComposing flag: that key is the word's,
 * not the line's, so the save callback must not run while the name is still being converted.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TagLine } from "../src/mail/Settings/TagLine.js";

afterEach(cleanup);

describe("TagLine name field keys", () => {
  it("an ending composition (keyCode 229, not composing) saves nothing and cancels nothing", () => {
    const save = vi.fn();
    render(<TagLine hue={42} field={{ label: "Name", value: "Ka", onChange: vi.fn(), onEnter: save }} />);
    const box = screen.getByRole("textbox", { name: "Name" });
    const kept = fireEvent.keyDown(box, { key: "Enter", keyCode: 229, isComposing: false });
    expect(kept).toBe(true);
    expect(save).not.toHaveBeenCalled();
  });

  it("an ordinary Enter belongs to the line: the key is cancelled and save runs once", () => {
    const save = vi.fn();
    render(<TagLine hue={42} field={{ label: "Name", value: "Ka", onChange: vi.fn(), onEnter: save }} />);
    const box = screen.getByRole("textbox", { name: "Name" });
    const cancelled = fireEvent.keyDown(box, { key: "Enter", keyCode: 13, isComposing: false });
    expect(cancelled).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("Escape still goes to the field's handler alone", () => {
    const onEscape = vi.fn();
    const seen: string[] = [];
    const onEnter = vi.fn();
    render(
      <div onKeyDown={() => seen.push("outer")}>
        <TagLine hue={42} field={{ label: "Name", value: "Ka", onChange: vi.fn(), onEnter, onEscape }} />
      </div>,
    );
    const box = screen.getByRole("textbox", { name: "Name" });
    fireEvent.keyDown(box, { key: "Escape" });
    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(onEnter).not.toHaveBeenCalled();
    expect(seen).toEqual([]);
  });

  it("the row at rest renders with its colour button and needs no field keys", () => {
    render(<TagLine hue={42} name="Pottery Project" colour={{ label: "Colour of Pottery Project" }} />);
    expect(screen.getByRole("button", { name: "Colour of Pottery Project" })).toBeDefined();
    expect(screen.getByRole("group", { name: "Pottery Project" })).toBeDefined();
  });
});
