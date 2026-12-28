/** @vitest-environment jsdom */
/* A held key (repeat) over a place suggestion: claimed, but no row taken, no list closed, and the form never sees it. */
import { act, cleanup, renderHook } from "@testing-library/react";
import { type KeyboardEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSuggestions } from "../../src/base/Overlays/use-suggestions.js";

const pressed = (key: string, repeat: boolean): KeyboardEvent<HTMLElement> =>
  ({
    key,
    repeat,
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
  act(() => {
    result.current.keys(pressed("ArrowDown", false));
  });
  return { result, onTake };
};

afterEach(cleanup);

describe("a held key over a place suggestion", () => {
  it("Enter held: still claimed, no row taken, the list stays; the next plain Enter takes it", () => {
    const { result, onTake } = setup();
    const event = pressed("Enter", true);
    let claimed = false;
    act(() => {
      claimed = result.current.keys(event);
    });
    expect(claimed).toBe(true);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.stopPropagation).toHaveBeenCalledTimes(1);
    expect(result.current.list.active).toBe(0);
    expect(result.current.field["aria-expanded"]).toBe(true);
    expect(onTake).not.toHaveBeenCalled();

    const next = pressed("Enter", false);
    act(() => {
      result.current.keys(next);
    });
    expect(onTake).toHaveBeenCalledTimes(1);
    expect(onTake).toHaveBeenCalledWith(expect.objectContaining({ id: "x" }), "enter");
    expect(result.current.field["aria-expanded"]).toBe(false);
  });

  it("Escape held: still claimed, the open list stays; the next plain Escape closes it", () => {
    const { result, onTake } = setup();
    const event = pressed("Escape", true);
    let claimed = false;
    act(() => {
      claimed = result.current.keys(event);
    });
    expect(claimed).toBe(true);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.stopPropagation).toHaveBeenCalledTimes(1);
    expect(result.current.list.active).toBe(0);
    expect(result.current.field["aria-expanded"]).toBe(true);
    expect(onTake).not.toHaveBeenCalled();

    const next = pressed("Escape", false);
    act(() => {
      result.current.keys(next);
    });
    expect(onTake).not.toHaveBeenCalled();
    expect(result.current.field["aria-expanded"]).toBe(false);
  });
});
