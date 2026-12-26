/** @vitest-environment jsdom */
/* The meeting's zone changes under an open field: the store is a new one, so the old offer must go with the old one. */
import { act, cleanup, renderHook } from "@testing-library/react";
import { useState, type ChangeEvent, type KeyboardEvent } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { suggestionStore, useSuggestions } from "../src/base/Overlays/use-suggestions.js";

const changed = (value: string): ChangeEvent<HTMLInputElement> =>
  ({ currentTarget: { value } }) as unknown as ChangeEvent<HTMLInputElement>;
const pressed = (key: string): KeyboardEvent<HTMLElement> =>
  ({
    key,
    nativeEvent: {},
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  }) as unknown as KeyboardEvent<HTMLElement>;

describe("the source's store changes under a field that already asks", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  const setup = () => {
    const onTake = vi.fn();
    const ask = vi.fn(async () => [{ rows: [{ id: "b", primary: "Bern" }] }]);
    const first = suggestionStore();
    const second = suggestionStore();
    const { result, rerender } = renderHook(
      ({ store }) => {
        const [text, setText] = useState("");
        return useSuggestions({ id: "p", text, onText: setText, free: true, store, ask, onTake });
      },
      { initialProps: { store: first } },
    );
    act(() => result.current.field.onChange(changed("Bern")));
    return { result, rerender, first, second, onTake };
  };

  it("a new store empties the offer, the keys and the open list", async () => {
    const { result, rerender, second, onTake } = setup();
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(result.current.list.groups[0]!.rows[0]!.id).toBe("b");
    act(() => result.current.keys(pressed("ArrowDown")));
    act(() => {
      rerender({ store: second });
    });
    expect(result.current.list.groups).toEqual([]);
    expect(result.current.answered).toBe(false);
    expect(result.current.field["aria-expanded"]).toBe(false);
    expect(result.current.field["aria-controls"]).toBeUndefined();
    expect(result.current.field["aria-activedescendant"]).toBeUndefined();
    act(() => {
      result.current.keys(pressed("Enter"));
    });
    expect(onTake).not.toHaveBeenCalled();
  });

  it("the same store keeps the row under the keys, and Enter takes it", async () => {
    const { result, rerender, first, onTake } = setup();
    await act(() => vi.advanceTimersByTimeAsync(200));
    act(() => result.current.keys(pressed("ArrowDown")));
    const under = result.current.field["aria-activedescendant"];
    expect(under).toBeDefined();
    act(() => {
      rerender({ store: first });
    });
    expect(result.current.field["aria-activedescendant"]).toBe(under);
    act(() => {
      result.current.keys(pressed("Enter"));
    });
    expect(onTake).toHaveBeenCalledTimes(1);
    expect(onTake.mock.calls[0]![0]).toMatchObject({ id: "b", primary: "Bern" });
  });
});
