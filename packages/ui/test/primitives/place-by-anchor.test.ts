/**
 * Where a floating list stands at the control that opened it: below when it fits, above when it does not, and never
 * outside the window.
 */
import { describe, expect, it } from "vitest";
import { ANCHOR_GAP, WINDOW_EDGE, placeByAnchor } from "../../src/primitives/place-by-anchor.js";

const VIEW = { width: 1200, height: 900 };
const SIZE = { width: 256, height: 268 };
const anchorAt = (top: number, height = 30, left = 400) => ({
  top,
  bottom: top + height,
  left,
  right: left + 120,
});

describe("a list at its anchor", () => {
  it("opens below when the whole list fits there", () => {
    const p = placeByAnchor(anchorAt(200), SIZE, VIEW);
    expect(p.side).toBe("below");
    expect(p.top).toBe(230 + ANCHOR_GAP);
  });

  it("opens above a control at the foot of the window", () => {
    const p = placeByAnchor(anchorAt(800), SIZE, VIEW);
    expect(p.side).toBe("above");
    expect(p.top).toBe(800 - ANCHOR_GAP - SIZE.height);
  });

  it("keeps to the window's left and right edge, and to the anchor where there is room", () => {
    const right = placeByAnchor(anchorAt(200, 30, 1150), SIZE, VIEW);
    expect(right.left + SIZE.width).toBeLessThanOrEqual(VIEW.width - WINDOW_EDGE);
    expect(placeByAnchor(anchorAt(200, 30, -50), SIZE, VIEW).left).toBe(WINDOW_EDGE);
    expect(placeByAnchor(anchorAt(200, 30, 400), SIZE, VIEW).left).toBe(400);
  });

  it("never leaves the window, whatever the anchor and however short the window", () => {
    for (const height of [420, 560, 720, 900, 1200]) {
      for (let top = -40; top <= height + 40; top += 23) {
        const p = placeByAnchor(anchorAt(top), SIZE, { width: 1200, height });
        expect(p.top, `h=${height} anchor=${top}`).toBeGreaterThanOrEqual(WINDOW_EDGE);
        expect(p.top + SIZE.height, `h=${height} anchor=${top}`).toBeLessThanOrEqual(height - WINDOW_EDGE);
      }
    }
  });

  it("pins a list larger than the window to its near edges", () => {
    const p = placeByAnchor(anchorAt(100, 30, 100), { width: 400, height: 400 }, { width: 300, height: 260 });
    expect([p.top, p.left]).toEqual([WINDOW_EDGE, WINDOW_EDGE]);
  });
});
