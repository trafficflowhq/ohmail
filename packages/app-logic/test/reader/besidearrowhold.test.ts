/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAnchorRelease } from "../../src/reader/opening-release.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function world() {
  const scroller = document.createElement("div");
  const inner = document.createElement("div");
  scroller.append(inner);
  const sibling = document.createElement("button");
  document.body.append(scroller, sibling);
  const release = vi.fn();
  renderHook(() =>
    useAnchorRelease(
      scroller,
      { current: true },
      true,
      { current: null },
      "b",
      () => {},
      { current: 14 },
      release,
      10000,
    ),
  );
  return { release, inner, sibling };
}

describe("a key in a pane beside the column", () => {
  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
  });

  it.each(["ArrowDown", " "])(
    "the scroll key '%s' on a button beside the scroller leaves the open held",
    (typed) => {
      const w = world();
      w.sibling.dispatchEvent(new KeyboardEvent("keydown", { key: typed, bubbles: true }));
      expect(w.release).not.toHaveBeenCalled();
    },
  );

  it("a scroll key inside the scroller still lets the open go once", () => {
    const w = world();
    w.inner.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown", bubbles: true }));
    expect(w.release).toHaveBeenCalledTimes(1);
  });
});
