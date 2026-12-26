/** @vitest-environment jsdom */
/**
 * A lingering touch hint must not swallow an independent assistive click: releasing after a long touch on
 * one square, a detail-0 click on another letter jumps even while the hint still stands.
 */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReadSquares } from "../../src/mail/index.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** A bubbling touch pointer event; React reads the fields carried on it. */
const touch = (name: string, x: number, target: HTMLElement) => {
  const event = new MouseEvent(name, { bubbles: true, cancelable: true, clientX: x, clientY: 5 });
  Object.assign(event, { pointerType: "touch", isPrimary: true, pointerId: 1 });
  target.dispatchEvent(event);
};

const setup = () => {
  const onJump = vi.fn();
  const { container } = render(
    <ReadSquares
      squares={["seen", "seen"]}
      ids={["a", "b"]}
      here={0}
      axis="head"
      label="2 messages"
      names={["A", "B"]}
      tips={["A", "B"]}
      onJump={onJump}
    />,
  );
  return { onJump, container };
};

describe("the squares, a lingering hint and an assistive click", () => {
  it("a detail-0 click on another letter jumps while the hint lingers", () => {
    vi.useFakeTimers();
    const s = setup();
    const first = s.container.querySelector<HTMLElement>('[data-square="0"]')!;
    const second = s.container.querySelector<HTMLElement>('[data-square="1"]')!;

    touch("pointerdown", 10, first);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    touch("pointerup", 10, first);

    fireEvent.click(first, { detail: 1 });
    expect(s.onJump, "the hint still suppresses a trailing click on its own square").not.toHaveBeenCalled();

    fireEvent.click(second, { detail: 0 });
    expect(
      s.onJump.mock.calls.map(([i]) => i),
      "one jump to the second letter before the hint expires",
    ).toEqual([1]);
  });
});
