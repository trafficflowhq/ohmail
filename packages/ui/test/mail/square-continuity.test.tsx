/** @vitest-environment jsdom */
/**
 * A square can leave the run while it holds the keyboard's focus: when the conversation loses a letter, the
 * square that was focused is taken away. The place then goes back to the roving stop, not to the page's body —
 * and stays where the reader moved it, if the reader moved it before the letter left.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReadSquares } from "../../src/mail/Lists/ReadSquares.js";

afterEach(cleanup);

const IDS = ["first", "second", "third"];

const walk = (ids: readonly string[], onJump: (index: number) => void) => (
  <ReadSquares
    axis="column"
    label="Thread"
    squares={ids.map(() => "seen")}
    here={0}
    ids={ids}
    names={ids}
    onJump={onJump}
  />
);
const square = (index: number) => document.querySelector<HTMLElement>(`[data-square="${index}"]`)!;

describe("the keyboard when a focused letter leaves", () => {
  it("the focus returns to the roving stop when the square under it goes away", () => {
    const onJump = vi.fn();
    const { rerender } = render(walk(IDS, onJump));
    square(0).focus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(square(1));
    rerender(walk(["first", "third"], onJump));
    expect(document.activeElement, "the first square takes the focus back").toBe(square(0));
    expect(square(0).tabIndex).toBe(0);
    expect(square(1).tabIndex).toBe(-1);
    expect(onJump, "no letter opens on its own").not.toHaveBeenCalled();
  });

  it("leaves the focus where the reader moved it before the letter left", () => {
    const onJump = vi.fn();
    const view = (ids: readonly string[]) => (
      <>
        <button type="button">Elsewhere</button>
        {walk(ids, onJump)}
      </>
    );
    const { rerender } = render(view(IDS));
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    square(0).focus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(square(1));
    elsewhere.focus();
    rerender(view(["first", "third"]));
    expect(document.activeElement, "the reader's own place stays").toBe(elsewhere);
  });
});
