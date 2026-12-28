/** @vitest-environment jsdom */
/**
 * A letter the keyboard walked to can leave the list and come back. When it leaves, the roving stop must return
 * to the reader's square — and when the letter returns, the stop has to stay where the reader's square is.
 */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReadSquares } from "../../src/mail/Lists/ReadSquares.js";

afterEach(cleanup);

const square = (index: number) => document.querySelector<HTMLElement>(`[data-square="${index}"]`)!;

const walk = (
  ids: readonly string[],
  onJump: (index: number) => void,
  onFocusSquare: (index: number) => void,
) => (
  <ReadSquares
    axis="column"
    label="Thread"
    squares={ids.map(() => "seen")}
    here={0}
    ids={ids}
    names={ids}
    onJump={onJump}
    onFocusSquare={onFocusSquare}
  />
);

describe("the tab stop when a missing letter returns", () => {
  it("stays on the reader's square when the letter leaves and comes back", () => {
    const onJump = vi.fn();
    const onFocusSquare = vi.fn();
    const { rerender } = render(walk(["a", "b", "c"], onJump, onFocusSquare));
    square(0).focus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement, "the walk moves to the second square").toBe(square(1));
    rerender(walk(["a", "c"], onJump, onFocusSquare));
    expect(document.activeElement, "the first square takes the focus back").toBe(square(0));
    expect(square(0).tabIndex).toBe(0);
    expect(square(1).tabIndex).toBe(-1);
    rerender(walk(["a", "b", "c"], onJump, onFocusSquare));
    expect(document.activeElement, "the focus stays on the first square").toBe(square(0));
    expect(square(0).tabIndex, "the stop does not follow the returning letter").toBe(0);
    expect(square(1).tabIndex).toBe(-1);
    expect(onFocusSquare, "the window is told the target is gone").toHaveBeenLastCalledWith(0);
    expect(onJump, "no letter opens on its own").not.toHaveBeenCalled();
  });

  it("keeps the stop on the walked letter when the letters only change order", () => {
    const onJump = vi.fn();
    const onFocusSquare = vi.fn();
    const { rerender } = render(walk(["a", "b", "c"], onJump, onFocusSquare));
    square(0).focus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    rerender(walk(["a", "c", "b"], onJump, onFocusSquare));
    expect(square(2).tabIndex, "the walked letter stays the stop after a reorder").toBe(0);
    expect(square(0).tabIndex).toBe(-1);
    expect(square(1).tabIndex).toBe(-1);
    expect(onFocusSquare, "a reorder asks for no new target").toHaveBeenCalledTimes(1);
    expect(onJump, "no letter opens on its own").not.toHaveBeenCalled();
  });
});
