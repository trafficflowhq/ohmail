/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { browserPosture, postureWindow } from "../../src/host/browser/posture-window.js";
import { NONE } from "../../src/host/index.js";
import type { WindowFacts } from "../../src/host/device.js";
import { movable } from "../support/fake-window.js";

/** The frame's window when the browser lists the two panes in either order. */

const WIDTH = 820;
const HEIGHT = 800;

function standIn(segments: DOMRect[]) {
  const win = movable<WindowFacts>({
    width: WIDTH,
    height: HEIGHT,
    pointer: "coarse",
    posture: "flat",
    reducedMotion: false,
  });
  const viewport = { segments: undefined as DOMRectReadOnly[] | undefined };
  const browser = Object.assign(new EventTarget(), { navigator: {}, viewport }) as unknown as Window;
  const fold = browserPosture(browser);
  if (fold === NONE) throw new Error("a stand-in window with panes must have a fold reading");
  const facts = postureWindow(win, fold);
  viewport.segments = segments;
  browser.dispatchEvent(new Event("resize"));
  return { fold, facts, viewport, browser };
}

describe("the fold when the browser lists the panes in any order", () => {
  it("holds the vertical fold when the right pane comes first", () => {
    const { fold, facts, viewport, browser } = standIn([
      new DOMRect(420, 0, 400, HEIGHT),
      new DOMRect(0, 0, 400, HEIGHT),
    ]);
    expect(facts.read().posture).toBe("book");
    expect(fold.read().folds[0]!.orientation).toBe("vertical");
    expect(fold.read().folds[0]!.bounds).toEqual({ x: 400, y: 0, w: 20, h: HEIGHT });
    const first = fold.read();
    viewport.segments = [new DOMRect(0, 0, 400, HEIGHT), new DOMRect(420, 0, 400, HEIGHT)];
    browser.dispatchEvent(new Event("resize"));
    expect(fold.read()).toBe(first);
  });

  it("holds the horizontal fold when the bottom pane comes first", () => {
    const { fold, facts } = standIn([new DOMRect(0, 410, WIDTH, 390), new DOMRect(0, 0, WIDTH, 390)]);
    expect(facts.read().posture).toBe("flat");
    expect(fold.read().folds[0]!.orientation).toBe("horizontal");
    expect(fold.read().folds[0]!.bounds).toEqual({ x: 0, y: 390, w: WIDTH, h: 20 });
  });
});
