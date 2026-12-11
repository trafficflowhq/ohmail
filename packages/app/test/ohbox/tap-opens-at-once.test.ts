/** @vitest-environment jsdom */
/**
 * A TAP OPENS ITS LETTER IN THE TAP. A press of the mouse shows its row as the cursor's first and selects the letter
 * once that frame is painted; under a finger the row is covered and the letter is what the tap waits for, so a tap
 * selects at once. A key pressed after a tap is no tap.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { pageStaging } from "../../src/ohbox/staging.js";

afterEach(() => {
  vi.restoreAllMocks();
});

/** A press of the pointer as the page hears it, by what it began with. */
function pointerDown(pointerType: "touch" | "mouse"): void {
  const event = new Event("pointerdown", { bubbles: true });
  Object.defineProperty(event, "pointerType", { value: pointerType });
  document.body.dispatchEvent(event);
}

describe("a press on a row", () => {
  it("selects at once under a finger", () => {
    const staging = pageStaging(window);
    pointerDown("touch");
    const selected = vi.fn();
    staging.afterPaint(selected);
    expect(selected).toHaveBeenCalledTimes(1);
  });

  it("selects after the painted frame under a mouse, and after a key that follows a tap", () => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    const staging = pageStaging(window);
    pointerDown("mouse");
    const clicked = vi.fn();
    staging.afterPaint(clicked);
    expect(clicked).not.toHaveBeenCalled();
    pointerDown("touch");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    const stepped = vi.fn();
    staging.afterPaint(stepped);
    expect(stepped).not.toHaveBeenCalled();
  });
});
