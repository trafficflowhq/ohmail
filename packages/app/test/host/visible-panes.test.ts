/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { browserPosture } from "../../src/host/browser/posture-window.js";
import { browserWindowFacts } from "../../src/host/browser/window-facts.js";
import type { WindowFacts } from "../../src/host/device.js";
import { NONE } from "../../src/host/index.js";
import type { FoldReading } from "../../src/host/signals.js";

/** A parked tab that comes back at a new size and without a fold, with no resize and no pageshow. */

const panes = (): DOMRectReadOnly[] => [new DOMRect(0, 0, 390, 800), new DOMRect(410, 0, 390, 800)];

let frame: HTMLIFrameElement | null = null;

function stand(width: number) {
  frame = document.createElement("iframe");
  document.body.append(frame);
  const win = frame.contentWindow!;
  const viewport = { segments: panes() };
  const sized = (value: number): void => {
    Object.defineProperty(win, "innerWidth", { configurable: true, value });
  };
  Object.defineProperty(win, "innerHeight", { configurable: true, value: 800 });
  Object.defineProperty(win, "viewport", { configurable: true, value: viewport });
  sized(width);
  return { win, viewport, sized };
}

function watch(win: Window) {
  const fold = browserPosture(win);
  if (fold === NONE) throw new Error("a stand-in window with panes must have a fold reading");
  const facts = browserWindowFacts(win);
  const heardFacts = vi.fn();
  const heardFold = vi.fn();
  let seen: WindowFacts = facts.read();
  let folded: FoldReading = fold.read();
  const stopFacts = facts.subscribe(() => {
    seen = facts.read();
    heardFacts();
  });
  const stopFold = fold.subscribe(() => {
    folded = fold.read();
    heardFold();
  });
  const stop = (): void => {
    stopFacts();
    stopFold();
  };
  return { seen: () => seen, folded: () => folded, stop, heardFacts, heardFold };
}

/** Say how the page is shown now, the way a browser does: the state first, then the event on the document. */
function shown(win: Window, state: "visible" | "hidden"): void {
  Object.defineProperty(win.document, "visibilityState", { configurable: true, value: state });
  win.document.dispatchEvent(new win.Event("visibilitychange"));
}

afterEach(() => {
  frame?.remove();
  frame = null;
});

describe("a parked tab that becomes visible", () => {
  it("reads the narrow width and the missing fold with no resize and no pageshow", () => {
    const { win, viewport, sized } = stand(800);
    const view = watch(win);
    expect(view.seen().width).toBe(800);
    expect(view.folded().hasFold).toBe(true);

    shown(win, "hidden");
    sized(390);
    viewport.segments = [];
    shown(win, "visible");

    expect(view.seen().width).toBe(390);
    expect(view.folded().hasFold).toBe(false);
  });

  it("delivers nothing while the page stays hidden, and nothing after both stops", () => {
    const { win, viewport, sized } = stand(800);
    const view = watch(win);
    shown(win, "hidden");
    sized(390);
    viewport.segments = [];
    shown(win, "hidden");
    expect(view.heardFacts).toHaveBeenCalledTimes(0);
    expect(view.heardFold).toHaveBeenCalledTimes(0);

    view.stop();
    sized(800);
    viewport.segments = panes();
    shown(win, "visible");
    expect(view.heardFacts).toHaveBeenCalledTimes(0);
    expect(view.heardFold).toHaveBeenCalledTimes(0);
  });
});
