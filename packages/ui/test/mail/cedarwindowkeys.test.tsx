/** @vitest-environment jsdom */
/**
 * When the run moves so that the focused square turns hidden (data-off, off the stop), the keyboard must land on
 * the visible stop of the same list instead of staying on the hidden square, where Enter would open a letter that
 * is not there. Focus from outside the list must not be pulled in.
 */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReadSquares } from "../../src/mail/Lists/ReadSquares.js";

afterEach(cleanup);

const ids = ["a", "b", "c", "d", "e"];
const near = { from: 0, to: 3, scale: [1, 1, 0.55, 0, 0] };
const far = { from: 2, to: 5, scale: [0, 0, 0.55, 1, 1] };

const walk = (here: number, run: typeof near | typeof far, onJump: () => void) => (
  <>
    <ReadSquares
      axis="column"
      label="Thread"
      squares={ids.map(() => "seen")}
      here={here}
      ids={ids}
      names={ids}
      run={run}
      onJump={onJump}
    />
    <input data-testid="outside" />
  </>
);

const square = (index: number) => document.querySelector<HTMLElement>(`[data-square="${index}"]`)!;

describe("Enter stays on a visible letter when the conversation moves", () => {
  it("moves the keyboard off the square the run hides", () => {
    const onJump = vi.fn();
    const { rerender } = render(walk(0, near, onJump));
    act(() => {
      square(0).focus();
    });
    expect(document.activeElement, "the keyboard stands on a").toBe(square(0));
    rerender(walk(4, far, onJump));
    expect(document.activeElement, "the hidden square a hands over to e").toBe(square(4));
    expect(onJump, "moving the keyboard opens no letter").not.toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(onJump, "Enter opens the visible square e once").toHaveBeenCalledTimes(1);
    expect(onJump).toHaveBeenCalledWith(4);
  });

  it("leaves focus that came from outside the list alone", () => {
    const onJump = vi.fn();
    const { rerender } = render(walk(0, near, onJump));
    const outside = document.querySelector<HTMLInputElement>('[data-testid="outside"]')!;
    act(() => {
      outside.focus();
    });
    rerender(walk(4, far, onJump));
    expect(document.activeElement, "the outside input keeps its focus").toBe(outside);
    expect(onJump, "nothing opens on its own").not.toHaveBeenCalled();
  });
});
