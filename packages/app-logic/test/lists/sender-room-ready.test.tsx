/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import type { MutableRefObject } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useHeldWindow } from "../../src/lists/held-window.js";

/** A connected column with three cards; clientHeight as given, everything else the jsdom zeros. */
function column(clientHeight: number): HTMLDivElement {
  const div = document.createElement("div");
  div.append(
    document.createElement("article"),
    document.createElement("article"),
    document.createElement("article"),
  );
  Object.defineProperty(div, "clientHeight", { value: clientHeight, configurable: true });
  div.scrollTop = 0;
  document.body.append(div);
  return div;
}

describe("a sender opened with room to spare", () => {
  let div: HTMLDivElement | null = null;

  beforeEach(() => {
    // No frames and no resize notifications: the hook's synchronous sampler runs instead.
    vi.stubGlobal("requestAnimationFrame", undefined);
    vi.stubGlobal("ResizeObserver", undefined);
  });

  afterEach(() => {
    div?.remove();
    div = null;
    vi.unstubAllGlobals();
  });

  it("mounts the older letters once the bodies are ready", () => {
    div = column(700);
    const anchoredAt: MutableRefObject<number | null> = { current: null };
    const reanchor = vi.fn();
    const hook = renderHook(
      ({ ready }: { ready: boolean }) =>
        useHeldWindow({
          count: 5,
          resetKey: "A",
          read: () => div,
          anchoredAt,
          reanchor,
          ready,
          cardSelector: "article",
        }),
      { initialProps: { ready: false } },
    );
    expect(hook.result.current.from).toBe(2);
    act(() => hook.rerender({ ready: true }));
    expect(hook.result.current.from).toBe(0);
  });

  it("leaves a hidden column where it opened", () => {
    div = column(0);
    const anchoredAt: MutableRefObject<number | null> = { current: null };
    const reanchor = vi.fn();
    const hook = renderHook(
      ({ ready }: { ready: boolean }) =>
        useHeldWindow({
          count: 5,
          resetKey: "A",
          read: () => div,
          anchoredAt,
          reanchor,
          ready,
          cardSelector: "article",
        }),
      { initialProps: { ready: false } },
    );
    expect(hook.result.current.from).toBe(2);
    act(() => hook.rerender({ ready: true }));
    expect(hook.result.current.from).toBe(2);
  });
});
