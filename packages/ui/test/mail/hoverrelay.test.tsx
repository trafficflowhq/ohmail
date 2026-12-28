/** @vitest-environment jsdom */
/**
 * The mouse resting on one square must not erase a preview that keyboard focus placed on another:
 * leaving clears only the anchor the event itself belongs to.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useSquareTip } from "../../src/mail/Lists/square-tip.js";

afterEach(cleanup);

/** The pointer fixture the sister hold test uses, but with a mouse. */
const hover = (target: HTMLElement): React.PointerEvent<HTMLElement> =>
  ({ pointerType: "mouse", currentTarget: target }) as unknown as React.PointerEvent<HTMLElement>;

const attach = (): [HTMLButtonElement, HTMLButtonElement] => {
  const first = document.createElement("button");
  const second = document.createElement("button");
  document.body.append(first, second);
  return [first, second];
};

describe("the preview relay between pointer and focus", () => {
  it("leaving the mouse square keeps the focus preview on the other", () => {
    const [first, second] = attach();
    const { result } = renderHook(() => useSquareTip());

    act(() => {
      result.current.enter(hover(first));
      second.focus();
      result.current.showForFocus(second);
    });
    expect(result.current.anchor).toBe(second);

    act(() => {
      result.current.leave({ currentTarget: first });
    });
    expect(result.current.anchor, "the mouse leaving does not clear the focused preview").toBe(second);

    act(() => {
      result.current.leave({ currentTarget: second });
    });
    expect(result.current.anchor).toBeNull();
  });

  it("blurring the focused square keeps the preview from entering the mouse one", () => {
    const [first, second] = attach();
    const { result } = renderHook(() => useSquareTip());

    act(() => {
      first.focus();
      result.current.showForFocus(first);
      result.current.enter(hover(second));
    });
    expect(result.current.anchor).toBe(second);

    act(() => {
      result.current.leave({ currentTarget: first });
    });
    expect(result.current.anchor, "the blur of the first square keeps the mouse preview").toBe(second);

    act(() => {
      result.current.leave({ currentTarget: second });
    });
    expect(result.current.anchor).toBeNull();
  });
});
