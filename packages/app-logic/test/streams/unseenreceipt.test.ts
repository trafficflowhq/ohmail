/** A receipt whose text lands after the band has passed it must stay unread. */
import { describe, expect, it } from "vitest";
import { createStreamReadRule, type StreamLook } from "../../src/streams/read-rule.js";

const makeLook = (at: number, scrollTop: number, ready: boolean): StreamLook => ({
  scrollTop,
  viewHeight: 800,
  scrollHeight: 2000,
  at,
  items: [{ id: "b", top: 100, height: 300, unread: true, ready }],
});

describe("a receipt whose text lands after it scrolls away", () => {
  it("stays unread while it is blank through the scroll", () => {
    const rule = createStreamReadRule(true);
    const start = makeLook(1000, 0, false);
    rule.settled(start);
    rule.hand("wheel", 1000);
    expect(rule.band(start)).toEqual([]);
    expect(rule.look(makeLook(1010, 150, false), true, false)).toEqual([]);
    expect(rule.look(makeLook(1015, 450, false), true, false)).toEqual([]);
    // Its foot was at 400 and the band began at 450 when the body arrived: no evidence.
    expect(rule.band(makeLook(1020, 450, true))).toEqual([]);
    expect(rule.read("b")).toBe(false);
  });

  it("reads a ready card the hand carried past the reading line", () => {
    const rule = createStreamReadRule(true);
    const start = makeLook(1000, 0, true);
    rule.settled(start);
    rule.hand("wheel", 1000);
    expect(rule.band(start)).toEqual([]);
    expect(rule.look(makeLook(1010, 150, true), true, false)).toEqual([]);
    expect(rule.band(makeLook(1020, 150, true))).toEqual(["b"]);
    expect(rule.band(makeLook(1020, 150, true))).toEqual([]);
    expect(rule.read("b")).toBe(true);
  });
});
