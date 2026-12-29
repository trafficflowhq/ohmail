/**
 * THE WINDOW WITH ITS FOLD: what a shell on a foldable hands the frame as `device.window`. The window's facts, with
 * the posture word composed from the host's fold (`book` where a fold stands upright across the window's middle,
 * each side a column's width). The frame stays a reader of the window alone; a host with no fold hands the window
 * as it is.
 */
import { foldLineOf, type FoldShape } from "@ohmail/app-logic/touch";
import { NONE, type None } from "../contract.js";
import type { Posture, WindowFacts } from "../device.js";
import type { FoldReading, Signal } from "../signals.js";
import { watchViewport } from "@ohmail/app-logic/geometry";

export function postureWindow(
  window: Signal<WindowFacts>,
  posture: Signal<FoldReading> | None,
): Signal<WindowFacts> {
  if (posture === NONE) return window;
  let held: WindowFacts | null = null;
  return {
    read() {
      const facts = window.read();
      const word: Posture =
        foldLineOf(facts, posture.read().folds)?.orientation === "vertical" ? "book" : "flat";
      const next: WindowFacts = word === facts.posture ? facts : { ...facts, posture: word };
      /* One object while nothing moved: the frame lays itself out again only on a change. */
      if (held === null || !same(held, next)) held = next;
      return held;
    },
    subscribe(changed) {
      const stopWindow = window.subscribe(changed);
      const stopFold = posture.subscribe(changed);
      return () => {
        stopWindow();
        stopFold();
      };
    },
  };
}

const same = (a: WindowFacts, b: WindowFacts): boolean =>
  a.width === b.width &&
  a.layoutWidth === b.layoutWidth &&
  a.height === b.height &&
  a.pointer === b.pointer &&
  a.posture === b.posture &&
  a.reducedMotion === b.reducedMotion;

type SegmentedWindow = Window & {
  readonly viewport?: { readonly segments?: readonly DOMRectReadOnly[] };
  readonly navigator: Navigator & {
    readonly devicePosture?: EventTarget & { readonly type?: string };
  };
};

/** Web browsers expose pane bounds when they can measure a physical fold. */
export function browserPosture(win: Window): Signal<FoldReading> | None {
  const browser: SegmentedWindow = win;
  if (!browser.viewport && !browser.navigator.devicePosture) return NONE;
  let previous = "";
  let reading: FoldReading = { folds: [], hasFold: false };
  return {
    read() {
      const panes = browser.viewport?.segments;
      const firstIn = panes?.[0];
      const secondIn = panes?.[1];
      /* The browser may list either pane first; keep the pair in physical order before measuring. */
      const swap = firstIn && secondIn && (secondIn.right <= firstIn.left || secondIn.bottom <= firstIn.top);
      const first = swap ? secondIn : firstIn;
      const second = swap ? firstIn : secondIn;
      const state: FoldShape["state"] =
        browser.navigator.devicePosture?.type === "continuous" ? "flat" : "half";
      const key =
        first && second && panes?.length === 2
          ? [first.right, first.bottom, second.left, second.top, second.right, second.bottom, state].join(",")
          : "";
      if (key === previous) return reading;
      previous = key;
      if (!key || !first || !second) {
        reading = { folds: [], hasFold: false };
        return reading;
      }
      const vertical = first.right <= second.left;
      const bounds = vertical
        ? { x: first.right, y: 0, w: second.left - first.right, h: second.bottom }
        : { x: 0, y: first.bottom, w: second.right, h: second.top - first.bottom };
      const gap = vertical ? bounds.w : bounds.h;
      reading = {
        hasFold: true,
        folds: [
          {
            bounds,
            orientation: vertical ? "vertical" : "horizontal",
            state,
            occlusion: gap > 0 ? "full" : "none",
          },
        ],
      };
      return reading;
    },
    subscribe(changed) {
      const posture = browser.navigator.devicePosture;
      const stopViewport = watchViewport(browser, changed);
      posture?.addEventListener("change", changed);
      return () => {
        stopViewport();
        posture?.removeEventListener("change", changed);
      };
    },
  };
}
