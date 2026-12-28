import { describe, expect, it } from "vitest";
import { createStreamReadRule, type StreamItemBox, type StreamLook } from "../../src/streams/read-rule.js";

/** One unread card in a stream of scrollHeight 600 with a 240 tall reading view. */
const look = (item: StreamItemBox, at: number): StreamLook => ({
  scrollTop: 0,
  scrollHeight: 600,
  viewHeight: 240,
  items: [item],
  at,
});

const story: StreamItemBox = {
  id: "a",
  top: 0,
  height: 400,
  unread: true,
  ready: true,
  lines: {
    first: { top: 10, bottom: 40 },
    lead: { top: 60, bottom: 160 },
    end: { top: 400, bottom: 400 },
  },
};

/** The same card while its body is out: a measured snippet only. */
const snippet: StreamItemBox = {
  ...story,
  height: 180,
  ready: false,
  lines: {
    first: { top: 10, bottom: 40 },
    lead: { top: 60, bottom: 120 },
    end: { top: 400, bottom: 400 },
  },
};

describe("a loaded story gets its full reading time after a scroll inside the letter", () => {
  it("restarts the dwell for the new text when the snippet gives way to the body", () => {
    const rule = createStreamReadRule();
    rule.enter(0);
    expect(rule.previewDwell(look(snippet, 0), "landing")).toEqual([]);
    expect(rule.previewDwell(look(story, 650), "settled")).toEqual([]);
    expect(rule.previewDue).toBe(1350);
    expect(rule.previewDwell(look(story, 700), "settled")).toEqual([]);
    expect(rule.read("a")).toBe(false);
    expect(rule.previewDwell(look(story, 1350), "settled")).toEqual(["a"]);
    expect(rule.read("a")).toBe(true);
  });

  it("gives the same answer with no phase", () => {
    const rule = createStreamReadRule();
    rule.enter(0);
    expect(rule.previewDwell(look(snippet, 0))).toEqual([]);
    expect(rule.previewDwell(look(story, 650))).toEqual([]);
    expect(rule.previewDue).toBe(1350);
    expect(rule.previewDwell(look(story, 700))).toEqual([]);
    expect(rule.read("a")).toBe(false);
    expect(rule.previewDwell(look(story, 1350))).toEqual(["a"]);
    expect(rule.read("a")).toBe(true);
  });

  it("still reads a snippet left unchanged on screen", () => {
    const rule = createStreamReadRule();
    rule.enter(0);
    expect(rule.previewDwell(look(snippet, 0), "landing")).toEqual([]);
    expect(rule.previewDue).toBe(700);
    expect(rule.previewDwell(look(snippet, 700), "settled")).toEqual(["a"]);
    expect(rule.read("a")).toBe(true);
    expect(rule.previewDue).toBe(null);
  });
});
