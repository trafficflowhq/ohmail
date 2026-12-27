/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { browserPosture, postureWindow } from "../../src/host/browser/posture-window.js";
import { NONE } from "../../src/host/index.js";
import type { WindowFacts } from "../../src/host/device.js";
import { movable } from "../support/fake-window.js";

/** A foldable phone: two adjoining 330 × 800 panes filling a 660 × 800 window, no gap between them. */
const PANES = [new DOMRect(0, 0, 330, 800), new DOMRect(330, 0, 330, 800)];

type PostureTarget = EventTarget & { readonly type?: string } & { type?: string };

function stand(withPosture: boolean) {
  const win = movable<WindowFacts>({
    width: 660,
    height: 800,
    pointer: "coarse",
    posture: "flat",
    reducedMotion: false,
  });
  const viewport = { segments: PANES as DOMRectReadOnly[] | undefined };
  const posture: PostureTarget | undefined = withPosture
    ? Object.assign(new EventTarget(), { type: "folded" })
    : undefined;
  const browser = Object.assign(new EventTarget(), {
    navigator: posture ? { devicePosture: posture } : {},
    viewport,
  }) as unknown as Window;
  const fold = browserPosture(browser);
  if (fold === NONE) throw new Error("a stand-in window with panes must have a fold reading");
  return { browser, posture: posture!, fold, facts: postureWindow(win, fold) };
}

describe("the window when the folded phone unfolds", () => {
  it("keeps book while the posture is folded, then leaves it once the posture says continuous", () => {
    const { posture, fold, facts } = stand(true);
    const heard = vi.fn();
    const stop = facts.subscribe(heard);
    expect(facts.read().posture).toBe("book");
    expect(fold.read().folds[0]?.state).toBe("half");

    posture.type = "continuous";
    posture.dispatchEvent(new Event("change"));
    expect(heard).toHaveBeenCalledTimes(1);
    expect(fold.read().folds[0]?.state).toBe("flat");
    expect(facts.read().posture).toBe("flat");
    /* One object while nothing moved, even though the pane bounds never changed. */
    expect(facts.read()).toBe(facts.read());
    stop();
    posture.dispatchEvent(new Event("change"));
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("keeps half and book when the browser reports no posture at all", () => {
    const { fold, facts } = stand(false);
    expect(fold.read().folds[0]?.state).toBe("half");
    expect(facts.read().posture).toBe("book");
  });
});
