import { describe, expect, it } from "vitest";
import { createStreamReadRule, type StreamItemBox, type StreamLook } from "../../src/streams/read-rule.js";

/** Ten items of 300 px each, in a stream 3,000 px tall and a 600 px scrollport. */
const ITEMS: StreamItemBox[] = Array.from({ length: 10 }, (_, i) => ({
  id: `i${i}`,
  top: i * 300,
  height: 300,
  unread: true,
  ready: true,
}));

/** A look with a panel over the lower part of the scrollport: only `viewHeight` stays readable. */
const look = (scrollTop: number, at: number, viewHeight: number): StreamLook => ({
  scrollTop,
  viewHeight,
  physicalHeight: 600,
  scrollHeight: 3000,
  items: ITEMS,
  at,
});

describe("the end of the stream when a panel covers part of the reader", () => {
  it("reads the last cards at the physical bottom, though a panel narrows the readable view", () => {
    const rule = createStreamReadRule();
    rule.look(look(2100, 0, 480), true, false);
    rule.hand("wheel", 1000);
    expect(rule.look(look(2400, 1010, 480), true, false)).toEqual(["i7", "i8", "i9"]);
  });

  it("does not read a card whose first lines a panel covers", () => {
    const rule = createStreamReadRule();
    rule.look(look(2100, 0, 360), true, false);
    rule.hand("wheel", 1000);
    // Only 60 px of the last card show above the panel: its first lines are not wholly in view.
    expect(rule.look(look(2400, 1010, 360), true, false)).toEqual(["i7", "i8"]);
  });

  it("reads only what the hand carried past when the stream stops short of the physical bottom", () => {
    const rule = createStreamReadRule();
    rule.look(look(2100, 0, 480), true, false);
    rule.hand("wheel", 1000);
    expect(rule.look(look(2350, 1010, 480), true, false)).toEqual(["i7"]);
  });
});
