/** @vitest-environment jsdom */
/* The typed meeting place is selected with Shift and the vertical arrows: those keys belong to the browser, not the list. */
import { act, cleanup, renderHook } from "@testing-library/react";
import { type KeyboardEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSuggestions } from "../../src/base/Overlays/use-suggestions.js";

const pressed = (key: string, shiftKey: boolean): KeyboardEvent<HTMLElement> =>
  ({
    key,
    shiftKey,
    nativeEvent: {},
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  }) as unknown as KeyboardEvent<HTMLElement>;

const setup = () => {
  const onTake = vi.fn();
  const { result } = renderHook(() =>
    useSuggestions({
      id: "p",
      text: "Bern",
      onText: vi.fn(),
      free: true,
      own: () => [{ rows: [{ id: "x", primary: "Bern" }] }],
      onTake,
    }),
  );
  act(() => result.current.open());
  return { result, onTake };
};

afterEach(cleanup);

describe("the arrows that carry Shift", () => {
  it("leave the key to the browser: no selection moves, no claim, the list stays", () => {
    const { result, onTake } = setup();
    const down = pressed("ArrowDown", true);
    let claimed = false;
    act(() => {
      claimed = result.current.keys(down);
    });
    expect(claimed).toBe(false);
    expect(down.preventDefault).not.toHaveBeenCalled();
    expect(down.stopPropagation).not.toHaveBeenCalled();
    expect(result.current.list.active).toBeNull();
    expect(result.current.field["aria-expanded"]).toBe(true);
    expect(result.current.list.groups).toHaveLength(1);

    const up = pressed("ArrowUp", true);
    act(() => {
      expect(result.current.keys(up)).toBe(false);
    });
    expect(up.preventDefault).not.toHaveBeenCalled();
    expect(result.current.list.active).toBeNull();
    expect(onTake).not.toHaveBeenCalled();
  });

  it("the plain arrows still step and claim: the first row comes on by itself", () => {
    const { result, onTake } = setup();
    const event = pressed("ArrowDown", false);
    let claimed = false;
    act(() => {
      claimed = result.current.keys(event);
    });
    expect(claimed).toBe(true);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(result.current.list.active).toBe(0);
    expect(onTake).not.toHaveBeenCalled();
  });
});
