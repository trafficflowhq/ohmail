/** A withdrawn selection must not leave the band free to read a card. */
import { describe, expect, it } from "vitest";
import { createStreamReadRule, type StreamLook } from "../../src/streams/read-rule.js";

const look: StreamLook = {
  scrollTop: 0,
  viewHeight: 600,
  scrollHeight: 1200,
  at: 1000,
  items: [{ id: "b", top: 0, height: 140, unread: true, ready: true }],
};

describe("the selection withdrawn after a hand scroll", () => {
  for (const openId of [null, "b"]) {
    it(`reads nothing when the selection ends at ${openId ?? "nowhere"}`, () => {
      const rule = createStreamReadRule();
      rule.hand("wheel", 0);
      rule.enter(800, "a");
      rule.selectionChanged(openId);
      expect(rule.driven).toBe(false);
      expect(rule.band(look)).toEqual([]);
      expect(rule.read("b")).toBe(false);
    });
  }

  it("a hand scroll after the withdrawal reads the card once", () => {
    const rule = createStreamReadRule();
    rule.hand("wheel", 0);
    rule.enter(800, "a");
    rule.selectionChanged(null);
    rule.hand("wheel", 1100);
    const moved = { ...look, at: 1100 };
    expect(rule.band(moved)).toEqual(["b"]);
    expect(rule.band(moved)).toEqual([]);
  });
});
