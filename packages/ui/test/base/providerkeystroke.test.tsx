/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Blank, Field } from "../../src/base/index.js";

afterEach(cleanup);

/** The keys an input method fires while it is composing, and a held key. */
const blocked = [
  { why: "isComposing true", init: { isComposing: true } },
  { why: "keyCode 229", init: { keyCode: 229 } },
  { why: "repeat true", init: { repeat: true } },
];

describe("a typing candidate never presses the chooser's keys", () => {
  it.each(blocked)("$why holds the blank's Enter and Escape", ({ init }) => {
    const [onEnter, onEscape] = [vi.fn(), vi.fn()];
    render(
      <Blank
        label="Provider"
        placeholder=""
        value="Gmail"
        onChange={vi.fn()}
        onEnter={onEnter}
        onEscape={onEscape}
      />,
    );
    const box = screen.getByRole("textbox", { name: "Provider" });
    for (const key of ["Enter", "Escape"]) {
      expect(fireEvent.keyDown(box, { key, ...init })).toBe(true);
    }
    expect([onEnter.mock.calls.length, onEscape.mock.calls.length]).toEqual([0, 0]);
  });

  it("plain Enter and Escape still fire once each on the blank, uncancelled", () => {
    const [onEnter, onEscape] = [vi.fn(), vi.fn()];
    render(
      <Blank
        label="Provider"
        placeholder=""
        value="Gmail"
        onChange={vi.fn()}
        onEnter={onEnter}
        onEscape={onEscape}
      />,
    );
    const box = screen.getByRole("textbox", { name: "Provider" });
    expect(fireEvent.keyDown(box, { key: "Enter" })).toBe(true);
    expect(fireEvent.keyDown(box, { key: "Escape" })).toBe(true);
    expect([onEnter.mock.calls.length, onEscape.mock.calls.length]).toEqual([1, 1]);
    cleanup();
  });

  it("a single-line field takes a composing Enter silently and the next ordinary one once", () => {
    const [onChange, onEnter] = [vi.fn(), vi.fn()];
    render(<Field label="Provider" value="Gmail" onChange={onChange} onEnter={onEnter} />);
    const box = screen.getByLabelText("Provider");
    fireEvent.keyDown(box, { key: "Enter", isComposing: true });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onEnter.mock.calls.length).toBe(1);
  });
});
