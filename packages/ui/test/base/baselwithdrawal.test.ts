/** @vitest-environment jsdom */
/* After the last result leaves, the row the keys held still owns Escape: the key must not fall through to the dialog around. */
import { act, cleanup, renderHook } from "@testing-library/react";
import { type KeyboardEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSuggestions, type SuggestionRow } from "../../src/base/index.js";

const HELD: readonly SuggestionRow[] = [{ id: "a", primary: "Basel" }];

const setup = () => {
  let rows: readonly SuggestionRow[] = HELD;
  const onText = vi.fn();
  const onTake = vi.fn();
  const view = renderHook(() =>
    useSuggestions({ id: "p", text: "Bas", onText, onTake, free: true, own: () => [{ rows }] }),
  );
  const press = (key: string) => {
    const prevent = vi.fn();
    const stop = vi.fn();
    let out: boolean | undefined;
    act(() => {
      out = view.result.current.keys({
        key,
        repeat: false,
        nativeEvent: new KeyboardEvent("keydown", { key, cancelable: true }),
        preventDefault: prevent,
        stopPropagation: stop,
      } as unknown as KeyboardEvent<HTMLElement>);
    });
    return { out: out!, prevent, stop };
  };
  const setRows = (next: readonly SuggestionRow[]) => {
    rows = next;
    view.rerender();
  };
  return { view, press, setRows, onTake };
};

describe("a row the keys hold after the answers emptied", () => {
  afterEach(() => cleanup());

  it("Escape stays the list's while the answers stand empty, and Tab then belongs to the form", () => {
    const { view, press, setRows, onTake } = setup();
    act(() => view.result.current.open());
    expect(press("ArrowDown").out).toBe(true);
    expect(view.result.current.list.active).toBe(0);
    setRows([]);
    expect(view.result.current.list.groups).toHaveLength(0);
    expect(view.result.current.field["aria-expanded"]).toBe(false);
    const esc = press("Escape");
    expect(esc.out).toBe(true);
    expect(esc.stop).toHaveBeenCalledTimes(1);
    expect(esc.prevent).toHaveBeenCalledTimes(1);
    expect(onTake).not.toHaveBeenCalled();
    const tab = press("Tab");
    expect(tab.out).toBe(false);
    expect(tab.stop).not.toHaveBeenCalled();
    expect(onTake).not.toHaveBeenCalled();
  });

  it("Tab still takes the held row while the answers stand empty, and keeps the form's navigation", () => {
    const { view, press, setRows, onTake } = setup();
    act(() => view.result.current.open());
    press("ArrowDown");
    setRows([]);
    const tab = press("Tab");
    expect(tab.out).toBe(true);
    expect(onTake.mock.calls).toEqual([[HELD[0], "tab"]]);
    expect(tab.stop).not.toHaveBeenCalled();
    expect(tab.prevent).not.toHaveBeenCalled();
  });
});
