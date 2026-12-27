/** @vitest-environment jsdom */
/* Opening and pressing Down before the first answer lands must not abort the question already on its way. */
import { act, cleanup, renderHook } from "@testing-library/react";
import { type KeyboardEvent } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSuggestions, type SuggestionGroup } from "../../src/base/index.js";

const setup = () => {
  const done: ((groups: readonly SuggestionGroup[]) => void)[] = [];
  const ask = vi.fn(
    (_text: string, _held: AbortSignal) =>
      new Promise<readonly SuggestionGroup[]>((resolve) => {
        done.push(resolve);
      }),
  );
  const onText = vi.fn();
  const onTake = vi.fn();
  const { result } = renderHook(() =>
    useSuggestions({ id: "p", text: "Basel", onText, onTake, free: true, pause: 200, ask }),
  );
  const pressDown = () => {
    const native = new KeyboardEvent("keydown", { key: "ArrowDown", cancelable: true, bubbles: true });
    act(() =>
      result.current.field.onKeyDown({
        key: "ArrowDown",
        nativeEvent: native,
        preventDefault: () => native.preventDefault(),
        stopPropagation: vi.fn(),
      } as unknown as KeyboardEvent<HTMLElement>),
    );
    return native;
  };
  return { result, pressDown, ask, done };
};

describe("Down while the first question is still on its way", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("the question that is out stands: one ask, not a restart from the key", () => {
    const { result, pressDown, ask } = setup();
    act(() => result.current.open());
    act(() => vi.advanceTimersByTime(100));
    pressDown();
    act(() => vi.advanceTimersByTime(100));
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("the first signal survives the key, its answer lands, and Down then walks the rows", async () => {
    const { result, pressDown, ask, done } = setup();
    act(() => result.current.open());
    await act(() => vi.advanceTimersByTimeAsync(200));
    const flight = ask.mock.calls[0]![1];
    expect(flight.aborted).toBe(false);
    const native = pressDown();
    expect(native.defaultPrevented).toBe(true);
    expect(flight.aborted).toBe(false);
    await act(async () => done[0]!([{ rows: [{ id: "b", primary: "Basel" }] }]));
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(result.current.list.groups.flatMap((group) => group.rows.map((row) => row.id))).toEqual(["b"]);
    pressDown();
    expect(result.current.list.active).toBe(0);
  });
});
