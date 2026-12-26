import { describe, expect, it } from "vitest";
import { createStreamReadRule, type StreamLook } from "../../src/streams/read-rule.js";

/** One unread card: heading near the top, its first body lines lower down. */
const ITEM = {
  id: "a",
  top: 0,
  height: 400,
  unread: true,
  ready: true,
  lines: {
    first: { top: 10, bottom: 40 },
    lead: { top: 170, bottom: 230 },
    end: { top: 400, bottom: 400 },
  },
};

const look = (viewHeight: number, at: number): StreamLook => ({
  scrollTop: 0,
  viewHeight,
  scrollHeight: 600,
  items: [ITEM],
  at,
});

describe("a judged dwell reads a card only when its first body lines stand in view", () => {
  it("keeps the card unread when only the heading reached the small view", () => {
    const rule = createStreamReadRule();
    expect(rule.previewDwell(look(150, 0), "landing")).toEqual([]);
    expect(rule.previewDwell(look(150, 700), "settled")).toEqual([]);
    expect(rule.read("a")).toBe(false);
  });

  it("reads the card once the body lines reach the view", () => {
    const rule = createStreamReadRule();
    expect(rule.previewDwell(look(240, 0), "landing")).toEqual([]);
    expect(rule.previewDwell(look(240, 700), "settled")).toEqual(["a"]);
    expect(rule.read("a")).toBe(true);
  });
});
