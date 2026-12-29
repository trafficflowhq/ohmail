/** @vitest-environment jsdom */
/**
 * The pointer hovered a different square, so the standing preview belongs to another square than the focus.
 * Escape on the focused one takes that preview down: the key is its, the page never sees it, the focus stays
 * and nothing jumps. With the preview gone the next Escape passes on to the page.
 */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReadSquares } from "../../src/mail/index.js";

afterEach(cleanup);

const standing = () => {
  const onJump = vi.fn();
  const onParent = vi.fn();
  render(
    <div onKeyDown={onParent}>
      <ReadSquares
        squares={["seen", "seen"]}
        ids={["a", "b"]}
        here={0}
        axis="head"
        label="Letters"
        names={["A", "B"]}
        tips={["First", "Second"]}
        onJump={onJump}
      />
    </div>,
  );
  return { onJump, onParent };
};
const square = (index: number) => document.querySelector<HTMLElement>(`[data-square="${index}"]`)!;
const preview = () => document.querySelector(".oh-square-tip");
const hoverSecond = () =>
  fireEvent(square(1), Object.assign(new Event("pointerover", { bubbles: true }), { pointerType: "mouse" }));

describe("a preview hovered onto another square, Escape on the focused one", () => {
  it("takes the standing preview down and keeps the letter and the focus in place", () => {
    const { onJump, onParent } = standing();
    act(() => {
      square(0).focus();
    });
    expect(preview()?.textContent).toBe("First");
    hoverSecond();
    expect(preview()?.textContent).toBe("Second");
    expect(fireEvent.keyDown(square(0), { key: "Escape" }), "the key is taken, not passed to the page").toBe(
      false,
    );
    expect(preview(), "the preview the mouse opened is down").toBe(null);
    expect(document.activeElement).toBe(square(0));
    expect(onParent, "the page never sees the key").not.toHaveBeenCalled();
    expect(onJump).not.toHaveBeenCalled();
  });

  it("passes the next Escape on to the page, still with no jump", () => {
    const { onJump, onParent } = standing();
    act(() => {
      square(0).focus();
    });
    hoverSecond();
    fireEvent.keyDown(square(0), { key: "Escape" });
    expect(preview(), "the first Escape took the standing preview down").toBe(null);
    expect(
      fireEvent.keyDown(square(0), { key: "Escape" }),
      "with no preview standing the next Escape belongs to the page",
    ).toBe(true);
    expect(onParent).toHaveBeenCalledTimes(1);
    expect(onJump).not.toHaveBeenCalled();
  });
});
