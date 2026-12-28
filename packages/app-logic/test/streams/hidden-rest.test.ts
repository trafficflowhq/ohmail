import { describe, expect, it } from "vitest";
import { createStreamReadRule, type StreamItemBox, type StreamLook } from "../../src/streams/read-rule.js";

/** One card of 500 px in a stream 1,000 px tall with a 400 px scrollport. */
const ITEMS: StreamItemBox[] = [{ id: "a", top: 0, height: 500, ready: true, unread: true }];

const look = (scrollTop: number, viewHeight: number, at: number): StreamLook => ({
  scrollTop,
  viewHeight,
  scrollHeight: 1000,
  items: ITEMS,
  at,
});

describe("the rest when the reader collapses before the wheel stops", () => {
  it("reads nothing at the zero-height rest and keeps the card unread", () => {
    const rule = createStreamReadRule();
    rule.look(look(0, 400, 0), true, false);
    rule.hand("wheel", 10);
    expect(rule.look(look(40, 400, 20), true, false)).toEqual([]);
    expect(rule.rest({ ...look(40, 0, 620) }, null)).toEqual([]);
    expect(rule.read("a")).toBe(false);
  });

  it("reads the card at the visible rest of the same scroll", () => {
    const rule = createStreamReadRule();
    rule.look(look(0, 400, 0), true, false);
    rule.hand("wheel", 10);
    expect(rule.look(look(40, 400, 20), true, false)).toEqual([]);
    expect(rule.rest({ ...look(40, 400, 620) }, null)).toEqual(["a"]);
    expect(rule.read("a")).toBe(true);
  });
});
