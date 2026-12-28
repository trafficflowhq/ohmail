/** @vitest-environment jsdom */
/**
 * A card that was visible and then collapses to zero height during a wheel scroll must stay unread:
 * the collapsed box is skipped whole, so the read rule emits nothing and bottomOf finds nothing.
 * A card that keeps its height across the reading line is read as before.
 */
import { describe, expect, it } from "vitest";
import { bottomOf, measureStream } from "../../src/streams/stream-measure.js";
import { createStreamReadRule } from "../../src/streams/read-rule.js";

const factsOf = () => ({ unread: true, ready: true });

interface World {
  el: HTMLElement;
  setScrollTop(v: number): void;
  setHeight(h: number): void;
}

function world(): World {
  const el = document.createElement("div");
  let scrollTop = 0;
  Object.defineProperty(el, "scrollTop", { get: () => scrollTop, set: (v: number) => (scrollTop = v) });
  Object.defineProperty(el, "clientHeight", { value: 500 });
  Object.defineProperty(el, "scrollHeight", { value: 1600 });
  el.getBoundingClientRect = () => new DOMRect(0, 0, 300, 500);
  const card = document.createElement("div");
  card.setAttribute("data-stream-item", "a");
  let height = 160;
  card.getBoundingClientRect = () => new DOMRect(0, 100 - scrollTop, 300, height);
  el.appendChild(card);
  return {
    el,
    setScrollTop(v: number) {
      scrollTop = v;
    },
    setHeight(h: number) {
      height = h;
    },
  };
}

describe("a vanishing news card stays unread", () => {
  it("a card collapsed to zero height during a wheel scroll is not read", () => {
    const w = world();
    const rule = createStreamReadRule();
    rule.settled(measureStream(w.el, factsOf, 0));
    rule.hand("wheel", 10);
    w.setScrollTop(110);
    w.setHeight(0);
    const l = measureStream(w.el, factsOf, 20);
    expect(rule.look(l, true, false)).toEqual([]);
    expect(rule.read("a")).toBe(false);
    expect(bottomOf(l)).toBeNull();
  });

  it("a card that crossed the reading line with its height kept is read", () => {
    const w = world();
    const rule = createStreamReadRule();
    rule.settled(measureStream(w.el, factsOf, 0));
    rule.hand("wheel", 10);
    w.setScrollTop(110);
    w.setHeight(60);
    const l = measureStream(w.el, factsOf, 20);
    expect(rule.look(l, true, false)).toEqual(["a"]);
    expect(bottomOf(l)).toBe("a");
  });
});
