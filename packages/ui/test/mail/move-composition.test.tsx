/** @vitest-environment jsdom */
/**
 * An ENTER MEANT FOR THE INPUT METHOD KEEPS THE LETTER IN PLACE (the Move menu's find line): while a word is still
 * being composed, Enter finishes that word in the browser; it is not the move. Only a plain Enter moves.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MovePickerFolders } from "../../src/mail/Lists/MovePicker.js";

afterEach(cleanup);

const find = { label: "Find", value: "p" };
const folders = [
  { id: "past", name: "past", disabled: true },
  { id: "paper", name: "paper" },
];

describe("the Move menu's find line", () => {
  it.each([
    ["a word is being composed", { isComposing: true }],
    ["the browser keeps the key (keyCode 229)", { isComposing: false, keyCode: 229 }],
  ])("an Enter from the input method moves nothing while %s", (_situation, composition) => {
    const onMove = vi.fn();
    render(<MovePickerFolders find={find} folders={folders} onMove={onMove} />);
    const line = screen.getByRole("textbox", { name: "Find" });
    // The browser finishes its word: nothing is cancelled, so the key event stands.
    expect(fireEvent.keyDown(line, { key: "Enter", ...composition })).toBe(true);
    expect(onMove).not.toHaveBeenCalled();
    // A plain Enter then moves to the first folder that can take the letter, skipping the disabled one.
    expect(fireEvent.keyDown(line, { key: "Enter" })).toBe(false);
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove).toHaveBeenCalledWith("paper");
  });
});
