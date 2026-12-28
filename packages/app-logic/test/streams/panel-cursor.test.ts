/** @vitest-environment jsdom */
/**
 * With a reading panel covering part of the window, the spy must judge cards against the seam's view, not
 * the whole window: a card fully behind the panel is not current, and a pin on it does not hold.
 */
import { describe, expect, it, vi } from "vitest";
import { StreamScrollCore } from "../../src/streams/stream-scroll-core.js";

interface World {
  core: StreamScrollCore;
  seen: string[];
}

function world(panelBottom: number, rects: [string, number, number][]): World {
  const el = document.createElement("div");
  Object.defineProperty(el, "clientHeight", { value: 500 });
  Object.defineProperty(el, "scrollHeight", { value: 700 });
  el.scrollTop = 200;
  el.getBoundingClientRect = () => new DOMRect(0, 0, 200, 500);
  const seen: string[] = [];
  const core = new StreamScrollCore({
    card: { base: "card", attr: "data-id", pending: "pending" },
    onCurrentChange: (id: string) => {
      seen.push(id);
    },
    seam: { readView: () => ({ top: 0, bottom: panelBottom }) },
  });
  core.el = el;
  for (const [id, top, height] of rects) {
    const c = document.createElement("div");
    c.className = "card";
    c.setAttribute("data-id", id);
    c.getBoundingClientRect = () => new DOMRect(0, top, 200, height);
    el.appendChild(c);
  }
  return { core, seen };
}

const CARDS: [string, number, number][] = [
  ["a", -100, 420],
  ["b", 320, 180],
];

describe("the cursor stays on the last card above the reading panel", () => {
  it("measure and spy both end on the last card the panel leaves visible", () => {
    const w = world(300, CARDS);
    w.core.measure();
    w.core.spy();
    expect(w.core.range.bottomVisibleId).toBe("a");
    expect(w.core.cur).toBe("a");
  });

  it("a pin on a card behind the panel does not hold the cursor", () => {
    const w = world(300, CARDS);
    w.core.held = "b";
    w.core.measure();
    w.core.spy();
    expect(w.core.held).toBe(null);
    expect(w.core.cur).toBe("a");
    expect(w.seen).toEqual(["a"]);
  });

  it("with no panel the end still chooses the last card", () => {
    const w = world(500, CARDS);
    w.core.measure();
    w.core.spy();
    expect(w.core.cur).toBe("b");
  });
});
