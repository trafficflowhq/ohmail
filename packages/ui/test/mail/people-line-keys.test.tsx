/** @vitest-environment jsdom */
/**
 * A MODIFIED ENTER OR TAB IN A PEOPLE LINE MAKES NO PERSON (the switch's point 66): Mod+Enter is Send's
 * chord, and the words typed in To are left as they are for it, never turned first into a person the letter is then
 * refused for. Plain Enter and Tab still make one.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Recipients } from "../../src/mail/index.js";

afterEach(cleanup);

const typedIn = (onCommit: (line: string, value: string) => void) =>
  render(<Recipients lines={[{ id: "to", label: "To", people: [], typed: "le" }]} onCommit={onCommit} />);

describe("the people line's keys", () => {
  it("Mod+Enter, Ctrl+Enter, Alt+Enter and a modified Tab over typed words make no person", () => {
    const onCommit = vi.fn();
    typedIn(onCommit);
    const to = screen.getByRole("textbox", { name: "To" });
    fireEvent.keyDown(to, { key: "Enter", metaKey: true });
    fireEvent.keyDown(to, { key: "Enter", ctrlKey: true });
    fireEvent.keyDown(to, { key: "Enter", altKey: true });
    fireEvent.keyDown(to, { key: "Tab", ctrlKey: true });
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("leaves Shift+Tab to the browser and commits once on blur", () => {
    const commit = vi.fn();
    typedIn(commit);
    const to = screen.getByRole("textbox", { name: "To" });
    expect(fireEvent.keyDown(to, { key: "Tab", shiftKey: true })).toBe(true);
    expect(commit).not.toHaveBeenCalled();
    fireEvent.blur(to);
    expect(commit.mock.calls).toEqual([["to", "le"]]);
  });

  it("leaves Enter to the input method until composition finishes", () => {
    const onCommit = vi.fn();
    typedIn(onCommit);
    const to = screen.getByRole("textbox", { name: "To" });
    expect(fireEvent.keyDown(to, { key: "Enter", isComposing: true })).toBe(true);
    fireEvent.compositionStart(to);
    expect(fireEvent.keyDown(to, { key: "Enter", keyCode: 229, isComposing: false })).toBe(true);
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.compositionEnd(to);
    fireEvent.keyDown(to, { key: "Enter" });
    expect(onCommit).toHaveBeenCalledOnce();
  });

  it("leaves recipients unchanged when Backspace reaches a locked line", () => {
    const onRemove = vi.fn();
    const person = { id: "ben", name: "Ben", remove: "Remove Ben" };
    render(
      <Recipients
        locked
        lines={[{ id: "to", label: "To", people: [person], typed: "" }]}
        onRemove={onRemove}
      />,
    );
    fireEvent.keyDown(screen.getByRole("textbox", { name: "To" }), { key: "Backspace" });
    expect(onRemove).not.toHaveBeenCalled();
  });

  it("plain Enter and Tab still make the typed words a person", () => {
    const onCommit = vi.fn();
    typedIn(onCommit);
    const to = screen.getByRole("textbox", { name: "To" });
    fireEvent.keyDown(to, { key: "Enter" });
    fireEvent.keyDown(to, { key: "Tab" });
    expect(onCommit).toHaveBeenCalledTimes(2);
    expect(onCommit).toHaveBeenCalledWith("to", "le");
  });
});
