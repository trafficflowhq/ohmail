/** @vitest-environment jsdom */
/* A field that was left and revisited: what the last visit was offered must not stand in the new one. */
import { act, cleanup, renderHook } from "@testing-library/react";
import { useState, type ChangeEvent, type KeyboardEvent } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSuggestions } from "../src/base/Overlays/use-suggestions.js";

const changed = (value: string): ChangeEvent<HTMLInputElement> =>
  ({ currentTarget: { value } }) as unknown as ChangeEvent<HTMLInputElement>;
const pressed = (key: string): KeyboardEvent<HTMLElement> =>
  ({
    key,
    nativeEvent: {},
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  }) as unknown as KeyboardEvent<HTMLElement>;

describe("a fresh visit after leaving the field", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  const setup = () => {
    const onTake = vi.fn();
    const ask = vi.fn(async (text: string) => [{ rows: [{ id: text, primary: text }] }]);
    const { result } = renderHook(() => {
      const [text, setText] = useState("");
      return useSuggestions({ id: "p", text, onText: setText, free: true, ask, onTake });
    });
    return { result, ask, onTake };
  };
  const first = (groups: readonly { rows: readonly { id: string }[] }[]) => groups[0]!.rows[0]!.id;

  it("leaving the field empties the offer, and the new visit waits for its own answer", async () => {
    const { result, onTake } = setup();
    act(() => result.current.field.onChange(changed("Bern")));
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(first(result.current.list.groups)).toBe("Bern");
    act(() => result.current.field.onBlur());
    act(() => result.current.field.onChange(changed("Paris")));
    expect(result.current.list.groups).toEqual([]);
    expect(result.current.answered).toBe(false);
    expect(result.current.field["aria-expanded"]).toBe(false);
    act(() => {
      result.current.keys(pressed("ArrowDown"));
    });
    act(() => {
      result.current.keys(pressed("Enter"));
    });
    expect(onTake).not.toHaveBeenCalled();
  });

  it("typing on keeps the rows of before while the next answer is on its way", async () => {
    const { result } = setup();
    act(() => result.current.field.onChange(changed("Bern")));
    await act(() => vi.advanceTimersByTimeAsync(200));
    act(() => result.current.field.onChange(changed("Berne")));
    expect(first(result.current.list.groups)).toBe("Bern");
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(first(result.current.list.groups)).toBe("Berne");
  });
});
