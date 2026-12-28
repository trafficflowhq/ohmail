/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAnchorRelease } from "../../src/reader/opening-release.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function world() {
  const scroller = document.createElement("div");
  const inner = document.createElement("div");
  const button = document.createElement("button");
  const details = document.createElement("details");
  details.innerHTML = "<summary></summary>";
  scroller.append(inner, button, details);
  document.body.append(scroller);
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
  return { release, inner, button, summary: details.firstElementChild as Element };
}
describe("space on a control inside the pane", () => {
  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
  });
  it("pressing space on a button or summary leaves the open held", () => {
    const w = world();
    w.button.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    w.summary.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    w.button.dispatchEvent(new KeyboardEvent("keydown", { key: "Spacebar", bubbles: true }));
    expect(w.release).not.toHaveBeenCalled();
  });
  it("space on plain content inside the pane still lets the open go once", () => {
    const w = world();
    w.inner.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    expect(w.release).toHaveBeenCalledTimes(1);
  });
});
