/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { usePillGroups } from "../../src/reader/actions/use-pill-groups.js";

afterEach(() => cleanup());

/* A bar button, no menu open, nothing anchored: the keys the bar owns and the ones it must leave alone. */
const setup = () => {
  const setMenu = vi.fn();
  const anchor = { current: null as HTMLButtonElement | null };
  const { result, unmount } = renderHook(() =>
    usePillGroups(true, false, { stop: { current: null }, menu: null, setMenu, anchor }),
  );
  const view = render(<div {...result.current} />);
  const trigger = document.createElement("button");
  trigger.dataset.circle = "";
  trigger.dataset.id = "later";
  view.container.firstElementChild?.appendChild(trigger);
  return { trigger, setMenu, anchor, unmount };
};

const leavesAlone = (init: KeyboardEventInit) => {
  const { trigger, setMenu, anchor, unmount } = setup();
  try {
    const fired = fireEvent.keyDown(trigger, init);
    expect(fired).toBe(true);
    expect(anchor.current).toBe(null);
    expect(setMenu).not.toHaveBeenCalled();
  } finally {
    unmount();
  }
};

it("leaves alt-space to whatever else claims it", () => {
  leavesAlone({ key: " ", altKey: true });
});

it("leaves ctrl-arrow-up to whatever else claims it", () => {
  leavesAlone({ key: "ArrowUp", ctrlKey: true });
});

it("leaves a composing enter to the composition", () => {
  leavesAlone({ key: "Enter", isComposing: true });
});

it("leaves the 229 enter to the input method", () => {
  leavesAlone({ key: "Enter", keyCode: 229 });
});

it("still opens the menu on a plain arrow-up", () => {
  const { trigger, setMenu, anchor, unmount } = setup();
  try {
    const fired = fireEvent.keyDown(trigger, { key: "ArrowUp" });
    expect(fired).toBe(false);
    expect(anchor.current).toBe(trigger);
    expect(setMenu).toHaveBeenCalledTimes(1);
    expect(setMenu).toHaveBeenCalledWith("later");
  } finally {
    unmount();
  }
});
