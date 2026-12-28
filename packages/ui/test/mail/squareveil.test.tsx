/** @vitest-environment jsdom */
/**
 * A conversation preview standing over a square — held by a finger or opened by the focus — is taken down by
 * Escape without leaving the letter: the key is taken from the page, the square keeps the focus, nothing jumps.
 * With no preview standing Escape passes on, and one fired mid-composition is left to finish the candidates.
 */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReadSquares } from "../../src/mail/index.js";

afterEach(cleanup);

const standing = () => {
  const onJump = vi.fn();
  render(
    <ReadSquares
      squares={["seen", "seen"]}
      ids={["a", "b"]}
      here={0}
      axis="head"
      label="Letters"
      names={["A", "B"]}
      tips={["First", "Second"]}
      onJump={onJump}
    />,
  );
  return onJump;
};
const square = (index: number) => document.querySelector<HTMLElement>(`[data-square="${index}"]`)!;
const preview = () => document.querySelector(".oh-square-tip");

describe("the squares, Escape with a preview standing", () => {
  it("takes the preview down and keeps the letter and the focus in place", () => {
    const onJump = standing();
    act(() => {
      square(0).focus();
    });
    expect(preview()?.textContent).toBe("First");
    expect(
      fireEvent.keyDown(document.activeElement!, { key: "Escape" }),
      "the key is taken, not passed to the page",
    ).toBe(false);
    expect(preview(), "the preview is down").toBe(null);
    expect(document.activeElement).toBe(square(0));
    expect(onJump).not.toHaveBeenCalled();
  });

  it("passes through with no preview, walks on, and stays out of a composition", () => {
    const onJump = standing();
    act(() => {
      square(0).focus();
    });
    fireEvent.keyDown(square(0), { key: "Escape" });
    expect(preview(), "the first Escape took the preview down").toBe(null);
    expect(
      fireEvent.keyDown(document.activeElement!, { key: "Escape" }),
      "with no preview standing a second Escape belongs to the page",
    ).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(square(1));
    expect(preview()?.textContent).toBe("Second");
    expect(
      fireEvent.keyDown(document.activeElement!, { key: "Escape", keyCode: 229 }),
      "an Escape fired mid-composition finishes the candidates, not the preview",
    ).toBe(true);
    expect(preview()?.textContent, "the composing Escape leaves the preview").toBe("Second");
    expect(onJump).not.toHaveBeenCalled();
  });
});
