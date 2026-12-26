/** @vitest-environment jsdom */
/**
 * A swipe on the squares, then the conversation fitting the wider screen: the swipe flag must not swallow a
 * fresh tap afterwards, and a tap right after the swipe must still open its letter.
 */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReadSquares } from "../../src/mail/index.js";

afterEach(cleanup);

/** A bubbling touch pointer event; React reads the fields carried on it. */
const touch = (name: string, x: number, target: HTMLElement) => {
  const event = new MouseEvent(name, { bubbles: true, cancelable: true, clientX: x, clientY: 5 });
  Object.assign(event, { pointerType: "touch", isPrimary: true, pointerId: 1 });
  target.dispatchEvent(event);
};

const setup = () => {
  const onJump = vi.fn();
  const walk = (touchWalk: boolean, run: boolean) => (
    <ReadSquares
      squares={["seen", "seen", "seen"]}
      ids={["a", "b", "c"]}
      here={1}
      axis="head"
      label="3 messages"
      names={["a", "b", "c"]}
      run={run ? { from: 0, to: 3, scale: [1, 1, 1], pitch: 10 } : undefined}
      touchWalk={touchWalk}
      onJump={onJump}
    />
  );
  const { rerender, container } = render(walk(true, true));
  const group = container.querySelector<HTMLElement>(".oh-readsquares")!;
  group.setPointerCapture = () => {};
  return { onJump, group, container, widen: () => rerender(walk(false, false)) };
};
const jumps = (onJump: ReturnType<typeof vi.fn>) => onJump.mock.calls.map(([i]) => i);

describe("the squares, a tap after the screen widens", () => {
  it("a trailing swipe click leaves the log alone; a fresh press and tap jump", () => {
    const s = setup();
    touch("pointerdown", 40, s.group);
    touch("pointermove", 30, s.group);
    touch("pointerup", 30, s.group);
    expect(jumps(s.onJump), "the swipe jumps one pitch").toEqual([2]);

    s.widen();
    const square = s.container.querySelector<HTMLElement>('[data-square="0"]')!;
    fireEvent.click(square, { detail: 1 });
    expect(jumps(s.onJump), "the swipe's own trailing click is still suppressed").toEqual([2]);

    touch("pointerdown", 10, square);
    touch("pointerup", 10, square);
    fireEvent.click(square, { detail: 1 });
    expect(jumps(s.onJump), "a fresh tap opens its letter").toEqual([2, 0]);
  });
});
