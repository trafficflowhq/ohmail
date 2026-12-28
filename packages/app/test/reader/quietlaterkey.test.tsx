/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { usePillGroups } from "../../src/reader/actions/use-pill-groups.js";

afterEach(() => cleanup());

/* The same Later bar as the chord test, with a spy beside it to see what reaches the bar's wrapper. */
const setup = () => {
  const setMenu = vi.fn();
  const anchor = { current: null as HTMLButtonElement | null };
  const onWrapper = vi.fn();
  const { result, unmount } = renderHook(() =>
    usePillGroups(true, false, { stop: { current: null }, menu: null, setMenu, anchor }),
  );
  const view = render(
    <div onKeyDown={onWrapper} {...result.current}>
      <button data-circle="" data-id="later" />
    </div>,
  );
  const trigger = view.container.querySelector("button");
  if (!(trigger instanceof HTMLButtonElement)) throw new Error("the bar has no trigger");
  return { trigger, setMenu, anchor, onWrapper, unmount };
};

it("a held key opens nothing and goes no further", () => {
  const { trigger, setMenu, anchor, onWrapper, unmount } = setup();
  try {
    for (const key of ["Enter", " ", "ArrowUp"]) {
      const fired = fireEvent.keyDown(trigger, { key, repeat: true });
      expect(fired).toBe(false);
      expect(onWrapper).not.toHaveBeenCalled();
      expect(anchor.current).toBe(null);
      expect(setMenu).not.toHaveBeenCalled();
    }
  } finally {
    unmount();
  }
});

it("a fresh enter still anchors the button and opens the menu", () => {
  const { trigger, setMenu, anchor, onWrapper, unmount } = setup();
  try {
    const fired = fireEvent.keyDown(trigger, { key: "Enter" });
    expect(fired).toBe(false);
    expect(anchor.current).toBe(trigger);
    expect(setMenu).toHaveBeenCalledTimes(1);
    expect(setMenu).toHaveBeenCalledWith("later");
    expect(onWrapper).not.toHaveBeenCalled();
  } finally {
    unmount();
  }
});
