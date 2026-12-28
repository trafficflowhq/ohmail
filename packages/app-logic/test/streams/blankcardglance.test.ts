/** A blank loading card earns no read from a band observation without measured lines. */
import { describe, expect, it } from "vitest";
import { createStreamReadRule, type StreamLook } from "../../src/streams/read-rule.js";

const look: StreamLook = {
  scrollTop: 0,
  viewHeight: 600,
  scrollHeight: 1200,
  at: 1000,
  items: [{ id: "b", top: 0, height: 140, unread: true, ready: false }],
};

describe("a blank News card seen only by the band", () => {
  for (const receipts of [true, false]) {
    it(`stays unread while its body is blank with receipts ${receipts}`, () => {
      const rule = createStreamReadRule(receipts);
      rule.settled(look);
      rule.hand("wheel", 1000);
      expect(rule.band(look)).toEqual([]);
      expect(rule.read("b")).toBe(false);

      const ready: StreamLook = { ...look, at: 1100, items: [{ ...look.items[0], ready: true }] };
      expect(rule.band(ready)).toEqual(["b"]);
      expect(rule.band(ready)).toEqual([]);
      expect(rule.read("b")).toBe(true);
    });
  }

  it("reads a card once its preview lines were measured", () => {
    const rule = createStreamReadRule(true);
    const withLines: StreamLook = {
      ...look,
      items: [
        {
          ...look.items[0],
          lines: {
            first: { top: 0, bottom: 20 },
            lead: { top: 20, bottom: 90 },
            end: { top: 140, bottom: 140 },
          },
        },
      ],
    };
    rule.settled(withLines);
    rule.hand("wheel", 1000);
    expect(rule.band(withLines)).toEqual(["b"]);
    expect(rule.band(withLines)).toEqual([]);
    expect(rule.read("b")).toBe(true);
  });
});
