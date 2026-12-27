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

describe("a placeholder card keeps its unread until its body has had its own dwell", () => {
  it("starts the full dwell at the observation where the body arrives", () => {
    const rule = createStreamReadRule();
    const placeholder: StreamItemBox = { id: "a", top: 0, height: 400, unread: true, ready: false };
    expect(rule.previewDwell(look(placeholder, 0), "landing")).toEqual([]);
    expect(rule.previewDue).toBe(null);
    expect(rule.previewDwell(look(placeholder, 700), "settled")).toEqual([]);
    expect(rule.read("a")).toBe(false);
    const withBody = { ...placeholder, ready: true };
    expect(rule.previewDwell(look(withBody, 800), "settled")).toEqual([]);
    expect(rule.previewDue).toBe(1500);
    expect(rule.previewDwell(look(withBody, 1500), "settled")).toEqual(["a"]);
    expect(rule.read("a")).toBe(true);
  });

  it("still reads a card whose first lines were measured while its body is out", () => {
    const rule = createStreamReadRule();
    const withLines: StreamItemBox = {
      id: "a",
      top: 0,
      height: 400,
      unread: true,
      ready: false,
      lines: {
        first: { top: 10, bottom: 40 },
        lead: { top: 170, bottom: 230 },
        end: { top: 400, bottom: 400 },
      },
    };
    expect(rule.previewDwell(look(withLines, 0), "landing")).toEqual([]);
    expect(rule.previewDwell(look(withLines, 700), "settled")).toEqual(["a"]);
    expect(rule.read("a")).toBe(true);
  });
});
