/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { browserPosture, postureWindow } from "../../src/host/browser/posture-window.js";
import { NONE } from "../../src/host/index.js";
import type { WindowFacts } from "../../src/host/device.js";
import { movable } from "../support/fake-window.js";

/** The frame's window while the phone turns: every turn reports new pane bounds and one resize. */

type Turn = "side" | "stack" | "one";

const WIDTH = 820;
const HEIGHT = 800;

/** The two panes on either side of a gap, or a single pane filling the window. */
function panes(turn: Turn, gap: number): DOMRect[] {
  if (turn === "side") {
    const half = (WIDTH - gap) / 2;
    return [new DOMRect(0, 0, half, HEIGHT), new DOMRect(half + gap, 0, half, HEIGHT)];
  }
  if (turn === "stack") {
    const half = (HEIGHT - gap) / 2;
    return [new DOMRect(0, 0, WIDTH, half), new DOMRect(0, half + gap, WIDTH, half)];
  }
  return [new DOMRect(0, 0, WIDTH, HEIGHT)];
}

/** Twenty-four turns of a drawn phone: three forced, then drawn between the same three shapes. */
function walk(seed: number) {
  let state = seed;
  const draw = (n: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 4294967296) * n);
  };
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
  const heard = vi.fn();
  const stop = facts.subscribe(heard);
  const turns: readonly Turn[] = ["side", "stack", "one"];
  for (let step = 0; step < 24; step += 1) {
    const turn = step < 3 ? turns[step]! : turns[draw(3)]!;
    const gap = draw(3) * 10;
    const where = `seed ${seed}, step ${step}, turn ${turn}, gap ${gap}`;
    viewport.segments = panes(turn, gap);
    browser.dispatchEvent(new Event("resize"));
    expect(heard, where).toHaveBeenCalledTimes(step + 1);
    const reading = fold.read();
    if (turn === "one") {
      expect(facts.read().posture, where).toBe("flat");
      expect(reading.folds, where).toEqual([]);
    } else if (turn === "side") {
      expect(facts.read().posture, where).toBe("book");
      expect(reading.folds[0]!.orientation, where).toBe("vertical");
      expect(reading.folds[0]!.bounds, where).toEqual({ x: (WIDTH - gap) / 2, y: 0, w: gap, h: HEIGHT });
    } else {
      expect(facts.read().posture, where).toBe("flat");
      expect(reading.folds[0]!.orientation, where).toBe("horizontal");
      expect(reading.folds[0]!.bounds, where).toEqual({ x: 0, y: (HEIGHT - gap) / 2, w: WIDTH, h: gap });
    }
  }
  /* One object while nothing moved. */
  expect(facts.read(), `seed ${seed}, twice without a change`).toBe(facts.read());
  stop();
  viewport.segments = panes("stack", 10);
  browser.dispatchEvent(new Event("resize"));
  expect(heard, `seed ${seed}, nothing heard after leaving`).toHaveBeenCalledTimes(24);
}

describe("the window through a turning phone", () => {
  it("keeps one screen and one telling per turn from the first seed", () => {
    walk(91);
  });

  it("keeps one screen and one telling per turn from the second seed", () => {
    walk(92);
  });
});
