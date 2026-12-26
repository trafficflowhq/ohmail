/** @vitest-environment jsdom */
/**
 * A swipe over the squares keeps the letter it started on: an older mail arriving at the front during the drag
 * shifts every index, yet one pitch must still land on the neighbour of the same letter, and a gesture whose
 * letter leaves the conversation stops instead of jumping somewhere new.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReadSquares } from "../../src/mail/index.js";

afterEach(cleanup);

/** A bubbling touch pointer event; React reads the fields carried on it. */
const touch = (name: string, x: number, target: HTMLElement) => {
  const event = new MouseEvent(name, { bubbles: true, cancelable: true, clientX: x, clientY: 5 });
  Object.assign(event, { pointerType: "touch", isPrimary: true, pointerId: 1 });
  target.dispatchEvent(event);
};

const drag = (ids: string[], here: number) => {
  const onJump = vi.fn();
  const view = (next: string[], at: number) => (
    <ReadSquares
      squares={next.map(() => "seen")}
      ids={next}
      here={at}
      axis="head"
      label={`${next.length} messages`}
      names={[...next]}
      run={{ from: 0, to: next.length, scale: next.map(() => 1), pitch: 10 }}
      touchWalk
      onJump={onJump}
    />
  );
  const { rerender, container } = render(view(ids, here));
  const group = container.querySelector<HTMLElement>(".oh-readsquares")!;
  group.setPointerCapture = () => {};
  return { onJump, group, swap: (next: string[], at: number) => rerender(view(next, at)) };
};
const jumps = (onJump: ReturnType<typeof vi.fn>) => onJump.mock.calls.map(([i]) => i);

describe("the squares, a swipe while the list changes", () => {
  it("an older mail arriving at the front keeps one pitch on the same letter", () => {
    const g = drag(["a", "b", "c"], 1);
    touch("pointerdown", 40, g.group);
    g.swap(["x", "a", "b", "c"], 2);
    touch("pointermove", 30, g.group);
    touch("pointermove", 30, g.group);
    expect(jumps(g.onJump), "one pitch from b lands on c, once").toEqual([3]);
  });

  it("a fixed list jumps one pitch, and an origin that leaves stops the drag", () => {
    const kept = drag(["a", "b", "c"], 1);
    touch("pointerdown", 40, kept.group);
    touch("pointermove", 30, kept.group);
    touch("pointermove", 30, kept.group);
    expect(jumps(kept.onJump), "one pitch from b lands on c, once").toEqual([2]);

    const gone = drag(["a", "b", "c"], 1);
    touch("pointerdown", 40, gone.group);
    gone.swap(["a", "c"], 1);
    touch("pointermove", 30, gone.group);
    touch("pointermove", 20, gone.group);
    expect(gone.onJump, "the letter the swipe named is gone: no jump").not.toHaveBeenCalled();
  });
});
